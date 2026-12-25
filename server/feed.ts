// What was received, in order, for Inventory, and for Assets once it is built. They read
// GET /api/v1/received?after=<seq>&kind=stock|asset with a viewer token and keep the last `seq` they took, so nothing is
// sent twice and nothing is lost while they are down; Purchasing does not call them and works the same without them.
// A line goes to Inventory or Assets by its request's category (`to: inventory` or `to: assets` in the file), as it was
// when the goods were received.
import type { Purchasing } from "./purchasing.ts";
import { bad } from "./store.ts";

export function createFeed(p: Purchasing) {
  const { q } = p.store;
  return {
    received(params: URLSearchParams) {
      const after = Number(params.get("after") ?? 0);
      if (!Number.isSafeInteger(after) || after < 0) throw bad("after is the last seq taken, 0 for the start.");
      const kind = params.get("kind") ?? "all";
      if (!["stock", "asset", "all"].includes(kind)) throw bad("kind is stock (for Inventory), asset (for Assets) or all.");
      const limit = Number(params.get("limit") ?? 100);
      if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw bad("limit is 1 to 500.");
      const goesTo = kind === "stock" ? "inventory" : kind === "asset" ? "assets" : null;
      const rows = q<{
        seq: number;
        id: string;
        quantity: number;
        serials: string;
        goes_to: string | null;
        receipt: string;
        received_on: string;
        by_name: string;
        line_id: string;
        description: string;
        sku: string | null;
        unit: string;
        unit_price: number;
        order_id: string;
      }>(
        `SELECT rl.seq, rl.id, rl.quantity, rl.serials, rl.goes_to, r.number AS receipt, r.received_on, r.by_name,
                l.id AS line_id, l.description, l.sku, l.unit, l.unit_price, l.order_id
         FROM receipt_lines rl JOIN receipts r ON r.id = rl.receipt_id JOIN order_lines l ON l.id = rl.order_line_id
         WHERE rl.seq > ? AND (? IS NULL OR rl.goes_to = ?) ORDER BY rl.seq LIMIT ?`,
        after,
        goesTo,
        goesTo,
        limit,
      );
      const items = rows.map((x) => {
        const o = p.orderRow(x.order_id)!;
        const r = p.requestRow(o.request_id)!;
        const s = p.supplierRow(o.supplier_id)!;
        return {
          seq: x.seq,
          id: x.id,
          kind: x.goes_to === "inventory" ? "stock" : x.goes_to === "assets" ? "asset" : null,
          receipt: x.receipt,
          receivedOn: x.received_on,
          receivedBy: x.by_name,
          order: { id: o.id, number: o.number, currency: o.currency },
          supplier: { id: s.id, name: s.name, taxNumber: s.tax_number },
          request: { id: r.id, number: r.number, requester: { name: r.requester_name, email: r.requester_email }, department: p.departmentOut(r.department) },
          category: p.categoryOut(r.category),
          line: { id: x.line_id, description: x.description, sku: x.sku, unit: x.unit, unitPrice: x.unit_price },
          quantity: x.quantity,
          serials: JSON.parse(x.serials) as string[],
        };
      });
      return { items, next: items.at(-1)?.seq ?? after };
    },
  };
}
export type Feed = ReturnType<typeof createFeed>;
