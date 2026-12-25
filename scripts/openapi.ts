// Writes openapi.json (ADR 0014, 0024). Run `npm run openapi` after changing the API; a test fails when the file is out
// of date. Sign-in routes come from @openasy/auth and are merged in when the description is served.
import { readFileSync, writeFileSync } from "node:fs";

type S = Record<string, unknown>;
const ref = (n: string) => ({ $ref: `#/components/schemas/${n}` });
const str = { type: "string" };
const int = { type: "integer" };
const num = { type: "number" };
const bool = { type: "boolean" };
const dt = { type: "string", format: "date-time" };
const day = { type: "string", format: "date", examples: ["2026-11-23"] };
const minor = (description = "In the currency's minor units: kuruş for TRY.") => ({ type: "integer", description });
const qty = { type: "integer", description: "In thousandths: 1500 is 1.5." };
const nul = (s: S) => ({ anyOf: [s, { type: "null" }] });
const arr = (s: S) => ({ type: "array", items: s });
const en = (...values: string[]) => ({ type: "string", enum: values });
const obj = (properties: Record<string, S>, required = Object.keys(properties)) => ({ type: "object", required, properties });
const map = { type: "object" };

const problem = { $ref: "#/components/responses/Problem" };
const ok = (schema: S, description = "OK") => ({ description, content: { "application/json": { schema } } });
const noContent = (description: string) => ({ description });
const file = (types: string[], description: string) => ({
  description,
  content: Object.fromEntries(types.map((t) => [t, { schema: { type: "string", format: "binary" } }])),
});
const SECURE = [{ session: [] }, { apiToken: [] }, { adminToken: [] }];
const id = (what: string, name = "id") => ({ name, in: "path", required: true, description: what, schema: str });
const query = (name: string, description: string, schema: S = str) => ({ name, in: "query", required: false, description, schema });
const json = (schema: S) => ({ required: true, content: { "application/json": { schema } } });
const optJson = (schema: S) => ({ required: false, content: { "application/json": { schema } } });
const FAILS = { "400": problem, "404": problem, "409": problem, "422": problem };
const LANG = query("lang", "The order's language: en, tr or de; the file's language when left out.", en("en", "tr", "de"));

/** An operation that needs a role (ADR 0003), with the refusals every such operation can answer. */
function op(role: "user" | "viewer" | "editor" | "admin", o: S & { responses: Record<string, unknown> }) {
  return {
    ...o,
    security: SECURE,
    "x-openasy-role": role,
    description: [o.description, role === "user" ? "Any member (the user role is enough)." : `Needs the ${role} role.`].filter(Boolean).join("\n\n"),
    responses: { ...o.responses, "401": problem, "403": problem },
  };
}
const pub = (o: S & { responses: Record<string, unknown> }) => ({ ...o, security: [] });

const Named = obj({ id: str, name: str });
const History = obj({ at: dt, by: str, action: str, text: nul(str) });
const REQUEST_STATE = en("draft", "pending", "approved", "rejected", "ordered", "cancelled");
const ORDER_STATE = en("draft", "sent", "partial", "received", "closed", "cancelled");
const INVOICE_STATE = en("matched", "held", "approved", "rejected", "paid");
const ISSUE = obj({
  code: {
    ...en("not-received", "quantity", "over-ordered", "price", "kdv", "total"),
    description:
      "not-received: nothing on the order arrived yet; quantity: billed more than received; over-ordered: billed more than ordered; price: a unit price beyond the tolerance; kdv: another KDV rate; total: the stated total does not add up.",
  },
  line: nul(str),
  description: nul(str),
  invoiced: nul({ type: "integer", description: "What the invoice says: a quantity in thousandths, a price or total in minor units, or a KDV rate." }),
  expected: nul({ type: "integer", description: "What it is held against, in the same unit." }),
});
const LineIn = obj(
  {
    description: str,
    sku: nul(str),
    quantity: qty,
    unit: { type: "string", description: "pcs when left out; any unit up to 16 characters." },
    unitPrice: minor("Without KDV, in minor units."),
    kdvRate: { type: "integer", description: "One of kdv_rates in the file; 20 when left out." },
  },
  ["description", "quantity", "unitPrice"],
);
const PriceIn = obj({ line: str, unitPrice: minor() });

