import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { configWarnings, parseConfig } from "./config.ts";

describe("the settings file", () => {
  it("reads the sample in config/", () => {
    const c = parseConfig(readFileSync(new URL("../config/purchasing.yaml", import.meta.url), "utf8"));
    expect(c.company.taxNumber).toBe("1234567890");
    expect(c.categories.map((x) => [x.id, x.to])).toEqual([
      ["hardware", "assets"],
      ["network", "assets"],
      ["software", null],
      ["office", "inventory"],
      ["furniture", "assets"],
      ["services", null],
    ]);
    expect(c.approvals.rules[1]).toEqual({ approver: "finance", over: 5_000_000, departments: [], categories: [] });
    expect(c.approvals.rules[3]).toEqual({ approver: "kerem@example.com", over: 0, departments: [], categories: ["hardware", "network"] });
    expect(c.budgets[0]).toEqual({ id: "it-2026", name: "IT 2026", department: "it", categories: [], year: 2026, amount: 120_000_000 });
    expect(c.matching).toEqual({ priceTolerance: 10_000, amountTolerance: 100 });
    expect(c.orders).toMatchObject({ linkDays: 90, paymentDays: 30 });
    expect(c.exports).toEqual({ separator: ";", decimal: "," });
  });

  it("starts from defaults with nothing written", () => {
    const c = parseConfig("");
    expect(c.language).toBe("tr");
    expect(c.approvals.rules.map((r) => [r.approver, r.over])).toEqual([
      ["manager", 0],
      ["finance", 5_000_000],
    ]);
    expect(c.numbers).toEqual({ request: "PR", order: "PO", rfq: "RFQ", receipt: "GR" });
    expect(c.kdvRates).toEqual([0, 1, 10, 20]);
  });

  it("says what is wrong, at the field", () => {
    const bad = (yaml: string) => () => parseConfig(yaml);
    expect(bad("colour: blue")).toThrow("The file: unknown colour");
    expect(bad("language: fr")).toThrow("language is en, tr or de");
    expect(bad("company: { tax_number: '1234567891' }")).toThrow("company.tax_number");
    expect(bad("currencies: [JPY]")).toThrow("does not have two decimals");
    expect(bad("currencies: [TRY]")).toThrow("other than TRY");
    expect(bad("categories: { hardware: { to: warehouse } }")).toThrow("categories.hardware.to is inventory");
    expect(bad("approvals: { rules: [{ approver: bob }] }")).toThrow("approvals.rules[0].approver is an email address");
    expect(bad("approvals: { rules: [{ approver: finance, categories: [cars] }] }")).toThrow("cars is not under categories");
    expect(bad("budgets: { a: { department: it, year: 26, amount: 1 } }")).toThrow("budgets.a.year");
    expect(bad("budgets: { a: { department: it, year: 2026, amount: 1 }, b: { department: it, year: 2026, amount: 2 } }")).toThrow("for the same department");
    expect(bad("matching: { price_tolerance: 20% }")).toThrow("0% to 10%");
    expect(bad("numbers: { order: PR }")).toThrow("its own prefix");
    expect(bad("hr: { url: http://hr.example.com }")).toThrow("hr.url is an https:// address");
    expect(bad("hr: { url: https://hr.example.com, token: secret-value }")).toThrow("never the secret itself");
    expect(bad("mail: { host: smtp.example.com, security: none, from: a@example.com }")).toThrow("only for a server inside the install");
    expect(bad("people: { a@example.com: { department: nowhere } }")).toThrow("nowhere is not under departments");
    expect(bad("exports: { separator: ',', decimal: ',' }")).toThrow("must differ");
    expect(bad("a: [")).toThrow("Not valid YAML");
  });

  it("warns about what does not stop it", () => {
    const c = parseConfig(`
hr: { url: http://hr:8080 }
mail: { host: mail, port: 25, security: none, from: a@example.com, password: SMTP_PASSWORD }
approvals: { rules: [{ approver: boss@example.com }] }
budgets: { x: { department: ops, year: 2026, amount: 10 } }`);
    const w = configWarnings(c, {}, []);
    expect(w).toContain("hr: PURCHASING_HR_TOKEN is not set, so people and managers are not read from HR.");
    expect(w).toContain("mail: SMTP_PASSWORD is not set; orders cannot be emailed until it is.");
    expect(w).toContain("approvals.rules[0]: boss@example.com is not a member of Purchasing yet; their steps wait until they are.");
    expect(w.some((x) => x.startsWith("company.email"))).toBe(true);
    const noHr = configWarnings(parseConfig("budgets: { x: { department: ops, year: 2026, amount: 10 } }"), {}, []);
    expect(noHr).toContain("budgets.x: the department ops is not under departments.");
    expect(noHr).toContain("mail is not set: orders are not emailed. Their link is shown to send by hand.");
  });
});
