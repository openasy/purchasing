import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addSupplier, ALI, EMILY, FATMA, FILE_ONLY, HAKAN, IBAN, KEREM, MURAT, sendRequest, SELIN, startApp, type TestApp } from "./test-app.ts";

let app: TestApp;
beforeEach(async () => {
  app = await startApp();
});
afterEach(() => app.close());

const as = (who: Parameters<TestApp["as"]>[0]) => app.as(who);

/** Kerem's laptops, approved by everyone the file names, and a supplier for them. */
async function approvedLaptops() {
  const r = await sendRequest(app, KEREM);
  await as(MURAT)("POST", `/api/v1/requests/${r.id}/approve`, {});
  await as(FATMA)("POST", `/api/v1/requests/${r.id}/approve`, {});
  const done = await as(EMILY)("POST", `/api/v1/requests/${r.id}/approve`, { comment: "For the January joiners." });
  expect(done.body.state).toBe("approved");
  const s = await addSupplier(app);
  return { r: done.body, s };
}

/** An order for the laptops, sent to the supplier; returns it and the supplier's link token. */
async function sentOrder() {
  const { r, s } = await approvedLaptops();
  const o = await as(FATMA)("POST", "/api/v1/orders", { request: r.id, supplier: s.id, expected: "2026-11-23" });
  expect(o.status).toBe(201);
  const sent = await as(FATMA)("POST", `/api/v1/orders/${o.body.id}/send`, {});
  expect(sent.status).toBe(200);
  return { r, s, o: sent.body.order, link: sent.body.link as string, token: (sent.body.link as string).split("/po/")[1]! };
}