const schemas: Record<string, S> = {
  Problem: obj({ type: str, title: str, status: int, code: str, detail: str }, ["type", "title", "status", "code"]),
  Status: obj({ status: str }),
  Version: obj({ product: { const: "purchasing" }, version: str }),
  Products: obj({ products: arr(obj({ id: str, url: str })) }),
  Named,
  History,
  Me: obj({
    member: obj({ id: str, name: str, email: nul(str), role: str }),
    person: nul(obj({ name: nul(str), department: nul(Named), manager: nul(str), source: en("hr", "file") })),
    buyer: { type: "boolean", description: "The editor role: buys, receives, records invoices and pays." },
  }),
  Summary: obj({
    mine: obj(Object.fromEntries(["draft", "pending", "approved", "rejected", "ordered", "cancelled"].map((s) => [s, int]))),
    toApprove: { type: "integer", description: "Requests whose step waits for the caller." },
    buying: nul(
      obj({
        readyToOrder: int,
        openRfqs: int,
        drafts: int,
        expected: int,
        late: int,
        held: int,
        toPay: int,
        toPayTry: minor("Matched and approved invoices in TRY."),
        documentsExpiring: int,
      }),
    ),
  }),
  Settings: obj({
    file: nul(obj({ path: str, appliedAt: nul(dt), error: nul(str), warnings: arr(str) })),
    yaml: str,
    config: nul(map),
  }),
  Integrations: obj({
    hr: obj({ configured: bool, url: nul(str), okAt: nul(dt), errorAt: nul(dt), error: nul(str), people: int }),
    mail: obj({ configured: bool, url: nul(str), okAt: nul(dt), errorAt: nul(dt), error: nul(str), waiting: int, failed: int }),
    inventory: obj({ lines: { type: "integer", description: "Received lines Inventory can read." }, lastSeq: int }),
    assets: obj({ lines: { type: "integer", description: "Received lines Assets can read." }, lastSeq: int }),
  }),
  Choices: obj({
    currencies: arr(str),
    kdvRates: arr(int),
    departments: arr(Named),
    categories: arr(obj({ id: str, name: str, to: nul(en("inventory", "assets")) })),
    budgets: arr(obj({ id: str, name: str, department: str, categories: arr(str), year: int })),
    suppliers: arr(Named),
  }),
  People: obj({ people: arr(obj({ email: str, name: nul(str), department: nul(Named), manager: nul(str), source: en("hr", "file"), member: bool })) }),
  Budgets: obj({
    year: int,
    budgets: arr(
      obj({
        id: str,
        name: str,
        department: Named,
        categories: arr(str),
        year: int,
        amount: minor("In kuruş, without KDV."),
        pending: minor("Requests waiting for approval, in kuruş."),
        committed: minor("Approved requests, and orders not invoiced yet, in kuruş."),
        spent: minor("Invoiced, in kuruş."),
        remaining: { type: "integer", description: "amount less committed and spent; below 0 when over." },
      }),
    ),
  }),

  RequestInput: obj(
    {
      title: str,
      reason: nul(str),
      department: nul({ type: "string", description: "The requester's department from HR or the file when left out." }),
      category: str,
      budget: nul({ type: "string", description: "The department's budget for the category and year when left out." }),
      supplier: nul({ type: "string", description: "A suggested supplier's id." }),
      currency: { type: "string", description: "TRY, or one of currencies in the file." },
      rate: { type: "string", description: "For another currency: one unit in TRY, such as 48.2150. The request is approved at it.", examples: ["48.2150"] },
      neededBy: nul(day),
      lines: arr(LineIn),
      source: nul({ type: "string", description: "The product that asks, such as inventory." }),
      externalId: nul({ type: "string", description: "Its own id: a request with the same one is taken once." }),
      submit: { type: "boolean", description: "Send it for approval at once." },
    },
    ["title", "category", "lines"],
  ),
  RequestPatch: obj(
    {
      title: str,
      reason: nul(str),
      department: nul(str),
      category: str,
      budget: nul(str),
      supplier: nul(str),
      currency: str,
      rate: str,
      neededBy: nul(day),
      lines: arr(LineIn),
    },
    [],
  ),
  PlanInput: obj({ department: nul(str), category: str, budget: nul(str), currency: str, rate: str, neededBy: nul(day), lines: arr(LineIn) }, [
    "category",
    "lines",
  ]),
  Plan: obj({
    netTry: minor("Without KDV, in kuruş."),
    department: nul(Named),
    budget: nul(obj({ id: str, name: str, year: int, amount: minor(), remaining: int })),
    overBudget: nul(obj({ budget: str, remaining: int })),
    steps: arr(obj({ kind: en("manager", "finance", "member"), approver: nul(str), approverName: nul(str), why: str })),
  }),
  Decision: obj({ comment: { type: "string", description: "Required to reject or send back." } }, []),
  Reassign: obj({ to: str, comment: str }, ["to"]),
  Request: obj(
    {
      id: str,
      number: { type: "string", examples: ["PR-2026-0042"] },
      title: str,
      reason: nul(str),
      requester: obj({ id: str, name: str, email: nul(str) }),
      department: nul(Named),
      category: Named,
      budget: nul(obj({ id: str, name: str, year: int, amount: minor(), remaining: int })),
      supplier: nul(Named),
      currency: str,
      rate: nul(str),
      neededBy: nul(day),
      state: REQUEST_STATE,
      round: { type: "integer", description: "How many times it was sent for approval." },
      net: minor("Without KDV, in the request's currency."),
      kdv: minor(),
      total: minor(),
      netTry: minor("Without KDV, in kuruş at the request's rate: what approvals and budgets count."),
      overBudget: nul(obj({ budget: str, remaining: int })),
      lines: arr(obj({ id: str, description: str, sku: nul(str), quantity: qty, unit: str, unitPrice: minor(), kdvRate: int, net: minor() })),
      steps: arr(
        obj({
          position: int,
          kind: en("manager", "finance", "member"),
          approver: nul({ type: "string", description: "Their email; null for finance, which any editor takes." }),
          approverName: nul(str),
          why: str,
          state: en("waiting", "pending", "approved", "rejected", "returned", "cancelled"),
          by: nul(str),
          at: nul(dt),
          comment: nul(str),
        }),
      ),
      waitingFor: nul({ type: "string", description: "The email of who decides now, finance, or null." }),
      order: nul(obj({ id: str, number: str, state: str })),
      rfq: nul(obj({ id: str, number: str, state: str })),
      source: nul(str),
      externalId: nul(str),
      canEdit: bool,
      canDecide: bool,
      canCancel: bool,
      createdAt: dt,
      submittedAt: nul(dt),
      decidedAt: nul(dt),
      history: arr(ref("History")),
    },
    [
      "id",
      "number",
      "title",
      "reason",
      "requester",
      "department",
      "category",
      "budget",
      "supplier",
      "currency",
      "rate",
      "neededBy",
      "state",
      "round",
      "net",
      "kdv",
      "total",
      "netTry",
      "overBudget",
      "lines",
      "steps",
      "waitingFor",
      "order",
      "rfq",
      "source",
      "externalId",
      "canEdit",
      "canDecide",
      "canCancel",
      "createdAt",
      "submittedAt",
      "decidedAt",
    ],
  ),
  Requests: obj({ requests: arr(ref("Request")) }),

  RfqInput: obj({ request: str, suppliers: arr(str), due: nul(day), note: nul(str) }, ["request", "suppliers"]),
  QuoteInput: obj(
    {
      supplier: str,
      prices: arr(PriceIn),
      deliveryDays: nul({ type: "integer", description: "Days to deliver from the order." }),
      validUntil: nul(day),
      note: nul(str),
    },
    ["supplier", "prices"],
  ),
  Invite: obj({ supplier: str }),
  Award: obj({ supplier: str, expected: nul(day) }, ["supplier"]),
  Rfq: obj(
    {
      id: str,
      number: { type: "string", examples: ["RFQ-2026-0007"] },
      request: obj({ id: str, number: str, title: str, currency: str, net: minor() }),
      lines: arr(obj({ id: str, description: str, quantity: qty, unit: str, unitPrice: minor("As requested.") })),
      due: nul(day),
      note: nul(str),
      state: en("open", "awarded", "cancelled"),
      suppliers: arr(
        obj({
          id: str,
          name: str,
          state: en("active", "blocked"),
          email: nul(str),
          quote: nul(
            obj({
              net: minor(),
              prices: arr(PriceIn),
              deliveryDays: nul(int),
              validUntil: nul(day),
              note: nul(str),
              recordedBy: str,
              recordedAt: dt,
            }),
          ),
        }),
      ),
      lowest: nul({ type: "string", description: "The supplier with the lowest quote." }),
      quotes: int,
      order: nul(obj({ id: str, number: str })),
      createdBy: str,
      createdAt: dt,
      history: arr(ref("History")),
    },
    ["id", "number", "request", "lines", "due", "note", "state", "suppliers", "lowest", "quotes", "order", "createdBy", "createdAt"],
  ),
  Rfqs: obj({ rfqs: arr(ref("Rfq")) }),

  Issue: ISSUE,
  OrderInput: obj(
    {
      request: str,
      supplier: { type: "string", description: "The request's suggested supplier when left out." },
      prices: arr(PriceIn),
      expected: nul(day),
      deliverTo: nul(str),
      notes: nul(str),
      paymentDays: int,
    },
    ["request"],
  ),
  OrderPatch: obj({ prices: arr(PriceIn), expected: nul(day), deliverTo: nul(str), notes: nul(str), paymentDays: int }, []),
  SendInput: obj({ email: nul({ type: "string", description: "The supplier's email when left out." }) }, []),
  Reason: obj({ reason: str }),
  ReceiptInput: obj(
    {
      receivedOn: day,
      note: nul(str),
      lines: arr(obj({ line: str, quantity: qty, serials: arr(str) }, ["line", "quantity"])),
    },
    ["lines"],
  ),
  InvoiceSummary: obj({ id: str, number: str, date: day, due: day, total: minor(), state: INVOICE_STATE, issues: arr(ref("Issue")) }),
  Order: obj(
    {
      id: str,
      number: { type: "string", examples: ["PO-2026-0031"] },
      title: str,
      request: obj({ id: str, number: str, requester: str, department: nul(Named), category: Named }),
      supplier: obj({ id: str, name: str, email: nul(str) }),
      currency: str,
      rate: nul(str),
      state: ORDER_STATE,
      expected: nul(day),
      lateDays: { type: "integer", description: "Days past expected with goods still to come; 0 otherwise." },
      deliverTo: nul(str),
      paymentDays: int,
      notes: nul(str),
      net: minor(),
      kdv: minor(),
      total: minor(),
      netTry: minor("In kuruş at the request's rate."),
      lines: arr(
        obj({
          id: str,
          description: str,
          sku: nul(str),
          quantity: qty,
          unit: str,
          unitPrice: minor(),
          kdvRate: int,
          net: minor(),
          received: qty,
          invoiced: qty,
        }),
      ),
      goesTo: nul({ ...en("inventory", "assets"), description: "Where received goods are offered, by the request's category." }),
      sentAt: nul(dt),
      sentBy: nul(str),
      sentTo: nul(str),
      linkExpires: nul(day),
      viewedAt: nul(dt),
      acknowledgedAt: nul(dt),
      acknowledgedExpected: nul(day),
      acknowledgedNote: nul(str),
      receivedAt: nul(dt),
      closedReason: nul(str),
      createdBy: str,
      createdAt: dt,
      canEdit: bool,
      canReceive: bool,
      receipts: arr(
        obj({
          id: str,
          number: { type: "string", examples: ["GR-2026-0058"] },
          receivedOn: day,
          note: nul(str),
          by: str,
          at: dt,
          lines: arr(obj({ line: str, quantity: qty, serials: arr(str), goesTo: nul(en("inventory", "assets")) })),
        }),
      ),
      invoices: arr(ref("InvoiceSummary")),
      history: arr(ref("History")),
    },
    [
      "id",
      "number",
      "title",
      "request",
      "supplier",
      "currency",
      "rate",
      "state",
      "expected",
      "lateDays",
      "deliverTo",
      "paymentDays",
      "notes",
      "net",
      "kdv",
      "total",
      "netTry",
      "lines",
      "goesTo",
      "sentAt",
      "sentBy",
      "sentTo",
      "linkExpires",
      "viewedAt",
      "acknowledgedAt",
      "acknowledgedExpected",
      "acknowledgedNote",
      "receivedAt",
      "closedReason",
      "createdBy",
      "createdAt",
      "canEdit",
      "canReceive",
    ],
  ),
  Orders: obj({ orders: arr(ref("Order")) }),
  Sent: obj({
    order: ref("Order"),
    link: { type: "string", description: "The supplier's link. It is shown only now; sending again makes a new one and the old one stops working." },
    emailed: { type: "boolean", description: "false when no mail server is set: send the link yourself." },
  }),
  SharedOrder: obj({
    number: str,
    buyer: obj({ name: str, email: nul(str), phone: nul(str), address: nul(str) }),
    supplier: str,
    state: ORDER_STATE,
    sentAt: nul(dt),
    expected: nul(day),
    deliverTo: nul(str),
    paymentDays: int,
    currency: str,
    notes: nul(str),
    lines: arr(obj({ description: str, sku: nul(str), quantity: qty, unit: str, unitPrice: minor(), kdvRate: int, net: minor() })),
    net: minor(),
    kdv: minor(),
    total: minor(),
    acknowledgedAt: nul(dt),
    acknowledgedExpected: nul(day),
    linkExpires: day,
    language: en("en", "tr", "de"),
  }),
  Acknowledge: obj({ expected: nul(day), note: nul(str) }, []),

  InvoiceInput: obj(
    {
      order: str,
      number: str,
      ettn: nul({ type: "string", description: "The e-Fatura's UUID: an invoice with the same one is refused." }),
      date: day,
      due: nul({ ...day, description: "The date plus the order's payment terms when left out." }),
      total: nul(minor("The total the invoice states; held when it does not add up.")),
      lines: arr(obj({ line: str, quantity: qty, unitPrice: minor(), kdvRate: int }, ["line", "quantity", "unitPrice"])),
      note: nul(str),
    },
    ["order", "number", "date"],
  ),
  Note: obj({ note: str }),
  Invoice: obj(
    {
      id: str,
      number: str,
      ettn: nul(str),
      supplier: obj({ id: str, name: str, iban: nul(str) }),
      order: obj({ id: str, number: str }),
      date: day,
      due: day,
      currency: str,
      net: minor(),
      kdv: minor(),
      total: minor(),
      statedTotal: nul(minor()),
      state: INVOICE_STATE,
      issues: arr(ref("Issue")),
      lines: arr(obj({ id: str, line: str, description: str, quantity: qty, unitPrice: minor(), kdvRate: int, net: minor() })),
      note: nul(str),
      decidedBy: nul(str),
      decidedAt: nul(dt),
      paidOn: nul(day),
      paidBy: nul(str),
      createdBy: str,
      createdAt: dt,
      history: arr(ref("History")),
    },
    [
      "id",
      "number",
      "ettn",
      "supplier",
      "order",
      "date",
      "due",
      "currency",
      "net",
      "kdv",
      "total",
      "statedTotal",
      "state",
      "issues",
      "lines",
      "note",
      "decidedBy",
      "decidedAt",
      "paidOn",
      "paidBy",
      "createdBy",
      "createdAt",
    ],
  ),
  Invoices: obj({ invoices: arr(ref("Invoice")) }),
  Payables: obj({
    due: nul(day),
    invoices: arr(ref("Invoice")),
    totals: arr(obj({ currency: str, amount: minor() })),
    missingIban: { type: "array", items: str, description: "Suppliers on the list with no IBAN." },
  }),
  PaidInput: obj({ invoices: arr(str), paidOn: day }, ["invoices"]),
  Paid: obj({ paidOn: day, invoices: arr(ref("Invoice")) }),

  SupplierInput: obj(
    {
      name: str,
      taxNumber: nul({ type: "string", description: "VKN (10 digits) or T.C. kimlik number (11), with its check digits." }),
      taxOffice: nul(str),
      email: nul(str),
      phone: nul(str),
      address: nul(str),
      iban: nul(str),
      currency: str,
      paymentDays: nul(int),
      categories: arr(str),
      contacts: arr(obj({ name: str, role: nul(str), email: nul(str), phone: nul(str) }, ["name"])),
      notes: nul(str),
      state: en("active", "blocked"),
      blockedReason: nul(str),
    },
    [],
  ),
  SupplierStats: obj({
    orders: int,
    open: int,
    spend: minor("Invoiced this year, in kuruş without KDV."),
    onTime: nul({ type: "number", description: "The share of orders received by their expected day, 0 to 1." }),
    late: int,
    averageDelayDays: nul(num),
  }),
  Supplier: obj(
    {
      id: str,
      name: str,
      taxNumber: nul(str),
      taxOffice: nul(str),
      email: nul(str),
      phone: nul(str),
      address: nul(str),
      iban: nul(str),
      currency: str,
      paymentDays: nul(int),
      categories: arr(str),
      contacts: arr(obj({ name: str, role: nul(str), email: nul(str), phone: nul(str) })),
      notes: nul(str),
      state: en("active", "blocked"),
      blockedReason: nul(str),
      documentsExpiring: { type: "integer", description: "Documents that expire within 30 days, or did." },
      stats: ref("SupplierStats"),
      createdBy: str,
      createdAt: dt,
      updatedAt: dt,
      documents: arr(
        obj({
          id: str,
          name: str,
          kind: en("contract", "certificate", "tax", "insurance", "other"),
          expires: nul(day),
          filename: str,
          contentType: str,
          size: int,
          uploadedBy: str,
          uploadedAt: dt,
        }),
      ),
      prices: arr(obj({ description: str, order: str, at: dt, unitPrice: minor(), currency: str, quantity: qty, unit: str })),
      history: arr(ref("History")),
    },
    [
      "id",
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
      "documentsExpiring",
      "stats",
      "createdBy",
      "createdAt",
      "updatedAt",
    ],
  ),
  Suppliers: obj({ suppliers: arr(ref("Supplier")) }),
  ImportInput: obj({ csv: { type: "string", description: "The file's text; the first row names the columns." } }),
  Imported: obj({ added: int, updated: int, skipped: arr(obj({ row: int, reason: str })) }),

  SpendReport: obj({
    from: day,
    to: day,
    by: en("supplier", "department", "category", "month"),
    currency: { const: "TRY" },
    items: arr(obj({ id: str, name: str, ordered: minor("Sent orders, in kuruş without KDV."), invoiced: minor("Invoices, in kuruş without KDV.") })),
    total: obj({ ordered: minor(), invoiced: minor() }),
  }),
  SupplierReport: obj({
    suppliers: arr(
      obj({
        id: str,
        name: str,
        state: en("active", "blocked"),
        orders: int,
        open: int,
        spend: minor(),
        onTime: nul(num),
        late: int,
        averageDelayDays: nul(num),
      }),
    ),
  }),
  PriceReport: obj({
    q: str,
    lines: arr(obj({ description: str, sku: nul(str), supplier: Named, order: str, at: dt, quantity: qty, unit: str, unitPrice: minor(), currency: str })),
  }),
  Received: obj({
    items: arr(
      obj({
        seq: { type: "integer", description: "Ask for what comes after the last one taken with ?after=." },
        id: str,
        kind: nul({ ...en("stock", "asset"), description: "stock for Inventory, asset for Assets, by the category's `to` in the file." }),
        receipt: str,
        receivedOn: day,
        receivedBy: str,
        order: obj({ id: str, number: str, currency: str }),
        supplier: obj({ id: str, name: str, taxNumber: nul(str) }),
        request: obj({ id: str, number: str, requester: obj({ name: str, email: nul(str) }), department: nul(Named) }),
        category: Named,
        line: obj({ id: str, description: str, sku: nul(str), unit: str, unitPrice: minor("Without KDV, in the order's currency.") }),
        quantity: qty,
        serials: arr(str),
      }),
    ),
    next: { type: "integer", description: "The seq to ask after next time." },
  }),
};

