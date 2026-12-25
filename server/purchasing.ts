// Purchasing: suppliers, purchase requests and their approval by the file's rules, quotes from a few suppliers, orders
// sent as a link to their PDF, goods received in part or in full, supplier invoices matched against the order and what
// arrived, budgets by department, and the list of invoices to pay. Every change is one write transaction; every
// decision is in the history of what it was made on, and in the log as an audit event (ADR 0013, 0017).
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { atLeast } from "@openasy/auth";
import { planSteps } from "./approvals.ts";
import { configWarnings, type Budget, type Config, type ConfigFileState } from "./config.ts";
import { parseCsv } from "./csv.ts";
import { hrLink, smtpMailer, type HrLink, type Mailer } from "./links.ts";
import { log } from "./log.ts";
import { matchInvoice, type Issue } from "./match.ts";
import { iban as checkIban, kdvOn, lineAmount, moneyText, ofShare, parseRate, quantityText, taxNumber, toTry } from "./money.ts";
import { documentPdf } from "./pdf.ts";
import { sniff, unsafePdf } from "./sniff.ts";
import {
  addDays,
  bad,
  body,
  conflict,
  createStore,
  day,
  daysBetween,
  email as emailOf,
  forbidden,
  isDay,
  localDay,
  minor,
  MINUTE,
  notFound,
  optText,
  PurchasingError,
  quantity as quantityOf,
  text,
  type Actor,
} from "./store.ts";

export interface PurchasingOptions {
  /** The address people open Purchasing at; supplier links start with it. */
  publicUrl: string;
  /** Where the variables the file names are read; process.env by default. */
  env?: Record<string, string | undefined>;
  clock?: () => number;
  /** Tests give fakes here. */
  hr?: (c: Config) => HrLink | null;
  mailer?: (c: Config) => Mailer | null;
  fileState?: () => ConfigFileState | null;
}

export type RequestState = "draft" | "pending" | "approved" | "rejected" | "ordered" | "cancelled";
export const REQUEST_STATES: RequestState[] = ["draft", "pending", "approved", "rejected", "ordered", "cancelled"];
export type OrderState = "draft" | "sent" | "partial" | "received" | "closed" | "cancelled";
export const ORDER_STATES: OrderState[] = ["draft", "sent", "partial", "received", "closed", "cancelled"];
export type InvoiceState = "matched" | "held" | "approved" | "rejected" | "paid";
export const INVOICE_STATES: InvoiceState[] = ["matched", "held", "approved", "rejected", "paid"];

interface Member {
  id: string;
  name: string;
  email: string;
  role: string;
}
interface PersonRow {
  email: string;
  name: string | null;
  department: string | null;
  department_name: string | null;
  manager_email: string | null;
  source: "hr" | "file";
  active: number;
}
export interface SupplierRow {
  id: string;
  name: string;
  tax_number: string | null;
  tax_office: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  iban: string | null;
  currency: string;
  payment_days: number | null;
  categories: string;
  contacts: string;
  notes: string | null;
  state: "active" | "blocked";
  blocked_reason: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}
export interface RequestRow {
  id: string;
  number: string;
  title: string;
  reason: string | null;
  requester_id: string;
  requester_email: string | null;
  requester_name: string;
  department: string | null;
  category: string;
  budget_id: string | null;
  supplier_id: string | null;
  currency: string;
  rate: number;
  needed_by: string | null;
  state: RequestState;
  round: number;
  net: number;
  kdv: number;
  net_try: number;
  source: string | null;
  external_id: string | null;
  created_at: string;
  updated_at: string;
  submitted_at: string | null;
  decided_at: string | null;
}
interface LineRow {
  id: string;
  request_id: string;
  position: number;
  description: string;
  sku: string | null;
  quantity: number;
  unit: string;
  unit_price: number;
  kdv_rate: number;
  net: number;
}
interface StepRow {
  id: string;
  request_id: string;
  round: number;
  position: number;
  kind: "manager" | "finance" | "member";
  approver_email: string | null;
  why: string;
  state: "waiting" | "pending" | "approved" | "rejected" | "returned" | "cancelled";
  by_id: string | null;
  by_name: string | null;
  at: string | null;
  comment: string | null;
}
interface RfqRow {
  id: string;
  number: string;
  request_id: string;
  due: string | null;
  note: string | null;
  state: "open" | "awarded" | "cancelled";
  order_id: string | null;
  created_by: string;
  created_at: string;
}
interface QuoteRow {
  rfq_id: string;
  supplier_id: string;
  prices: string;
  net: number;
  delivery_days: number | null;
  valid_until: string | null;
  note: string | null;
  recorded_by: string;
  recorded_at: string;
}
export interface OrderRow {
  id: string;
  number: string;
  request_id: string;
  supplier_id: string;
  title: string;
  currency: string;
  rate: number;
  state: OrderState;
  expected: string | null;
  deliver_to: string | null;
  payment_days: number;
  notes: string | null;
  net: number;
  kdv: number;
  net_try: number;
  sent_at: string | null;
  sent_by: string | null;
  sent_to: string | null;
  link_hash: string | null;
  link_expires: string | null;
  viewed_at: string | null;
  acknowledged_at: string | null;
  acknowledged_expected: string | null;
  acknowledged_note: string | null;
  received_at: string | null;
  closed_reason: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}
export interface OrderLineRow {
  id: string;
  order_id: string;
  position: number;
  description: string;
  sku: string | null;
  quantity: number;
  unit: string;
  unit_price: number;
  kdv_rate: number;
  net: number;
  received: number;
  invoiced: number;
}
export interface InvoiceRow {
  seq: number;
  id: string;
  supplier_id: string;
  order_id: string;
  number: string;
  ettn: string | null;
  date: string;
  due: string;
  currency: string;
  net: number;
  kdv: number;
  total: number;
  stated_total: number | null;
  state: InvoiceState;
  issues: string;
  note: string | null;
  decided_by: string | null;
  decided_at: string | null;
  paid_on: string | null;
  paid_by: string | null;
  created_by: string;
  created_at: string;
}
interface InvoiceLineRow {
  id: string;
  invoice_id: string;
  order_line_id: string;
  quantity: number;
  unit_price: number;
  kdv_rate: number;
  net: number;
}
interface LinkState {
  okAt: string | null;
  errorAt: string | null;
  error: string | null;
}

const ETTN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const rateText = (micro: number) => {
  const s = String(micro).padStart(7, "0");
  return `${s.slice(0, -6)}.${s.slice(-6).replace(/0+$/, "").padEnd(4, "0")}`;
};