describe("requests and who approves them", () => {
  it("plans the steps from the file: manager, finance over 50,000, the CFO over 250,000, the same person once", async () => {
    const r = await sendRequest(app, KEREM);
    expect(r.number).toBe("PR-2026-0001");
    expect(r.state).toBe("pending");
    expect(r.department).toEqual({ id: "it", name: "IT" });
    expect(r.budget).toMatchObject({ id: "it-2026", remaining: 500_000_00 });
    expect(r.net).toBe(450_000_00);
    expect(r.kdv).toBe(90_000_00);
    // Murat is named twice (manager, hardware); he approves once.
    expect(r.steps.map((s: { kind: string; approver: string | null }) => [s.kind, s.approver])).toEqual([
      ["manager", "murat@example.com"],
      ["finance", null],
      ["member", "cfo@example.com"],
    ]);
    expect(r.waitingFor).toBe("murat@example.com");
  });

  it("says who would approve before a request is sent", async () => {
    const plan = await as(KEREM)("POST", "/api/v1/requests/plan", {
      category: "hardware",
      lines: [{ description: "Laptop", quantity: 12_000, unitPrice: 4_500_000 }],
    });
    expect(plan.body).toMatchObject({
      netTry: 540_000_00,
      department: { id: "it" },
      budget: { id: "it-2026", remaining: 500_000_00 },
      overBudget: { remaining: 500_000_00 },
    });
    expect(plan.body.steps.map((s: { approverName: string | null }) => s.approverName)).toEqual(["Murat Aksoy", null, "Emily Clark"]);
    expect(plan.body.steps[1].why).toBe("Finance (over 50000.00 TRY).");
  });

  it("goes step by step; nobody approves their own request or decides out of turn", async () => {
    const r = await sendRequest(app, KEREM);
    expect((await as(KEREM)("POST", `/api/v1/requests/${r.id}/approve`, {})).status).toBe(403);
    expect((await as(FATMA)("POST", `/api/v1/requests/${r.id}/approve`, {})).status).toBe(403);
    expect((await as(MURAT)("POST", `/api/v1/requests/${r.id}/approve`, {})).body.waitingFor).toBe("finance");
    // Emily is the CFO step after finance, so she does not take the finance step too.
    expect((await as(EMILY)("POST", `/api/v1/requests/${r.id}/approve`, {})).status).toBe(403);
    expect((await as(FATMA)("POST", `/api/v1/requests/${r.id}/approve`, {})).body.waitingFor).toBe("cfo@example.com");
    const toApprove = await as(EMILY)("GET", "/api/v1/requests?scope=approve");
    expect(toApprove.body.requests.map((x: { id: string }) => x.id)).toEqual([r.id]);
    const done = await as(EMILY)("POST", `/api/v1/requests/${r.id}/approve`, {});
    expect(done.body.state).toBe("approved");
    expect(done.body.history.map((h: { action: string }) => h.action)).toEqual(["created", "submitted", "approved", "approved", "approved"]);
  });

  it("is seen by the requester, its approvers and viewers only", async () => {
    const r = await sendRequest(app, KEREM);
    expect((await as(ALI)("GET", `/api/v1/requests/${r.id}`)).status).toBe(404);
    expect((await as(MURAT)("GET", `/api/v1/requests/${r.id}`)).status).toBe(200);
    expect((await as(HAKAN)("GET", `/api/v1/requests/${r.id}`)).status).toBe(200);
    expect((await as(ALI)("GET", "/api/v1/requests?scope=all")).status).toBe(403);
    expect((await as(HAKAN)("GET", "/api/v1/requests?scope=all")).body.requests).toHaveLength(1);
  });

  it("goes back to draft when sent back, and a new round starts when it is sent again", async () => {
    const r = await sendRequest(app, KEREM);
    expect((await as(MURAT)("POST", `/api/v1/requests/${r.id}/return`, {})).status).toBe(422);
    const back = await as(MURAT)("POST", `/api/v1/requests/${r.id}/return`, { comment: "Eight is enough" });
    expect(back.body.state).toBe("draft");
    const changed = await as(KEREM)("PATCH", `/api/v1/requests/${r.id}`, {
      lines: [{ description: "Laptop, 14 in, 32 GB", quantity: 8000, unit: "pcs", unitPrice: 4_500_000, kdvRate: 20 }],
    });
    expect(changed.body.net).toBe(360_000_00);
    const again = await as(KEREM)("POST", `/api/v1/requests/${r.id}/submit`);
    expect(again.body.round).toBe(2);
    expect(again.body.steps.every((s: { state: string }) => s.state === "pending" || s.state === "waiting")).toBe(true);
    const rejected = await as(MURAT)("POST", `/api/v1/requests/${r.id}/reject`, { comment: "Not this quarter" });
    expect(rejected.body.state).toBe("rejected");
  });

  it("needs finance too when a request is over its budget's remaining amount", async () => {
    await app.close();
    app = await startApp({ settings: FILE_ONLY });
    const small = { category: "office", lines: [{ description: "Chairs", quantity: 1000, unit: "pcs", unitPrice: 4_000_000, kdvRate: 20 }] };
    for (let i = 0; i < 2; i++) {
      const r = await sendRequest(app, KEREM, small);
      expect(r.steps).toHaveLength(1);
      await as(MURAT)("POST", `/api/v1/requests/${r.id}/approve`, {});
    }
    const third = await sendRequest(app, KEREM, { ...small, lines: [{ description: "Desk", quantity: 1000, unit: "pcs", unitPrice: 3_000_000, kdvRate: 20 }] });
    expect(third.overBudget).toEqual({ budget: "it-2026", remaining: 20_000_00 });
    expect(third.steps.map((s: { kind: string }) => s.kind)).toEqual(["manager", "finance"]);
    expect(third.steps[1].why).toContain("Over the budget it-2026");
    const budgets = await as(HAKAN)("GET", "/api/v1/budgets?year=2026");
    expect(budgets.body.budgets[0]).toMatchObject({ amount: 100_000_00, committed: 80_000_00, pending: 30_000_00, spent: 0, remaining: 20_000_00 });
  });

  it("takes a request in another currency at the rate it gives", async () => {
    const r = await as(KEREM)("POST", "/api/v1/requests", {
      title: "Licence",
      category: "services",
      currency: "EUR",
      rate: "48.2150",
      lines: [{ description: "Design tool, yearly", quantity: 1000, unit: "licence", unitPrice: 120_000, kdvRate: 20 }],
    });
    expect(r.body).toMatchObject({ currency: "EUR", rate: "48.2150", net: 120_000, netTry: 5_785_800 });
    expect((await as(KEREM)("POST", "/api/v1/requests", { title: "x", category: "services", currency: "GBP", lines: r.body.lines })).status).toBe(422);
  });

  it("takes a request from another product once, by its external id", async () => {
    const input = {
      title: "Reorder: toner",
      category: "office",
      department: "sales",
      source: "inventory",
      externalId: "inv-reorder-17",
      lines: [{ description: "Toner", quantity: 4000, unitPrice: 320_000 }],
    };
    const first = await as("admin")("POST", "/api/v1/requests", input);
    expect(first.status).toBe(201);
    const again = await as("admin")("POST", "/api/v1/requests", input);
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(first.body.id);
  });

  it("refuses what it does not take", async () => {
    const bad = (b: unknown) => as(KEREM)("POST", "/api/v1/requests", b);
    expect((await bad({ title: "x", category: "cars", lines: [{ description: "a", quantity: 1000, unitPrice: 1 }] })).status).toBe(422);
    expect((await bad({ title: "x", category: "office", lines: [] })).status).toBe(422);
    expect((await bad({ title: "x", category: "office", lines: [{ description: "a", quantity: 0, unitPrice: 1 }] })).status).toBe(422);
    expect((await bad({ title: "x", category: "office", lines: [{ description: "a", quantity: 1000, unitPrice: 1, kdvRate: 18 }] })).status).toBe(422);
    expect((await bad({ title: "x", category: "office", wat: 1, lines: [] })).body.detail).toContain("unknown wat");
  });
});

