// Purchasing's settings, from one YAML file (PURCHASING_CONFIG): the company that buys, the categories with their
// accounts and where received goods go (Inventory or Assets), who approves by amount, department and category, the
// budgets of each department, how closely an invoice must match, orders and their links, numbers, exports, the people
// and departments used when HR is not linked, and the links to HR and Mail. As in the other products, the file is the
// only way in: no screen or API route changes these. It is applied whole or not at all, read again within a minute of a
// change, and a file with a mistake leaves the last good version in place. Suppliers, requests, orders, deliveries and
// invoices are kept in the database.
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { parse } from "yaml";
import { parseAmount, parseShare, taxNumber } from "./money.ts";

export type Language = "en" | "tr" | "de";
export const LANGUAGES: Language[] = ["en", "tr", "de"];

export interface Category {
  id: string;
  name: string;
  /** The accountant's account code, written in the exports, such as 255 or 770.03. */
  account: string | null;
  /** Where received goods of this category are offered: Inventory takes stock, Assets takes hardware. */
  to: "inventory" | "assets" | null;
}

export interface Rule {
  /** manager: the requester's manager (from HR or the file); finance: any editor; or one member, by email. */
  approver: "manager" | "finance" | string;
  /** The rule applies only when the request's amount (without KDV, in TRY) is over this, in kuruş; 0 for always. */
  over: number;
  /** Department ids the rule is for; empty for every department. */
  departments: string[];
  /** Category ids the rule is for; empty for every category. */
  categories: string[];
}

export interface Budget {
  id: string;
  name: string;
  department: string;
  /** Category ids the budget is for; empty for every category of the department. */
  categories: string[];
  year: number;
  /** In kuruş, without KDV. */
  amount: number;
}

export interface Person {
  email: string;
  name: string | null;
  department: string | null;
  manager: string | null;
}

export interface Config {
  timeZone: string;
  language: Language;
  company: { name: string; taxNumber: string | null; taxOffice: string | null; address: string | null; email: string | null; phone: string | null };
  /** Currencies orders may be in, other than TRY. */
  currencies: string[];
  kdvRates: number[];
  numbers: { request: string; order: string; rfq: string; receipt: string };
  categories: Category[];
  approvals: { rules: Rule[]; overBudget: "finance" | string };
  budgets: Budget[];
  matching: {
    /** A unit price may differ from the order's by this share, in ten-thousandths of a percent. */
    priceTolerance: number;
    /** And an invoice's total from what is worked out by this much, in kuruş. */
    amountTolerance: number;
  };
  orders: { linkDays: number; paymentDays: number; deliverTo: string | null; notes: string | null };
  exports: { separator: ";" | "," | "\t"; decimal: "," | "." };
  departments: Array<{ id: string; name: string }>;
  people: Person[];
  hr: { url: string; token: string; everyMinutes: number } | null;
  mail: {
    host: string;
    port: number;
    security: "tls" | "starttls" | "none";
    user: string | null;
    password: string | null;
    from: string;
    replyTo: string | null;
  } | null;
}

const ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const ENV = /^[A-Z][A-Z0-9_]{0,63}$/;
const TOP = [
  "time_zone",
  "language",
  "company",
  "currencies",
  "kdv_rates",
  "numbers",
  "categories",
  "approvals",
  "budgets",
  "matching",
  "orders",
  "exports",
  "departments",
  "people",
  "hr",
  "mail",
];
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

function keys(v: Record<string, unknown>, at: string, allowed: string[]) {
  const extra = Object.keys(v).filter((k) => !allowed.includes(k));
  if (extra.length) throw new Error(`${at}: unknown ${extra.join(", ")}; it takes ${allowed.join(", ")}.`);
}

function text(v: unknown, at: string, max = 80): string {
  if ((typeof v !== "string" && typeof v !== "number") || !String(v).trim() || String(v).length > max)
    throw new Error(`${at} is a text of 1 to ${max} characters.`);
  return String(v).trim();
}
const optText = (v: unknown, at: string, max = 80) => (v === undefined || v === null ? null : text(v, at, max));