const paths: Record<string, Record<string, unknown>> = {
  "/api/v1/version": {
    get: pub({ operationId: "version", tags: ["Product"], summary: "The product and its version", responses: { "200": ok(ref("Version")) } }),
  },
  "/api/v1/products": {
    get: op("user", { operationId: "products", tags: ["Product"], summary: "The install's other OpenAsy products", responses: { "200": ok(ref("Products")) } }),
  },
  "/api/v1/me": {
    get: op("user", { operationId: "me", tags: ["Product"], summary: "The caller, their department and manager", responses: { "200": ok(ref("Me")) } }),
  },
  "/api/v1/summary": {
    get: op("user", {
      operationId: "summary",
      tags: ["Product"],
      summary: "What waits for the caller: their requests, approvals, and for buyers the rest",
      responses: { "200": ok(ref("Summary")) },
    }),
  },
  "/api/v1/choices": {
    get: op("user", {
      operationId: "choices",
      tags: ["Requests"],
      summary: "What a request can name: departments, categories, budgets, currencies, KDV rates, suppliers",
      responses: { "200": ok(ref("Choices")) },
    }),
  },
  "/api/v1/settings": {
    get: op("viewer", {
      operationId: "settings",
      tags: ["Settings"],
      summary: "The settings file as applied; nothing changes it here",
      responses: { "200": ok(ref("Settings")) },
    }),
  },
  "/api/v1/integrations": {
    get: op("viewer", {
      operationId: "integrations",
      tags: ["Settings"],
      summary: "HR, the mail server, and what Inventory and Assets can read",
      responses: { "200": ok(ref("Integrations")) },
    }),
  },
  "/api/v1/people": {
    get: op("viewer", {
      operationId: "people",
      tags: ["Settings"],
      summary: "People and their managers, from HR or the file",
      responses: { "200": ok(ref("People")) },
    }),
  },
  "/api/v1/budgets": {
    get: op("viewer", {
      operationId: "budgets",
      tags: ["Budgets"],
      summary: "Each budget of a year: pending, committed, spent and remaining",
      parameters: [query("year", "This year when left out.", { type: "string", examples: ["2026"] })],
      responses: { "200": ok(ref("Budgets")), "422": problem },
    }),
  },

  "/api/v1/requests": {
    get: op("user", {
      operationId: "listRequests",
      tags: ["Requests"],
      summary: "Requests: the caller's, those waiting for them, those they decided, or all",
      parameters: [
        query("scope", "mine (default), approve, decided, or all (viewers and above).", en("mine", "approve", "decided", "all")),
        query("state", "One or more states, comma separated."),
        query("q", "Part of the number, title or requester."),
      ],
      responses: { "200": ok(ref("Requests")), "422": problem },
    }),
    post: op("user", {
      operationId: "createRequest",
      tags: ["Requests"],
      summary: "Ask to buy something",
      description:
        "It starts as a draft unless submit is true. Another product (Inventory, for a reorder) sends its own externalId: the same one is taken once, and the answer is 200 with the request made the first time.",
      requestBody: json(ref("RequestInput")),
      responses: { "201": ok(ref("Request"), "Made."), "200": ok(ref("Request"), "Made before, with this externalId."), ...FAILS },
    }),
  },
  "/api/v1/requests/plan": {
    post: op("user", {
      operationId: "planRequest",
      tags: ["Requests"],
      summary: "Who would approve a request like this, and its budget, before it is sent",
      description: "Nothing is kept: the form asks as it is filled in.",
      requestBody: json(ref("PlanInput")),
      responses: { "200": ok(ref("Plan")), ...FAILS },
    }),
  },
  "/api/v1/requests/{id}": {
    get: op("user", {
      operationId: "getRequest",
      tags: ["Requests"],
      summary: "One request, with who approves it and its history",
      description: "The requester, its approvers and viewers see it.",
      parameters: [id("The request's id or number.")],
      responses: { "200": ok(ref("Request")), "404": problem },
    }),
    patch: op("user", {
      operationId: "updateRequest",
      tags: ["Requests"],
      summary: "Change a draft",
      parameters: [id("The request's id or number.")],
      requestBody: json(ref("RequestPatch")),
      responses: { "200": ok(ref("Request")), ...FAILS },
    }),
    delete: op("user", {
      operationId: "removeRequest",
      tags: ["Requests"],
      summary: "Remove a draft that was never sent",
      parameters: [id("The request's id or number.")],
      responses: { "204": noContent("Removed."), "404": problem, "409": problem },
    }),
  },
  ...Object.fromEntries(
    (
      [
        [
          "submit",
          "submitRequest",
          "Send a draft for approval",
          "The steps come from the file's rules for its amount, department and category, and from its budget.",
          null,
        ],
        ["approve", "approveRequest", "Approve the step that waits for the caller", null, "Decision"],
        ["reject", "rejectRequest", "Reject it, with the reason", null, "Decision"],
        ["return", "returnRequest", "Send it back to its requester as a draft, with what to change", null, "Decision"],
        ["cancel", "cancelRequest", "Cancel a request not ordered yet", "The requester or a buyer.", "Decision"],
      ] as const
    ).map(([action, operationId, summary, description, input]) => [
      `/api/v1/requests/{id}/${action}`,
      {
        post: op("user", {
          operationId,
          tags: ["Requests"],
          summary,
          ...(description && { description }),
          parameters: [id("The request's id or number.")],
          ...(input && { requestBody: optJson(ref(input)) }),
          responses: { "200": ok(ref("Request")), ...FAILS },
        }),
      },
    ]),
  ),
  "/api/v1/requests/{id}/reassign": {
    post: op("editor", {
      operationId: "reassignRequest",
      tags: ["Requests"],
      summary: "Pass the waiting step to another member",
      parameters: [id("The request's id or number.")],
      requestBody: json(ref("Reassign")),
      responses: { "200": ok(ref("Request")), ...FAILS },
    }),
  },

  "/api/v1/rfqs": {
    get: op("viewer", {
      operationId: "listRfqs",
      tags: ["Quotes"],
      summary: "Quote requests",
      parameters: [query("state", "open, awarded, cancelled or all (default).", en("open", "awarded", "cancelled", "all"))],
      responses: { "200": ok(ref("Rfqs")), "422": problem },
    }),
    post: op("editor", {
      operationId: "createRfq",
      tags: ["Quotes"],
      summary: "Ask a few suppliers for quotes for an approved request",
      description: "Purchasing does not run tenders or bidding: the quotes are recorded here as the suppliers send them.",
      requestBody: json(ref("RfqInput")),
      responses: { "201": ok(ref("Rfq"), "Made."), ...FAILS },
    }),
  },
  "/api/v1/rfqs/{id}": {
    get: op("viewer", {
      operationId: "getRfq",
      tags: ["Quotes"],
      summary: "One quote request, with the quotes side by side",
      parameters: [id("The quote request's id or number.")],
      responses: { "200": ok(ref("Rfq")), "404": problem },
    }),
  },
  "/api/v1/rfqs/{id}/suppliers": {
    post: op("editor", {
      operationId: "inviteSupplier",
      tags: ["Quotes"],
      summary: "Ask one more supplier",
      parameters: [id("The quote request's id or number.")],
      requestBody: json(ref("Invite")),
      responses: { "200": ok(ref("Rfq")), ...FAILS },
    }),
  },
  "/api/v1/rfqs/{id}/quotes": {
    post: op("editor", {
      operationId: "recordQuote",
      tags: ["Quotes"],
      summary: "Record a supplier's quote, or change it",
      parameters: [id("The quote request's id or number.")],
      requestBody: json(ref("QuoteInput")),
      responses: { "200": ok(ref("Rfq")), ...FAILS },
    }),
  },
  "/api/v1/rfqs/{id}/award": {
    post: op("editor", {
      operationId: "awardRfq",
      tags: ["Quotes"],
      summary: "Order from one supplier at its quote",
      description: "A draft order at the quote's prices; expected is today plus the quote's delivery days when left out.",
      parameters: [id("The quote request's id or number.")],
      requestBody: json(ref("Award")),
      responses: { "201": ok(ref("Order"), "The draft order."), ...FAILS },
    }),
  },
  "/api/v1/rfqs/{id}/cancel": {
    post: op("editor", {
      operationId: "cancelRfq",
      tags: ["Quotes"],
      summary: "Stop asking",
      parameters: [id("The quote request's id or number.")],
      responses: { "200": ok(ref("Rfq")), ...FAILS },
    }),
  },

  "/api/v1/orders": {
    get: op("user", {
      operationId: "listOrders",
      tags: ["Orders"],
      summary: "Orders",
      description: "Viewers and above see every order; a member sees the orders of their own requests.",
      parameters: [
        query("state", "One or more states, comma separated; open is sent and partial, late those past their expected day."),
        query("supplier", "A supplier's id."),
        query("q", "Part of the number, title or supplier."),
      ],
      responses: { "200": ok(ref("Orders")), "422": problem },
    }),
    post: op("editor", {
      operationId: "createOrder",
      tags: ["Orders"],
      summary: "Make a draft order from an approved request",
      description:
        "With the request's lines at its prices, or at the prices given. The order may come to more than was approved only by the file's price tolerance; more needs a new request.",
      requestBody: json(ref("OrderInput")),
      responses: { "201": ok(ref("Order"), "Made."), ...FAILS },
    }),
  },
  "/api/v1/orders/{id}": {
    get: op("user", {
      operationId: "getOrder",
      tags: ["Orders"],
      summary: "One order, with what arrived, its invoices and its history",
      parameters: [id("The order's id or number.")],
      responses: { "200": ok(ref("Order")), "404": problem },
    }),
    patch: op("editor", {
      operationId: "updateOrder",
      tags: ["Orders"],
      summary: "Change a draft order",
      parameters: [id("The order's id or number.")],
      requestBody: json(ref("OrderPatch")),
      responses: { "200": ok(ref("Order")), ...FAILS },
    }),
  },
  "/api/v1/orders/{id}/send": {
    post: op("editor", {
      operationId: "sendOrder",
      tags: ["Orders"],
      summary: "Send the order to the supplier as a link to it, by email",
      description:
        "The supplier opens the link, downloads the PDF and confirms it, without signing in. Sending again makes a new link; the old one stops working. Without a mail server, the link is given to send yourself.",
      parameters: [id("The order's id or number.")],
      requestBody: optJson(ref("SendInput")),
      responses: { "200": ok(ref("Sent")), ...FAILS },
    }),
  },
  "/api/v1/orders/{id}/pdf": {
    get: op("user", {
      operationId: "orderPdf",
      tags: ["Orders"],
      summary: "The order as a PDF",
      parameters: [id("The order's id or number."), LANG],
      responses: { "200": file(["application/pdf"], "The PDF."), "404": problem, "422": problem },
    }),
  },
  "/api/v1/orders/{id}/cancel": {
    post: op("editor", {
      operationId: "cancelOrder",
      tags: ["Orders"],
      summary: "Cancel an order nothing arrived on; its request can be ordered again",
      parameters: [id("The order's id or number.")],
      requestBody: json(ref("Reason")),
      responses: { "200": ok(ref("Order")), ...FAILS },
    }),
  },
  "/api/v1/orders/{id}/close": {
    post: op("editor", {
      operationId: "closeOrder",
      tags: ["Orders"],
      summary: "Expect nothing more on an order",
      description: "What was not received leaves the budget.",
      parameters: [id("The order's id or number.")],
      requestBody: json(ref("Reason")),
      responses: { "200": ok(ref("Order")), ...FAILS },
    }),
  },
  "/api/v1/orders/{id}/receipts": {
    post: op("user", {
      operationId: "receive",
      tags: ["Orders"],
      summary: "Receive goods, in part or in full",
      description:
        "A buyer, or whoever asked for them. Held invoices of the order are matched again. Received lines are offered to Inventory or Assets by the category (GET /api/v1/received).",
      parameters: [id("The order's id or number.")],
      requestBody: json(ref("ReceiptInput")),
      responses: { "201": ok(ref("Order"), "Received."), ...FAILS },
    }),
  },

  "/api/v1/shared/orders/{token}": {
    get: pub({
      operationId: "sharedOrder",
      tags: ["Supplier"],
      summary: "The order the supplier's link opens",
      description: "No sign-in: the token from the email is the key, until the link expires or the order is sent again or cancelled.",
      parameters: [id("The token from the supplier's link.", "token")],
      responses: { "200": ok(ref("SharedOrder")), "404": problem },
    }),
  },
  "/api/v1/shared/orders/{token}/pdf": {
    get: pub({
      operationId: "sharedOrderPdf",
      tags: ["Supplier"],
      summary: "The order's PDF, for the supplier",
      parameters: [id("The token from the supplier's link.", "token"), LANG],
      responses: { "200": file(["application/pdf"], "The PDF."), "404": problem, "422": problem },
    }),
  },
  "/api/v1/shared/orders/{token}/acknowledge": {
    post: pub({
      operationId: "acknowledgeOrder",
      tags: ["Supplier"],
      summary: "The supplier confirms the order, and the day they will deliver",
      parameters: [id("The token from the supplier's link.", "token")],
      requestBody: optJson(ref("Acknowledge")),
      responses: { "200": ok(ref("SharedOrder")), ...FAILS },
    }),
  },

  "/api/v1/invoices": {
    get: op("viewer", {
      operationId: "listInvoices",
      tags: ["Invoices"],
      summary: "Supplier invoices",
      parameters: [query("state", "One or more states, comma separated."), query("ettn", "An e-Fatura's UUID."), query("order", "An order's id or number.")],
      responses: { "200": ok(ref("Invoices")), "422": problem },
    }),
    post: op("editor", {
      operationId: "createInvoice",
      tags: ["Invoices"],
      summary: "Record a supplier's invoice and match it",
      description:
        "Matched against the order and what was received, line by line. Without lines, everything received and not billed yet is billed at the order's prices. Invoices (the product) can hand incoming e-Fatura here with their ETTN.",
      requestBody: json(ref("InvoiceInput")),
      responses: { "201": ok(ref("Invoice"), "Recorded."), ...FAILS },
    }),
  },
  "/api/v1/invoices/{id}": {
    get: op("viewer", {
      operationId: "getInvoice",
      tags: ["Invoices"],
      summary: "One invoice, with its match and history",
      parameters: [id("The invoice's id.")],
      responses: { "200": ok(ref("Invoice")), "404": problem },
    }),
  },
  "/api/v1/invoices/{id}/approve": {
    post: op("editor", {
      operationId: "approveInvoice",
      tags: ["Invoices"],
      summary: "Approve a held invoice for payment, with the reason",
      parameters: [id("The invoice's id.")],
      requestBody: json(ref("Note")),
      responses: { "200": ok(ref("Invoice")), ...FAILS },
    }),
  },
  "/api/v1/invoices/{id}/reject": {
    post: op("editor", {
      operationId: "rejectInvoice",
      tags: ["Invoices"],
      summary: "Reject an invoice, with the reason",
      parameters: [id("The invoice's id.")],
      requestBody: json(ref("Note")),
      responses: { "200": ok(ref("Invoice")), ...FAILS },
    }),
  },
  "/api/v1/payments": {
    get: op("viewer", {
      operationId: "payables",
      tags: ["Payments"],
      summary: "Matched and approved invoices to pay",
      parameters: [query("due", "Only those due by this day.", day)],
      responses: { "200": ok(ref("Payables")), "422": problem },
    }),
  },
  "/api/v1/payments/file": {
    get: op("editor", {
      operationId: "paymentFile",
      tags: ["Payments"],
      summary: "The payment list as CSV, for the bank",
      description: "Payments are made from the bank; Purchasing prepares the list.",
      parameters: [query("due", "Only those due by this day.", day), query("invoices", "Only these invoices' ids, comma separated.")],
      responses: { "200": { description: "CSV.", content: { "text/csv": { schema: str } } }, "422": problem },
    }),
  },
  "/api/v1/payments/paid": {
    post: op("editor", {
      operationId: "markPaid",
      tags: ["Payments"],
      summary: "Mark invoices paid",
      requestBody: json(ref("PaidInput")),
      responses: { "200": ok(ref("Paid")), ...FAILS },
    }),
  },

  "/api/v1/suppliers": {
    get: op("viewer", {
      operationId: "listSuppliers",
      tags: ["Suppliers"],
      summary: "Suppliers, with how they deliver",
      parameters: [query("state", "active, blocked or all (default).", en("active", "blocked", "all")), query("q", "Part of the name, tax number or email.")],
      responses: { "200": ok(ref("Suppliers")), "422": problem },
    }),
    post: op("editor", {
      operationId: "createSupplier",
      tags: ["Suppliers"],
      summary: "Add a supplier",
      requestBody: json(ref("SupplierInput")),
      responses: { "201": ok(ref("Supplier"), "Added."), ...FAILS },
    }),
  },
  "/api/v1/suppliers/import": {
    post: op("editor", {
      operationId: "importSuppliers",
      tags: ["Suppliers"],
      summary: "Add or update suppliers from a CSV",
      description:
        "Columns: name, tax_number, tax_office, email, phone, iban, payment_terms, currency, address (or Unvan, VKN, Vergi dairesi, E-posta, Telefon, IBAN, Vade, Para birimi, Adres). A supplier with the same tax number, or else the same name, is updated; a row that cannot be read is skipped and said why.",
      requestBody: json(ref("ImportInput")),
      responses: { "200": ok(ref("Imported")), ...FAILS },
    }),
  },
  "/api/v1/suppliers/{id}": {
    get: op("viewer", {
      operationId: "getSupplier",
      tags: ["Suppliers"],
      summary: "One supplier, with documents, prices paid and history",
      parameters: [id("The supplier's id.")],
      responses: { "200": ok(ref("Supplier")), "404": problem },
    }),
    patch: op("editor", {
      operationId: "updateSupplier",
      tags: ["Suppliers"],
      summary: "Change a supplier, or block it",
      parameters: [id("The supplier's id.")],
      requestBody: json(ref("SupplierInput")),
      responses: { "200": ok(ref("Supplier")), ...FAILS },
    }),
  },
  "/api/v1/suppliers/{id}/documents": {
    post: op("editor", {
      operationId: "addDocument",
      tags: ["Suppliers"],
      summary: "Add a document: a contract, a certificate, the tax certificate",
      description: "The body is the file: a PDF, JPEG or PNG, up to 10 MB, read by its bytes. A PDF with scripts is refused.",
      parameters: [
        id("The supplier's id."),
        { ...query("name", "What it is.", str), required: true },
        query("kind", "contract, certificate, tax, insurance or other (default).", en("contract", "certificate", "tax", "insurance", "other")),
        query("expires", "The day it expires.", day),
        query("filename", "The file's name."),
      ],
      requestBody: {
        required: true,
        content: Object.fromEntries(
          ["application/pdf", "image/jpeg", "image/png", "application/octet-stream"].map((t) => [t, { schema: { type: "string", format: "binary" } }]),
        ),
      },
      responses: { "201": ok(ref("Supplier"), "Added."), "413": problem, "415": problem, ...FAILS },
    }),
  },
  "/api/v1/suppliers/{id}/documents/{doc}": {
    get: op("viewer", {
      operationId: "getDocument",
      tags: ["Suppliers"],
      summary: "Download a document",
      parameters: [id("The supplier's id."), id("The document's id.", "doc")],
      responses: { "200": file(["application/pdf", "image/jpeg", "image/png"], "The file."), "404": problem },
    }),
    delete: op("editor", {
      operationId: "removeDocument",
      tags: ["Suppliers"],
      summary: "Remove a document",
      parameters: [id("The supplier's id."), id("The document's id.", "doc")],
      responses: { "204": noContent("Removed."), "404": problem },
    }),
  },

  "/api/v1/reports/spend": {
    get: op("viewer", {
      operationId: "spendReport",
      tags: ["Reports"],
      summary: "Spend by supplier, department, category or month, ordered and invoiced",
      parameters: [
        query("from", "This year's first day when left out.", day),
        query("to", "This year's last day when left out.", day),
        query("by", "supplier (default), department, category or month.", en("supplier", "department", "category", "month")),
      ],
      responses: { "200": ok(ref("SpendReport")), "422": problem },
    }),
  },
  "/api/v1/reports/suppliers": {
    get: op("viewer", {
      operationId: "supplierReport",
      tags: ["Reports"],
      summary: "How each supplier delivers, and what was spent with them this year",
      responses: { "200": ok(ref("SupplierReport")) },
    }),
  },
  "/api/v1/reports/prices": {
    get: op("viewer", {
      operationId: "priceReport",
      tags: ["Reports"],
      summary: "The prices paid for a thing over time",
      parameters: [{ ...query("q", "Part of what was bought, or its SKU."), required: true }, query("supplier", "A supplier's id.")],
      responses: { "200": ok(ref("PriceReport")), "422": problem },
    }),
  },
  "/api/v1/exports/{kind}": {
    get: op("viewer", {
      operationId: "exportCsv",
      tags: ["Reports"],
      summary: "Requests, orders (by line), invoices or suppliers as CSV, for the accountant",
      parameters: [
        { name: "kind", in: "path", required: true, schema: en("requests", "orders", "invoices", "suppliers") },
        query("from", "This year's first day when left out.", day),
        query("to", "This year's last day when left out.", day),
      ],
      responses: { "200": { description: "CSV.", content: { "text/csv": { schema: str } } }, "422": problem },
    }),
  },
  "/api/v1/received": {
    get: op("viewer", {
      operationId: "received",
      tags: ["Other products"],
      summary: "What was received, in order: for Inventory (stock) and Assets (hardware)",
      description:
        "Inventory and Assets read this with a viewer token and keep the last seq they took. A line is stock or asset by its request's category (`to` in the file) when it was received.",
      parameters: [
        query("after", "The last seq taken; 0 for the start.", int),
        query("kind", "stock, asset or all (default).", en("stock", "asset", "all")),
        query("limit", "1 to 500; 100 when left out.", int),
      ],
      responses: { "200": ok(ref("Received")), "422": problem },
    }),
  },

  "/healthz": { get: pub({ operationId: "healthz", tags: ["Product"], summary: "Alive", responses: { "200": ok(ref("Status")) } }) },
  "/readyz": {
    get: pub({ operationId: "readyz", tags: ["Product"], summary: "Ready", responses: { "200": ok(ref("Status")), "503": ok(ref("Status"), "Not ready.") } }),
  },
  "/metrics": {
    get: pub({
      operationId: "metrics",
      tags: ["Product"],
      summary: "Prometheus metrics",
      responses: { "200": { description: "Metrics.", content: { "text/plain": { schema: str } } } },
    }),
  },
};

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
const doc = {
  openapi: "3.1.0",
  info: {
    title: "OpenAsy Purchasing",
    version,
    description:
      "Purchase requests approved by the rules in purchasing.yaml (by amount, department and category, and finance when a request is over its budget), suppliers with their terms and documents, quotes compared, orders sent to suppliers as a link to their PDF, goods received in part or in full, supplier invoices matched three ways against the order and what arrived, budgets by department, the payment list for the bank, reports and CSV exports. Amounts are whole numbers of minor units (kuruş for TRY), quantities whole thousandths. Every member asks for what they need, approves what names them and receives what they asked for; viewers read everything; editors buy, receive, record invoices and pay; admins also manage members and tokens.",
    license: { name: "AGPL-3.0-only", identifier: "AGPL-3.0-only" },
  },
  servers: [{ url: "/" }],
  security: SECURE,
  paths,
  components: {
    securitySchemes: {
      session: { type: "apiKey", in: "cookie", name: "openasy_session" },
      apiToken: { type: "http", scheme: "bearer", description: "An API token made under Settings, API tokens." },
      adminToken: { type: "http", scheme: "bearer", description: "Tests only." },
    },
    responses: { Problem: { description: "A problem (RFC 9457).", content: { "application/problem+json": { schema: ref("Problem") } } } },
    schemas,
  },
};

export const OPENAPI = doc;
const text = JSON.stringify(doc, null, 2) + "\n";
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop()!)) {
  writeFileSync(new URL("../openapi.json", import.meta.url), text);
  console.log("openapi.json written");
}
export const OPENAPI_TEXT = text;