describe("quotes", () => {
  it("asks a few suppliers, compares their quotes and orders from one at its prices", async () => {
    const { r, s } = await approvedLaptops();
    const other = await addSupplier(app, { name: "Delta Ağ Sistemleri A.Ş.", taxNumber: "2345678909", email: "teklif@delta.example" });
    const rfq = await as(FATMA)("POST", "/api/v1/rfqs", { request: r.id, suppliers: [s.id, other.id], due: "2026-11-20" });
    expect(rfq.status).toBe(201);
    expect(rfq.body.number).toBe("RFQ-2026-0001");
    const line = r.lines[0].id;
    await as(FATMA)("POST", `/api/v1/rfqs/${rfq.body.id}/quotes`, { supplier: s.id, prices: [{ line, unitPrice: 4_390_000 }], deliveryDays: 3 });
    const both = await as(FATMA)("POST", `/api/v1/rfqs/${rfq.body.id}/quotes`, {
      supplier: other.id,
      prices: [{ line, unitPrice: 4_150_000 }],
      deliveryDays: 5,
    });
    expect(both.body.lowest).toBe(other.id);
    expect(both.body.quotes).toBe(2);
    const o = await as(FATMA)("POST", `/api/v1/rfqs/${rfq.body.id}/award`, { supplier: other.id });
    expect(o.status).toBe(201);
    expect(o.body).toMatchObject({ number: "PO-2026-0001", state: "draft", net: 415_000_00, expected: "2026-11-21", supplier: { id: other.id } });
    expect((await as(HAKAN)("GET", `/api/v1/rfqs/${rfq.body.id}`)).body).toMatchObject({ state: "awarded", order: { number: "PO-2026-0001" } });
    expect((await as(HAKAN)("GET", `/api/v1/requests/${r.id}`)).body.state).toBe("ordered");
  });
});

