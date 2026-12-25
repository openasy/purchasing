import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OPENAPI_TEXT } from "../scripts/openapi.ts";
import { CALLS, extract, read } from "../scripts/siblings.ts";
import type { Actor } from "./store.ts";
import { ADMIN_TOKEN, ALI, EMILY, FATMA, HAKAN, IBAN, KEREM, MURAT, startApp, tokenOf, type TestApp } from "./test-app.ts";

// Contract tests (ADR 0024): every response the API sends must match openapi.json, and every operation is called.

type Spec = {
  info: { version: string };
  paths: Record<string, Record<string, { responses: Record<string, { $ref?: string; content?: Record<string, { schema: object }> }> }>>;
  components: { responses: Record<string, { content: Record<string, { schema: object }> }> };
};

const spec = JSON.parse(readFileSync(new URL("../openapi.json", import.meta.url), "utf8")) as Spec;
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

const ajv = new Ajv2020({ strict: false, validateFormats: false });
ajv.addSchema(spec, "openapi");

const docsDir = mkdtempSync(join(tmpdir(), "purchasing-docs-"));
writeFileSync(join(docsDir, "index.html"), "<!doctype html><title>API</title>");

let app: TestApp;
let base: string;
const covered = new Set<string>();

beforeAll(async () => {
  app = await startApp({ version, openapi: spec, docsDir });
  base = app.base;
});
afterAll(() => app.close());

const BINARY = ["application/pdf", "image/jpeg", "image/png"];

async function call(method: string, path: string, init: RequestInit = {}, concrete = path) {
  const res = await fetch(base + concrete, { ...init, method, redirect: "manual" });
  const operation = spec.paths[path]?.[method.toLowerCase()];
  expect(operation, `${method} ${path} is not in openapi.json`).toBeDefined();
  covered.add(`${method} ${path}`);
  const declared = operation!.responses[String(res.status)];
  expect(declared, `${method} ${concrete} answered ${res.status}, which openapi.json does not list`).toBeDefined();
  const shared = declared!.$ref?.split("/").pop();
  const response = shared ? spec.components.responses[shared]! : declared!;
  const at = shared
    ? `openapi#/components/responses/${shared}`
    : `openapi#/paths/${path.replaceAll("/", "~1").replaceAll("{", "%7B").replaceAll("}", "%7D")}/${method.toLowerCase()}/responses/${res.status}`;
  if (!response.content) {
    await res.arrayBuffer();
    expect(res.headers.get("content-length") ?? "0", `${method} ${path} ${res.status} should have no body`).toBe("0");
    return { res, body: undefined as any };
  }
  const type = res.headers.get("content-type")!.split(";")[0]!;
  expect(response.content?.[type], `${method} ${path} ${res.status} sent ${type}, which openapi.json does not list`).toBeDefined();
  if (BINARY.includes(type)) return { res, body: Buffer.from(await res.arrayBuffer()) as any };
  const body = type.endsWith("json") ? await res.json() : await res.text();
  const validate = ajv.getSchema(`${at}/content/${type.replace("/", "~1")}/schema`)!;
  expect(validate(body), `${method} ${concrete}: ${JSON.stringify(validate.errors)}`).toBe(true);
  return { res, body: body as any };
}

const as = (who: Actor | "admin" | null, b?: unknown) => ({
  headers: { ...(who && { authorization: `Bearer ${who === "admin" ? ADMIN_TOKEN : tokenOf(who)}` }), "content-type": "application/json" },
  ...(b !== undefined && { body: typeof b === "string" ? b : JSON.stringify(b) }),
});

