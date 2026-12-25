// The three-way match: a supplier's invoice is held against its order (what was agreed) and the receipts (what
// arrived), line by line. An invoice that matches goes on the payment list; one that does not is held until goods
// arrive and it matches, or finance approves it with a reason, or it is rejected.
//
// For each line of the invoice:
// - not-received: nothing on the order has been received yet.
// - quantity: this invoice and the earlier ones bill more than was received.
// - over-ordered: they bill more than was ordered.
// - price: the unit price is further from the order's than `priceTolerance` allows, and the line's amount differs by
//   more than `amountTolerance`.
// - kdv: the KDV rate is not the order's.
// And for the invoice: total, when the total the supplier wrote is further than `amountTolerance` from its lines.
import { lineAmount, ofShare } from "./money.ts";

export interface OrderLineState {
  id: string;
  description: string;
  quantity: number;
  unitPrice: number;
  kdvRate: number;
  received: number;
  /** Billed by earlier invoices of the order that are not rejected. */
  invoicedBefore: number;
}

export interface InvoiceLineIn {
  orderLine: string;
  quantity: number;
  unitPrice: number;
  kdvRate: number;
}

export type IssueCode = "not-received" | "quantity" | "over-ordered" | "price" | "kdv" | "total";

export interface Issue {
  code: IssueCode;
  line: string | null;
  description: string | null;
  /** What the invoice says and what it is held against: quantities in thousandths, prices in minor units. */
  invoiced: number | null;
  expected: number | null;
}

export function matchInvoice(
  lines: OrderLineState[],
  invoice: InvoiceLineIn[],
  tolerance: { priceTolerance: number; amountTolerance: number },
  totals: { computed: number; stated: number | null },
): Issue[] {
  const issues: Issue[] = [];
  const nothingReceived = lines.every((l) => l.received === 0);
  if (nothingReceived) issues.push({ code: "not-received", line: null, description: null, invoiced: null, expected: null });
  for (const il of invoice) {
    const ol = lines.find((l) => l.id === il.orderLine);
    if (!ol) continue;
    const billed = ol.invoicedBefore + il.quantity;
    const issue = (code: IssueCode, invoiced: number, expected: number) => issues.push({ code, line: ol.id, description: ol.description, invoiced, expected });
    if (billed > ol.quantity) issue("over-ordered", billed, ol.quantity);
    else if (!nothingReceived && billed > ol.received) issue("quantity", billed, ol.received);
    const allowed = ofShare(ol.unitPrice, tolerance.priceTolerance);
    const lineDiff = Math.abs(lineAmount(il.quantity, il.unitPrice) - lineAmount(il.quantity, ol.unitPrice));
    if (Math.abs(il.unitPrice - ol.unitPrice) > allowed && lineDiff > tolerance.amountTolerance) issue("price", il.unitPrice, ol.unitPrice);
    if (il.kdvRate !== ol.kdvRate) issue("kdv", il.kdvRate, ol.kdvRate);
  }
  if (totals.stated !== null && Math.abs(totals.stated - totals.computed) > tolerance.amountTolerance)
    issues.push({ code: "total", line: null, description: null, invoiced: totals.stated, expected: totals.computed });
  return issues;
}