describe("orders", () => {
  it("is made from an approved request only, within what was approved", async () => {
    const pending = await sendRequest(app, KEREM);
    const s = await addSupplier(app);
    expect((await as(FATMA)("POST", "/api/v1/orders", { request: pending.id, supplier: s.id })).status).toBe(409);
    expect((await as(FATMA)("POST", "/api/v1/orders", { request: "PR-2026-0099", supplier: s.id })).status).toBe(404);
  });

  it("refuses an order over the approved amount, and a blocked supplier", async () => {
    const { r, s } = await approvedLaptops();
    const line = r.lines[0].id;
    const over = await as(FATMA)("POST", "/api/v1/orders", { request: r.id, supplier: s.id, prices: [{ line, unitPrice: 4_600_000 }] });
    expect(over.status).toBe(409);
    expect(over.body.detail).toContain("over the 450,000.00 TRY that was approved");
    // Within 1%: taken.
    await as(FATMA)("PATCH", `/api/v1/suppliers/${s.id}`, { state: "blocked", blockedReason: "Late twice" });
    expect((await as(FATMA)("POST", "/api/v1/orders", { request: r.id, supplier: s.id })).status).toBe(409);
    await as(FATMA)("PATCH", `/api/v1/suppliers/${s.id}`, { state: "active" });
    const ok = await as(FATMA)("POST", "/api/v1/orders", { request: r.id, supplier: s.id, prices: [{ line, unitPrice: 4_540_000 }] });
    expect(ok.status).toBe(201);
    expect(ok.body.paymentDays).toBe(30);
    expect((await as(KEREM)("POST", "/api/v1/orders", { request: r.id, supplier: s.id })).status).toBe(403);
  });

  it("is sent as a link by email, which the supplier opens, downloads and confirms", async () => {
    const { o, link, token } = await sentOrder();
    expect(o.state).toBe("sent");
    expect(link).toBe(`${app.base}/po/${token}`);
    await app.x.tick();
    expect(app.mail.sent).toHaveLength(1);
    expect(app.mail.sent[0]).toMatchObject({ to: "satis@bilisim.example", subject: "Purchase order PO-2026-0001 from Example Teknoloji A.Ş." });
    expect(app.mail.sent[0]!.text).toContain(link);
    const shared = await as(null)("GET", `/api/v1/shared/orders/${token}`);
    expect(shared.status).toBe(200);
    expect(shared.body).toMatchObject({ number: "PO-2026-0001", total: 540_000_00, buyer: { name: "Example Teknoloji A.Ş." } });
    const pdf = await as(null)("GET", `/api/v1/shared/orders/${token}/pdf?lang=tr`);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe("%PDF-");
    expect((pdf.body as Buffer).toString("latin1")).toContain("Sat\\204n alma sipari\\206i PO-2026-0001");
    const ack = await as(null)("POST", `/api/v1/shared/orders/${token}/acknowledge`, { expected: "2026-11-25", note: "Two boxes" });
    expect(ack.body.acknowledgedExpected).toBe("2026-11-25");
    const seen = await as(FATMA)("GET", `/api/v1/orders/${o.id}`);
    expect(seen.body.acknowledgedAt).not.toBeNull();
    expect(seen.body.history.map((h: { action: string }) => h.action)).toEqual(["created", "sent", "emailed", "viewed", "acknowledged"]);
    expect((await as(null)("GET", "/api/v1/shared/orders/not-a-real-token-at-all")).status).toBe(404);
    // Sent again: a new link, and the old one stops working.
    const again = await as(FATMA)("POST", `/api/v1/orders/${o.id}/send`, {});
    expect(again.body.link).not.toBe(link);
    expect((await as(null)("GET", `/api/v1/shared/orders/${token}`)).status).toBe(404);
  });

  it("tries an email again when the mail server is down", async () => {
    app.mail.setDown(true);
    await sentOrder();
    await app.x.tick();
    expect(app.mail.sent).toHaveLength(0);
    expect((await as(HAKAN)("GET", "/api/v1/integrations")).body.mail).toMatchObject({ waiting: 1 });
    app.mail.setDown(false);
    app.clock.advance(2 * 60_000);
    await app.x.tick();
    expect(app.mail.sent).toHaveLength(1);
  });

  it("gives the link to send by hand when no mail server is set", async () => {
    await app.close();
    app = await startApp({ settings: (await import("./test-app.ts")).SETTINGS.replace(/^mail:.*$/m, "") });
    const { link } = await sentOrder();
    expect(link).toContain("/po/");
    await app.x.tick();
    expect(app.mail.sent).toHaveLength(0);
  });

  it("is cancelled while nothing arrived, and the request can be ordered again", async () => {
    const { o, r } = await sentOrder();
    expect((await as(FATMA)("POST", `/api/v1/orders/${o.id}/cancel`, {})).status).toBe(422);
    const c = await as(FATMA)("POST", `/api/v1/orders/${o.id}/cancel`, { reason: "Wrong model" });
    expect(c.body.state).toBe("cancelled");
    expect((await as(HAKAN)("GET", `/api/v1/requests/${r.id}`)).body.state).toBe("approved");
  });
});

