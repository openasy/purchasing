// Reports and files: spend by supplier, department, category or month (ordered and invoiced, in TRY without KDV), how
// suppliers deliver, the prices paid for a thing over time, the CSV exports for the accountant, and the payment list
// for the bank. Payments are made from the bank; Purchasing only prepares the list.
import { csvText } from "./csv.ts";
import { decimalText, quantityText, toTry } from "./money.ts";
import type { OrderRow, Purchasing, SupplierRow } from "./purchasing.ts";
import { bad, isDay } from "./store.ts";

export function createReports(p: Purchasing) {
  const { q, one } = p.store;

  function range(params: URLSearchParams) {
    const year = p.today().slice(0, 4);
    const from = params.get("from") ?? `${year}-01-01`;
    const to = params.get("to") ?? `${year}-12-31`;
    if (!isDay(from) || !isDay(to) || to < from) throw bad("from and to are days, YYYY-MM-DD, from before to.");
    return { from, to };
  }

  function spend(params: URLSearchParams) {
    const { from, to } = range(params);
    const by = params.get("by") ?? "supplier";
    if (!["supplier", "department", "category", "month"].includes(by)) throw bad("by is supplier, department, category or month.");
    const groups = new Map<string, { id: string; name: string; ordered: number; invoiced: number }>();
    const add = (id: string | null, name: string, k: "ordered" | "invoiced", n: number) => {
      const key = id ?? "none";
      const g = groups.get(key) ?? { id: key, name, ordered: 0, invoiced: 0 };
      g[k] += n;
      groups.set(key, g);
    };
    const keyOf = (o: OrderRow, day: string) => {
      if (by === "supplier") return { id: o.supplier_id, name: p.supplierRow(o.supplier_id)!.name };
      if (by === "month") return { id: day.slice(0, 7), name: day.slice(0, 7) };
      const r = p.requestRow(o.request_id)!;
      if (by === "category") return p.categoryOut(r.category);
      return p.departmentOut(r.department) ?? { id: null, name: "No department" };
    };
    for (const o of q<OrderRow>("SELECT * FROM orders WHERE state NOT IN ('draft', 'cancelled') AND substr(sent_at, 1, 10) BETWEEN ? AND ?", from, to)) {
      const k = keyOf(o, o.sent_at!.slice(0, 10));
      add(k.id, k.name, "ordered", o.net_try);
    }
    for (const i of q<{ order_id: string; net: number; date: string }>(
      "SELECT order_id, net, date FROM invoices WHERE state != 'rejected' AND date BETWEEN ? AND ?",
      from,
      to,
    )) {
      const o = p.orderRow(i.order_id)!;
      const k = keyOf(o, i.date);
      add(k.id, k.name, "invoiced", toTry(i.net, o.rate));
    }
    const items = [...groups.values()].sort((a, b) => (by === "month" ? a.id.localeCompare(b.id) : b.invoiced + b.ordered - (a.invoiced + a.ordered)));
    return {
      from,
      to,
      by,
      currency: "TRY",
      items,
      total: { ordered: items.reduce((n, x) => n + x.ordered, 0), invoiced: items.reduce((n, x) => n + x.invoiced, 0) },
    };
  }

  function suppliers() {
    return {
      suppliers: q<SupplierRow>("SELECT * FROM suppliers ORDER BY name COLLATE NOCASE").map((s) => {
        const x = p.getSupplier(s.id);
        return { id: s.id, name: s.name, state: s.state, ...x.stats };
      }),
    };
  }

  function prices(params: URLSearchParams) {
    const search = (params.get("q") ?? "").trim();
    if (search.length < 2) throw bad("q is part of what was bought, 2 characters or more.");
    const supplier = params.get("supplier");
    const needle = search.toLocaleLowerCase("tr");
    return {
      q: search,
      lines: q<{
        description: string;
        sku: string | null;
        unit: string;
        unit_price: number;
        quantity: number;
        currency: string;
        number: string;
        supplier_id: string;
        at: string;
      }>(
        `SELECT l.description, l.sku, l.unit, l.unit_price, l.quantity, o.currency, o.number, o.supplier_id, COALESCE(o.sent_at, o.created_at) AS at
         FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE o.state != 'cancelled' ORDER BY at DESC LIMIT 2000`,
      )
        .filter((l) => `${l.description} ${l.sku ?? ""}`.toLocaleLowerCase("tr").includes(needle))
        .filter((l) => !supplier || l.supplier_id === supplier)
        .slice(0, 200)
        .map((l) => ({
          description: l.description,
          sku: l.sku,
          supplier: { id: l.supplier_id, name: p.supplierRow(l.supplier_id)!.name },
          order: l.number,
          at: l.at,
          quantity: l.quantity,
          unit: l.unit,
          unitPrice: l.unit_price,
          currency: l.currency,
        })),
    };
  }

  /** The CSV exports for the accountant: requests, orders, invoices and suppliers. */
  function exportCsv(kind: string, params: URLSearchParams) {
    const c = p.cfg();
    const { from, to } = range(params);
    const sep = c.exports.separator;
    const dec = (n: number) => decimalText(n, c.exports.decimal);
    const qty = (n: number) => quantityText(n, c.exports.decimal);
    const account = (category: string) => c.categories.find((x) => x.id === category)?.account ?? "";
    let rows: Array<Array<string | number | null>>;
    if (kind === "requests") {
      rows = [["number", "title", "requester", "department", "category", "budget", "state", "currency", "net", "kdv", "net_try", "created", "decided"]];
      for (const r of q<Record<string, string | number | null>>(
        "SELECT * FROM requests WHERE substr(created_at, 1, 10) BETWEEN ? AND ? ORDER BY number",
        from,
        to,
      ))
        rows.push([
          r.number as string,
          r.title as string,
          r.requester_name as string,
          r.department as string | null,
          r.category as string,
          r.budget_id as string | null,
          r.state as string,
          r.currency as string,
          dec(r.net as number),
          dec(r.kdv as number),
          dec(r.net_try as number),
          (r.created_at as string).slice(0, 10),
          (r.decided_at as string | null)?.slice(0, 10) ?? null,
        ]);
    } else if (kind === "orders") {
      rows = [
        [
          "order",
          "request",
          "supplier",
          "tax_number",
          "category",
          "account",
          "line",
          "sku",
          "quantity",
          "unit",
          "unit_price",
          "kdv_rate",
          "net",
          "currency",
          "received",
          "invoiced",
          "state",
          "sent",
          "expected",
        ],
      ];
      for (const o of q<OrderRow>(
        "SELECT * FROM orders WHERE state != 'cancelled' AND substr(COALESCE(sent_at, created_at), 1, 10) BETWEEN ? AND ? ORDER BY number",
        from,
        to,
      )) {
        const r = p.requestRow(o.request_id)!;
        const s = p.supplierRow(o.supplier_id)!;
        for (const l of p.orderLines(o.id))
          rows.push([
            o.number,
            r.number,
            s.name,
            s.tax_number,
            r.category,
            account(r.category),
            l.description,
            l.sku,
            qty(l.quantity),
            l.unit,
            dec(l.unit_price),
            l.kdv_rate,
            dec(l.net),
            o.currency,
            qty(l.received),
            qty(l.invoiced),
            o.state,
            o.sent_at?.slice(0, 10) ?? null,
            o.expected,
          ]);
      }
    } else if (kind === "invoices") {
      rows = [["invoice", "ettn", "supplier", "tax_number", "order", "account", "date", "due", "currency", "net", "kdv", "total", "state", "paid_on"]];
      for (const i of q<Record<string, string | number | null>>("SELECT * FROM invoices WHERE date BETWEEN ? AND ? ORDER BY date, seq", from, to)) {
        const o = p.orderRow(i.order_id as string)!;
        const s = p.supplierRow(o.supplier_id)!;
        rows.push([
          i.number as string,
          i.ettn as string | null,
          s.name,
          s.tax_number,
          o.number,
          account(p.requestRow(o.request_id)!.category),
          i.date as string,
          i.due as string,
          i.currency as string,
          dec(i.net as number),
          dec(i.kdv as number),
          dec(i.total as number),
          i.state as string,
          i.paid_on as string | null,
        ]);
      }
    } else if (kind === "suppliers") {
      rows = [["name", "tax_number", "tax_office", "email", "phone", "iban", "payment_terms", "currency", "address", "state"]];
      for (const s of q<SupplierRow>("SELECT * FROM suppliers ORDER BY name COLLATE NOCASE"))
        rows.push([s.name, s.tax_number, s.tax_office, s.email, s.phone, s.iban, s.payment_days, s.currency, s.address, s.state]);
    } else throw bad("The export is requests, orders, invoices or suppliers.");
    const name = kind === "suppliers" ? "purchasing-suppliers.csv" : `purchasing-${kind}-${from}-${to}.csv`;
    return { filename: name, text: csvText(rows, sep) };
  }

  /** The payment list for the bank: one row per invoice to pay, with the supplier's IBAN. */
  function paymentFile(params: URLSearchParams) {
    const c = p.cfg();
    const list = p.payables(params);
    const ids = (params.get("invoices") ?? "").split(",").filter(Boolean);
    const rows: Array<Array<string | number | null>> = [["supplier", "tax_number", "iban", "amount", "currency", "invoice", "order", "due", "description"]];
    for (const i of list.invoices.filter((x) => !ids.length || ids.includes(x.id))) {
      const s = p.supplierRow(i.supplier.id)!;
      rows.push([
        s.name,
        s.tax_number,
        s.iban,
        decimalText(i.total, c.exports.decimal),
        i.currency,
        i.number,
        i.order.number,
        i.due,
        `${i.number} ${i.order.number}`,
      ]);
    }
    return { filename: `purchasing-payments-${list.due ?? p.today()}.csv`, text: csvText(rows, c.exports.separator), count: rows.length - 1 };
  }

  const openInvoices = () => one<{ n: number }>("SELECT COUNT(*) AS n FROM invoices WHERE state IN ('matched', 'approved')")!.n;

  return { spend, suppliers, prices, exportCsv, paymentFile, openInvoices };
}
export type Reports = ReturnType<typeof createReports>;