function env(v: unknown, at: string): string {
  if (typeof v !== "string" || !ENV.test(v))
    throw new Error(`${at} is the name of an environment variable, such as PURCHASING_HR_TOKEN, never the secret itself.`);
  return v;
}

/** A TRY amount in the file, in kuruş. */
function lira(v: unknown, at: string): number {
  const a = parseAmount(v);
  if (a === null) throw new Error(`${at} is an amount in TRY, such as 50000 or 50000.50.`);
  return a;
}

/** Days written as 30 or 30d. */
function days(v: unknown, at: string, max: number): number {
  const m = /^(\d{1,4})d?$/.exec(String(v ?? "").trim());
  const n = m ? Number(m[1]) : NaN;
  if (!Number.isInteger(n) || n < 0 || n > max) throw new Error(`${at} is a number of days, 0 to ${max}, such as 30d.`);
  return n;
}

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
function email(v: unknown, at: string): string {
  if (typeof v !== "string" || !EMAIL.test(v.trim()) || v.length > 254) throw new Error(`${at} is an email address.`);
  return v.trim().toLowerCase();
}

function ids(v: unknown, at: string, known: string[], what: string): string[] {
  if (v === undefined || v === null) return [];
  const list = Array.isArray(v) ? v : [v];
  return list.map((x, i) => {
    const id = text(x, `${at}[${i}]`, 32);
    if (!known.includes(id)) throw new Error(`${at}: ${id} is not under ${what}.`);
    return id;
  });
}

/** An address of another service: https://, or http:// inside the install (localhost, or a host without dots). */
function baseUrl(raw: unknown, at: string): string {
  const url = typeof raw === "string" ? URL.parse(raw.trim()) : null;
  const inside = url && (/^(localhost|127\.0\.0\.1)$/.test(url.hostname) || !url.hostname.includes("."));
  if (!url || (url.protocol !== "https:" && !(url.protocol === "http:" && inside)) || url.search || url.hash)
    throw new Error(`${at} is an https:// address, such as https://hr.example.com (http:// only for a host without dots, such as http://hr:8080).`);
  return url.origin + url.pathname.replace(/\/$/, "");
}

function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const DEFAULT_CATEGORIES: Category[] = [
  { id: "hardware", name: "Hardware", account: "255", to: "assets" },
  { id: "software", name: "Software", account: "770", to: null },
  { id: "office", name: "Office supplies", account: "770", to: "inventory" },
  { id: "services", name: "Services", account: "770", to: null },
];

