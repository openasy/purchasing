import { describe, expect, it } from "vitest";
import { planSteps } from "./approvals.ts";
import { parseConfig } from "./config.ts";
import { matchInvoice, type OrderLineState } from "./match.ts";
import { iban, kdvOn, lineAmount, moneyText, parseAmount, parseQuantity, parseRate, parseShare, quantityText, taxNumber, toTry } from "./money.ts";
import { documentPdf } from "./pdf.ts";

describe("money", () => {
  it("rounds each line once, half away from zero", () => {
    expect(lineAmount(1500, 333)).toBe(500); // 1.5 × 3.33 = 4.995
    expect(lineAmount(10_000, 4_500_000)).toBe(45_000_000);
    expect(kdvOn(12_345, 20)).toBe(2469);
    expect(toTry(120_000, 48_215_000)).toBe(5_785_800);
  });

  it("reads and writes amounts, quantities, shares and rates", () => {
    expect(parseAmount("45.000,50")).toBe(4_500_050);
    expect(parseAmount("45,000.50 TL")).toBe(4_500_050);
    expect(parseAmount("1.00")).toBe(100);
    expect(parseQuantity("1,5")).toBe(1500);
    expect(parseQuantity("0")).toBeNull();
    expect(quantityText(2250, ",")).toBe("2,25");
    expect(parseShare("1%")).toBe(10_000);
    expect(parseShare("0.5 %")).toBe(5000);
    expect(parseRate("35.3961")).toBe(35_396_100);
    expect(parseRate("0")).toBeNull();
    expect(moneyText(4_500_050, "tr")).toBe("45.000,50");
    expect(moneyText(4_500_050, "en")).toBe("45,000.50");
  });

  it("checks tax numbers and IBANs", () => {
    expect(taxNumber("1234567890")).toBe("1234567890");
    expect(taxNumber("1234567891")).toBeNull();
    expect(taxNumber("12345678950")).toBe("12345678950");
    expect(iban("TR33 0006 1005 1978 6457 8413 26")).toBe("TR330006100519786457841326");
    expect(iban("TR33 0006 1005 1978 6457 8413 27")).toBeNull();
  });
});

describe("who approves", () => {
  const c = parseConfig(`
approvals:
  rules:
    - { approver: manager }
    - { approver: finance, over: 50000 }
    - { approver: cfo@example.com, over: 250000 }
    - { approver: it-lead@example.com, categories: [hardware] }
    - { approver: cto@example.com, departments: [engineering], over: 100000 }
  over_budget: finance`);
  const r = (netTry: number, extra: Partial<{ requester: string; department: string; category: string }> = {}) => ({
    requester: "kerem@example.com",
    department: "it",
    category: "office",
    netTry,
    ...extra,
  });
  const who = (steps: ReturnType<typeof planSteps>) => steps.map((s) => s.approver ?? "finance");

  it("adds every rule that fits, in order", () => {
    expect(who(planSteps(c, r(10_000_00), "murat@example.com", null))).toEqual(["murat@example.com"]);
    expect(who(planSteps(c, r(60_000_00), "murat@example.com", null))).toEqual(["murat@example.com", "finance"]);
    expect(who(planSteps(c, r(300_000_00, { category: "hardware" }), "murat@example.com", null))).toEqual([
      "murat@example.com",
      "finance",
      "cfo@example.com",
      "it-lead@example.com",
    ]);
    expect(who(planSteps(c, r(150_000_00, { department: "engineering" }), "murat@example.com", null))).toEqual([
      "murat@example.com",
      "finance",
      "cto@example.com",
    ]);
  });

  it("never lands on the requester, and names each person once", () => {
    expect(planSteps(c, r(10_000_00), null, null)[0]).toMatchObject({ kind: "finance", why: "No manager is known for the requester." });
    expect(who(planSteps(c, r(300_000_00, { requester: "cfo@example.com" }), "murat@example.com", null))).toEqual(["murat@example.com", "finance"]);
    expect(who(planSteps(c, r(10_000_00, { category: "hardware" }), "it-lead@example.com", null))).toEqual(["it-lead@example.com"]);
  });

  it("brings finance in when the budget's remaining amount is not enough", () => {
    const steps = planSteps(c, r(30_000_00), "murat@example.com", { budget: "IT 2026", remaining: 20_000_00 });
    expect(who(steps)).toEqual(["murat@example.com", "finance"]);
    expect(steps[1]!.why).toBe("Over the budget IT 2026: 20000.00 TRY is left.");
    // Finance is there already for the amount: no second finance step.
    expect(who(planSteps(c, r(60_000_00), "murat@example.com", { budget: "IT", remaining: 0 }))).toEqual(["murat@example.com", "finance"]);
  });
});

