// Starts the app on a random port for tests, with a fake of HR and of the mail server, and a token for each member so
// a test calls the API as that person.
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createAuth } from "@openasy/auth";
import { createApp, type AppOptions } from "./app.ts";
import { parseConfig } from "./config.ts";
import { openDb } from "./db.ts";
import { fakeMailer, HR_TOKEN, hrDepartment, hrEmployee, startFakes } from "./fakes.ts";
import { createFeed } from "./feed.ts";
import { createPurchasing } from "./purchasing.ts";
import { createReports } from "./reports.ts";
import type { Actor } from "./store.ts";

export const ADMIN_TOKEN = "test-admin-token";

/**
 * Members of the test install. Kerem asks for laptops (user, IT); Ali asks for office supplies (user, Sales); Murat is
 * their manager (user); Emily is the CFO and buys (editor); Fatma buys too (editor); Hakan reads everything (viewer);
 * Selin runs the install (admin).
 */
export const KEREM: Actor = { id: "user-kerem", name: "Kerem Öz", role: "user", email: "kerem@example.com" };
export const ALI: Actor = { id: "user-ali", name: "Ali Demir", role: "user", email: "ali@example.com" };
export const MURAT: Actor = { id: "user-murat", name: "Murat Aksoy", role: "user", email: "murat@example.com" };
export const EMILY: Actor = { id: "user-emily", name: "Emily Clark", role: "editor", email: "cfo@example.com" };
export const FATMA: Actor = { id: "user-fatma", name: "Fatma Şen", role: "editor", email: "fatma@example.com" };
export const HAKAN: Actor = { id: "user-hakan", name: "Hakan Yıldız", role: "viewer", email: "hakan@example.com" };
export const SELIN: Actor = { id: "user-selin", name: "Selin Aydın", role: "admin", email: "selin@example.com" };
export const MEMBERS = [KEREM, ALI, MURAT, EMILY, FATMA, HAKAN, SELIN];
export const tokenOf = (a: Actor) => `test-token-${a.id}`;

export const IBAN = "TR330006100519786457841326";

/** The settings file the tests start with: HR linked. FAKES is replaced with the fakes' address. */
export const SETTINGS = `
time_zone: Europe/Istanbul
language: en
company: { name: Example Teknoloji A.Ş., tax_number: "1234567890", email: satinalma@example.com }
currencies: [EUR]
categories:
  hardware: { name: Hardware, account: "255", to: assets }
  office: { name: Office supplies, account: "770.03", to: inventory }
  services: { name: Services, account: "770.04" }
approvals:
  rules:
    - { approver: manager }
    - { approver: finance, over: 50000 }
    - { approver: cfo@example.com, over: 250000 }
    - { approver: murat@example.com, categories: [hardware] }
  over_budget: finance
budgets:
  it-2026: { name: IT 2026, department: it, year: 2026, amount: 500000 }
  sales-2026: { name: Sales 2026, department: sales, year: 2026, amount: 100000 }
matching: { price_tolerance: 1%, amount_tolerance: 1.00 }
orders: { link_days: 90, payment_terms: 30d, deliver_to: "Kadıköy, İstanbul" }
mail: { host: mail, port: 25, security: none, from: satinalma@example.com }
hr: { url: FAKES/hr, token: HR_TOKEN }
`;

/** The settings without HR: people from the file. */
export const FILE_ONLY = `
language: tr
company: { name: Example A.Ş. }
departments: { it: IT, sales: Sales }
people:
  kerem@example.com: { name: Kerem Öz, department: it, manager: murat@example.com }
  ali@example.com: { name: Ali Demir, department: sales, manager: murat@example.com }
budgets:
  it-2026: { department: it, year: 2026, amount: 100000 }
`;

/** HR's people: Murat manages Kerem and Ali; Emily, Fatma and Hakan are in Finance. */
export function hrPeople() {
  const it = { id: "it", name: "IT" };
  const sales = { id: "sales", name: "Sales" };
  const finance = { id: "finance", name: "Finance" };
  const murat = { id: "e-murat", name: "Murat Aksoy" };
  return {
    departments: [hrDepartment("it", "IT"), hrDepartment("sales", "Sales"), hrDepartment("finance", "Finance")],
    employees: [
      hrEmployee({ id: "e-murat", name: "Murat Aksoy", workEmail: "murat@example.com", department: it, manager: { id: "e-emily", name: "Emily Clark" } }),
      hrEmployee({ id: "e-kerem", name: "Kerem Öz", workEmail: "kerem@example.com", department: it, manager: murat }),
      hrEmployee({ id: "e-ali", name: "Ali Demir", workEmail: "ali@example.com", department: sales, manager: murat }),
      hrEmployee({ id: "e-emily", name: "Emily Clark", workEmail: "cfo@example.com", department: finance }),
      hrEmployee({ id: "e-fatma", name: "Fatma Şen", workEmail: "fatma@example.com", department: finance, manager: { id: "e-emily", name: "Emily Clark" } }),
      hrEmployee({ id: "e-hakan", name: "Hakan Yıldız", workEmail: "hakan@example.com", department: finance, manager: { id: "e-emily", name: "Emily Clark" } }),
    ],
  };
}