describe("receiving and the three-way match", () => {
  it("receives in part, holds an invoice for more than arrived, and matches it when the rest comes", async () => {
    const { o } = await sentOrder();
    const line = o.lines[0].id;
    // Kerem asked for them, so he may receive them; Ali may not.
    expect((await as(ALI)("POST", `/api/v1/orders/${o.id}/receipts`, { lines: [{ line, quantity: 6000 }] })).status).toBe(404);
    const part = await as(KEREM)("POST", `/api/v1/orders/${o.id}/receipts`, {
      lines: [{ line, quantity: 6000, serials: ["SN1", "SN2", "SN3", "SN4", "SN5", "SN6"] }],
    });
    expect(part.status).toBe(201);
    expect(part.body.state).toBe("partial");
    expect(part.body.lines[0].received).toBe(6000);
    expect((await as(FATMA)("POST", `/api/v1/orders/${o.id}/receipts`, { lines: [{ line, quantity: 5000 }] })).status).toBe(422);

    const inv = await as(FATMA)("POST", "/api/v1/invoices", {
      order: o.id,
      number: "BT-2026-5531",
      date: "2026-11-16",
      total: 540_000_00,
      lines: [{ line, quantity: 10_000, unitPrice: 4_500_000 }],
    });
    expect(inv.status).toBe(201);
    expect(inv.body.state).toBe("held");
    expect(inv.body.issues).toEqual([{ code: "quantity", line, description: "Laptop, 14 in, 32 GB", invoiced: 10_000, expected: 6000 }]);
    expect(inv.body.due).toBe("2026-12-16");
    expect((await as(FATMA)("POST", "/api/v1/invoices", { order: o.id, number: "BT-2026-5531", date: "2026-11-16" })).status).toBe(409);
    expect((await as(HAKAN)("GET", "/api/v1/payments")).body.invoices).toHaveLength(0);

    const rest = await as(FATMA)("POST", `/api/v1/orders/${o.id}/receipts`, { lines: [{ line, quantity: 4000 }] });
    expect(rest.body.state).toBe("received");
    const now = await as(HAKAN)("GET", `/api/v1/invoices/${inv.body.id}`);
    expect(now.body.state).toBe("matched");
    expect(now.body.history.map((h: { action: string }) => h.action)).toEqual(["recorded", "matched"]);

    // What Assets reads: the hardware, with its serial numbers, in order.
    const feed = await as(HAKAN)("GET", "/api/v1/received?kind=asset");
    expect(feed.body.items.map((i: { quantity: number; serials: string[] }) => [i.quantity, i.serials.length])).toEqual([
      [6000, 6],
      [4000, 0],
    ]);
    expect(feed.body.items[0]).toMatchObject({ kind: "asset", order: { number: "PO-2026-0001" }, request: { requester: { email: "kerem@example.com" } } });
    const after = await as(HAKAN)("GET", `/api/v1/received?kind=asset&after=${feed.body.next}`);
    expect(after.body).toEqual({ items: [], next: feed.body.next });
    expect((await as(HAKAN)("GET", "/api/v1/received?kind=stock")).body.items).toHaveLength(0);
  });

  it("holds a price over the tolerance until finance approves it, and lets one within it through", async () => {
    const { o } = await sentOrder();
    const line = o.lines[0].id;
    await as(FATMA)("POST", `/api/v1/orders/${o.id}/receipts`, { lines: [{ line, quantity: 10_000 }] });
    const within = await as(FATMA)("POST", "/api/v1/invoices", {
      order: o.id,
      number: "A-1",
      date: "2026-11-16",
      lines: [{ line, quantity: 4000, unitPrice: 4_540_000 }],
    });
    expect(within.body.state).toBe("matched");
    const over = await as(FATMA)("POST", "/api/v1/invoices", {
      order: o.id,
      number: "A-2",
      date: "2026-11-16",
      lines: [{ line, quantity: 6000, unitPrice: 4_600_000 }],
    });
    expect(over.body.state).toBe("held");
    expect(over.body.issues[0]).toMatchObject({ code: "price", invoiced: 4_600_000, expected: 4_500_000 });
    expect((await as(FATMA)("POST", `/api/v1/invoices/${over.body.id}/approve`, {})).status).toBe(422);
    const ok = await as(FATMA)("POST", `/api/v1/invoices/${over.body.id}/approve`, { note: "Price rise agreed by phone" });
    expect(ok.body.state).toBe("approved");
    const extra = await as(FATMA)("POST", "/api/v1/invoices", {
      order: o.id,
      number: "A-3",
      date: "2026-11-16",
      lines: [{ line, quantity: 1000, unitPrice: 4_500_000 }],
    });
    expect(extra.body.issues.map((i: { code: string }) => i.code)).toEqual(["over-ordered"]);
    const rejected = await as(FATMA)("POST", `/api/v1/invoices/${extra.body.id}/reject`, { note: "Billed twice" });
    expect(rejected.body.state).toBe("rejected");
    expect((await as(HAKAN)("GET", `/api/v1/orders/${o.id}`)).body.lines[0].invoiced).toBe(10_000);
  });

  it("bills what was received when an invoice gives no lines, and holds a total that does not add up", async () => {
    const { o } = await sentOrder();
    const line = o.lines[0].id;
    expect((await as(FATMA)("POST", "/api/v1/invoices", { order: o.id, number: "X-0", date: "2026-11-16" })).status).toBe(409);
    await as(FATMA)("POST", `/api/v1/orders/${o.id}/receipts`, { lines: [{ line, quantity: 2000 }] });
    const inv = await as(FATMA)("POST", "/api/v1/invoices", { order: o.id, number: "X-1", date: "2026-11-16", total: 108_500_00 });
    expect(inv.body).toMatchObject({ net: 90_000_00, kdv: 18_000_00, total: 108_000_00, state: "held" });
    expect(inv.body.issues.map((i: { code: string }) => i.code)).toEqual(["total"]);
  });

  it("puts matched invoices on the payment list, with the bank file, until they are marked paid", async () => {
    const { o } = await sentOrder();
    const line = o.lines[0].id;
    await as(FATMA)("POST", `/api/v1/orders/${o.id}/receipts`, { lines: [{ line, quantity: 10_000 }] });
    const inv = await as(FATMA)("POST", "/api/v1/invoices", { order: o.id, number: "BT-1", date: "2026-11-16", ettn: "6F1A2B3C-4D5E-6F70-8192-A3B4C5D6E7F8" });
    expect(inv.body.ettn).toBe("6f1a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8");
    const list = await as(HAKAN)("GET", "/api/v1/payments?due=2026-12-31");
    expect(list.body.totals).toEqual([{ currency: "TRY", amount: 540_000_00 }]);
    expect((await as(HAKAN)("GET", "/api/v1/payments?due=2026-12-01")).body.invoices).toHaveLength(0);
    expect((await as(HAKAN)("GET", "/api/v1/payments/file")).status).toBe(403);
    const file = await as(FATMA)("GET", "/api/v1/payments/file");
    expect(file.body).toContain(`${IBAN};540000,00;TRY;BT-1;PO-2026-0001;2026-12-16`);
    const paid = await as(FATMA)("POST", "/api/v1/payments/paid", { invoices: [inv.body.id], paidOn: "2026-12-15" });
    expect(paid.body.invoices[0]).toMatchObject({ state: "paid", paidOn: "2026-12-15" });
    expect((await as(FATMA)("POST", "/api/v1/payments/paid", { invoices: [inv.body.id] })).status).toBe(409);
    const budgets = await as(HAKAN)("GET", "/api/v1/budgets");
    expect(budgets.body.budgets.find((b: { id: string }) => b.id === "it-2026")).toMatchObject({ spent: 450_000_00, committed: 0, remaining: 50_000_00 });
  });
});