describe("the three-way match", () => {
  const line = (o: Partial<OrderLineState> = {}): OrderLineState => ({
    id: "a",
    description: "Paper",
    quantity: 40_000,
    unitPrice: 18_500,
    kdvRate: 20,
    received: 30_000,
    invoicedBefore: 0,
    ...o,
  });
  const tol = { priceTolerance: 10_000, amountTolerance: 100 };
  const inv = (quantity: number, unitPrice = 18_500, kdvRate = 20) => [{ orderLine: "a", quantity, unitPrice, kdvRate }];
  const codes = (issues: ReturnType<typeof matchInvoice>) => issues.map((i) => i.code);

  it("matches what was received at the order's price", () => {
    expect(matchInvoice([line()], inv(30_000), tol, { computed: 0, stated: null })).toEqual([]);
  });

  it("holds more than was received, and more than was ordered", () => {
    expect(codes(matchInvoice([line()], inv(40_000), tol, { computed: 0, stated: null }))).toEqual(["quantity"]);
    expect(codes(matchInvoice([line({ invoicedBefore: 30_000 })], inv(20_000), tol, { computed: 0, stated: null }))).toEqual(["over-ordered"]);
    expect(codes(matchInvoice([line({ received: 0 })], inv(1000), tol, { computed: 0, stated: null }))).toEqual(["not-received"]);
  });

  it("lets a price within the tolerance through, and holds one beyond it or a different KDV", () => {
    expect(matchInvoice([line()], inv(30_000, 18_600), tol, { computed: 0, stated: null })).toEqual([]);
    expect(codes(matchInvoice([line()], inv(30_000, 18_700), tol, { computed: 0, stated: null }))).toEqual(["price"]);
    // A cent on one unit is within the amount tolerance, whatever the share.
    expect(matchInvoice([line({ unitPrice: 50 })], inv(1000, 51), tol, { computed: 0, stated: null })).toEqual([]);
    expect(codes(matchInvoice([line()], inv(30_000, 18_500, 10), tol, { computed: 0, stated: null }))).toEqual(["kdv"]);
  });

  it("holds a total the supplier wrote that does not add up", () => {
    expect(codes(matchInvoice([line()], inv(30_000), tol, { computed: 666_000, stated: 667_000 }))).toEqual(["total"]);
    expect(matchInvoice([line()], inv(30_000), tol, { computed: 666_000, stated: 666_050 })).toEqual([]);
  });
});

describe("the order's PDF", () => {
  it("is a PDF with Turkish letters in the font's encoding, over more pages when it is long", () => {
    const pdf = documentPdf({
      title: "Satın alma siparişi PO-2026-0001",
      left: [["Alıcı", "Örnek Şirketi"]],
      right: [["Numara", "PO-2026-0001"]],
      sections: [{ title: "Kalemler", rows: Array.from({ length: 80 }, (_, i) => ({ label: `Kalem ${i}`, amount: "1,00" })) }],
      totals: [["Genel toplam", "80,00 TRY"]],
      footer: "Lütfen sipariş numarasını yazın.",
    });
    const text = pdf.toString("latin1");
    expect(text.startsWith("%PDF-1.4")).toBe(true);
    expect(text).toContain("/Count 2");
    expect(text).toContain("Sat\\204n alma sipari\\206i");
    expect(text).not.toMatch(/JavaScript|OpenAction/);
  });
});