/** Reads the file's text. Throws with the field at fault, so one message says what to fix. */
export function parseConfig(raw: string): Config {
  let doc: unknown;
  try {
    doc = parse(raw);
  } catch (err) {
    throw new Error(`Not valid YAML: ${(err as Error).message.split("\n")[0]}`);
  }
  if (doc === null || doc === undefined) doc = {};
  if (!isObj(doc)) throw new Error(`The file is a map of ${TOP.join(", ")}.`);
  keys(doc, "The file", TOP);

  const timeZone = doc.time_zone === undefined ? "Europe/Istanbul" : text(doc.time_zone, "time_zone", 64);
  if (!validTimeZone(timeZone)) throw new Error(`time_zone: ${timeZone} is not a time zone, such as Europe/Istanbul.`);
  const language = doc.language ?? "tr";
  if (!LANGUAGES.includes(language as Language)) throw new Error("language is en, tr or de: the language of orders, their PDF and their email.");

  const co = doc.company ?? {};
  if (!isObj(co)) throw new Error("company is a map with name, tax_number, tax_office, address, email and phone.");
  keys(co, "company", ["name", "tax_number", "tax_office", "address", "email", "phone"]);
  const companyTax = optText(co.tax_number, "company.tax_number", 11);
  if (companyTax && !taxNumber(companyTax))
    throw new Error("company.tax_number is the company's VKN (10 digits) or T.C. kimlik number (11), with its check digits.");
  const company = {
    name: co.name === undefined ? "Company" : text(co.name, "company.name", 140),
    taxNumber: companyTax,
    taxOffice: optText(co.tax_office, "company.tax_office", 80),
    address: optText(co.address, "company.address", 300),
    email: co.email === undefined || co.email === null ? null : email(co.email, "company.email"),
    phone: optText(co.phone, "company.phone", 40),
  };

  const cur = doc.currencies ?? [];
  if (!Array.isArray(cur) || cur.length > 20) throw new Error("currencies is a list of the currencies orders may be in besides TRY, such as [EUR, USD].");
  const currencies = cur.map((c, i) => {
    const s = text(c, `currencies[${i}]`, 3).toUpperCase();
    if (!/^[A-Z]{3}$/.test(s) || s === "TRY") throw new Error(`currencies[${i}] is a three-letter code other than TRY, such as EUR.`);
    if (["JPY", "KRW", "KWD", "BHD", "OMR", "JOD", "TND", "ISK", "CLP"].includes(s))
      throw new Error(`currencies[${i}]: ${s} does not have two decimals; Purchasing takes currencies with cents.`);
    return s;
  });

  const kr = doc.kdv_rates ?? [0, 1, 10, 20];
  if (!Array.isArray(kr) || !kr.length || kr.length > 10) throw new Error("kdv_rates is a list of KDV rates, such as [0, 1, 10, 20].");
  const kdvRates = kr.map((r, i) => {
    const n = Number(String(r).replace("%", ""));
    if (!Number.isInteger(n) || n < 0 || n > 100) throw new Error(`kdv_rates[${i}] is a whole percent, 0 to 100.`);
    return n;
  });

  const nb = doc.numbers ?? {};
  if (!isObj(nb)) throw new Error("numbers is a map with request, order, rfq and receipt: the prefix of each number.");
  keys(nb, "numbers", ["request", "order", "rfq", "receipt"]);
  const prefix = (k: string, fallback: string) => {
    const v = nb[k] === undefined ? fallback : text(nb[k], `numbers.${k}`, 5);
    if (!/^[A-Z]{1,5}$/.test(v)) throw new Error(`numbers.${k} is one to five capital letters, such as ${fallback}.`);
    return v;
  };
  const numbers = { request: prefix("request", "PR"), order: prefix("order", "PO"), rfq: prefix("rfq", "RFQ"), receipt: prefix("receipt", "GR") };
  if (new Set(Object.values(numbers)).size < 4) throw new Error("numbers: each kind of number has its own prefix.");

  // Departments, before the rules and budgets that name them.
  const departments: Config["departments"] = [];
  const ds = doc.departments ?? {};
  if (!isObj(ds) || Object.keys(ds).length > 200) throw new Error("departments is a map of up to 200 department ids to names, such as it: IT.");
  for (const [id, v] of Object.entries(ds)) {
    if (!ID.test(id)) throw new Error(`departments.${id}: a department id is up to 32 lowercase letters, digits, _ and -.`);
    departments.push({ id, name: v === null ? id : text(v, `departments.${id}`, 60) });
  }

  const categories: Category[] = [];
  const cs = doc.categories ?? null;
  if (cs === null) categories.push(...DEFAULT_CATEGORIES);
  else {
    if (!isObj(cs) || !Object.keys(cs).length || Object.keys(cs).length > 100)
      throw new Error('categories is a map of up to 100 categories, such as hardware: { name: Hardware, account: "255", to: assets }.');
    for (const [id, v] of Object.entries(cs)) {
      const at = `categories.${id}`;
      if (!ID.test(id)) throw new Error(`${at}: a category id is up to 32 lowercase letters, digits, _ and -.`);
      const c = v ?? {};
      if (!isObj(c)) throw new Error(`${at} is a map with name, account and to.`);
      keys(c, at, ["name", "account", "to"]);
      const to = c.to ?? null;
      if (to !== null && to !== "inventory" && to !== "assets" && to !== "none")
        throw new Error(`${at}.to is inventory (received goods are stock), assets (hardware) or none.`);
      categories.push({
        id,
        name: c.name === undefined ? id.charAt(0).toUpperCase() + id.slice(1) : text(c.name, `${at}.name`, 60),
        account: optText(c.account, `${at}.account`, 40),
        to: to === "none" ? null : (to as Category["to"]),
      });
    }
  }
  const categoryIds = categories.map((c) => c.id);
  const departmentIds = departments.map((d) => d.id);

  // Who approves.
  const ap = doc.approvals ?? {};
  if (!isObj(ap)) throw new Error("approvals is a map with rules and over_budget.");
  keys(ap, "approvals", ["rules", "over_budget"]);
  const rs = ap.rules ?? [{ approver: "manager" }, { approver: "finance", over: 50000 }];
  if (!Array.isArray(rs) || !rs.length || rs.length > 50)
    throw new Error("approvals.rules is a list of up to 50 rules, such as - { approver: finance, over: 50000 }.");
  const rules: Rule[] = rs.map((r, i) => {
    const at = `approvals.rules[${i}]`;
    const o = typeof r === "string" ? { approver: r } : r;
    if (!isObj(o)) throw new Error(`${at} is { approver, over, departments, categories }.`);
    keys(o, at, ["approver", "over", "departments", "categories"]);
    const who = text(o.approver, `${at}.approver`, 254);
    const approver = who === "manager" || who === "finance" ? who : email(who, `${at}.approver`);
    const over = o.over === undefined ? 0 : lira(o.over, `${at}.over`);
    // Departments named by HR are not known to the file, so any id is taken here; a warning says which are unknown.
    const depts =
      o.departments === undefined ? [] : (Array.isArray(o.departments) ? o.departments : [o.departments]).map((d, j) => text(d, `${at}.departments[${j}]`, 64));
    return { approver, over, departments: depts, categories: ids(o.categories, `${at}.categories`, categoryIds, "categories") };
  });
  const ob = ap.over_budget ?? "finance";
  const overBudget = ob === "finance" ? "finance" : email(ob, "approvals.over_budget");

  const budgets: Budget[] = [];
  const bs = doc.budgets ?? {};
  if (!isObj(bs) || Object.keys(bs).length > 500)
    throw new Error("budgets is a map of up to 500 budgets, such as it-2026: { department: it, year: 2026, amount: 1200000 }.");
  for (const [id, v] of Object.entries(bs)) {
    const at = `budgets.${id}`;
    if (!ID.test(id)) throw new Error(`${at}: a budget id is up to 32 lowercase letters, digits, _ and -.`);
    if (!isObj(v)) throw new Error(`${at} is a map with name, department, categories, year and amount.`);
    keys(v, at, ["name", "department", "categories", "year", "amount"]);
    const year = Number(v.year);
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new Error(`${at}.year is a year, such as 2026.`);
    const amount = lira(v.amount, `${at}.amount`);
    if (amount < 1) throw new Error(`${at}.amount is the budget for the year without KDV, in TRY, more than 0.`);
    budgets.push({
      id,
      name: v.name === undefined ? id : text(v.name, `${at}.name`, 80),
      department: text(v.department, `${at}.department`, 64),
      categories: ids(v.categories, `${at}.categories`, categoryIds, "categories"),
      year,
      amount,
    });
  }
  for (const b of budgets) {
    const twin = budgets.find((x) => x !== b && x.department === b.department && x.year === b.year && x.categories.join() === b.categories.join());
    if (twin) throw new Error(`budgets.${b.id} and budgets.${twin.id} are for the same department, categories and year.`);
  }

  const mt = doc.matching ?? {};
  if (!isObj(mt)) throw new Error("matching is a map with price_tolerance and amount_tolerance.");
  keys(mt, "matching", ["price_tolerance", "amount_tolerance"]);
  const priceTolerance = mt.price_tolerance === undefined ? 0 : parseShare(mt.price_tolerance);
  if (priceTolerance === null || priceTolerance > 100_000)
    throw new Error("matching.price_tolerance is how far a unit price may be from the order's, 0% to 10%, such as 1%.");
  const amountTolerance = mt.amount_tolerance === undefined ? 100 : lira(mt.amount_tolerance, "matching.amount_tolerance");

  const od = doc.orders ?? {};
  if (!isObj(od)) throw new Error("orders is a map with link_days, payment_terms, deliver_to and notes.");
  keys(od, "orders", ["link_days", "payment_terms", "deliver_to", "notes"]);
  const linkDays = od.link_days === undefined ? 90 : days(od.link_days, "orders.link_days", 365);
  if (linkDays < 1) throw new Error("orders.link_days is how long the link a supplier gets works, 1 to 365 days.");

  const ex = doc.exports ?? {};
  if (!isObj(ex)) throw new Error("exports is a map with separator and decimal.");
  keys(ex, "exports", ["separator", "decimal"]);
  const separator = ex.separator === undefined ? ";" : ex.separator === "tab" ? "\t" : ex.separator;
  if (separator !== ";" && separator !== "," && separator !== "\t") throw new Error('exports.separator is ";", "," or tab.');
  const decimal = ex.decimal ?? ",";
  if (decimal !== "," && decimal !== ".") throw new Error('exports.decimal is "," or ".".');
  if (separator === decimal) throw new Error("exports.separator and exports.decimal must differ.");

  const people: Person[] = [];
  const ps = doc.people ?? {};
  if (!isObj(ps) || Object.keys(ps).length > 5000) throw new Error("people is a map of emails to { name, department, manager }.");
  for (const [who, v] of Object.entries(ps)) {
    const at = `people.${who}`;
    const e = email(who, at);
    const p = v ?? {};
    if (!isObj(p)) throw new Error(`${at} is a map with name, department and manager.`);
    keys(p, at, ["name", "department", "manager"]);
    const dept = optText(p.department, `${at}.department`, 32);
    if (dept && !departmentIds.includes(dept)) throw new Error(`${at}.department: ${dept} is not under departments.`);
    const manager = p.manager === undefined || p.manager === null ? null : email(p.manager, `${at}.manager`);
    if (manager === e) throw new Error(`${at}.manager is someone else.`);
    people.push({ email: e, name: optText(p.name, `${at}.name`, 120), department: dept, manager });
  }

  let hr: Config["hr"] = null;
  if (doc.hr !== undefined && doc.hr !== null) {
    if (!isObj(doc.hr)) throw new Error("hr is a map with url, token and every.");
    keys(doc.hr, "hr", ["url", "token", "every"]);
    const m = /^(\d{1,4})m$/.exec(String(doc.hr.every ?? "15m"));
    const every = m ? Number(m[1]) : NaN;
    if (!(every >= 5 && every <= 1440)) throw new Error("hr.every is how often people are read from HR, 5m to 1440m.");
    hr = { url: baseUrl(doc.hr.url, "hr.url"), token: doc.hr.token === undefined ? "PURCHASING_HR_TOKEN" : env(doc.hr.token, "hr.token"), everyMinutes: every };
  }

  let mail: Config["mail"] = null;
  if (doc.mail !== undefined && doc.mail !== null) {
    const m = doc.mail;
    if (!isObj(m)) throw new Error("mail is a map with host, port, security, user, password, from and reply_to.");
    keys(m, "mail", ["host", "port", "security", "user", "password", "from", "reply_to"]);
    const host = text(m.host, "mail.host", 253);
    const security = m.security ?? "starttls";
    if (security !== "tls" && security !== "starttls" && security !== "none") throw new Error("mail.security is tls, starttls or none.");
    const port = m.port === undefined ? (security === "tls" ? 465 : 587) : Number(m.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("mail.port is a port, such as 587.");
    if (security === "none" && host.includes(".") && !/^(localhost|127\.0\.0\.1)$/.test(host))
      throw new Error("mail.security none is only for a server inside the install (a host without dots); use starttls or tls.");
    mail = {
      host,
      port,
      security,
      user: optText(m.user, "mail.user", 254),
      password: m.password === undefined || m.password === null ? null : env(m.password, "mail.password"),
      from: email(m.from ?? company.email, "mail.from"),
      replyTo: m.reply_to === undefined || m.reply_to === null ? company.email : email(m.reply_to, "mail.reply_to"),
    };
  }

  return {
    timeZone,
    language: language as Language,
    company,
    currencies,
    kdvRates,
    numbers,
    categories,
    approvals: { rules, overBudget },
    budgets,
    matching: { priceTolerance, amountTolerance },
    orders: {
      linkDays,
      paymentDays: od.payment_terms === undefined ? 30 : days(od.payment_terms, "orders.payment_terms", 365),
      deliverTo: optText(od.deliver_to, "orders.deliver_to", 300),
      notes: optText(od.notes, "orders.notes", 1000),
    },
    exports: { separator, decimal },
    departments,
    people,
    hr,
    mail,
  };
}

/** Things to fix that do not stop the file from being applied. */
export function configWarnings(c: Config, environment: Record<string, string | undefined>, members: string[]): string[] {
  const w: string[] = [];
  if (c.hr && !environment[c.hr.token]) w.push(`hr: ${c.hr.token} is not set, so people and managers are not read from HR.`);
  if (c.mail?.password && !environment[c.mail.password]) w.push(`mail: ${c.mail.password} is not set; orders cannot be emailed until it is.`);
  if (!c.mail) w.push("mail is not set: orders are not emailed. Their link is shown to send by hand.");
  if (!c.hr && !c.people.length) w.push("people: nobody has a manager. Link HR under hr, or list people with their manager in the file.");
  if (!c.company.email) w.push("company.email is not set: orders carry no address for the supplier to reply to.");
  const known = c.departments.map((d) => d.id);
  if (!c.hr) {
    for (const [i, r] of c.approvals.rules.entries())
      for (const d of r.departments) if (!known.includes(d)) w.push(`approvals.rules[${i}]: the department ${d} is not under departments.`);
    for (const b of c.budgets) if (!known.includes(b.department)) w.push(`budgets.${b.id}: the department ${b.department} is not under departments.`);
  }
  for (const [i, r] of c.approvals.rules.entries())
    if (r.approver !== "manager" && r.approver !== "finance" && !members.includes(r.approver))
      w.push(`approvals.rules[${i}]: ${r.approver} is not a member of Purchasing yet; their steps wait until they are.`);
  return [...new Set(w)];
}

export interface ConfigFileState {
  path: string;
  /** When the file was last read and applied, or null if it never was. */
  appliedAt: string | null;
  /** Why the file on disk is not what is applied; the last good version stays until it is fixed. */
  error: string | null;
  /** Things to fix that did not stop the file from being applied. */
  warnings: string[];
}

/**
 * Reads the file now and whenever it changes (checked every `everyMs`, by size, time and content), and hands each new
 * version and its text to `apply`, which returns warnings or throws to refuse it. A file that cannot be read or applied
 * leaves the last good version in place. `stop()` ends the polling.
 */
export function watchConfig(
  path: string,
  apply: (config: Config, text: string) => string[],
  { everyMs = 60_000, onChange }: { everyMs?: number; onChange?: (state: ConfigFileState) => void } = {},
) {
  const state: ConfigFileState = { path, appliedAt: null, error: null, warnings: [] };
  let seen = "";
  const read = () => {
    let raw: string;
    let stamp: string;
    try {
      const st = statSync(path);
      raw = readFileSync(path, "utf8");
      stamp = `${st.size}:${st.mtimeMs}:${createHash("sha256").update(raw).digest("hex")}`;
    } catch (err) {
      const error = `Cannot read ${path}: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}`;
      if (state.error !== error) ((state.error = error), onChange?.(state));
      return;
    }
    if (stamp === seen) return;
    seen = stamp;
    try {
      state.warnings = apply(parseConfig(raw), raw);
      Object.assign(state, { appliedAt: new Date().toISOString(), error: null });
    } catch (err) {
      state.error = (err as Error).message;
    }
    onChange?.(state);
  };
  read();
  const timer = setInterval(read, everyMs);
  timer.unref();
  return { state, read, stop: () => clearInterval(timer) };
}