describe("suppliers", () => {
  it("are added, checked, imported from CSV and exported", async () => {
    expect((await as(FATMA)("POST", "/api/v1/suppliers", { name: "X", taxNumber: "1234567891" })).status).toBe(422);
    expect((await as(FATMA)("POST", "/api/v1/suppliers", { name: "X", iban: "TR000000000000000000000000" })).status).toBe(422);
    expect((await as(KEREM)("POST", "/api/v1/suppliers", { name: "X" })).status).toBe(403);
    await addSupplier(app);
    expect((await as(FATMA)("POST", "/api/v1/suppliers", { name: "Again", taxNumber: "1234567890" })).status).toBe(409);
    const csv =
      "Unvan;VKN;E-posta;Vade\nOfis Dünyası Ltd. Şti.;2345678909;siparis@ofis.example;15\nBilişim Teknoloji A.Ş.;1234567890;yeni@bilisim.example;45\nBroken;123;;\n";
    const imported = await as(FATMA)("POST", "/api/v1/suppliers/import", { csv });
    expect(imported.body).toEqual({ added: 1, updated: 1, skipped: [{ row: 4, reason: expect.stringContaining("taxNumber") }] });
    const list = await as(HAKAN)("GET", "/api/v1/suppliers");
    expect(list.body.suppliers.map((s: { name: string; paymentDays: number }) => [s.name, s.paymentDays])).toEqual([
      ["Bilişim Teknoloji A.Ş.", 45],
      ["Ofis Dünyası Ltd. Şti.", 15],
    ]);
    const exported = await as(HAKAN)("GET", "/api/v1/exports/suppliers");
    expect(exported.body).toContain("Ofis Dünyası Ltd. Şti.;2345678909;;siparis@ofis.example");
  });

  it("keep their documents, refusing what is not a PDF or an image", async () => {
    const s = await addSupplier(app);
    const up = (body: Buffer, q: string) =>
      fetch(`${app.base}/api/v1/suppliers/${s.id}/documents?${q}`, {
        method: "POST",
        headers: { authorization: "Bearer test-token-user-fatma" },
        body: new Uint8Array(body),
      });
    const pdf = Buffer.from("%PDF-1.4\n1 0 obj << >> endobj\n%%EOF\n");
    const ok = await up(pdf, "name=Contract%202026&kind=contract&expires=2026-12-01");
    expect(ok.status).toBe(201);
    const doc = ((await ok.json()) as { documents: Array<{ id: string; kind: string }> }).documents[0]!;
    expect(doc.kind).toBe("contract");
    expect((await up(Buffer.from("<html><script>alert(1)</script></html>"), "name=x")).status).toBe(415);
    expect((await up(Buffer.from("%PDF-1.4 /JavaScript (app.alert(1))"), "name=x")).status).toBe(415);
    const got = await as(HAKAN)("GET", `/api/v1/suppliers/${s.id}/documents/${doc.id}`);
    expect(got.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect((await as(HAKAN)("GET", `/api/v1/suppliers/${s.id}`)).body.documentsExpiring).toBe(1);
    expect((await as(FATMA)("DELETE", `/api/v1/suppliers/${s.id}/documents/${doc.id}`)).status).toBe(204);
  });

  it("show how they deliver and the prices paid", async () => {
    const { o, s } = await sentOrder();
    app.clock.set(Date.parse("2026-11-26T09:00:00Z"));
    expect((await as(HAKAN)("GET", "/api/v1/orders?state=late")).body.orders.map((x: { lateDays: number }) => x.lateDays)).toEqual([3]);
    await as(FATMA)("POST", `/api/v1/orders/${o.id}/receipts`, { lines: [{ line: o.lines[0].id, quantity: 10_000 }] });
    const sup = await as(HAKAN)("GET", `/api/v1/suppliers/${s.id}`);
    expect(sup.body.stats).toMatchObject({ orders: 1, onTime: 0, late: 1, averageDelayDays: 3 });
    expect(sup.body.prices[0]).toMatchObject({ description: "Laptop, 14 in, 32 GB", unitPrice: 4_500_000, order: "PO-2026-0001" });
    const prices = await as(HAKAN)("GET", "/api/v1/reports/prices?q=laptop");
    expect(prices.body.lines).toHaveLength(1);
  });
});

describe("reports and the rest", () => {
  it("adds spend up by supplier, department, category and month, and exports orders and invoices", async () => {
    const { o } = await sentOrder();
    await as(FATMA)("POST", `/api/v1/orders/${o.id}/receipts`, { lines: [{ line: o.lines[0].id, quantity: 10_000 }] });
    await as(FATMA)("POST", "/api/v1/invoices", { order: o.id, number: "BT-1", date: "2026-11-16" });
    for (const by of ["supplier", "department", "category", "month"]) {
      const r = await as(HAKAN)("GET", `/api/v1/reports/spend?by=${by}`);
      expect(r.body.total).toEqual({ ordered: 450_000_00, invoiced: 450_000_00 });
    }
    expect((await as(HAKAN)("GET", "/api/v1/reports/spend?by=department")).body.items[0]).toMatchObject({ id: "it", name: "IT" });
    const orders = await as(HAKAN)("GET", "/api/v1/exports/orders");
    expect(orders.body).toContain(
      "PO-2026-0001;PR-2026-0001;Bilişim Teknoloji A.Ş.;1234567890;hardware;255;Laptop, 14 in, 32 GB;;10;pcs;45000,00;20;450000,00;TRY;10;10;received",
    );
    expect((await as(HAKAN)("GET", "/api/v1/exports/invoices")).body).toContain("BT-1;;Bilişim Teknoloji A.Ş.");
    expect((await as(HAKAN)("GET", "/api/v1/exports/requests")).body).toContain("PR-2026-0001;Ten laptops");
  });

  it("tells each member what waits for them", async () => {
    await sendRequest(app, KEREM);
    expect((await as(MURAT)("GET", "/api/v1/summary")).body).toMatchObject({ toApprove: 1, buying: null });
    expect((await as(KEREM)("GET", "/api/v1/summary")).body.mine.pending).toBe(1);
    expect((await as(SELIN)("GET", "/api/v1/summary")).body.buying).toMatchObject({ readyToOrder: 0, expected: 0 });
    expect((await as(KEREM)("GET", "/api/v1/me")).body.person).toMatchObject({
      department: { id: "it", name: "IT" },
      manager: "murat@example.com",
      source: "hr",
    });
  });

  it("reads people from the file when HR is not linked, and says HR failed when it does", async () => {
    app.fakes.state.hr.status = 503;
    await app.x.syncHr();
    const links = await as(HAKAN)("GET", "/api/v1/integrations");
    expect(links.body.hr.error).toContain("HR answered 503");
    expect(app.fakes.state.problems).toEqual([]);
    await app.close();
    app = await startApp({ settings: FILE_ONLY });
    const r = await sendRequest(app, KEREM, { category: "office" });
    expect(r.steps[0]).toMatchObject({ kind: "manager", approver: "murat@example.com" });
  });

  it("writes the metrics without amounts", async () => {
    await sendRequest(app, KEREM);
    const m = await as(null)("GET", "/metrics");
    expect(m.body).toContain('openasy_purchasing_requests{state="pending"} 1');
    expect(m.body).toContain('openasy_build_info{product="purchasing",version="0.1.0"} 1');
    expect(m.body).not.toContain("450000");
  });
});