describe("openapi.json", () => {
  it("is what scripts/openapi.ts writes, with the version of this release", () => {
    expect(readFileSync(new URL("../openapi.json", import.meta.url), "utf8")).toBe(OPENAPI_TEXT);
    expect(spec.info.version).toBe(version);
  });

  it("is served with the running version and the sign-in routes", async () => {
    const served = (await (await fetch(`${base}/api/openapi.json`)).json()) as Spec;
    expect(served.info.version).toBe(version);
    expect(Object.keys(served.paths).filter((p) => !p.startsWith("/api/v1/auth/"))).toEqual(Object.keys(spec.paths));
    expect(served.paths["/api/v1/auth/login"]).toBeDefined();
  });

  it("serves the API reference at /api/docs/", async () => {
    expect((await fetch(`${base}/api/docs`, { redirect: "manual" })).headers.get("location")).toBe("/api/docs/");
    expect((await fetch(`${base}/api/docs/`)).headers.get("content-type")).toContain("text/html");
  });
});

describe("the other products' contracts", () => {
  // siblings.json is what the fakes answer with. Where HR is checked out next to this one, it must be what its
  // openapi.json says now.
  const here = existsSync(new URL("../../hr/openapi.json", import.meta.url));
  it.skipIf(!here)("siblings.json is what HR's openapi.json says", () => {
    const copy = JSON.parse(readFileSync(new URL("./siblings.json", import.meta.url), "utf8")) as Record<string, unknown>;
    for (const [product, calls] of Object.entries(CALLS)) expect(copy[product], `${product}: run npm run siblings`).toEqual(extract(read(product), calls));
  });
});