/** A clock the test moves by hand: Monday 16 November 2026, 09:00 in Istanbul. */
export function fakeClock(start = Date.parse("2026-11-16T06:00:00Z")) {
  let t = start;
  return Object.assign(() => t, { advance: (ms: number) => void (t += ms), set: (ms: number) => void (t = ms) });
}

export async function startApp(opts: Partial<AppOptions> & { version?: string; settings?: string } = {}) {
  const fakes = await startFakes();
  Object.assign(fakes.state.hr, hrPeople());
  const mail = fakeMailer();
  const db = openDb(":memory:");
  const { settings = SETTINGS, version = "0.1.0", ...rest } = opts;
  const clock = fakeClock();
  let handler: RequestListener = (_req, res) => res.writeHead(503).end();
  const server: Server = createServer((req, res) => handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  const auth = createAuth({ db, product: "purchasing", productName: "OpenAsy Purchasing", origin: base, users: true, access: false });
  for (const m of MEMBERS)
    db.prepare("INSERT INTO auth_users (id, email, name, role, status, created_at) VALUES (?, ?, ?, ?, 'active', ?)").run(
      m.id,
      m.email,
      m.name,
      m.role,
      new Date().toISOString(),
    );
  const x = createPurchasing(db, { publicUrl: base, env: { HR_TOKEN }, clock, mailer: (c) => (c.mail ? mail.mailer : null) });
  const text = settings.replaceAll("FAKES", fakes.base);
  x.setConfig(parseConfig(text), text);
  await x.syncHr();
  const reports = createReports(x);
  const feed = createFeed(x);
  const testTokens = Object.fromEntries(MEMBERS.map((m) => [tokenOf(m), m]));
  handler = createApp({ db, purchasing: x, reports, feed, auth, adminToken: ADMIN_TOKEN, testTokens, version, ...rest });

  /** Calls the API as a member (or the admin token), with a JSON body. */
  const as = (who: Actor | "admin" | null) => async (method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (who) headers.authorization = `Bearer ${who === "admin" ? ADMIN_TOKEN : tokenOf(who)}`;
    const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
    const type = res.headers.get("content-type") ?? "";
    const data = type.includes("json") ? await res.json() : type.startsWith("text/") ? await res.text() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, body: data as any, headers: res.headers };
  };
  const close = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fakes.close();
  };
  return { db, x, reports, feed, auth, base, as, clock, fakes, mail, close };
}

export type TestApp = Awaited<ReturnType<typeof startApp>>;

/** A request of ten laptops (450,000 TL) or what is given, sent for approval by `who`. */
export async function sendRequest(app: TestApp, who: Actor, input: Record<string, unknown> = {}) {
  const r = await app.as(who)("POST", "/api/v1/requests", {
    title: "Ten laptops for the new engineers",
    category: "hardware",
    neededBy: "2026-12-01",
    lines: [{ description: "Laptop, 14 in, 32 GB", quantity: 10_000, unit: "pcs", unitPrice: 4_500_000, kdvRate: 20 }],
    ...input,
  });
  if (r.status !== 201) throw new Error(`request not created: ${JSON.stringify(r.body)}`);
  const s = await app.as(who)("POST", `/api/v1/requests/${r.body.id}/submit`);
  if (s.status !== 200) throw new Error(`request not sent: ${JSON.stringify(s.body)}`);
  return s.body;
}

/** A supplier, added by Fatma. */
export async function addSupplier(app: TestApp, input: Record<string, unknown> = {}) {
  const r = await app.as(FATMA)("POST", "/api/v1/suppliers", {
    name: "Bilişim Teknoloji A.Ş.",
    taxNumber: "1234567890",
    email: "satis@bilisim.example",
    iban: IBAN,
    paymentDays: 30,
    categories: ["hardware"],
    ...input,
  });
  if (r.status !== 201) throw new Error(`supplier not added: ${JSON.stringify(r.body)}`);
  return r.body;
}