export function createPurchasing(db: DatabaseSync, opts: PurchasingOptions) {
  const clock = opts.clock ?? Date.now;
  const env = opts.env ?? process.env;
  const store = createStore(db, clock);
  const { q, one, run, tx, iso } = store;
  let config: Config | null = null;
  let configText = "";
  let hr: HrLink | null = null;
  let mailer: Mailer | null = null;
  const links: Record<"hr" | "mail", LinkState> = {
    hr: { okAt: null, errorAt: null, error: null },
    mail: { okAt: null, errorAt: null, error: null },
  };
  const linkOk = (k: keyof typeof links) => Object.assign(links[k], { okAt: iso(), error: null });
  const linkFailed = (k: keyof typeof links, err: unknown) =>
    Object.assign(links[k], { errorAt: iso(), error: err instanceof Error ? err.message : String(err) });
  const counters = {
    decisions: new Map<string, number>(),
    emails: new Map<string, number>(),
    matches: new Map<string, number>(),
    syncs: new Map<string, number>(),
  };
  const count = (m: Map<string, number>, k: string, n = 1) => m.set(k, (m.get(k) ?? 0) + n);
  let lastHrSync = 0;

  // ------------------------------------------------------------------ settings

  function cfg(): Config {
    if (!config) throw new PurchasingError(503, "not-available", "The settings file is not applied yet.");
    return config;
  }
  const today = () => localDay(clock(), cfg().timeZone);

  const team = (): Member[] => {
    try {
      return q<Member>("SELECT id, name, email, role FROM auth_users WHERE status != 'disabled' ORDER BY name COLLATE NOCASE");
    } catch {
      return [];
    }
  };
  const memberByEmail = (e: string | null | undefined) => (e ? team().find((m) => m.email.toLowerCase() === e.toLowerCase()) : undefined);

  function setConfig(c: Config, raw: string): string[] {
    if (mailer && config?.mail !== c.mail) mailer.close();
    config = c;
    configText = raw;
    hr = opts.hr ? opts.hr(c) : c.hr ? hrLink({ url: c.hr.url, token: env[c.hr.token] }) : null;
    mailer = opts.mailer ? opts.mailer(c) : c.mail ? smtpMailer(c.mail, c.mail.password ? env[c.mail.password] : undefined) : null;
    // The file's people stand in for HR's until HR is linked.
    tx(() => {
      if (!c.hr) {
        run("DELETE FROM people WHERE source = 'file'");
        for (const p of c.people)
          run(
            `INSERT INTO people (email, name, department, department_name, manager_email, source, active, updated_at)
             VALUES (?, ?, ?, ?, ?, 'file', 1, ?)
             ON CONFLICT (email) DO UPDATE SET name = excluded.name, department = excluded.department, department_name = excluded.department_name,
               manager_email = excluded.manager_email, source = 'file', active = 1, updated_at = excluded.updated_at`,
            p.email,
            p.name,
            p.department,
            c.departments.find((d) => d.id === p.department)?.name ?? null,
            p.manager,
            iso(),
          );
      }
    });
    lastHrSync = 0;
    const warnings = configWarnings(
      c,
      env,
      team().map((m) => m.email.toLowerCase()),
    );
    for (const r of q<{ category: string; n: number }>("SELECT category, COUNT(*) AS n FROM requests WHERE state IN ('draft', 'pending') GROUP BY category"))
      if (!c.categories.some((x) => x.id === r.category))
        warnings.push(`${r.n} open requests are in the category ${r.category}, which the file no longer has; change them before they are approved.`);
    return warnings;
  }

  function settings() {
    const c = config;
    return {
      file: opts.fileState?.() ?? null,
      yaml: configText,
      config: c && {
        timeZone: c.timeZone,
        language: c.language,
        company: c.company,
        currencies: c.currencies,
        kdvRates: c.kdvRates,
        numbers: c.numbers,
        categories: c.categories,
        approvals: c.approvals,
        budgets: c.budgets,
        matching: c.matching,
        orders: c.orders,
        exports: c.exports,
        departments: c.departments,
        people: c.people.length,
        hr: c.hr && { url: c.hr.url, token: c.hr.token, everyMinutes: c.hr.everyMinutes },
        mail: c.mail && { host: c.mail.host, port: c.mail.port, security: c.mail.security, from: c.mail.from },
      },
    };
  }

  function integrations() {
    const c = cfg();
    const waiting = one<{ n: number }>("SELECT COUNT(*) AS n FROM outbox WHERE state = 'waiting'")!.n;
    const failed = one<{ n: number }>("SELECT COUNT(*) AS n FROM outbox WHERE state = 'failed'")!.n;
    const lastSeq = one<{ seq: number | null }>("SELECT MAX(seq) AS seq FROM receipt_lines")!.seq ?? 0;
    const byKind = (k: string) => one<{ n: number }>("SELECT COUNT(*) AS n FROM receipt_lines WHERE goes_to = ?", k)!.n;
    return {
      hr: { configured: !!c.hr, url: c.hr?.url ?? null, ...links.hr, people: one<{ n: number }>("SELECT COUNT(*) AS n FROM people WHERE active = 1")!.n },
      mail: { configured: !!c.mail, url: c.mail ? `smtp://${c.mail.host}:${c.mail.port}` : null, ...links.mail, waiting, failed },
      inventory: { lines: byKind("inventory"), lastSeq },
      assets: { lines: byKind("assets"), lastSeq },
    };
  }

  /** What a member needs to fill in a request: departments, categories, budgets, currencies, KDV rates, suppliers. */
  function choices() {
    const c = cfg();
    const year = Number(today().slice(0, 4));
    return {
      currencies: ["TRY", ...c.currencies],
      kdvRates: c.kdvRates,
      departments: departments(),
      categories: c.categories.map((x) => ({ id: x.id, name: x.name, to: x.to })),
      budgets: c.budgets
        .filter((b) => b.year >= year - 1)
        .map((b) => ({ id: b.id, name: b.name, department: b.department, categories: b.categories, year: b.year })),
      suppliers: q<{ id: string; name: string }>("SELECT id, name FROM suppliers WHERE state = 'active' ORDER BY name COLLATE NOCASE"),
    };
  }

  // ------------------------------------------------------------------ people and departments

  const person = (e: string | null) => (e ? one<PersonRow>("SELECT * FROM people WHERE email = ? AND active = 1", e.toLowerCase()) : undefined);

  function departments(): Array<{ id: string; name: string }> {
    const out = new Map<string, string>();
    for (const d of cfg().departments) out.set(d.id, d.name);
    for (const d of q<{ id: string; name: string }>("SELECT id, name FROM departments")) if (!out.has(d.id)) out.set(d.id, d.name);
    for (const p of q<{ department: string; department_name: string | null }>(
      "SELECT DISTINCT department, department_name FROM people WHERE active = 1 AND department IS NOT NULL",
    ))
      if (!out.has(p.department)) out.set(p.department, p.department_name ?? p.department);
    return [...out].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, "tr"));
  }
  const departmentOut = (id: string | null) => (id ? { id, name: departments().find((d) => d.id === id)?.name ?? id } : null);
  const categoryOut = (id: string) => ({ id, name: cfg().categories.find((c) => c.id === id)?.name ?? id });

  function people() {
    const members = new Set(team().map((m) => m.email.toLowerCase()));
    return q<PersonRow>("SELECT * FROM people WHERE active = 1 ORDER BY COALESCE(name, email) COLLATE NOCASE").map((p) => ({
      email: p.email,
      name: p.name,
      department: departmentOut(p.department),
      manager: p.manager_email,
      source: p.source,
      member: members.has(p.email),
    }));
  }

  async function syncHr(): Promise<void> {
    if (!hr) return;
    try {
      const [list, depts] = await Promise.all([hr.people(), hr.departments()]);
      tx(() => {
        run("DELETE FROM departments");
        for (const d of depts) run("INSERT INTO departments (id, name, updated_at) VALUES (?, ?, ?)", d.id, d.name, iso());
        run("UPDATE people SET active = 0");
        for (const p of list)
          run(
            `INSERT INTO people (email, name, department, department_name, manager_email, source, active, updated_at)
             VALUES (?, ?, ?, ?, ?, 'hr', ?, ?)
             ON CONFLICT (email) DO UPDATE SET name = excluded.name, department = excluded.department, department_name = excluded.department_name,
               manager_email = excluded.manager_email, source = 'hr', active = excluded.active, updated_at = excluded.updated_at`,
            p.email,
            p.name,
            p.department,
            p.departmentName ?? depts.find((d) => d.id === p.department)?.name ?? null,
            p.manager,
            p.active ? 1 : 0,
            iso(),
          );
      });
      linkOk("hr");
      count(counters.syncs, "hr:ok");
    } catch (err) {
      linkFailed("hr", err);
      count(counters.syncs, "hr:failed");
      log("warn", "people not read from HR", { error: (err as Error).message });
    }
  }

  // ------------------------------------------------------------------ shared helpers

  const isBuyer = (who: Actor) => atLeast(who.role, "editor");
  const canRead = (who: Actor) => atLeast(who.role, "viewer");
  function mustBuyer(who: Actor) {
    if (!isBuyer(who)) throw forbidden("This needs the editor role: buyers and finance.");
  }

  function nextNumber(prefix: string): string {
    const year = today().slice(0, 4);
    const name = `${prefix}:${year}`;
    run("INSERT INTO counters (name, value) VALUES (?, 1) ON CONFLICT (name) DO UPDATE SET value = value + 1", name);
    const n = one<{ value: number }>("SELECT value FROM counters WHERE name = ?", name)!.value;
    return `${prefix}-${year}-${String(n).padStart(4, "0")}`;
  }

  function event(kind: "request" | "order" | "rfq" | "invoice" | "supplier", ref: string, who: Actor | null, action: string, detail: string | null = null) {
    run(
      "INSERT INTO events (kind, ref, at, by_id, by_name, action, text) VALUES (?, ?, ?, ?, ?, ?, ?)",
      kind,
      ref,
      iso(),
      who?.id ?? null,
      who?.name ?? "Purchasing",
      action,
      detail,
    );
    // The audit log (ADR 0013): who did what to which record. Amounts and free text stay in the database.
    log("info", "audit", { kind, ref, action, by: who?.id ?? "purchasing" });
  }
  const history = (kind: string, ref: string) =>
    q<{ at: string; by_name: string; action: string; text: string | null }>(
      "SELECT at, by_name, action, text FROM events WHERE kind = ? AND ref = ? ORDER BY id",
      kind,
      ref,
    ).map((e) => ({ at: e.at, by: e.by_name, action: e.action, text: e.text }));

  /** A list of { line, unitPrice } as a map of line id to price. */
  function pricesOf(v: unknown, field: string, lines: Array<{ id: string }>): Map<string, number> {
    if (!Array.isArray(v) || v.length > 500) throw bad(`${field} is a list of { line, unitPrice }.`);
    const out = new Map<string, number>();
    for (const [i, x] of v.entries()) {
      const b = body(x, ["line", "unitPrice"]);
      const line = text(b.line, `${field}[${i}].line`, 64);
      if (!lines.some((l) => l.id === line)) throw bad(`${field}[${i}].line: ${line} is not a line of this request.`);
      out.set(line, minor(b.unitPrice, `${field}[${i}].unitPrice`));
    }
    return out;
  }

  // ------------------------------------------------------------------ suppliers

  const supplierRow = (id: string) => one<SupplierRow>("SELECT * FROM suppliers WHERE id = ?", id);
  function mustSupplier(id: string): SupplierRow {
    const s = supplierRow(id);
    if (!s) throw notFound("The supplier");
    return s;
  }

  function supplierStats(id: string) {
    const year = today().slice(0, 4);
    const spend =
      one<{ n: number | null }>(
        `SELECT SUM(i.net * o.rate / 1000000) AS n FROM invoices i JOIN orders o ON o.id = i.order_id
         WHERE i.supplier_id = ? AND i.state != 'rejected' AND substr(i.date, 1, 4) = ?`,
        id,
        year,
      )!.n ?? 0;
    const orders = q<{ state: OrderState; expected: string | null; received_at: string | null }>(
      "SELECT state, expected, received_at FROM orders WHERE supplier_id = ? AND state NOT IN ('draft', 'cancelled')",
      id,
    );
    const now = today();
    let onTime = 0;
    let late = 0;
    let delay = 0;
    for (const o of orders) {
      if (!o.expected) continue;
      const done = o.received_at ? localDay(Date.parse(o.received_at), cfg().timeZone) : null;
      if (done) {
        if (done <= o.expected) onTime++;
        else ((late += 1), (delay += daysBetween(o.expected, done)));
      } else if ((o.state === "sent" || o.state === "partial") && o.expected < now) ((late += 1), (delay += daysBetween(o.expected, now)));
    }
    return {
      orders: orders.length,
      open: orders.filter((o) => o.state === "sent" || o.state === "partial").length,
      spend: Math.round(spend),
      onTime: onTime + late ? Math.round((onTime / (onTime + late)) * 1000) / 1000 : null,
      late,
      averageDelayDays: late ? Math.round((delay / late) * 10) / 10 : null,
    };
  }

  function supplierOut(s: SupplierRow, detail = false) {
    const expiring = q<{ n: number }>(
      "SELECT COUNT(*) AS n FROM documents WHERE supplier_id = ? AND expires IS NOT NULL AND expires <= ?",
      s.id,
      addDays(today(), 30),
    )[0]!.n;
    return {
      id: s.id,
      name: s.name,
      taxNumber: s.tax_number,
      taxOffice: s.tax_office,
      email: s.email,
      phone: s.phone,
      address: s.address,
      iban: s.iban,
      currency: s.currency,
      paymentDays: s.payment_days,
      categories: JSON.parse(s.categories) as string[],
      contacts: JSON.parse(s.contacts) as Array<{ name: string; role: string | null; email: string | null; phone: string | null }>,
      notes: s.notes,
      state: s.state,
      blockedReason: s.blocked_reason,
      documentsExpiring: expiring,
      stats: supplierStats(s.id),
      createdBy: s.created_by,
      createdAt: s.created_at,
      updatedAt: s.updated_at,
      ...(detail && {
        documents: q<{
          id: string;
          name: string;
          kind: string;
          expires: string | null;
          filename: string;
          content_type: string;
          size: number;
          uploaded_by: string;
          uploaded_at: string;
        }>(
          "SELECT id, name, kind, expires, filename, content_type, size, uploaded_by, uploaded_at FROM documents WHERE supplier_id = ? ORDER BY uploaded_at DESC",
          s.id,
        ).map((d) => ({
          id: d.id,
          name: d.name,
          kind: d.kind,
          expires: d.expires,
          filename: d.filename,
          contentType: d.content_type,
          size: d.size,
          uploadedBy: d.uploaded_by,
          uploadedAt: d.uploaded_at,
        })),
        prices: q<{ description: string; number: string; at: string; unit_price: number; currency: string; quantity: number; unit: string }>(
          `SELECT l.description, o.number, COALESCE(o.sent_at, o.created_at) AS at, l.unit_price, o.currency, l.quantity, l.unit
           FROM order_lines l JOIN orders o ON o.id = l.order_id
           WHERE o.supplier_id = ? AND o.state != 'cancelled' ORDER BY at DESC LIMIT 50`,
          s.id,
        ).map((p) => ({
          description: p.description,
          order: p.number,
          at: p.at,
          unitPrice: p.unit_price,
          currency: p.currency,
          quantity: p.quantity,
          unit: p.unit,
        })),
        history: history("supplier", s.id),
      }),
    };
  }

  function listSuppliers(params: URLSearchParams) {
    const state = params.get("state") ?? "all";
    if (!["active", "blocked", "all"].includes(state)) throw bad("state is active, blocked or all.");
    const search = (params.get("q") ?? "").trim().toLocaleLowerCase("tr");
    return q<SupplierRow>("SELECT * FROM suppliers ORDER BY name COLLATE NOCASE")
      .filter((s) => state === "all" || s.state === state)
      .filter((s) => !search || `${s.name} ${s.tax_number ?? ""} ${s.email ?? ""}`.toLocaleLowerCase("tr").includes(search))
      .map((s) => supplierOut(s));
  }

  const SUPPLIER_FIELDS = [
    "name",
    "taxNumber",
    "taxOffice",
    "email",
    "phone",
    "address",
    "iban",
    "currency",
    "paymentDays",
    "categories",
    "contacts",
    "notes",
    "state",
    "blockedReason",
  ];

  /** The columns a supplier's input sets, checked. */
  function supplierFields(b: Record<string, unknown>, creating: boolean): Record<string, string | number | null> {
    const c = cfg();
    const f: Record<string, string | number | null> = {};
    if (creating || b.name !== undefined) f.name = text(b.name, "name", 200);
    if (b.taxNumber !== undefined) {
      const t = optText(b.taxNumber, "taxNumber", 11);
      if (t && !taxNumber(t)) throw bad("taxNumber is a VKN (10 digits) or a T.C. kimlik number (11), with its check digits.");
      f.tax_number = t ?? null;
    }
    if (b.taxOffice !== undefined) f.tax_office = optText(b.taxOffice, "taxOffice", 80) ?? null;
    if (b.email !== undefined) f.email = b.email === null || b.email === "" ? null : emailOf(b.email, "email");
    if (b.phone !== undefined) f.phone = optText(b.phone, "phone", 40) ?? null;
    if (b.address !== undefined) f.address = optText(b.address, "address", 300) ?? null;
    if (b.iban !== undefined) {
      if (b.iban === null || b.iban === "") f.iban = null;
      else {
        const v = typeof b.iban === "string" ? checkIban(b.iban) : null;
        if (!v) throw bad("iban is an IBAN, such as TR33 0006 1005 1978 6457 8413 26; its check digits must add up.");
        f.iban = v;
      }
    }
    if (b.currency !== undefined) {
      const cur = text(b.currency, "currency", 3).toUpperCase();
      if (cur !== "TRY" && !c.currencies.includes(cur)) throw bad(`currency is TRY or one of currencies in the file: ${c.currencies.join(", ") || "none"}.`);
      f.currency = cur;
    }
    if (b.paymentDays !== undefined) {
      if (b.paymentDays !== null && (typeof b.paymentDays !== "number" || !Number.isInteger(b.paymentDays) || b.paymentDays < 0 || b.paymentDays > 365))
        throw bad("paymentDays is the supplier's payment terms in days, 0 to 365, or null for the file's.");
      f.payment_days = b.paymentDays as number | null;
    }
    if (b.categories !== undefined) {
      if (!Array.isArray(b.categories) || b.categories.some((x) => typeof x !== "string" || !c.categories.some((k) => k.id === x)))
        throw bad(`categories is a list of category ids: ${c.categories.map((k) => k.id).join(", ")}.`);
      f.categories = JSON.stringify([...new Set(b.categories as string[])]);
    }
    if (b.contacts !== undefined) {
      if (!Array.isArray(b.contacts) || b.contacts.length > 20) throw bad("contacts is a list of up to 20 { name, role, email, phone }.");
      f.contacts = JSON.stringify(
        b.contacts.map((x, i) => {
          const k = body(x, ["name", "role", "email", "phone"]);
          return {
            name: text(k.name, `contacts[${i}].name`, 120),
            role: optText(k.role, `contacts[${i}].role`, 80) ?? null,
            email: k.email === undefined || k.email === null || k.email === "" ? null : emailOf(k.email, `contacts[${i}].email`),
            phone: optText(k.phone, `contacts[${i}].phone`, 40) ?? null,
          };
        }),
      );
    }
    if (b.notes !== undefined) f.notes = optText(b.notes, "notes", 2000) ?? null;
    if (b.state !== undefined) {
      if (b.state !== "active" && b.state !== "blocked") throw bad("state is active or blocked: a blocked supplier gets no new orders.");
      f.state = b.state;
    }
    if (b.blockedReason !== undefined) f.blocked_reason = optText(b.blockedReason, "blockedReason", 500) ?? null;
    return f;
  }

  function createSupplier(who: Actor, raw: unknown) {
    mustBuyer(who);
    const f = supplierFields(body(raw, SUPPLIER_FIELDS), true);
    return tx(() => {
      if (f.tax_number && one("SELECT 1 FROM suppliers WHERE tax_number = ?", f.tax_number))
        throw conflict(`A supplier with the tax number ${f.tax_number} is here already.`);
      const id = randomUUID();
      const cols = Object.keys(f);
      run(
        `INSERT INTO suppliers (id, ${cols.join(", ")}, created_by, created_at, updated_at) VALUES (?, ${cols.map(() => "?").join(", ")}, ?, ?, ?)`,
        id,
        ...Object.values(f),
        who.name,
        iso(),
        iso(),
      );
      event("supplier", id, who, "created", f.name as string);
      return supplierOut(supplierRow(id)!, true);
    });
  }

  function updateSupplier(who: Actor, id: string, raw: unknown) {
    mustBuyer(who);
    const s = mustSupplier(id);
    const f = supplierFields(body(raw, SUPPLIER_FIELDS), false);
    return tx(() => {
      if (f.tax_number && one("SELECT 1 FROM suppliers WHERE tax_number = ? AND id != ?", f.tax_number, s.id))
        throw conflict(`Another supplier has the tax number ${f.tax_number}.`);
      if (f.state === "active") f.blocked_reason = null;
      const cols = Object.keys(f);
      if (cols.length) run(`UPDATE suppliers SET ${cols.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`, ...Object.values(f), iso(), s.id);
      if (f.state && f.state !== s.state)
        event("supplier", s.id, who, f.state === "blocked" ? "blocked" : "unblocked", (f.blocked_reason as string | null) ?? null);
      else if (cols.length) event("supplier", s.id, who, "changed", cols.join(", "));
      return supplierOut(supplierRow(s.id)!, true);
    });
  }

  const getSupplier = (id: string) => supplierOut(mustSupplier(id), true);

  // The columns a supplier CSV may have, in English and as Turkish spreadsheets name them.
  const CSV_COLUMNS: Record<string, string[]> = {
    name: ["name", "unvan", "ad", "firma", "tedarikçi", "supplier"],
    tax_number: ["tax_number", "vkn", "vergi no", "vergi numarası", "tckn", "tax number"],
    tax_office: ["tax_office", "vergi dairesi", "tax office"],
    email: ["email", "e-posta", "eposta", "e-mail"],
    phone: ["phone", "telefon", "tel"],
    iban: ["iban"],
    payment_terms: ["payment_terms", "vade", "payment terms", "ödeme vadesi"],
    currency: ["currency", "para birimi", "döviz"],
    address: ["address", "adres"],
  };

  function importSuppliers(who: Actor, raw: unknown) {
    mustBuyer(who);
    const b = body(raw, ["csv"]);
    if (typeof b.csv !== "string" || !b.csv.trim() || b.csv.length > 4_000_000) throw bad("csv is the file's text, up to 4 MB.");
    const rows = parseCsv(b.csv);
    const head = (rows.shift() ?? []).map((h) => h.trim().toLocaleLowerCase("tr"));
    const col = Object.fromEntries(Object.entries(CSV_COLUMNS).map(([k, names]) => [k, head.findIndex((h) => names.includes(h))])) as Record<string, number>;
    if (col.name! < 0) throw bad(`The first row names the columns; name is required. It takes ${Object.keys(CSV_COLUMNS).join(", ")}.`);
    let added = 0;
    let updated = 0;
    const skipped: Array<{ row: number; reason: string }> = [];
    tx(() => {
      for (const [i, r] of rows.entries()) {
        const cell = (k: string) => (col[k]! >= 0 ? (r[col[k]!] ?? "").trim() : "");
        const input: Record<string, unknown> = { name: cell("name") };
        for (const [k, field] of [
          ["tax_number", "taxNumber"],
          ["tax_office", "taxOffice"],
          ["email", "email"],
          ["phone", "phone"],
          ["iban", "iban"],
          ["address", "address"],
        ] as const)
          if (cell(k)) input[field] = cell(k);
        if (cell("currency")) input.currency = cell("currency");
        if (cell("payment_terms")) input.paymentDays = Number(cell("payment_terms").replace(/d$/i, ""));
        try {
          const f = supplierFields(input, true);
          const existing = f.tax_number
            ? one<SupplierRow>("SELECT * FROM suppliers WHERE tax_number = ?", f.tax_number)
            : one<SupplierRow>("SELECT * FROM suppliers WHERE name = ? COLLATE NOCASE", f.name as string);
          if (existing) {
            const cols = Object.keys(f);
            run(`UPDATE suppliers SET ${cols.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`, ...Object.values(f), iso(), existing.id);
            event("supplier", existing.id, who, "imported", "updated from CSV");
            updated++;
          } else {
            const id = randomUUID();
            const cols = Object.keys(f);
            run(
              `INSERT INTO suppliers (id, ${cols.join(", ")}, created_by, created_at, updated_at) VALUES (?, ${cols.map(() => "?").join(", ")}, ?, ?, ?)`,
              id,
              ...Object.values(f),
              who.name,
              iso(),
              iso(),
            );
            event("supplier", id, who, "imported", "added from CSV");
            added++;
          }
        } catch (err) {
          if (!(err instanceof PurchasingError)) throw err;
          skipped.push({ row: i + 2, reason: err.message });
        }
      }
    });
    return { added, updated, skipped };
  }

  const DOC_KINDS = ["contract", "certificate", "tax", "insurance", "other"];
  function addDocument(who: Actor, supplierId: string, params: URLSearchParams, data: Buffer) {
    mustBuyer(who);
    const s = mustSupplier(supplierId);
    const name = text(params.get("name") ?? "", "name", 120);
    const kind = params.get("kind") ?? "other";
    if (!DOC_KINDS.includes(kind)) throw bad(`kind is ${DOC_KINDS.join(", ")}.`);
    const expires = params.get("expires");
    if (expires && !isDay(expires)) throw bad("expires is a day, YYYY-MM-DD.");
    const filename = (params.get("filename") ?? name).replace(/[^\p{L}\p{N} ._-]/gu, "_").slice(0, 120) || "document";
    if (!data.length) throw bad("The body is the file: a PDF, JPEG or PNG.");
    const type = sniff(data);
    if (!type) throw new PurchasingError(415, "unsupported-media-type", "The file is not a PDF, JPEG or PNG.");
    if (type === "application/pdf") {
      const why = unsafePdf(data);
      if (why) throw new PurchasingError(415, "unsupported-media-type", why);
    }
    const id = randomUUID();
    tx(() => {
      run(
        "INSERT INTO documents (id, supplier_id, name, kind, expires, filename, content_type, size, data, uploaded_by, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id,
        s.id,
        name,
        kind,
        expires || null,
        filename,
        type,
        data.length,
        data,
        who.name,
        iso(),
      );
      event("supplier", s.id, who, "document-added", name);
    });
    return getSupplier(s.id);
  }

  function documentFile(supplierId: string, docId: string) {
    const d = one<{ filename: string; content_type: string; data: Uint8Array }>(
      "SELECT filename, content_type, data FROM documents WHERE id = ? AND supplier_id = ?",
      docId,
      supplierId,
    );
    if (!d) throw notFound("The document");
    return { filename: d.filename, contentType: d.content_type, data: Buffer.from(d.data) };
  }

  function removeDocument(who: Actor, supplierId: string, docId: string) {
    mustBuyer(who);
    const d = one<{ name: string }>("SELECT name FROM documents WHERE id = ? AND supplier_id = ?", docId, supplierId);
    if (!d) throw notFound("The document");
    tx(() => {
      run("DELETE FROM documents WHERE id = ?", docId);
      event("supplier", supplierId, who, "document-removed", d.name);
    });
  }

  // ------------------------------------------------------------------ budgets

  /** What a budget holds: pending (waiting for approval), committed (approved, or ordered and not invoiced), spent (invoiced). */
  function budgetUse(b: Budget) {
    const pending = one<{ n: number | null }>("SELECT SUM(net_try) AS n FROM requests WHERE budget_id = ? AND state = 'pending'", b.id)!.n ?? 0;
    const approved = one<{ n: number | null }>("SELECT SUM(net_try) AS n FROM requests WHERE budget_id = ? AND state = 'approved'", b.id)!.n ?? 0;
    let committed = approved;
    let spent = 0;
    for (const o of q<{ id: string; state: OrderState; rate: number; net_try: number }>(
      "SELECT o.id, o.state, o.rate, o.net_try FROM orders o JOIN requests r ON r.id = o.request_id WHERE r.budget_id = ? AND o.state != 'cancelled'",
      b.id,
    )) {
      const invoiced = toTry(one<{ n: number | null }>("SELECT SUM(net) AS n FROM invoices WHERE order_id = ? AND state != 'rejected'", o.id)!.n ?? 0, o.rate);
      spent += invoiced;
      if (o.state !== "closed") committed += Math.max(0, o.net_try - invoiced);
    }
    return { pending, committed, spent, remaining: b.amount - committed - spent };
  }

  function budgetOut(b: Budget) {
    return { id: b.id, name: b.name, department: departmentOut(b.department)!, categories: b.categories, year: b.year, amount: b.amount, ...budgetUse(b) };
  }

  function budgetsReport(params: URLSearchParams) {
    const raw = params.get("year");
    const year = raw ? Number(raw) : Number(today().slice(0, 4));
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw bad("year is a year, such as 2026.");
    return {
      year,
      budgets: cfg()
        .budgets.filter((b) => b.year === year)
        .map(budgetOut),
    };
  }

  /** The budget a request falls in: the one named, or the department's for its category and year. */
  function budgetFor(department: string | null, category: string, neededBy: string | null): Budget | null {
    const year = Number((neededBy ?? today()).slice(0, 4));
    const fits = cfg().budgets.filter((b) => b.department === department && b.year === year);
    return fits.find((b) => b.categories.includes(category)) ?? fits.find((b) => !b.categories.length) ?? null;
  }

  // ------------------------------------------------------------------ requests

  const requestRow = (id: string) => one<RequestRow>("SELECT * FROM requests WHERE id = ? OR number = ?", id, id);
  const requestLines = (id: string) => q<LineRow>("SELECT * FROM request_lines WHERE request_id = ? ORDER BY position", id);
  const steps = (r: RequestRow) => q<StepRow>("SELECT * FROM steps WHERE request_id = ? AND round = ? ORDER BY position", r.id, r.round);
  const pendingStep = (r: RequestRow) => one<StepRow>("SELECT * FROM steps WHERE request_id = ? AND round = ? AND state = 'pending'", r.id, r.round);

  function mayDecide(who: Actor, r: RequestRow, s: StepRow): boolean {
    if (r.requester_id === who.id || (who.email && who.email === r.requester_email)) return false;
    if (s.kind === "finance") {
      if (!isBuyer(who)) return false;
      // Not someone who approved an earlier step, or whom a later step names: one person approves once.
      if (who.email && one("SELECT 1 FROM steps WHERE request_id = ? AND round = ? AND approver_email = ? AND id != ?", r.id, r.round, who.email, s.id))
        return false;
      return !one("SELECT 1 FROM steps WHERE request_id = ? AND round = ? AND state = 'approved' AND by_id = ?", r.id, r.round, who.id);
    }
    return !!who.email && who.email === s.approver_email;
  }
  const approverOf = (r: RequestRow, e: string | null) =>
    !!e && !!one("SELECT 1 FROM steps WHERE request_id = ? AND approver_email = ? AND state != 'waiting' LIMIT 1", r.id, e.toLowerCase());
  const decidedBy = (r: RequestRow, who: Actor) => !!one("SELECT 1 FROM steps WHERE request_id = ? AND by_id = ? LIMIT 1", r.id, who.id);
  const canSee = (who: Actor, r: RequestRow) => {
    if (canRead(who) || r.requester_id === who.id || approverOf(r, who.email) || decidedBy(r, who)) return true;
    const s = r.state === "pending" ? pendingStep(r) : undefined;
    return !!s && mayDecide(who, r, s);
  };
  function seeRequest(who: Actor, id: string): RequestRow {
    const r = requestRow(id);
    if (!r || !canSee(who, r)) throw notFound("The request");
    return r;
  }

  function overBudgetOf(r: RequestRow): { budget: string; remaining: number } | null {
    if (!r.budget_id || !["draft", "pending"].includes(r.state)) return null;
    const b = cfg().budgets.find((x) => x.id === r.budget_id);
    if (!b) return null;
    const use = budgetUse(b);
    // A pending request is in the budget's pending sum, not its committed one, so the remaining amount is the same.
    return r.net_try > use.remaining ? { budget: b.name, remaining: use.remaining } : null;
  }

  function stepOut(s: StepRow) {
    const m = s.approver_email ? memberByEmail(s.approver_email) : undefined;
    const p = s.approver_email ? person(s.approver_email) : undefined;
    return {
      position: s.position,
      kind: s.kind,
      approver: s.approver_email,
      approverName: s.kind === "finance" ? null : (m?.name ?? p?.name ?? s.approver_email),
      why: s.why,
      state: s.state,
      by: s.by_name,
      at: s.at,
      comment: s.comment,
    };
  }

  function requestOut(r: RequestRow, who: Actor, detail = false) {
    const pending = r.state === "pending" ? pendingStep(r) : undefined;
    const order = one<{ id: string; number: string; state: string }>(
      "SELECT id, number, state FROM orders WHERE request_id = ? AND state != 'cancelled'",
      r.id,
    );
    const rfq = one<{ id: string; number: string; state: string }>(
      "SELECT id, number, state FROM rfqs WHERE request_id = ? AND state != 'cancelled' ORDER BY created_at DESC",
      r.id,
    );
    const b = r.budget_id ? cfg().budgets.find((x) => x.id === r.budget_id) : undefined;
    const s = r.supplier_id ? supplierRow(r.supplier_id) : undefined;
    return {
      id: r.id,
      number: r.number,
      title: r.title,
      reason: r.reason,
      requester: { id: r.requester_id, name: r.requester_name, email: r.requester_email },
      department: departmentOut(r.department),
      category: categoryOut(r.category),
      budget: b ? { id: b.id, name: b.name, year: b.year, amount: b.amount, remaining: budgetUse(b).remaining } : null,
      supplier: s ? { id: s.id, name: s.name } : null,
      currency: r.currency,
      rate: r.currency === "TRY" ? null : rateText(r.rate),
      neededBy: r.needed_by,
      state: r.state,
      round: r.round,
      net: r.net,
      kdv: r.kdv,
      total: r.net + r.kdv,
      netTry: r.net_try,
      overBudget: overBudgetOf(r),
      lines: requestLines(r.id).map((l) => ({
        id: l.id,
        description: l.description,
        sku: l.sku,
        quantity: l.quantity,
        unit: l.unit,
        unitPrice: l.unit_price,
        kdvRate: l.kdv_rate,
        net: l.net,
      })),
      steps: steps(r).map(stepOut),
      waitingFor: pending ? (pending.kind === "finance" ? "finance" : pending.approver_email) : null,
      order: order ?? null,
      rfq: rfq ?? null,
      source: r.source,
      externalId: r.external_id,
      canEdit: r.state === "draft" && r.requester_id === who.id,
      canDecide: !!pending && mayDecide(who, r, pending),
      canCancel: ["draft", "pending", "approved"].includes(r.state) && (r.requester_id === who.id || isBuyer(who)),
      createdAt: r.created_at,
      submittedAt: r.submitted_at,
      decidedAt: r.decided_at,
      ...(detail && { history: history("request", r.id) }),
    };
  }

  function listRequests(who: Actor, params: URLSearchParams) {
    const scope = params.get("scope") ?? "mine";
    if (!["mine", "approve", "decided", "all"].includes(scope)) throw bad("scope is mine, approve, decided or all.");
    if (scope === "all" && !canRead(who)) throw forbidden("Every request is for the viewer role and above.");
    const states = (params.get("state") ?? "").split(",").filter(Boolean);
    if (states.some((s) => !(REQUEST_STATES as string[]).includes(s))) throw bad(`state is one or more of ${REQUEST_STATES.join(", ")}.`);
    const search = (params.get("q") ?? "").trim().toLocaleLowerCase("tr");
    let rows: RequestRow[];
    if (scope === "mine") rows = q<RequestRow>("SELECT * FROM requests WHERE requester_id = ? ORDER BY created_at DESC", who.id);
    else if (scope === "approve")
      rows = q<RequestRow>("SELECT * FROM requests WHERE state = 'pending' ORDER BY submitted_at").filter((r) => {
        const s = pendingStep(r);
        return !!s && mayDecide(who, r, s);
      });
    else if (scope === "decided")
      rows = q<RequestRow>(
        "SELECT * FROM requests WHERE id IN (SELECT request_id FROM steps WHERE by_id = ? AND state IN ('approved', 'rejected', 'returned')) ORDER BY updated_at DESC LIMIT 200",
        who.id,
      );
    else rows = q<RequestRow>("SELECT * FROM requests WHERE state != 'draft' OR requester_id = ? ORDER BY created_at DESC LIMIT 1000", who.id);
    return rows
      .filter((r) => !states.length || states.includes(r.state))
      .filter((r) => !search || `${r.number} ${r.title} ${r.requester_name}`.toLocaleLowerCase("tr").includes(search))
      .map((r) => requestOut(r, who));
  }

  const REQUEST_FIELDS = ["title", "reason", "department", "category", "budget", "supplier", "currency", "rate", "neededBy", "lines"];

  /** The lines of a request's input, checked. */
  function linesOf(v: unknown): Array<Omit<LineRow, "id" | "request_id" | "position">> {
    if (!Array.isArray(v) || !v.length || v.length > 200) throw bad("lines is a list of 1 to 200 { description, sku, quantity, unit, unitPrice, kdvRate }.");
    const c = cfg();
    return v.map((x, i) => {
      const b = body(x, ["description", "sku", "quantity", "unit", "unitPrice", "kdvRate"]);
      const at = `lines[${i}]`;
      const kdvRate = b.kdvRate === undefined ? (c.kdvRates.includes(20) ? 20 : c.kdvRates[0]!) : b.kdvRate;
      if (typeof kdvRate !== "number" || !c.kdvRates.includes(kdvRate)) throw bad(`${at}.kdvRate is one of ${c.kdvRates.join(", ")}.`);
      const quantity = quantityOf(b.quantity, `${at}.quantity`);
      const unitPrice = minor(b.unitPrice, `${at}.unitPrice`);
      return {
        description: text(b.description, `${at}.description`, 300),
        sku: optText(b.sku, `${at}.sku`, 64) ?? null,
        quantity,
        unit: b.unit === undefined ? "pcs" : text(b.unit, `${at}.unit`, 16),
        unit_price: unitPrice,
        kdv_rate: kdvRate,
        net: lineAmount(quantity, unitPrice),
      };
    });
  }

  function writeLines(requestId: string, lines: Array<Omit<LineRow, "id" | "request_id" | "position">>) {
    run("DELETE FROM request_lines WHERE request_id = ?", requestId);
    lines.forEach((l, i) =>
      run(
        "INSERT INTO request_lines (id, request_id, position, description, sku, quantity, unit, unit_price, kdv_rate, net) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        randomUUID(),
        requestId,
        i + 1,
        l.description,
        l.sku,
        l.quantity,
        l.unit,
        l.unit_price,
        l.kdv_rate,
        l.net,
      ),
    );
  }

  /** Sums the request's lines into its totals, at its rate. */
  function refreshTotals(id: string) {
    const r = requestRow(id)!;
    const lines = requestLines(id);
    const net = lines.reduce((n, l) => n + l.net, 0);
    const kdv = lines.reduce((n, l) => n + kdvOn(l.net, l.kdv_rate), 0);
    run("UPDATE requests SET net = ?, kdv = ?, net_try = ?, updated_at = ? WHERE id = ?", net, kdv, toTry(net, r.rate), iso(), id);
  }

  /** The department, category, budget, supplier, currency and rate of a request's input, checked. */
  function requestFields(b: Record<string, unknown>, current: RequestRow | null, who: Actor) {
    const c = cfg();
    const f: Record<string, string | number | null> = {};
    if (!current || b.title !== undefined) f.title = text(b.title, "title", 200);
    if (b.reason !== undefined) f.reason = optText(b.reason, "reason", 2000) ?? null;
    if (b.department !== undefined || !current) {
      const raw = b.department === undefined ? (person(who.email)?.department ?? null) : (optText(b.department, "department", 64) ?? null);
      if (raw && !departments().some((d) => d.id === raw)) throw bad(`department: ${raw} is not a department; they come from HR or the file.`);
      f.department = raw;
    }
    if (b.category !== undefined || !current) {
      const cat = text(b.category, "category", 32);
      if (!c.categories.some((x) => x.id === cat)) throw bad(`category is one of ${c.categories.map((x) => x.id).join(", ")}.`);
      f.category = cat;
    }
    if (b.neededBy !== undefined) f.needed_by = b.neededBy === null ? null : day(b.neededBy, "neededBy");
    if (b.supplier !== undefined) {
      if (b.supplier === null) f.supplier_id = null;
      else {
        const s = mustSupplier(text(b.supplier, "supplier", 64));
        if (s.state !== "active") throw bad(`supplier: ${s.name} is blocked.`);
        f.supplier_id = s.id;
      }
    }
    if (b.currency !== undefined || b.rate !== undefined) {
      const cur = b.currency === undefined ? (current?.currency ?? "TRY") : text(b.currency, "currency", 3).toUpperCase();
      if (cur !== "TRY" && !c.currencies.includes(cur)) throw bad(`currency is TRY${c.currencies.length ? ` or ${c.currencies.join(", ")}` : ""}.`);
      f.currency = cur;
      if (cur === "TRY") f.rate = 1_000_000;
      else {
        const rate = parseRate(b.rate);
        if (rate === null) throw bad(`rate is what one ${cur} is in TRY, such as "35.3961"; the request is approved at it.`);
        f.rate = rate;
      }
    }
    const dept = (f.department ?? current?.department ?? null) as string | null;
    const cat = (f.category ?? current?.category) as string;
    const needed = (f.needed_by !== undefined ? f.needed_by : (current?.needed_by ?? null)) as string | null;
    if (b.budget !== undefined) {
      if (b.budget === null) f.budget_id = null;
      else {
        const id = text(b.budget, "budget", 32);
        const bud = c.budgets.find((x) => x.id === id);
        if (!bud) throw bad(`budget: ${id} is not under budgets in the file.`);
        f.budget_id = id;
      }
    } else if (!current || f.department !== undefined || f.category !== undefined || f.needed_by !== undefined)
      f.budget_id = budgetFor(dept, cat, needed)?.id ?? null;
    return f;
  }

  function createRequest(who: Actor, raw: unknown) {
    const b = body(raw, [...REQUEST_FIELDS, "source", "externalId", "submit"]);
    if (!who.email && !canRead(who)) throw forbidden("A request is a person's: sign in, or use a token with the viewer role or above.");
    const lines = linesOf(b.lines);
    const source = optText(b.source, "source", 32) ?? null;
    const externalId = optText(b.externalId, "externalId", 128) ?? null;
    return tx(() => {
      if (externalId) {
        const existing = one<RequestRow>("SELECT * FROM requests WHERE external_id = ?", externalId);
        if (existing) return { created: false, request: requestOut(existing, who, true) };
      }
      const f = requestFields(b, null, who);
      if (f.currency === undefined) Object.assign(f, { currency: "TRY", rate: 1_000_000 });
      const id = randomUUID();
      const number = nextNumber(cfg().numbers.request);
      const cols = Object.keys(f);
      run(
        `INSERT INTO requests (id, number, ${cols.join(", ")}, requester_id, requester_email, requester_name, state, source, external_id, created_at, updated_at)
         VALUES (?, ?, ${cols.map(() => "?").join(", ")}, ?, ?, ?, 'draft', ?, ?, ?, ?)`,
        id,
        number,
        ...Object.values(f),
        who.id,
        who.email,
        who.name,
        source,
        externalId,
        iso(),
        iso(),
      );
      writeLines(id, lines);
      refreshTotals(id);
      event("request", id, who, "created", source ? `from ${source}` : null);
      if (b.submit === true) submit(who, id);
      return { created: true, request: requestOut(requestRow(id)!, who, true) };
    });
  }

  function ownDraft(who: Actor, r: RequestRow) {
    if (r.requester_id !== who.id) throw forbidden(`This request is ${r.requester_name}'s; only they change it.`);
    if (r.state !== "draft") throw conflict(`The request is ${r.state}; only a draft is changed. It goes back to draft when an approver sends it back.`);
  }

  function updateRequest(who: Actor, id: string, raw: unknown) {
    const r = seeRequest(who, id);
    const b = body(raw, REQUEST_FIELDS);
    return tx(() => {
      const now = requestRow(r.id)!;
      ownDraft(who, now);
      const f = requestFields(b, now, who);
      const cols = Object.keys(f);
      if (cols.length) run(`UPDATE requests SET ${cols.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`, ...Object.values(f), iso(), now.id);
      if (b.lines !== undefined) writeLines(now.id, linesOf(b.lines));
      refreshTotals(now.id);
      return requestOut(requestRow(now.id)!, who, true);
    });
  }

  function removeRequest(who: Actor, id: string) {
    const r = seeRequest(who, id);
    tx(() => {
      const now = requestRow(r.id)!;
      ownDraft(who, now);
      if (now.round > 0) throw conflict("A request that was sent keeps its history; cancel it instead.");
      run("DELETE FROM events WHERE kind = 'request' AND ref = ?", now.id);
      run("DELETE FROM requests WHERE id = ?", now.id);
    });
  }

  function submit(who: Actor, id: string) {
    const r = seeRequest(who, id);
    return tx(() => {
      const now = requestRow(r.id)!;
      ownDraft(who, now);
      const c = cfg();
      if (!c.categories.some((x) => x.id === now.category)) throw conflict(`The category ${now.category} is no longer in the file; pick another.`);
      if (!requestLines(now.id).length) throw conflict("A request has at least one line.");
      const manager = person(now.requester_email)?.manager_email ?? null;
      const plan = planSteps(
        c,
        { requester: now.requester_email, department: now.department, category: now.category, netTry: now.net_try },
        manager,
        overBudgetOf(now),
      );
      const round = now.round + 1;
      plan.forEach((p, i) =>
        run(
          "INSERT INTO steps (id, request_id, round, position, kind, approver_email, why, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          randomUUID(),
          now.id,
          round,
          i + 1,
          p.kind,
          p.approver,
          p.why,
          i === 0 ? "pending" : "waiting",
        ),
      );
      run("UPDATE requests SET state = 'pending', round = ?, submitted_at = ?, decided_at = NULL, updated_at = ? WHERE id = ?", round, iso(), iso(), now.id);
      event("request", now.id, who, "submitted", plan.map((p) => p.approver ?? "finance").join(" > "));
      return requestOut(requestRow(now.id)!, who, true);
    });
  }

  function decide(who: Actor, id: string, raw: unknown, decision: "approve" | "reject" | "return") {
    const r = seeRequest(who, id);
    const b = body(raw, ["comment"]);
    const comment = optText(b.comment, "comment", 1000) ?? null;
    if (decision !== "approve" && !comment) throw bad(`comment says why the request is ${decision === "reject" ? "rejected" : "sent back"}.`);
    return tx(() => {
      const now = requestRow(r.id)!;
      if (now.state !== "pending") throw conflict(`The request is ${now.state}; there is nothing to decide.`);
      const s = pendingStep(now)!;
      if (!mayDecide(who, now, s))
        throw forbidden(
          now.requester_id === who.id
            ? "Nobody approves their own request."
            : s.kind === "finance"
              ? "This step is finance's: a member with the editor role who has not approved this request already."
              : `This step is ${s.approver_email}'s.`,
        );
      const state = decision === "approve" ? "approved" : decision === "reject" ? "rejected" : "returned";
      run("UPDATE steps SET state = ?, by_id = ?, by_name = ?, at = ?, comment = ? WHERE id = ?", state, who.id, who.name, iso(), comment, s.id);
      count(counters.decisions, state);
      if (decision === "approve") {
        const next = one<StepRow>("SELECT * FROM steps WHERE request_id = ? AND round = ? AND state = 'waiting' ORDER BY position LIMIT 1", now.id, now.round);
        if (next) run("UPDATE steps SET state = 'pending' WHERE id = ?", next.id);
        else run("UPDATE requests SET state = 'approved', decided_at = ?, updated_at = ? WHERE id = ?", iso(), iso(), now.id);
        event("request", now.id, who, "approved", comment);
      } else {
        run("UPDATE steps SET state = 'cancelled' WHERE request_id = ? AND round = ? AND state = 'waiting'", now.id, now.round);
        run("UPDATE requests SET state = ?, decided_at = ?, updated_at = ? WHERE id = ?", decision === "reject" ? "rejected" : "draft", iso(), iso(), now.id);
        event("request", now.id, who, decision === "reject" ? "rejected" : "returned", comment);
      }
      return requestOut(requestRow(now.id)!, who, true);
    });
  }

  /** Finance passes the waiting step to another member: a manager away, or one who is not a member here. */
  function reassign(who: Actor, id: string, raw: unknown) {
    mustBuyer(who);
    const r = seeRequest(who, id);
    const b = body(raw, ["to", "comment"]);
    const to = emailOf(b.to, "to");
    const comment = optText(b.comment, "comment", 1000) ?? null;
    return tx(() => {
      const now = requestRow(r.id)!;
      const s = pendingStep(now);
      if (!s) throw conflict(`The request is ${now.state}; no step is waiting.`);
      if (to === now.requester_email) throw bad("to: nobody approves their own request.");
      if (!memberByEmail(to)) throw bad(`to: ${to} is not a member of Purchasing.`);
      if (one("SELECT 1 FROM steps WHERE request_id = ? AND round = ? AND state = 'approved' AND approver_email = ?", now.id, now.round, to))
        throw bad(`to: ${to} approved this request already.`);
      run("UPDATE steps SET kind = 'member', approver_email = ?, why = ? WHERE id = ?", to, `${s.why} Passed to ${to} by ${who.name}.`, s.id);
      event("request", now.id, who, "reassigned", `${s.approver_email ?? "finance"} > ${to}${comment ? `: ${comment}` : ""}`);
      return requestOut(requestRow(now.id)!, who, true);
    });
  }

  function cancelRequest(who: Actor, id: string, raw: unknown) {
    const r = seeRequest(who, id);
    const b = body(raw, ["comment"]);
    const comment = optText(b.comment, "comment", 1000) ?? null;
    return tx(() => {
      const now = requestRow(r.id)!;
      if (now.requester_id !== who.id && !isBuyer(who)) throw forbidden("Only the requester or a buyer cancels a request.");
      if (!["draft", "pending", "approved"].includes(now.state)) throw conflict(`The request is ${now.state}; cancel its order instead.`);
      if (one("SELECT 1 FROM rfqs WHERE request_id = ? AND state = 'open'", now.id))
        run("UPDATE rfqs SET state = 'cancelled' WHERE request_id = ? AND state = 'open'", now.id);
      run("UPDATE steps SET state = 'cancelled' WHERE request_id = ? AND round = ? AND state IN ('waiting', 'pending')", now.id, now.round);
      run("UPDATE requests SET state = 'cancelled', updated_at = ? WHERE id = ?", iso(), now.id);
      event("request", now.id, who, "cancelled", comment);
      return requestOut(requestRow(now.id)!, who, true);
    });
  }

  const getRequest = (who: Actor, id: string) => requestOut(seeRequest(who, id), who, true);

  /** Who would approve a request like this, and its budget, before it is sent: for the form. */
  function plan(who: Actor, raw: unknown) {
    const b = body(raw, ["department", "category", "budget", "currency", "rate", "neededBy", "lines"]);
    const f = requestFields({ title: "plan", ...b }, null, who);
    const rate = (f.rate as number | undefined) ?? 1_000_000;
    const lines = linesOf(b.lines);
    const netTry = toTry(
      lines.reduce((n, l) => n + l.net, 0),
      rate,
    );
    const budget = f.budget_id ? cfg().budgets.find((x) => x.id === f.budget_id) : undefined;
    const remaining = budget ? budgetUse(budget).remaining : null;
    const over = budget && remaining !== null && netTry > remaining ? { budget: budget.name, remaining } : null;
    const requester = who.email;
    const steps = planSteps(
      cfg(),
      { requester, department: f.department as string | null, category: f.category as string, netTry },
      person(requester)?.manager_email ?? null,
      over,
    );
    return {
      netTry,
      department: departmentOut(f.department as string | null),
      budget: budget ? { id: budget.id, name: budget.name, year: budget.year, amount: budget.amount, remaining: remaining! } : null,
      overBudget: over,
      steps: steps.map((s) => {
        const m = s.approver ? memberByEmail(s.approver) : undefined;
        return { kind: s.kind, approver: s.approver, approverName: s.approver ? (m?.name ?? person(s.approver)?.name ?? s.approver) : null, why: s.why };
      }),
    };
  }

  // ------------------------------------------------------------------ quotes

  const rfqRow = (id: string) => one<RfqRow>("SELECT * FROM rfqs WHERE id = ? OR number = ?", id, id);
  function mustRfq(id: string) {
    const r = rfqRow(id);
    if (!r) throw notFound("The quote request");
    return r;
  }

  function rfqOut(f: RfqRow, detail = false) {
    const r = requestRow(f.request_id)!;
    const lines = requestLines(r.id);
    const quotes = q<QuoteRow>("SELECT * FROM quotes WHERE rfq_id = ?", f.id);
    const invited = q<{ supplier_id: string }>("SELECT supplier_id FROM rfq_suppliers WHERE rfq_id = ?", f.id).map((x) => x.supplier_id);
    const lowest = quotes.length ? quotes.reduce((a, b) => (b.net < a.net ? b : a)).supplier_id : null;
    const order = f.order_id ? one<{ id: string; number: string }>("SELECT id, number FROM orders WHERE id = ?", f.order_id) : undefined;
    return {
      id: f.id,
      number: f.number,
      request: { id: r.id, number: r.number, title: r.title, currency: r.currency, net: r.net },
      lines: lines.map((l) => ({ id: l.id, description: l.description, quantity: l.quantity, unit: l.unit, unitPrice: l.unit_price })),
      due: f.due,
      note: f.note,
      state: f.state,
      suppliers: invited.map((sid) => {
        const s = supplierRow(sid)!;
        const qt = quotes.find((x) => x.supplier_id === sid);
        return {
          id: s.id,
          name: s.name,
          state: s.state,
          email: s.email,
          quote: qt
            ? {
                net: qt.net,
                prices: Object.entries(JSON.parse(qt.prices) as Record<string, number>).map(([line, unitPrice]) => ({ line, unitPrice })),
                deliveryDays: qt.delivery_days,
                validUntil: qt.valid_until,
                note: qt.note,
                recordedBy: qt.recorded_by,
                recordedAt: qt.recorded_at,
              }
            : null,
        };
      }),
      lowest,
      quotes: quotes.length,
      order: order ?? null,
      createdBy: f.created_by,
      createdAt: f.created_at,
      ...(detail && { history: history("rfq", f.id) }),
    };
  }

  function listRfqs(params: URLSearchParams) {
    const state = params.get("state") ?? "all";
    if (!["open", "awarded", "cancelled", "all"].includes(state)) throw bad("state is open, awarded, cancelled or all.");
    return q<RfqRow>("SELECT * FROM rfqs ORDER BY created_at DESC LIMIT 500")
      .filter((f) => state === "all" || f.state === state)
      .map((f) => rfqOut(f));
  }

  function createRfq(who: Actor, raw: unknown) {
    mustBuyer(who);
    const b = body(raw, ["request", "suppliers", "due", "note"]);
    if (!Array.isArray(b.suppliers) || !b.suppliers.length || b.suppliers.length > 20) throw bad("suppliers is a list of 1 to 20 supplier ids to ask.");
    const ids = [...new Set(b.suppliers.map((s, i) => text(s, `suppliers[${i}]`, 64)))];
    const due = b.due === undefined || b.due === null ? null : day(b.due, "due");
    const note = optText(b.note, "note", 2000) ?? null;
    return tx(() => {
      const r = requestRow(text(b.request, "request", 64));
      if (!r) throw notFound("The request");
      if (r.state !== "approved") throw conflict(`The request is ${r.state}; quotes are asked for an approved request.`);
      if (one("SELECT 1 FROM rfqs WHERE request_id = ? AND state = 'open'", r.id)) throw conflict("This request has an open quote request already.");
      for (const id of ids) {
        const s = mustSupplier(id);
        if (s.state !== "active") throw bad(`suppliers: ${s.name} is blocked.`);
      }
      const id = randomUUID();
      const number = nextNumber(cfg().numbers.rfq);
      run(
        "INSERT INTO rfqs (id, number, request_id, due, note, state, created_by, created_at) VALUES (?, ?, ?, ?, ?, 'open', ?, ?)",
        id,
        number,
        r.id,
        due,
        note,
        who.name,
        iso(),
      );
      for (const s of ids) run("INSERT INTO rfq_suppliers (rfq_id, supplier_id) VALUES (?, ?)", id, s);
      event("rfq", id, who, "created", `${r.number}: ${ids.length} suppliers`);
      event("request", r.id, who, "quotes-asked", number);
      return rfqOut(rfqRow(id)!, true);
    });
  }

  function recordQuote(who: Actor, id: string, raw: unknown) {
    mustBuyer(who);
    const f = mustRfq(id);
    const b = body(raw, ["supplier", "prices", "deliveryDays", "validUntil", "note"]);
    return tx(() => {
      if (f.state !== "open") throw conflict(`The quote request is ${f.state}.`);
      const sid = text(b.supplier, "supplier", 64);
      if (!one("SELECT 1 FROM rfq_suppliers WHERE rfq_id = ? AND supplier_id = ?", f.id, sid))
        throw bad("supplier was not asked for this quote; add them first.");
      const lines = requestLines(f.request_id);
      const prices = pricesOf(b.prices, "prices", lines);
      for (const l of lines) if (!prices.has(l.id)) throw bad(`prices: the line ${l.description} has no price.`);
      const deliveryDays =
        b.deliveryDays === undefined || b.deliveryDays === null
          ? null
          : typeof b.deliveryDays === "number" && Number.isInteger(b.deliveryDays) && b.deliveryDays >= 0 && b.deliveryDays <= 365
            ? b.deliveryDays
            : (() => {
                throw bad("deliveryDays is the days the supplier needs to deliver, 0 to 365.");
              })();
      const validUntil = b.validUntil === undefined || b.validUntil === null ? null : day(b.validUntil, "validUntil");
      const net = lines.reduce((n, l) => n + lineAmount(l.quantity, prices.get(l.id)!), 0);
      run(
        `INSERT INTO quotes (rfq_id, supplier_id, prices, net, delivery_days, valid_until, note, recorded_by, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (rfq_id, supplier_id) DO UPDATE SET prices = excluded.prices, net = excluded.net, delivery_days = excluded.delivery_days,
           valid_until = excluded.valid_until, note = excluded.note, recorded_by = excluded.recorded_by, recorded_at = excluded.recorded_at`,
        f.id,
        sid,
        JSON.stringify(Object.fromEntries(prices)),
        net,
        deliveryDays,
        validUntil,
        optText(b.note, "note", 1000) ?? null,
        who.name,
        iso(),
      );
      event("rfq", f.id, who, "quote", supplierRow(sid)!.name);
      return rfqOut(rfqRow(f.id)!, true);
    });
  }

  function inviteSupplier(who: Actor, id: string, raw: unknown) {
    mustBuyer(who);
    const f = mustRfq(id);
    const b = body(raw, ["supplier"]);
    return tx(() => {
      if (f.state !== "open") throw conflict(`The quote request is ${f.state}.`);
      const s = mustSupplier(text(b.supplier, "supplier", 64));
      if (s.state !== "active") throw bad(`supplier: ${s.name} is blocked.`);
      run("INSERT OR IGNORE INTO rfq_suppliers (rfq_id, supplier_id) VALUES (?, ?)", f.id, s.id);
      event("rfq", f.id, who, "asked", s.name);
      return rfqOut(rfqRow(f.id)!, true);
    });
  }

  function award(who: Actor, id: string, raw: unknown) {
    mustBuyer(who);
    const f = mustRfq(id);
    const b = body(raw, ["supplier", "expected"]);
    return tx(() => {
      if (f.state !== "open") throw conflict(`The quote request is ${f.state}.`);
      const sid = text(b.supplier, "supplier", 64);
      const qt = one<QuoteRow>("SELECT * FROM quotes WHERE rfq_id = ? AND supplier_id = ?", f.id, sid);
      if (!qt) throw conflict("This supplier has no quote yet; record it first.");
      const prices = Object.entries(JSON.parse(qt.prices) as Record<string, number>).map(([line, unitPrice]) => ({ line, unitPrice }));
      const expected = b.expected ?? (qt.delivery_days !== null ? addDays(today(), qt.delivery_days) : undefined);
      const o = createOrder(who, { request: f.request_id, supplier: sid, prices, ...(expected !== undefined && { expected }) });
      run("UPDATE rfqs SET state = 'awarded', order_id = ? WHERE id = ?", o.id, f.id);
      event("rfq", f.id, who, "awarded", `${supplierRow(sid)!.name}: ${o.number}`);
      return o;
    });
  }

  function cancelRfq(who: Actor, id: string) {
    mustBuyer(who);
    const f = mustRfq(id);
    return tx(() => {
      if (f.state !== "open") throw conflict(`The quote request is ${f.state}.`);
      run("UPDATE rfqs SET state = 'cancelled' WHERE id = ?", f.id);
      event("rfq", f.id, who, "cancelled");
      return rfqOut(rfqRow(f.id)!, true);
    });
  }

  // ------------------------------------------------------------------ orders

  const orderRow = (id: string) => one<OrderRow>("SELECT * FROM orders WHERE id = ? OR number = ?", id, id);
  const orderLines = (id: string) => q<OrderLineRow>("SELECT * FROM order_lines WHERE order_id = ? ORDER BY position", id);
  const lateDays = (o: OrderRow) =>
    o.expected && (o.state === "sent" || o.state === "partial") && o.expected < today() ? daysBetween(o.expected, today()) : 0;
  const goesTo = (r: RequestRow) => cfg().categories.find((c) => c.id === r.category)?.to ?? null;

  /** Who may see an order: viewers and above, and whoever asked for it. */
  function seeOrder(who: Actor, id: string): OrderRow {
    const o = orderRow(id);
    if (!o) throw notFound("The order");
    if (!canRead(who) && requestRow(o.request_id)?.requester_id !== who.id) throw notFound("The order");
    return o;
  }

  function invoiceSummary(i: InvoiceRow) {
    return {
      id: i.id,
      number: i.number,
      date: i.date,
      due: i.due,
      total: i.total,
      state: i.state,
      issues: JSON.parse(i.issues) as Issue[],
    };
  }

  function orderOut(o: OrderRow, who: Actor, detail = false) {
    const r = requestRow(o.request_id)!;
    const s = supplierRow(o.supplier_id)!;
    const to = goesTo(r);
    return {
      id: o.id,
      number: o.number,
      title: o.title,
      request: { id: r.id, number: r.number, requester: r.requester_name, department: departmentOut(r.department), category: categoryOut(r.category) },
      supplier: { id: s.id, name: s.name, email: s.email },
      currency: o.currency,
      rate: o.currency === "TRY" ? null : rateText(o.rate),
      state: o.state,
      expected: o.expected,
      lateDays: lateDays(o),
      deliverTo: o.deliver_to,
      paymentDays: o.payment_days,
      notes: o.notes,
      net: o.net,
      kdv: o.kdv,
      total: o.net + o.kdv,
      netTry: o.net_try,
      lines: orderLines(o.id).map((l) => ({
        id: l.id,
        description: l.description,
        sku: l.sku,
        quantity: l.quantity,
        unit: l.unit,
        unitPrice: l.unit_price,
        kdvRate: l.kdv_rate,
        net: l.net,
        received: l.received,
        invoiced: l.invoiced,
      })),
      goesTo: to,
      sentAt: o.sent_at,
      sentBy: o.sent_by,
      sentTo: o.sent_to,
      linkExpires: o.link_expires,
      viewedAt: o.viewed_at,
      acknowledgedAt: o.acknowledged_at,
      acknowledgedExpected: o.acknowledged_expected,
      acknowledgedNote: o.acknowledged_note,
      receivedAt: o.received_at,
      closedReason: o.closed_reason,
      createdBy: o.created_by,
      createdAt: o.created_at,
      canEdit: o.state === "draft" && isBuyer(who),
      canReceive: (o.state === "sent" || o.state === "partial") && (isBuyer(who) || r.requester_id === who.id),
      ...(detail && {
        receipts: q<{ id: string; number: string; received_on: string; note: string | null; by_name: string; at: string }>(
          "SELECT id, number, received_on, note, by_name, at FROM receipts WHERE order_id = ? ORDER BY at",
          o.id,
        ).map((x) => ({
          id: x.id,
          number: x.number,
          receivedOn: x.received_on,
          note: x.note,
          by: x.by_name,
          at: x.at,
          lines: q<{ order_line_id: string; quantity: number; serials: string; goes_to: string | null }>(
            "SELECT order_line_id, quantity, serials, goes_to FROM receipt_lines WHERE receipt_id = ? ORDER BY seq",
            x.id,
          ).map((l) => ({ line: l.order_line_id, quantity: l.quantity, serials: JSON.parse(l.serials) as string[], goesTo: l.goes_to })),
        })),
        invoices: q<InvoiceRow>("SELECT * FROM invoices WHERE order_id = ? ORDER BY seq", o.id).map(invoiceSummary),
        history: history("order", o.id),
      }),
    };
  }

  function listOrders(who: Actor, params: URLSearchParams) {
    const states = (params.get("state") ?? "").split(",").filter(Boolean);
    if (states.some((s) => !(ORDER_STATES as string[]).includes(s) && s !== "open" && s !== "late"))
      throw bad(`state is one or more of ${ORDER_STATES.join(", ")}, open or late.`);
    const supplier = params.get("supplier");
    const search = (params.get("q") ?? "").trim().toLocaleLowerCase("tr");
    let rows = canRead(who)
      ? q<OrderRow>("SELECT * FROM orders ORDER BY created_at DESC LIMIT 1000")
      : q<OrderRow>("SELECT o.* FROM orders o JOIN requests r ON r.id = o.request_id WHERE r.requester_id = ? ORDER BY o.created_at DESC", who.id);
    rows = rows.filter(
      (o) =>
        !states.length ||
        states.includes(o.state) ||
        (states.includes("open") && (o.state === "sent" || o.state === "partial")) ||
        (states.includes("late") && lateDays(o) > 0),
    );
    if (supplier) rows = rows.filter((o) => o.supplier_id === supplier);
    if (search) rows = rows.filter((o) => `${o.number} ${o.title} ${supplierRow(o.supplier_id)!.name}`.toLocaleLowerCase("tr").includes(search));
    if (states.includes("open") || states.includes("late"))
      rows.sort((a, b) => lateDays(b) - lateDays(a) || (a.expected ?? "").localeCompare(b.expected ?? ""));
    return rows.map((o) => orderOut(o, who));
  }

  /** The order's amount in TRY may be over the approved request's only by the file's price tolerance. */
  function withinApproval(r: RequestRow, netTry: number) {
    const c = cfg();
    const allowed = r.net_try + Math.max(ofShare(r.net_try, c.matching.priceTolerance), c.matching.amountTolerance);
    if (netTry > allowed)
      throw conflict(
        `The order comes to ${moneyText(netTry, "en")} TRY without KDV, over the ${moneyText(r.net_try, "en")} TRY that was approved. Ask for a new request for the difference.`,
      );
  }

  function writeOrderTotals(id: string) {
    const o = orderRow(id)!;
    const lines = orderLines(id);
    const net = lines.reduce((n, l) => n + l.net, 0);
    const kdv = lines.reduce((n, l) => n + kdvOn(l.net, l.kdv_rate), 0);
    run("UPDATE orders SET net = ?, kdv = ?, net_try = ?, updated_at = ? WHERE id = ?", net, kdv, toTry(net, o.rate), iso(), id);
    return toTry(net, o.rate);
  }

  const ORDER_FIELDS = ["expected", "deliverTo", "notes", "paymentDays"];
  function orderFields(b: Record<string, unknown>) {
    const f: Record<string, string | number | null> = {};
    if (b.expected !== undefined) f.expected = b.expected === null ? null : day(b.expected, "expected");
    if (b.deliverTo !== undefined) f.deliver_to = optText(b.deliverTo, "deliverTo", 300) ?? null;
    if (b.notes !== undefined) f.notes = optText(b.notes, "notes", 2000) ?? null;
    if (b.paymentDays !== undefined) {
      if (typeof b.paymentDays !== "number" || !Number.isInteger(b.paymentDays) || b.paymentDays < 0 || b.paymentDays > 365)
        throw bad("paymentDays is the payment terms in days, 0 to 365.");
      f.payment_days = b.paymentDays;
    }
    return f;
  }

  function createOrder(who: Actor, raw: unknown) {
    mustBuyer(who);
    const b = body(raw, ["request", "supplier", "prices", ...ORDER_FIELDS]);
    return tx(() => {
      const r = requestRow(text(b.request, "request", 64));
      if (!r) throw notFound("The request");
      if (r.state !== "approved") throw conflict(`The request is ${r.state}; only an approved request becomes an order.`);
      const sid = b.supplier === undefined ? r.supplier_id : text(b.supplier, "supplier", 64);
      if (!sid) throw bad("supplier: the request suggests none; say who the order goes to.");
      const s = mustSupplier(sid);
      if (s.state !== "active") throw conflict(`${s.name} is blocked: ${s.blocked_reason ?? "no new orders go to them"}.`);
      const lines = requestLines(r.id);
      const prices = b.prices === undefined ? new Map<string, number>() : pricesOf(b.prices, "prices", lines);
      const c = cfg();
      const f = orderFields(b);
      const id = randomUUID();
      const number = nextNumber(c.numbers.order);
      run(
        `INSERT INTO orders (id, number, request_id, supplier_id, title, currency, rate, state, expected, deliver_to, payment_days, notes, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?)`,
        id,
        number,
        r.id,
        s.id,
        r.title,
        r.currency,
        r.rate,
        (f.expected as string | null | undefined) ?? r.needed_by,
        (f.deliver_to as string | null | undefined) ?? c.orders.deliverTo,
        (f.payment_days as number | undefined) ?? s.payment_days ?? c.orders.paymentDays,
        (f.notes as string | null | undefined) ?? c.orders.notes,
        who.name,
        iso(),
        iso(),
      );
      for (const l of lines) {
        const price = prices.get(l.id) ?? l.unit_price;
        run(
          "INSERT INTO order_lines (id, order_id, position, description, sku, quantity, unit, unit_price, kdv_rate, net) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          randomUUID(),
          id,
          l.position,
          l.description,
          l.sku,
          l.quantity,
          l.unit,
          price,
          l.kdv_rate,
          lineAmount(l.quantity, price),
        );
      }
      withinApproval(r, writeOrderTotals(id));
      run("UPDATE requests SET state = 'ordered', updated_at = ? WHERE id = ?", iso(), r.id);
      run("UPDATE rfqs SET state = 'cancelled' WHERE request_id = ? AND state = 'open' AND ? = 0", r.id, b.prices === undefined ? 0 : 1);
      event("order", id, who, "created", `${r.number} > ${s.name}`);
      event("request", r.id, who, "ordered", number);
      return orderOut(orderRow(id)!, who, true);
    });
  }

  function updateOrder(who: Actor, id: string, raw: unknown) {
    mustBuyer(who);
    const o = seeOrder(who, id);
    const b = body(raw, [...ORDER_FIELDS, "prices"]);
    return tx(() => {
      const now = orderRow(o.id)!;
      if (now.state !== "draft") throw conflict(`The order is ${now.state}; only a draft is changed. Cancel it and order again to change what was sent.`);
      const f = orderFields(b);
      const cols = Object.keys(f);
      if (cols.length) run(`UPDATE orders SET ${cols.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`, ...Object.values(f), iso(), now.id);
      if (b.prices !== undefined) {
        const lines = orderLines(now.id);
        for (const [line, price] of pricesOf(b.prices, "prices", lines)) {
          const l = lines.find((x) => x.id === line)!;
          run("UPDATE order_lines SET unit_price = ?, net = ? WHERE id = ?", price, lineAmount(l.quantity, price), line);
        }
        withinApproval(requestRow(now.request_id)!, writeOrderTotals(now.id));
      }
      event("order", now.id, who, "changed");
      return orderOut(orderRow(now.id)!, who, true);
    });
  }

  /** The words of an order's email and PDF, in the file's language. */
  const WORDS = {
    en: {
      title: "Purchase order",
      buyer: "Buyer",
      supplier: "Supplier",
      taxNumber: "Tax number",
      number: "Number",
      date: "Date",
      expected: "Delivery by",
      terms: "Payment terms",
      days: "days",
      currency: "Currency",
      deliverTo: "Deliver to",
      lines: "Lines",
      quantity: "Quantity",
      unitPrice: "Unit price",
      kdv: "KDV",
      amount: "Amount",
      net: "Total without KDV",
      kdvTotal: "KDV",
      total: "Total",
      notes: "Notes",
      footer: "Please write the order number on the delivery note and the invoice.",
      subject: (n: string, c: string) => `Purchase order ${n} from ${c}`,
      body: (n: string, c: string, link: string, until: string, expected: string | null, reply: string | null) =>
        [
          `Hello,`,
          ``,
          `${c} sends you purchase order ${n}.`,
          ``,
          `Open it, download its PDF and confirm it here (the link works until ${until}):`,
          link,
          ...(expected ? [``, `We expect the delivery by ${expected}.`] : []),
          ``,
          `Please write ${n} on the delivery note and the invoice.${reply ? ` Questions: ${reply}.` : ""}`,
        ].join("\n"),
    },
    tr: {
      title: "Satın alma siparişi",
      buyer: "Alıcı",
      supplier: "Tedarikçi",
      taxNumber: "Vergi no",
      number: "Numara",
      date: "Tarih",
      expected: "Teslim tarihi",
      terms: "Ödeme vadesi",
      days: "gün",
      currency: "Para birimi",
      deliverTo: "Teslim adresi",
      lines: "Kalemler",
      quantity: "Miktar",
      unitPrice: "Birim fiyat",
      kdv: "KDV",
      amount: "Tutar",
      net: "KDV hariç toplam",
      kdvTotal: "KDV",
      total: "Genel toplam",
      notes: "Notlar",
      footer: "Lütfen sipariş numarasını irsaliyeye ve faturaya yazın.",
      subject: (n: string, c: string) => `${c} satın alma siparişi ${n}`,
      body: (n: string, c: string, link: string, until: string, expected: string | null, reply: string | null) =>
        [
          `Merhaba,`,
          ``,
          `${c} size ${n} numaralı satın alma siparişini gönderiyor.`,
          ``,
          `Siparişi açmak, PDF'ini indirmek ve onaylamak için (bağlantı ${until} tarihine kadar geçerli):`,
          link,
          ...(expected ? [``, `Teslimatı ${expected} tarihine kadar bekliyoruz.`] : []),
          ``,
          `Lütfen ${n} numarasını irsaliyeye ve faturaya yazın.${reply ? ` Sorularınız için: ${reply}.` : ""}`,
        ].join("\n"),
    },
    de: {
      title: "Bestellung",
      buyer: "Besteller",
      supplier: "Lieferant",
      taxNumber: "Steuernummer",
      number: "Nummer",
      date: "Datum",
      expected: "Lieferung bis",
      terms: "Zahlungsziel",
      days: "Tage",
      currency: "Währung",
      deliverTo: "Lieferadresse",
      lines: "Positionen",
      quantity: "Menge",
      unitPrice: "Einzelpreis",
      kdv: "MwSt.",
      amount: "Betrag",
      net: "Summe ohne MwSt.",
      kdvTotal: "MwSt.",
      total: "Gesamt",
      notes: "Hinweise",
      footer: "Bitte geben Sie die Bestellnummer auf Lieferschein und Rechnung an.",
      subject: (n: string, c: string) => `Bestellung ${n} von ${c}`,
      body: (n: string, c: string, link: string, until: string, expected: string | null, reply: string | null) =>
        [
          `Guten Tag,`,
          ``,
          `${c} sendet Ihnen die Bestellung ${n}.`,
          ``,
          `Öffnen Sie sie, laden Sie das PDF herunter und bestätigen Sie sie hier (der Link gilt bis ${until}):`,
          link,
          ...(expected ? [``, `Wir erwarten die Lieferung bis ${expected}.`] : []),
          ``,
          `Bitte geben Sie ${n} auf Lieferschein und Rechnung an.${reply ? ` Fragen: ${reply}.` : ""}`,
        ].join("\n"),
    },
  };
  const dayText = (d: string, lang: "en" | "tr" | "de") => (lang === "en" ? d : `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`);

  function orderPdf(o: OrderRow, lang = cfg().language): Buffer {
    const c = cfg();
    const w = WORDS[lang];
    const s = supplierRow(o.supplier_id)!;
    const cut = (x: string, n = 48) => (x.length > n ? `${x.slice(0, n - 1)}.` : x);
    const qtySep = lang === "en" ? "." : ",";
    return documentPdf({
      title: `${w.title} ${o.number}`,
      left: [
        [w.buyer, cut(c.company.name)],
        ...(c.company.taxNumber ? [[w.taxNumber, `${c.company.taxNumber}${c.company.taxOffice ? `, ${c.company.taxOffice}` : ""}`] as [string, string]] : []),
        ...(c.company.address ? [["", cut(c.company.address)] as [string, string]] : []),
        [w.supplier, cut(s.name)],
        ...(s.tax_number ? [[w.taxNumber, `${s.tax_number}${s.tax_office ? `, ${s.tax_office}` : ""}`] as [string, string]] : []),
        ...(o.deliver_to ? [[w.deliverTo, cut(o.deliver_to)] as [string, string]] : []),
      ],
      right: [
        [w.number, o.number],
        [w.date, dayText((o.sent_at ?? o.created_at).slice(0, 10), lang)],
        ...(o.expected ? [[w.expected, dayText(o.expected, lang)] as [string, string]] : []),
        [w.terms, `${o.payment_days} ${w.days}`],
        [w.currency, o.currency],
      ],
      sections: [
        {
          title: w.lines,
          head: { label: "", quantity: w.quantity, base: w.unitPrice, rate: w.kdv, amount: w.amount },
          rows: orderLines(o.id).map((l) => ({
            label: l.description,
            quantity: `${quantityText(l.quantity, qtySep)} ${l.unit}`,
            base: moneyText(l.unit_price, lang),
            rate: `%${l.kdv_rate}`,
            amount: moneyText(l.net, lang),
            ...(l.sku && { note: l.sku }),
          })),
        },
        ...(o.notes
          ? [{ title: w.notes, rows: [{ label: o.notes.slice(0, 56), amount: "", ...(o.notes.length > 56 && { note: o.notes.slice(56, 156) }) }] }]
          : []),
      ],
      totals: [
        [w.net, `${moneyText(o.net, lang)} ${o.currency}`],
        [w.kdvTotal, `${moneyText(o.kdv, lang)} ${o.currency}`],
        [w.total, `${moneyText(o.net + o.kdv, lang)} ${o.currency}`],
      ],
      footer: `${w.footer}${c.company.email ? ` ${c.company.email}` : ""}${c.company.phone ? `, ${c.company.phone}` : ""}`,
    });
  }

  function pdfOf(who: Actor, id: string, lang?: string | null) {
    const o = seeOrder(who, id);
    if (lang && !["en", "tr", "de"].includes(lang)) throw bad("lang is en, tr or de.");
    return { filename: `${o.number}.pdf`, pdf: orderPdf(o, (lang as "en" | "tr" | "de" | null) ?? undefined) };
  }

  function sendOrder(who: Actor, id: string, raw: unknown) {
    mustBuyer(who);
    const o = seeOrder(who, id);
    const b = body(raw, ["email"]);
    return tx(() => {
      const now = orderRow(o.id)!;
      if (!["draft", "sent", "partial"].includes(now.state)) throw conflict(`The order is ${now.state}; there is nothing to send.`);
      const s = supplierRow(now.supplier_id)!;
      if (now.state === "draft" && s.state !== "active") throw conflict(`${s.name} is blocked; the order is not sent.`);
      const to = b.email === undefined || b.email === null ? s.email : emailOf(b.email, "email");
      const c = cfg();
      if (!to && mailer) throw bad(`email: ${s.name} has no email address; give one, or add it to the supplier.`);
      // A new link each time it is sent: an older one stops working.
      const token = randomBytes(24).toString("base64url");
      const expires = addDays(today(), c.orders.linkDays);
      const link = `${opts.publicUrl}/po/${token}`;
      run(
        "UPDATE orders SET state = CASE WHEN state = 'draft' THEN 'sent' ELSE state END, sent_at = COALESCE(sent_at, ?), sent_by = ?, sent_to = ?, link_hash = ?, link_expires = ?, updated_at = ? WHERE id = ?",
        iso(),
        who.name,
        to,
        hash(token),
        expires,
        iso(),
        now.id,
      );
      const emailed = !!(mailer && to);
      if (emailed) {
        const w = WORDS[c.language];
        run(
          "INSERT INTO outbox (order_id, to_addr, subject, body, state, next_at, created_at) VALUES (?, ?, ?, ?, 'waiting', ?, ?)",
          now.id,
          to,
          w.subject(now.number, c.company.name),
          w.body(
            now.number,
            c.company.name,
            link,
            dayText(expires, c.language),
            now.expected ? dayText(now.expected, c.language) : null,
            c.mail?.replyTo ?? c.company.email,
          ),
          iso(),
          iso(),
        );
      }
      event("order", now.id, who, now.state === "draft" ? "sent" : "sent-again", emailed ? `to ${to}` : "link only");
      return { order: orderOut(orderRow(now.id)!, who, true), link, emailed };
    });
  }

  function cancelOrder(who: Actor, id: string, raw: unknown) {
    mustBuyer(who);
    const o = seeOrder(who, id);
    const b = body(raw, ["reason"]);
    const reason = text(b.reason, "reason", 500);
    return tx(() => {
      const now = orderRow(o.id)!;
      if (!["draft", "sent"].includes(now.state)) throw conflict(`The order is ${now.state}; an order with goods received is closed, not cancelled.`);
      if (one("SELECT 1 FROM invoices WHERE order_id = ? AND state != 'rejected'", now.id)) throw conflict("The order has an invoice; reject it first.");
      run("UPDATE orders SET state = 'cancelled', closed_reason = ?, link_hash = NULL, updated_at = ? WHERE id = ?", reason, iso(), now.id);
      run("UPDATE requests SET state = 'approved', updated_at = ? WHERE id = ?", iso(), now.request_id);
      event("order", now.id, who, "cancelled", reason);
      event("request", now.request_id, who, "order-cancelled", `${now.number}: ${reason}`);
      return orderOut(orderRow(now.id)!, who, true);
    });
  }

  function closeOrder(who: Actor, id: string, raw: unknown) {
    mustBuyer(who);
    const o = seeOrder(who, id);
    const b = body(raw, ["reason"]);
    const reason = text(b.reason, "reason", 500);
    return tx(() => {
      const now = orderRow(o.id)!;
      if (!["sent", "partial", "received"].includes(now.state)) throw conflict(`The order is ${now.state}.`);
      run("UPDATE orders SET state = 'closed', closed_reason = ?, link_hash = NULL, updated_at = ? WHERE id = ?", reason, iso(), now.id);
      event("order", now.id, who, "closed", reason);
      return orderOut(orderRow(now.id)!, who, true);
    });
  }

  function receive(who: Actor, id: string, raw: unknown) {
    const o = seeOrder(who, id);
    const b = body(raw, ["receivedOn", "note", "lines"]);
    const receivedOn = b.receivedOn === undefined ? today() : day(b.receivedOn, "receivedOn");
    if (receivedOn > today()) throw bad("receivedOn is today or before.");
    const note = optText(b.note, "note", 1000) ?? null;
    if (!Array.isArray(b.lines) || !b.lines.length || b.lines.length > 200) throw bad("lines is a list of { line, quantity, serials }: what arrived.");
    return tx(() => {
      const now = orderRow(o.id)!;
      const r = requestRow(now.request_id)!;
      if (!isBuyer(who) && r.requester_id !== who.id) throw forbidden("Goods are received by a buyer or by whoever asked for them.");
      if (now.state !== "sent" && now.state !== "partial") throw conflict(`The order is ${now.state}; goods are received on a sent order.`);
      const lines = orderLines(now.id);
      const to = goesTo(r);
      const got = (b.lines as unknown[]).map((x, i) => {
        const v = body(x, ["line", "quantity", "serials"]);
        const line = lines.find((l) => l.id === v.line);
        if (!line) throw bad(`lines[${i}].line is not a line of this order.`);
        const quantity = quantityOf(v.quantity, `lines[${i}].quantity`);
        if (quantity > line.quantity - line.received)
          throw bad(
            `lines[${i}]: ${quantityText(quantity)} is more than the ${quantityText(line.quantity - line.received)} still expected of ${line.description}.`,
          );
        const serials = v.serials === undefined ? [] : v.serials;
        if (!Array.isArray(serials) || serials.some((s) => typeof s !== "string" || !s.trim() || s.length > 64) || serials.length > Math.ceil(quantity / 1000))
          throw bad(`lines[${i}].serials is a list of serial numbers, one for each unit received at most.`);
        return { line, quantity, serials: (serials as string[]).map((s) => s.trim()) };
      });
      if (new Set(got.map((g) => g.line.id)).size !== got.length) throw bad("lines: each line of the order once.");
      const rid = randomUUID();
      const number = nextNumber(cfg().numbers.receipt);
      run(
        "INSERT INTO receipts (id, number, order_id, received_on, note, by_id, by_name, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        rid,
        number,
        now.id,
        receivedOn,
        note,
        who.id,
        who.name,
        iso(),
      );
      for (const g of got) {
        run(
          "INSERT INTO receipt_lines (id, receipt_id, order_line_id, quantity, serials, goes_to) VALUES (?, ?, ?, ?, ?, ?)",
          randomUUID(),
          rid,
          g.line.id,
          g.quantity,
          JSON.stringify(g.serials),
          to,
        );
        run("UPDATE order_lines SET received = received + ? WHERE id = ?", g.quantity, g.line.id);
      }
      const left = orderLines(now.id).filter((l) => l.received < l.quantity);
      run(
        "UPDATE orders SET state = ?, received_at = CASE WHEN ? = 0 THEN ? ELSE received_at END, updated_at = ? WHERE id = ?",
        left.length ? "partial" : "received",
        left.length,
        iso(),
        iso(),
        now.id,
      );
      event("order", now.id, who, "received", `${number}: ${got.map((g) => `${quantityText(g.quantity)} ${g.line.unit} ${g.line.description}`).join("; ")}`);
      rematch(now.id);
      return orderOut(orderRow(now.id)!, who, true);
    });
  }

  // ------------------------------------------------------------------ what the supplier sees

  function sharedRow(token: string): OrderRow {
    const o = /^[A-Za-z0-9_-]{20,64}$/.test(token) ? one<OrderRow>("SELECT * FROM orders WHERE link_hash = ?", hash(token)) : undefined;
    if (!o || !o.link_expires || o.link_expires < today() || o.state === "cancelled") throw notFound("The order");
    return o;
  }

  function sharedOrder(token: string) {
    const o = sharedRow(token);
    const c = cfg();
    if (!o.viewed_at) {
      run("UPDATE orders SET viewed_at = ? WHERE id = ?", iso(), o.id);
      event("order", o.id, null, "viewed", "by the supplier");
    }
    return {
      number: o.number,
      buyer: { name: c.company.name, email: c.company.email, phone: c.company.phone, address: c.company.address },
      supplier: supplierRow(o.supplier_id)!.name,
      state: o.state,
      sentAt: o.sent_at,
      expected: o.expected,
      deliverTo: o.deliver_to,
      paymentDays: o.payment_days,
      currency: o.currency,
      notes: o.notes,
      lines: orderLines(o.id).map((l) => ({
        description: l.description,
        sku: l.sku,
        quantity: l.quantity,
        unit: l.unit,
        unitPrice: l.unit_price,
        kdvRate: l.kdv_rate,
        net: l.net,
      })),
      net: o.net,
      kdv: o.kdv,
      total: o.net + o.kdv,
      acknowledgedAt: o.acknowledged_at,
      acknowledgedExpected: o.acknowledged_expected,
      linkExpires: o.link_expires!,
      language: c.language,
    };
  }

  function sharedPdf(token: string, lang?: string | null) {
    const o = sharedRow(token);
    if (lang && !["en", "tr", "de"].includes(lang)) throw bad("lang is en, tr or de.");
    return { filename: `${o.number}.pdf`, pdf: orderPdf(o, (lang as "en" | "tr" | "de" | null) ?? undefined) };
  }

  function acknowledge(token: string, raw: unknown) {
    const o = sharedRow(token);
    const b = body(raw, ["expected", "note"]);
    const expected = b.expected === undefined || b.expected === null ? null : day(b.expected, "expected");
    if (expected && expected < today()) throw bad("expected is today or later.");
    const note = optText(b.note, "note", 1000) ?? null;
    tx(() => {
      if (!["sent", "partial"].includes(o.state)) throw conflict(`The order is ${o.state}.`);
      run(
        "UPDATE orders SET acknowledged_at = COALESCE(acknowledged_at, ?), acknowledged_expected = COALESCE(?, acknowledged_expected), acknowledged_note = COALESCE(?, acknowledged_note), updated_at = ? WHERE id = ?",
        iso(),
        expected,
        note,
        iso(),
        o.id,
      );
      event("order", o.id, null, "acknowledged", [expected && `delivery by ${expected}`, note].filter(Boolean).join("; ") || "by the supplier");
    });
    return sharedOrder(token);
  }

  // ------------------------------------------------------------------ invoices

  const invoiceRow = (id: string) => one<InvoiceRow>("SELECT * FROM invoices WHERE id = ?", id);
  function mustInvoice(id: string) {
    const i = invoiceRow(id);
    if (!i) throw notFound("The invoice");
    return i;
  }

  function invoiceOut(i: InvoiceRow, detail = false) {
    const s = supplierRow(i.supplier_id)!;
    const o = orderRow(i.order_id)!;
    const lines = orderLines(o.id);
    return {
      id: i.id,
      number: i.number,
      ettn: i.ettn,
      supplier: { id: s.id, name: s.name, iban: s.iban },
      order: { id: o.id, number: o.number },
      date: i.date,
      due: i.due,
      currency: i.currency,
      net: i.net,
      kdv: i.kdv,
      total: i.total,
      statedTotal: i.stated_total,
      state: i.state,
      issues: JSON.parse(i.issues) as Issue[],
      lines: q<InvoiceLineRow>("SELECT * FROM invoice_lines WHERE invoice_id = ?", i.id).map((l) => ({
        id: l.id,
        line: l.order_line_id,
        description: lines.find((x) => x.id === l.order_line_id)?.description ?? "",
        quantity: l.quantity,
        unitPrice: l.unit_price,
        kdvRate: l.kdv_rate,
        net: l.net,
      })),
      note: i.note,
      decidedBy: i.decided_by,
      decidedAt: i.decided_at,
      paidOn: i.paid_on,
      paidBy: i.paid_by,
      createdBy: i.created_by,
      createdAt: i.created_at,
      ...(detail && { history: history("invoice", i.id) }),
    };
  }

  function listInvoices(params: URLSearchParams) {
    const states = (params.get("state") ?? "").split(",").filter(Boolean);
    if (states.some((s) => !(INVOICE_STATES as string[]).includes(s))) throw bad(`state is one or more of ${INVOICE_STATES.join(", ")}.`);
    const ettn = params.get("ettn");
    const order = params.get("order");
    return q<InvoiceRow>("SELECT * FROM invoices ORDER BY seq DESC LIMIT 1000")
      .filter((i) => !states.length || states.includes(i.state))
      .filter((i) => !ettn || i.ettn === ettn.toLowerCase())
      .filter((i) => !order || i.order_id === order || orderRow(i.order_id)?.number === order)
      .map((i) => invoiceOut(i));
  }

  /** Matches one invoice against its order as it is now, counting what earlier invoices billed. */
  function issuesOf(
    i: { seq: number | null; order_id: string; stated_total: number | null; total: number },
    lines: InvoiceLineRow[] | Array<Omit<InvoiceLineRow, "id" | "invoice_id">>,
  ) {
    const c = cfg();
    const ol = orderLines(i.order_id);
    const before = (lineId: string) =>
      one<{ n: number | null }>(
        `SELECT SUM(l.quantity) AS n FROM invoice_lines l JOIN invoices v ON v.id = l.invoice_id
         WHERE v.order_id = ? AND v.state != 'rejected' AND l.order_line_id = ? AND (? IS NULL OR v.seq < ?)`,
        i.order_id,
        lineId,
        i.seq,
        i.seq,
      )!.n ?? 0;
    return matchInvoice(
      ol.map((l) => ({
        id: l.id,
        description: l.description,
        quantity: l.quantity,
        unitPrice: l.unit_price,
        kdvRate: l.kdv_rate,
        received: l.received,
        invoicedBefore: before(l.id),
      })),
      lines.map((l) => ({ orderLine: l.order_line_id, quantity: l.quantity, unitPrice: l.unit_price, kdvRate: l.kdv_rate })),
      c.matching,
      { computed: i.total, stated: i.stated_total },
    );
  }

  function createInvoice(who: Actor, raw: unknown) {
    mustBuyer(who);
    const b = body(raw, ["order", "number", "ettn", "date", "due", "total", "lines", "note"]);
    const number = text(b.number, "number", 40);
    const date = day(b.date, "date");
    const ettn = b.ettn === undefined || b.ettn === null ? null : text(b.ettn, "ettn", 36).toLowerCase();
    if (ettn && !ETTN.test(ettn)) throw bad("ettn is the e-Fatura's UUID, 36 characters.");
    const stated = b.total === undefined || b.total === null ? null : minor(b.total, "total");
    return tx(() => {
      const o = orderRow(text(b.order, "order", 64));
      if (!o) throw notFound("The order");
      if (o.state === "draft" || o.state === "cancelled") throw conflict(`The order is ${o.state}; an invoice is for a sent order.`);
      if (one("SELECT 1 FROM invoices WHERE supplier_id = ? AND number = ?", o.supplier_id, number))
        throw conflict(`${number} from this supplier is recorded already.`);
      if (ettn && one("SELECT 1 FROM invoices WHERE ettn = ?", ettn)) throw conflict(`The e-Fatura ${ettn} is recorded already.`);
      const ol = orderLines(o.id);
      let lines: Array<Omit<InvoiceLineRow, "id" | "invoice_id">>;
      if (b.lines === undefined) {
        // Everything received and not billed yet, at the order's prices.
        lines = ol
          .filter((l) => l.received > l.invoiced)
          .map((l) => {
            const quantity = l.received - l.invoiced;
            return { order_line_id: l.id, quantity, unit_price: l.unit_price, kdv_rate: l.kdv_rate, net: lineAmount(quantity, l.unit_price) };
          });
        if (!lines.length) throw conflict("Nothing received is left to bill; give the invoice's lines.");
      } else {
        if (!Array.isArray(b.lines) || !b.lines.length || b.lines.length > 200)
          throw bad("lines is a list of { line, quantity, unitPrice, kdvRate }, as the invoice writes them.");
        lines = b.lines.map((x, i) => {
          const v = body(x, ["line", "quantity", "unitPrice", "kdvRate"]);
          const l = ol.find((y) => y.id === v.line);
          if (!l) throw bad(`lines[${i}].line is not a line of the order.`);
          const quantity = quantityOf(v.quantity, `lines[${i}].quantity`);
          const unitPrice = minor(v.unitPrice, `lines[${i}].unitPrice`);
          const kdvRate = v.kdvRate === undefined ? l.kdv_rate : v.kdvRate;
          if (typeof kdvRate !== "number" || !Number.isInteger(kdvRate) || kdvRate < 0 || kdvRate > 100) throw bad(`lines[${i}].kdvRate is a whole percent.`);
          return { order_line_id: l.id, quantity, unit_price: unitPrice, kdv_rate: kdvRate, net: lineAmount(quantity, unitPrice) };
        });
      }
      const net = lines.reduce((n, l) => n + l.net, 0);
      const kdv = lines.reduce((n, l) => n + kdvOn(l.net, l.kdv_rate), 0);
      const issues = issuesOf({ seq: null, order_id: o.id, stated_total: stated, total: net + kdv }, lines);
      const due = b.due === undefined || b.due === null ? addDays(date, o.payment_days) : day(b.due, "due");
      const id = randomUUID();
      const state = issues.length ? "held" : "matched";
      run(
        `INSERT INTO invoices (id, supplier_id, order_id, number, ettn, date, due, currency, net, kdv, total, stated_total, state, issues, note, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        o.supplier_id,
        o.id,
        number,
        ettn,
        date,
        due,
        o.currency,
        net,
        kdv,
        net + kdv,
        stated,
        state,
        JSON.stringify(issues),
        optText(b.note, "note", 1000) ?? null,
        who.name,
        iso(),
      );
      for (const l of lines) {
        run(
          "INSERT INTO invoice_lines (id, invoice_id, order_line_id, quantity, unit_price, kdv_rate, net) VALUES (?, ?, ?, ?, ?, ?, ?)",
          randomUUID(),
          id,
          l.order_line_id,
          l.quantity,
          l.unit_price,
          l.kdv_rate,
          l.net,
        );
        run("UPDATE order_lines SET invoiced = invoiced + ? WHERE id = ?", l.quantity, l.order_line_id);
      }
      count(counters.matches, state);
      event("invoice", id, who, "recorded", issues.length ? `held: ${issues.map((x) => x.code).join(", ")}` : "matched");
      event("order", o.id, who, "invoiced", `${number}: ${state}`);
      return invoiceOut(invoiceRow(id)!, true);
    });
  }

  /** Matches the held invoices of an order again, after goods arrive or another invoice is rejected. */
  function rematch(orderId: string) {
    for (const i of q<InvoiceRow>("SELECT * FROM invoices WHERE order_id = ? AND state = 'held' ORDER BY seq", orderId)) {
      const issues = issuesOf(i, q<InvoiceLineRow>("SELECT * FROM invoice_lines WHERE invoice_id = ?", i.id));
      if (!issues.length) {
        run("UPDATE invoices SET state = 'matched', issues = '[]' WHERE id = ?", i.id);
        count(counters.matches, "matched");
        event("invoice", i.id, null, "matched", "with what was received");
      } else run("UPDATE invoices SET issues = ? WHERE id = ?", JSON.stringify(issues), i.id);
    }
  }

  function approveInvoice(who: Actor, id: string, raw: unknown) {
    mustBuyer(who);
    const i = mustInvoice(id);
    const note = text(body(raw, ["note"]).note, "note", 1000);
    return tx(() => {
      const now = invoiceRow(i.id)!;
      if (now.state !== "held") throw conflict(`The invoice is ${now.state}; only a held invoice is approved by hand.`);
      run("UPDATE invoices SET state = 'approved', note = ?, decided_by = ?, decided_at = ? WHERE id = ?", note, who.name, iso(), now.id);
      event("invoice", now.id, who, "approved", note);
      return invoiceOut(invoiceRow(now.id)!, true);
    });
  }

  function rejectInvoice(who: Actor, id: string, raw: unknown) {
    mustBuyer(who);
    const i = mustInvoice(id);
    const note = text(body(raw, ["note"]).note, "note", 1000);
    return tx(() => {
      const now = invoiceRow(i.id)!;
      if (now.state === "paid" || now.state === "rejected") throw conflict(`The invoice is ${now.state}.`);
      run("UPDATE invoices SET state = 'rejected', note = ?, decided_by = ?, decided_at = ? WHERE id = ?", note, who.name, iso(), now.id);
      for (const l of q<InvoiceLineRow>("SELECT * FROM invoice_lines WHERE invoice_id = ?", now.id))
        run("UPDATE order_lines SET invoiced = invoiced - ? WHERE id = ?", l.quantity, l.order_line_id);
      event("invoice", now.id, who, "rejected", note);
      rematch(now.order_id);
      return invoiceOut(invoiceRow(now.id)!, true);
    });
  }

  const getInvoice = (id: string) => invoiceOut(mustInvoice(id), true);

  // ------------------------------------------------------------------ payments

  function payables(params: URLSearchParams) {
    const due = params.get("due");
    if (due && !isDay(due)) throw bad("due is a day, YYYY-MM-DD: invoices due by then.");
    const rows = q<InvoiceRow>("SELECT * FROM invoices WHERE state IN ('matched', 'approved') ORDER BY due, seq").filter((i) => !due || i.due <= due);
    const byCurrency: Record<string, number> = {};
    for (const i of rows) byCurrency[i.currency] = (byCurrency[i.currency] ?? 0) + i.total;
    return {
      due: due ?? null,
      invoices: rows.map((i) => invoiceOut(i)),
      totals: Object.entries(byCurrency).map(([currency, amount]) => ({ currency, amount })),
      missingIban: [...new Set(rows.filter((i) => !supplierRow(i.supplier_id)!.iban).map((i) => supplierRow(i.supplier_id)!.name))],
    };
  }

  function markPaid(who: Actor, raw: unknown) {
    mustBuyer(who);
    const b = body(raw, ["invoices", "paidOn"]);
    if (!Array.isArray(b.invoices) || !b.invoices.length || b.invoices.length > 500) throw bad("invoices is a list of the invoices' ids that were paid.");
    const paidOn = b.paidOn === undefined ? today() : day(b.paidOn, "paidOn");
    return tx(() => {
      const done = (b.invoices as unknown[]).map((x, i) => {
        const inv = invoiceRow(text(x, `invoices[${i}]`, 64));
        if (!inv) throw bad(`invoices[${i}] does not exist.`);
        if (inv.state !== "matched" && inv.state !== "approved") throw conflict(`${inv.number} is ${inv.state}; only a matched or approved invoice is paid.`);
        run("UPDATE invoices SET state = 'paid', paid_on = ?, paid_by = ? WHERE id = ?", paidOn, who.name, inv.id);
        event("invoice", inv.id, who, "paid", paidOn);
        return inv.id;
      });
      return { paidOn, invoices: done.map((id) => invoiceOut(invoiceRow(id)!)) };
    });
  }

  // ------------------------------------------------------------------ the caller

  function me(who: Actor) {
    const p = person(who.email);
    return {
      member: { id: who.id, name: who.name, email: who.email, role: who.role },
      person: p ? { name: p.name, department: departmentOut(p.department), manager: p.manager_email, source: p.source } : null,
      buyer: isBuyer(who),
    };
  }

  function summary(who: Actor) {
    const mine = q<{ state: RequestState; n: number }>("SELECT state, COUNT(*) AS n FROM requests WHERE requester_id = ? GROUP BY state", who.id);
    const toApprove = q<RequestRow>("SELECT * FROM requests WHERE state = 'pending'").filter((r) => {
      const s = pendingStep(r);
      return !!s && mayDecide(who, r, s);
    }).length;
    const buying = canRead(who)
      ? (() => {
          const open = q<OrderRow>("SELECT * FROM orders WHERE state IN ('sent', 'partial')");
          const toPay = one<{ n: number; sum: number | null }>(
            "SELECT COUNT(*) AS n, SUM(total * 1.0) AS sum FROM invoices WHERE state IN ('matched', 'approved') AND currency = 'TRY'",
          )!;
          return {
            readyToOrder: one<{ n: number }>("SELECT COUNT(*) AS n FROM requests WHERE state = 'approved'")!.n,
            openRfqs: one<{ n: number }>("SELECT COUNT(*) AS n FROM rfqs WHERE state = 'open'")!.n,
            drafts: one<{ n: number }>("SELECT COUNT(*) AS n FROM orders WHERE state = 'draft'")!.n,
            expected: open.length,
            late: open.filter((o) => lateDays(o) > 0).length,
            held: one<{ n: number }>("SELECT COUNT(*) AS n FROM invoices WHERE state = 'held'")!.n,
            toPay: one<{ n: number }>("SELECT COUNT(*) AS n FROM invoices WHERE state IN ('matched', 'approved')")!.n,
            toPayTry: Math.round(toPay.sum ?? 0),
            documentsExpiring: one<{ n: number }>("SELECT COUNT(*) AS n FROM documents WHERE expires IS NOT NULL AND expires <= ?", addDays(today(), 30))!.n,
          };
        })()
      : null;
    return {
      mine: Object.fromEntries(REQUEST_STATES.map((s) => [s, mine.find((m) => m.state === s)?.n ?? 0])) as Record<RequestState, number>,
      toApprove,
      buying,
    };
  }

  // ------------------------------------------------------------------ background work

  async function sendMail(): Promise<void> {
    if (!mailer) return;
    const due = q<{ id: number; to_addr: string; subject: string; body: string; tries: number; order_id: string | null }>(
      "SELECT id, to_addr, subject, body, tries, order_id FROM outbox WHERE state = 'waiting' AND next_at <= ? ORDER BY id LIMIT 20",
      iso(),
    );
    for (const m of due) {
      try {
        await mailer.send({ to: m.to_addr, subject: m.subject, text: m.body });
        run("UPDATE outbox SET state = 'sent', sent_at = ?, error = NULL WHERE id = ?", iso(), m.id);
        if (m.order_id) event("order", m.order_id, null, "emailed", m.to_addr);
        linkOk("mail");
        count(counters.emails, "sent");
      } catch (err) {
        const tries = m.tries + 1;
        const failed = tries >= 10;
        const wait = Math.min(2 ** (tries - 1), 360) * MINUTE;
        run(
          "UPDATE outbox SET tries = ?, error = ?, state = ?, next_at = ? WHERE id = ?",
          tries,
          (err as Error).message.slice(0, 500),
          failed ? "failed" : "waiting",
          iso(clock() + wait),
          m.id,
        );
        if (failed && m.order_id) event("order", m.order_id, null, "email-failed", `${m.to_addr}: ${(err as Error).message.slice(0, 200)}`);
        linkFailed("mail", err);
        count(counters.emails, failed ? "failed" : "retry");
        log("warn", "order email not sent", { error: (err as Error).message, tries });
      }
    }
  }

  async function tick(): Promise<void> {
    try {
      const c = config;
      if (!c) return;
      if (c.hr && clock() - lastHrSync >= c.hr.everyMinutes * MINUTE) {
        lastHrSync = clock();
        await syncHr();
      }
      await sendMail();
    } catch (err) {
      log("error", "background work failed", { error: String(err) });
    }
  }

  function gauges() {
    const by = (sql: string) => Object.fromEntries(q<{ state: string; n: number }>(sql).map((r) => [r.state, r.n]));
    return {
      requests: by("SELECT state, COUNT(*) AS n FROM requests GROUP BY state"),
      orders: by("SELECT state, COUNT(*) AS n FROM orders GROUP BY state"),
      invoices: by("SELECT state, COUNT(*) AS n FROM invoices GROUP BY state"),
      pendingSteps: one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM steps s JOIN requests r ON r.id = s.request_id AND r.round = s.round WHERE s.state = 'pending'",
      )!.n,
      lateOrders: config ? q<OrderRow>("SELECT * FROM orders WHERE state IN ('sent', 'partial')").filter((o) => lateDays(o) > 0).length : 0,
      outbox: one<{ n: number }>("SELECT COUNT(*) AS n FROM outbox WHERE state = 'waiting'")!.n,
      links: {
        hr: config?.hr ? (links.hr.errorAt && (!links.hr.okAt || links.hr.errorAt > links.hr.okAt) ? 0 : 1) : 1,
        mail: config?.mail ? (links.mail.errorAt && (!links.mail.okAt || links.mail.errorAt > links.mail.okAt) ? 0 : 1) : 1,
      },
      counters,
    };
  }

  return {
    store,
    cfg,
    config: () => config,
    today,
    setConfig,
    settings,
    integrations,
    choices,
    people,
    departments,
    departmentOut,
    categoryOut,
    syncHr,
    me,
    summary,
    // suppliers
    listSuppliers,
    createSupplier,
    updateSupplier,
    getSupplier,
    importSuppliers,
    addDocument,
    documentFile,
    removeDocument,
    // budgets
    budgetsReport,
    // requests
    listRequests,
    createRequest,
    plan,
    getRequest,
    updateRequest,
    removeRequest,
    submit,
    decide,
    reassign,
    cancelRequest,
    // quotes
    listRfqs,
    createRfq,
    getRfq: (id: string) => rfqOut(mustRfq(id), true),
    recordQuote,
    inviteSupplier,
    award,
    cancelRfq,
    // orders
    listOrders,
    createOrder,
    getOrder: (who: Actor, id: string) => orderOut(seeOrder(who, id), who, true),
    updateOrder,
    sendOrder,
    pdfOf,
    cancelOrder,
    closeOrder,
    receive,
    sharedOrder,
    sharedPdf,
    acknowledge,
    // invoices and payments
    listInvoices,
    createInvoice,
    getInvoice,
    approveInvoice,
    rejectInvoice,
    payables,
    markPaid,
    // background
    tick,
    sendMail,
    gauges,
    lateDays,
    supplierRow,
    orderRow,
    requestRow,
    orderLines,
    invoiceOut,
  };
}

export type Purchasing = ReturnType<typeof createPurchasing>;