describe("responses match openapi.json", () => {
  it("product, settings and lists", async () => {
    await call("GET", "/api/v1/version");
    for (const p of ["/api/v1/products", "/api/v1/me", "/api/v1/summary", "/api/v1/choices"]) {
      await call("GET", p, as(KEREM));
      await call("GET", p, {});
    }
    await call("GET", "/api/v1/summary", as(HAKAN));
    await call("GET", "/api/v1/me", as("admin"));
    for (const p of [
      "/api/v1/settings",
      "/api/v1/integrations",
      "/api/v1/people",
      "/api/v1/budgets",
      "/api/v1/rfqs",
      "/api/v1/invoices",
      "/api/v1/payments",
      "/api/v1/suppliers",
      "/api/v1/reports/spend",
      "/api/v1/reports/suppliers",
      "/api/v1/received",
    ]) {
      await call("GET", p, as(HAKAN));
      await call("GET", p, as(KEREM));
    }
    await call("GET", "/api/v1/budgets", as(HAKAN), "/api/v1/budgets?year=26");
    await call("GET", "/api/v1/rfqs", as(HAKAN), "/api/v1/rfqs?state=x");
    await call("GET", "/api/v1/invoices", as(HAKAN), "/api/v1/invoices?state=x");
    await call("GET", "/api/v1/payments", as(HAKAN), "/api/v1/payments?due=soon");
    await call("GET", "/api/v1/suppliers", as(HAKAN), "/api/v1/suppliers?state=x");
    await call("GET", "/api/v1/reports/spend", as(HAKAN), "/api/v1/reports/spend?by=colour");
    await call("GET", "/api/v1/reports/prices", as(HAKAN), "/api/v1/reports/prices?q=a");
    await call("GET", "/api/v1/received", as(HAKAN), "/api/v1/received?after=-1");
    await call("GET", "/api/v1/requests", as(KEREM), "/api/v1/requests?scope=all");
    await call("GET", "/api/v1/requests", as(KEREM), "/api/v1/requests?scope=x");
    await call("GET", "/api/v1/orders", as(KEREM), "/api/v1/orders?state=x");
    await call("GET", "/healthz");
    await call("GET", "/readyz");
    await call("GET", "/metrics");
  });

  it("a request from asking to paying", async () => {
    // Suppliers.
    const s = await call(
      "POST",
      "/api/v1/suppliers",
      as(FATMA, { name: "Bilişim Teknoloji A.Ş.", taxNumber: "1234567890", email: "satis@bilisim.example", iban: IBAN }),
    );
    const other = await call("POST", "/api/v1/suppliers", as(FATMA, { name: "Delta Ağ Sistemleri A.Ş.", taxNumber: "2345678909" }));
    await call("POST", "/api/v1/suppliers", as(FATMA, { name: "Again", taxNumber: "1234567890" }));
    await call("POST", "/api/v1/suppliers", as(FATMA, "{"));
    await call("POST", "/api/v1/suppliers", as(KEREM, { name: "x" }));
    await call(
      "PATCH",
      "/api/v1/suppliers/{id}",
      as(FATMA, { contacts: [{ name: "Murat Yılmaz", email: "murat@bilisim.example" }] }),
      `/api/v1/suppliers/${s.body.id}`,
    );
    await call("PATCH", "/api/v1/suppliers/{id}", as(FATMA, { state: "paused" }), `/api/v1/suppliers/${s.body.id}`);
    await call("PATCH", "/api/v1/suppliers/{id}", as(FATMA, {}), "/api/v1/suppliers/nope");
    await call("GET", "/api/v1/suppliers/{id}", as(HAKAN), `/api/v1/suppliers/${s.body.id}`);
    await call("GET", "/api/v1/suppliers/{id}", as(HAKAN), "/api/v1/suppliers/nope");
    await call("POST", "/api/v1/suppliers/import", as(FATMA, { csv: "name;vkn\nOfis Dünyası;3456789014\n" }));
    await call("POST", "/api/v1/suppliers/import", as(FATMA, { csv: "x\n" }));
    const pdf = new Uint8Array(Buffer.from("%PDF-1.4\n%%EOF\n"));
    const auth = { authorization: `Bearer ${tokenOf(FATMA)}` };
    const doc = await call(
      "POST",
      "/api/v1/suppliers/{id}/documents",
      { headers: auth, body: pdf },
      `/api/v1/suppliers/${s.body.id}/documents?name=Contract&kind=contract`,
    );
    await call(
      "POST",
      "/api/v1/suppliers/{id}/documents",
      { headers: auth, body: new Uint8Array(Buffer.from("<html>")) },
      `/api/v1/suppliers/${s.body.id}/documents?name=x`,
    );
    await call("POST", "/api/v1/suppliers/{id}/documents", { headers: auth, body: pdf }, `/api/v1/suppliers/${s.body.id}/documents?name=x&kind=poem`);
    await call(
      "POST",
      "/api/v1/suppliers/{id}/documents",
      { headers: auth, body: new Uint8Array(11 * 1024 * 1024) },
      `/api/v1/suppliers/${s.body.id}/documents?name=x`,
    );
    const docId = doc.body.documents[0].id;
    await call("GET", "/api/v1/suppliers/{id}/documents/{doc}", as(HAKAN), `/api/v1/suppliers/${s.body.id}/documents/${docId}`);
    await call("GET", "/api/v1/suppliers/{id}/documents/{doc}", as(HAKAN), `/api/v1/suppliers/${s.body.id}/documents/nope`);
    await call("DELETE", "/api/v1/suppliers/{id}/documents/{doc}", as(FATMA), `/api/v1/suppliers/${s.body.id}/documents/${docId}`);
    await call("DELETE", "/api/v1/suppliers/{id}/documents/{doc}", as(FATMA), `/api/v1/suppliers/${s.body.id}/documents/${docId}`);

    // A request, changed, sent and approved.
    const line = { description: "Laptop, 14 in, 32 GB", quantity: 10_000, unit: "pcs", unitPrice: 4_500_000, kdvRate: 20 };
    const r = await call("POST", "/api/v1/requests", as(KEREM, { title: "Laptops", category: "hardware", supplier: s.body.id, lines: [line] }));
    await call("POST", "/api/v1/requests", as(KEREM, { title: "Laptops", category: "cars", lines: [line] }));
    await call(
      "POST",
      "/api/v1/requests",
      as("admin", { title: "Toner", category: "office", department: "sales", externalId: "x-1", submit: true, lines: [line] }),
    );
    await call("POST", "/api/v1/requests", as("admin", { title: "Toner", category: "office", department: "sales", externalId: "x-1", lines: [line] }));
    await call("POST", "/api/v1/requests/plan", as(KEREM, { category: "hardware", lines: [line] }));
    await call("POST", "/api/v1/requests/plan", as(KEREM, { category: "hardware", lines: [] }));
    const rid = r.body.id;
    await call("PATCH", "/api/v1/requests/{id}", as(KEREM, { reason: "New engineers" }), `/api/v1/requests/${rid}`);
    await call("PATCH", "/api/v1/requests/{id}", as(ALI, { reason: "x" }), `/api/v1/requests/${rid}`);
    await call("GET", "/api/v1/requests/{id}", as(KEREM), `/api/v1/requests/${rid}`);
    await call("GET", "/api/v1/requests/{id}", as(ALI), `/api/v1/requests/${rid}`);
    const draft = await call(
      "POST",
      "/api/v1/requests",
      as(KEREM, { title: "Mouse", category: "hardware", lines: [{ ...line, quantity: 1000, unitPrice: 50_000 }] }),
    );
    await call("DELETE", "/api/v1/requests/{id}", as(KEREM), `/api/v1/requests/${draft.body.id}`);
    await call("DELETE", "/api/v1/requests/{id}", as(KEREM), `/api/v1/requests/${draft.body.id}`);
    await call("POST", "/api/v1/requests/{id}/submit", as(KEREM), `/api/v1/requests/${rid}/submit`);
    await call("POST", "/api/v1/requests/{id}/submit", as(KEREM), `/api/v1/requests/${rid}/submit`);
    await call("POST", "/api/v1/requests/{id}/approve", as(KEREM, {}), `/api/v1/requests/${rid}/approve`);
    await call("POST", "/api/v1/requests/{id}/reject", as(MURAT, {}), `/api/v1/requests/${rid}/reject`);
    await call("POST", "/api/v1/requests/{id}/return", as(MURAT, { comment: "Eight" }), `/api/v1/requests/${rid}/return`);
    await call("POST", "/api/v1/requests/{id}/submit", as(KEREM), `/api/v1/requests/${rid}/submit`);
    await call("POST", "/api/v1/requests/{id}/reassign", as(FATMA, { to: "nobody@example.com" }), `/api/v1/requests/${rid}/reassign`);
    await call("POST", "/api/v1/requests/{id}/reassign", as(FATMA, { to: "hakan@example.com", comment: "Murat is away" }), `/api/v1/requests/${rid}/reassign`);
    await call("POST", "/api/v1/requests/{id}/approve", as(HAKAN, {}), `/api/v1/requests/${rid}/approve`);
    await call("POST", "/api/v1/requests/{id}/approve", as(FATMA, {}), `/api/v1/requests/${rid}/approve`);
    await call("POST", "/api/v1/requests/{id}/approve", as(EMILY, {}), `/api/v1/requests/${rid}/approve`);
    await call("POST", "/api/v1/requests/{id}/approve", as(MURAT, {}), `/api/v1/requests/${rid}/approve`);
    await call("GET", "/api/v1/requests", as(EMILY), "/api/v1/requests?scope=decided");
    await call("GET", "/api/v1/requests", as(HAKAN), "/api/v1/requests?scope=all&state=approved&q=lap");
    const toCancel = await call(
      "POST",
      "/api/v1/requests",
      as(KEREM, { title: "Cable", category: "hardware", lines: [{ ...line, quantity: 1000, unitPrice: 10_000 }] }),
    );
    await call("POST", "/api/v1/requests/{id}/cancel", as(KEREM, {}), `/api/v1/requests/${toCancel.body.id}/cancel`);
    await call("POST", "/api/v1/requests/{id}/cancel", as(KEREM, {}), `/api/v1/requests/${toCancel.body.id}/cancel`);

    // Quotes, and the order from the one picked.
    const rfq = await call("POST", "/api/v1/rfqs", as(FATMA, { request: rid, suppliers: [s.body.id], due: "2026-11-20" }));
    await call("POST", "/api/v1/rfqs", as(FATMA, { request: rid, suppliers: [s.body.id] }));
    await call("POST", "/api/v1/rfqs/{id}/suppliers", as(FATMA, { supplier: other.body.id }), `/api/v1/rfqs/${rfq.body.id}/suppliers`);
    await call("POST", "/api/v1/rfqs/{id}/suppliers", as(FATMA, { supplier: "nope" }), `/api/v1/rfqs/${rfq.body.id}/suppliers`);
    const lineId = rfq.body.lines[0].id;
    await call(
      "POST",
      "/api/v1/rfqs/{id}/quotes",
      as(FATMA, { supplier: s.body.id, prices: [{ line: lineId, unitPrice: 4_450_000 }], deliveryDays: 3 }),
      `/api/v1/rfqs/${rfq.body.id}/quotes`,
    );
    await call("POST", "/api/v1/rfqs/{id}/quotes", as(FATMA, { supplier: s.body.id, prices: [] }), `/api/v1/rfqs/${rfq.body.id}/quotes`);
    await call("GET", "/api/v1/rfqs/{id}", as(HAKAN), `/api/v1/rfqs/${rfq.body.id}`);
    await call("GET", "/api/v1/rfqs/{id}", as(HAKAN), "/api/v1/rfqs/nope");
    await call("POST", "/api/v1/rfqs/{id}/award", as(FATMA, { supplier: other.body.id }), `/api/v1/rfqs/${rfq.body.id}/award`);
    const o = await call("POST", "/api/v1/rfqs/{id}/award", as(FATMA, { supplier: s.body.id }), `/api/v1/rfqs/${rfq.body.id}/award`);
    await call("POST", "/api/v1/rfqs/{id}/cancel", as(FATMA), `/api/v1/rfqs/${rfq.body.id}/cancel`);
    const oid = o.body.id;
    await call("POST", "/api/v1/orders", as(FATMA, { request: rid }));
    await call("POST", "/api/v1/orders", as(FATMA, { request: "nope" }));
    await call("PATCH", "/api/v1/orders/{id}", as(FATMA, { expected: "2026-11-23", notes: "Call before" }), `/api/v1/orders/${oid}`);
    await call("PATCH", "/api/v1/orders/{id}", as(FATMA, { prices: [{ line: o.body.lines[0].id, unitPrice: 9_000_000 }] }), `/api/v1/orders/${oid}`);
    await call("GET", "/api/v1/orders/{id}", as(KEREM), `/api/v1/orders/${oid}`);
    await call("GET", "/api/v1/orders/{id}", as(ALI), `/api/v1/orders/${oid}`);
    await call("GET", "/api/v1/orders/{id}/pdf", as(KEREM), `/api/v1/orders/${oid}/pdf?lang=de`);
    await call("GET", "/api/v1/orders/{id}/pdf", as(KEREM), `/api/v1/orders/${oid}/pdf?lang=fr`);
    await call("POST", "/api/v1/orders/{id}/receipts", as(FATMA, { lines: [{ line: o.body.lines[0].id, quantity: 1000 }] }), `/api/v1/orders/${oid}/receipts`);
    const sent = await call("POST", "/api/v1/orders/{id}/send", as(FATMA, {}), `/api/v1/orders/${oid}/send`);
    await call("POST", "/api/v1/orders/{id}/send", as(FATMA, { email: "not-an-email" }), `/api/v1/orders/${oid}/send`);
    const token = sent.body.link.split("/po/")[1];
    await call("GET", "/api/v1/shared/orders/{token}", {}, `/api/v1/shared/orders/${token}`);
    await call("GET", "/api/v1/shared/orders/{token}", {}, "/api/v1/shared/orders/nope");
    await call("GET", "/api/v1/shared/orders/{token}/pdf", {}, `/api/v1/shared/orders/${token}/pdf`);
    await call("GET", "/api/v1/shared/orders/{token}/pdf", {}, `/api/v1/shared/orders/${token}/pdf?lang=x`);
    await call("GET", "/api/v1/shared/orders/{token}/pdf", {}, "/api/v1/shared/orders/nope/pdf");
    await call("POST", "/api/v1/shared/orders/{token}/acknowledge", as(null, { expected: "2026-11-24" }), `/api/v1/shared/orders/${token}/acknowledge`);
    await call("POST", "/api/v1/shared/orders/{token}/acknowledge", as(null, { expected: "2020-01-01" }), `/api/v1/shared/orders/${token}/acknowledge`);
    await call("POST", "/api/v1/shared/orders/{token}/acknowledge", as(null, {}), "/api/v1/shared/orders/nope/acknowledge");
    await call("GET", "/api/v1/orders", as(HAKAN), "/api/v1/orders?state=open,late");
    await call("GET", "/api/v1/orders", as(KEREM));

    // Received in part; an invoice held, then matched; paid.
    const ol = o.body.lines[0].id;
    await call(
      "POST",
      "/api/v1/orders/{id}/receipts",
      as(KEREM, { lines: [{ line: ol, quantity: 6000, serials: ["SN1"] }] }),
      `/api/v1/orders/${oid}/receipts`,
    );
    await call("POST", "/api/v1/orders/{id}/receipts", as(ALI, { lines: [{ line: ol, quantity: 1000 }] }), `/api/v1/orders/${oid}/receipts`);
    await call("POST", "/api/v1/orders/{id}/receipts", as(FATMA, { lines: [{ line: ol, quantity: 9000 }] }), `/api/v1/orders/${oid}/receipts`);
    const inv = await call(
      "POST",
      "/api/v1/invoices",
      as(FATMA, { order: oid, number: "BT-1", date: "2026-11-16", lines: [{ line: ol, quantity: 10_000, unitPrice: 4_450_000 }] }),
    );
    await call("POST", "/api/v1/invoices", as(FATMA, { order: oid, number: "BT-1", date: "2026-11-16" }));
    await call("POST", "/api/v1/invoices", as(FATMA, { order: oid, number: "BT-2", date: "16.11.2026" }));
    await call("POST", "/api/v1/invoices", as(FATMA, { order: "nope", number: "BT-3", date: "2026-11-16" }));
    await call("GET", "/api/v1/invoices/{id}", as(HAKAN), `/api/v1/invoices/${inv.body.id}`);
    await call("GET", "/api/v1/invoices/{id}", as(HAKAN), "/api/v1/invoices/nope");
    await call("POST", "/api/v1/invoices/{id}/approve", as(FATMA, {}), `/api/v1/invoices/${inv.body.id}/approve`);
    await call("POST", "/api/v1/invoices/{id}/approve", as(FATMA, { note: "Paying for what came" }), `/api/v1/invoices/${inv.body.id}/approve`);
    await call("POST", "/api/v1/invoices/{id}/approve", as(FATMA, { note: "Again" }), `/api/v1/invoices/${inv.body.id}/approve`);
    await call("POST", "/api/v1/orders/{id}/receipts", as(FATMA, { lines: [{ line: ol, quantity: 4000 }] }), `/api/v1/orders/${oid}/receipts`);
    const extra = await call(
      "POST",
      "/api/v1/invoices",
      as(FATMA, { order: oid, number: "BT-4", date: "2026-11-16", lines: [{ line: ol, quantity: 1000, unitPrice: 4_450_000 }] }),
    );
    await call("POST", "/api/v1/invoices/{id}/reject", as(FATMA, { note: "Billed twice" }), `/api/v1/invoices/${extra.body.id}/reject`);
    await call("POST", "/api/v1/invoices/{id}/reject", as(FATMA, { note: "Again" }), `/api/v1/invoices/${extra.body.id}/reject`);
    await call("GET", "/api/v1/payments", as(HAKAN), "/api/v1/payments?due=2026-12-31");
    await call("GET", "/api/v1/payments/file", as(FATMA), `/api/v1/payments/file?invoices=${inv.body.id}`);
    await call("GET", "/api/v1/payments/file", as(FATMA), "/api/v1/payments/file?due=x");
    await call("POST", "/api/v1/payments/paid", as(FATMA, { invoices: [inv.body.id], paidOn: "2026-12-15" }));
    await call("POST", "/api/v1/payments/paid", as(FATMA, { invoices: [inv.body.id] }));
    await call("POST", "/api/v1/payments/paid", as(FATMA, { invoices: [] }));
    await call("POST", "/api/v1/orders/{id}/close", as(FATMA, { reason: "All here" }), `/api/v1/orders/${oid}/close`);
    await call("POST", "/api/v1/orders/{id}/close", as(FATMA, {}), `/api/v1/orders/${oid}/close`);
    await call("POST", "/api/v1/orders/{id}/cancel", as(FATMA, { reason: "x" }), `/api/v1/orders/${oid}/cancel`);
    await call("GET", "/api/v1/orders/{id}", as(HAKAN), `/api/v1/orders/${oid}`);

    // A second order, cancelled.
    const r2 = await call(
      "POST",
      "/api/v1/requests",
      as(ALI, { title: "Paper", category: "office", supplier: s.body.id, submit: true, lines: [{ ...line, quantity: 40_000, unitPrice: 18_500 }] }),
    );
    await call("POST", "/api/v1/requests/{id}/approve", as(MURAT, {}), `/api/v1/requests/${r2.body.id}/approve`);
    const o2 = await call("POST", "/api/v1/orders", as(FATMA, { request: r2.body.id }));
    await call("POST", "/api/v1/orders/{id}/cancel", as(FATMA, { reason: "Wrong paper" }), `/api/v1/orders/${o2.body.id}/cancel`);
    await call("PATCH", "/api/v1/orders/{id}", as(FATMA, { notes: "x" }), `/api/v1/orders/${o2.body.id}`);
    await call("POST", "/api/v1/orders/{id}/send", as(FATMA, {}), `/api/v1/orders/${o2.body.id}/send`);

    // Reports, exports and what Inventory and Assets read.
    for (const by of ["supplier", "department", "category", "month"]) await call("GET", "/api/v1/reports/spend", as(HAKAN), `/api/v1/reports/spend?by=${by}`);
    await call("GET", "/api/v1/reports/prices", as(HAKAN), "/api/v1/reports/prices?q=laptop");
    await call("GET", "/api/v1/reports/suppliers", as(HAKAN));
    for (const kind of ["requests", "orders", "invoices", "suppliers", "x"]) await call("GET", "/api/v1/exports/{kind}", as(HAKAN), `/api/v1/exports/${kind}`);
    await call("GET", "/api/v1/received", as(HAKAN), "/api/v1/received?kind=asset&after=0&limit=10");
    await call("GET", "/api/v1/suppliers/{id}", as(HAKAN), `/api/v1/suppliers/${s.body.id}`);
    await call("GET", "/api/v1/summary", as(FATMA));
    await call("GET", "/api/v1/requests/{id}", as(HAKAN), `/api/v1/requests/${rid}`);
  });

  it("calls every operation in openapi.json", () => {
    const all = Object.entries(spec.paths).flatMap(([p, ops]) => Object.keys(ops).map((m) => `${m.toUpperCase()} ${p}`));
    expect(all.filter((o) => !covered.has(o))).toEqual([]);
    expect(app.fakes.state.problems).toEqual([]);
  });
});
