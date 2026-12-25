// The UI is an ordinary client of the public API (ADR 0014, 0018). Types follow openapi.json. Amounts are whole numbers
// of minor units (kuruş for TRY) and quantities whole thousandths, as the API gives them; the pages work out nothing
// that decides anything.

export interface ProductLink {
  id: string;
  url: string;
}
export interface Named {
  id: string;
  name: string;
}
export interface HistoryItem {
  at: string;
  by: string;
  action: string;
  text: string | null;
}

export type RequestState = "draft" | "pending" | "approved" | "rejected" | "ordered" | "cancelled";
export type OrderState = "draft" | "sent" | "partial" | "received" | "closed" | "cancelled";
export type InvoiceState = "matched" | "held" | "approved" | "rejected" | "paid";
export type StepState = "waiting" | "pending" | "approved" | "rejected" | "returned" | "cancelled";

export interface Me {
  member: { id: string; name: string; email: string | null; role: string };
  person: { name: string | null; department: Named | null; manager: string | null; source: "hr" | "file" } | null;
  buyer: boolean;
}

export interface Summary {
  mine: Record<RequestState, number>;
  toApprove: number;
  buying: {
    readyToOrder: number;
    openRfqs: number;
    drafts: number;
    expected: number;
    late: number;
    held: number;
    toPay: number;
    toPayTry: number;
    documentsExpiring: number;
  } | null;
}

export interface Choices {
  currencies: string[];
  kdvRates: number[];
  departments: Named[];
  categories: Array<{ id: string; name: string; to: "inventory" | "assets" | null }>;
  budgets: Array<{ id: string; name: string; department: string; categories: string[]; year: number }>;
  suppliers: Named[];
}

export interface LineInput {
  description: string;
  sku?: string | null;
  quantity: number;
  unit: string;
  unitPrice: number;
  kdvRate: number;
}

export interface Step {
  position: number;
  kind: "manager" | "finance" | "member";
  approver: string | null;
  approverName: string | null;
  why: string;
  state: StepState;
  by: string | null;
  at: string | null;
  comment: string | null;
}

export interface Plan {
  netTry: number;
  department: Named | null;
  budget: { id: string; name: string; year: number; amount: number; remaining: number } | null;
  overBudget: { budget: string; remaining: number } | null;
  steps: Array<{ kind: Step["kind"]; approver: string | null; approverName: string | null; why: string }>;
}

export interface Request {
  id: string;
  number: string;
  title: string;
  reason: string | null;
  requester: { id: string; name: string; email: string | null };
  department: Named | null;
  category: Named;
  budget: { id: string; name: string; year: number; amount: number; remaining: number } | null;
  supplier: Named | null;
  currency: string;
  rate: string | null;
  neededBy: string | null;
  state: RequestState;
  round: number;
  net: number;
  kdv: number;
  total: number;
  netTry: number;
  overBudget: { budget: string; remaining: number } | null;
  lines: Array<LineInput & { id: string; sku: string | null; net: number }>;
  steps: Step[];
  waitingFor: string | null;
  order: { id: string; number: string; state: string } | null;
  rfq: { id: string; number: string; state: string } | null;
  source: string | null;
  externalId: string | null;
  canEdit: boolean;
  canDecide: boolean;
  canCancel: boolean;
  createdAt: string;
  submittedAt: string | null;
  decidedAt: string | null;
  history?: HistoryItem[];
}

export interface Issue {
  code: "not-received" | "quantity" | "over-ordered" | "price" | "kdv" | "total";
  line: string | null;
  description: string | null;
  invoiced: number | null;
  expected: number | null;
}

export interface OrderLine {
  id: string;
  description: string;
  sku: string | null;
  quantity: number;
  unit: string;
  unitPrice: number;
  kdvRate: number;
  net: number;
  received: number;
  invoiced: number;
}

export interface InvoiceSummary {
  id: string;
  number: string;
  date: string;
  due: string;
  total: number;
  state: InvoiceState;
  issues: Issue[];
}

export interface Order {
  id: string;
  number: string;
  title: string;
  request: { id: string; number: string; requester: string; department: Named | null; category: Named };
  supplier: { id: string; name: string; email: string | null };
  currency: string;
  rate: string | null;
  state: OrderState;
  expected: string | null;
  lateDays: number;
  deliverTo: string | null;
  paymentDays: number;
  notes: string | null;
  net: number;
  kdv: number;
  total: number;
  netTry: number;
  lines: OrderLine[];
  goesTo: "inventory" | "assets" | null;
  sentAt: string | null;
  sentBy: string | null;
  sentTo: string | null;
  linkExpires: string | null;
  viewedAt: string | null;
  acknowledgedAt: string | null;
  acknowledgedExpected: string | null;
  acknowledgedNote: string | null;
  receivedAt: string | null;
  closedReason: string | null;
  createdBy: string;
  createdAt: string;
  canEdit: boolean;
  canReceive: boolean;
  receipts?: Array<{
    id: string;
    number: string;
    receivedOn: string;
    note: string | null;
    by: string;
    at: string;
    lines: Array<{ line: string; quantity: number; serials: string[]; goesTo: "inventory" | "assets" | null }>;
  }>;
  invoices?: InvoiceSummary[];
  history?: HistoryItem[];
}

export interface Rfq {
  id: string;
  number: string;
  request: { id: string; number: string; title: string; currency: string; net: number };
  lines: Array<{ id: string; description: string; quantity: number; unit: string; unitPrice: number }>;
  due: string | null;
  note: string | null;
  state: "open" | "awarded" | "cancelled";
  suppliers: Array<{
    id: string;
    name: string;
    state: "active" | "blocked";
    email: string | null;
    quote: {
      net: number;
      prices: Array<{ line: string; unitPrice: number }>;
      deliveryDays: number | null;
      validUntil: string | null;
      note: string | null;
      recordedBy: string;
      recordedAt: string;
    } | null;
  }>;
  lowest: string | null;
  quotes: number;
  order: { id: string; number: string } | null;
  createdBy: string;
  createdAt: string;
  history?: HistoryItem[];
}

export interface Invoice {
  id: string;
  number: string;
  ettn: string | null;
  supplier: { id: string; name: string; iban: string | null };
  order: { id: string; number: string };
  date: string;
  due: string;
  currency: string;
  net: number;
  kdv: number;
  total: number;
  statedTotal: number | null;
  state: InvoiceState;
  issues: Issue[];
  lines: Array<{ id: string; line: string; description: string; quantity: number; unitPrice: number; kdvRate: number; net: number }>;
  note: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  paidOn: string | null;
  paidBy: string | null;
  createdBy: string;
  createdAt: string;
  history?: HistoryItem[];
}

export interface Payables {
  due: string | null;
  invoices: Invoice[];
  totals: Array<{ currency: string; amount: number }>;
  missingIban: string[];
}

export interface SupplierStats {
  orders: number;
  open: number;
  spend: number;
  onTime: number | null;
  late: number;
  averageDelayDays: number | null;
}

export interface Supplier {
  id: string;
  name: string;
  taxNumber: string | null;
  taxOffice: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  iban: string | null;
  currency: string;
  paymentDays: number | null;
  categories: string[];
  contacts: Array<{ name: string; role: string | null; email: string | null; phone: string | null }>;
  notes: string | null;
  state: "active" | "blocked";
  blockedReason: string | null;
  documentsExpiring: number;
  stats: SupplierStats;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  documents?: Array<{
    id: string;
    name: string;
    kind: string;
    expires: string | null;
    filename: string;
    contentType: string;
    size: number;
    uploadedBy: string;
    uploadedAt: string;
  }>;
  prices?: Array<{ description: string; order: string; at: string; unitPrice: number; currency: string; quantity: number; unit: string }>;
  history?: HistoryItem[];
}

export interface Budget {
  id: string;
  name: string;
  department: Named;
  categories: string[];
  year: number;
  amount: number;
  pending: number;
  committed: number;
  spent: number;
  remaining: number;
}

export interface SpendReport {
  from: string;
  to: string;
  by: "supplier" | "department" | "category" | "month";
  currency: "TRY";
  items: Array<{ id: string; name: string; ordered: number; invoiced: number }>;
  total: { ordered: number; invoiced: number };
}

export interface SharedOrder {
  number: string;
  buyer: { name: string; email: string | null; phone: string | null; address: string | null };
  supplier: string;
  state: OrderState;
  sentAt: string | null;
  expected: string | null;
  deliverTo: string | null;
  paymentDays: number;
  currency: string;
  notes: string | null;
  lines: Array<{ description: string; sku: string | null; quantity: number; unit: string; unitPrice: number; kdvRate: number; net: number }>;
  net: number;
  kdv: number;
  total: number;
  acknowledgedAt: string | null;
  acknowledgedExpected: string | null;
  linkExpires: string;
  language: "en" | "tr" | "de";
}

export interface LinkState {
  configured: boolean;
  url: string | null;
  okAt: string | null;
  errorAt: string | null;
  error: string | null;
}

export interface Integrations {
  hr: LinkState & { people: number };
  mail: LinkState & { waiting: number; failed: number };
  inventory: { lines: number; lastSeq: number };
  assets: { lines: number; lastSeq: number };
}

export interface Settings {
  file: { path: string; appliedAt: string | null; error: string | null; warnings: string[] } | null;
  yaml: string;
  config: {
    timeZone: string;
    language: string;
    company: { name: string; taxNumber: string | null; email: string | null };
    currencies: string[];
    kdvRates: number[];
    numbers: Record<string, string>;
    categories: Array<{ id: string; name: string; account: string | null; to: string | null }>;
    approvals: { rules: Array<{ approver: string; over: number; departments: string[]; categories: string[] }>; overBudget: string };
    budgets: Array<{ id: string; name: string; department: string; year: number; amount: number }>;
    matching: { priceTolerance: number; amountTolerance: number };
    orders: { linkDays: number; paymentDays: number; deliverTo: string | null };
    exports: { separator: string; decimal: string };
    people: number;
    hr: { url: string } | null;
    mail: { host: string; port: number; security: string; from: string } | null;
  } | null;
}

export class Unauthorized extends Error {}
/** The signed-in owner or admin has no second factor yet; the sign-in gate asks for one. */
export class MfaSetupRequired extends Error {}
export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

// The session is an HttpOnly cookie set by sign-in (@openasy/auth); the browser sends it, nothing is stored here.
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers: { ...(typeof init.body === "string" ? { "content-type": "application/json" } : {}), ...init.headers },
  });
  if (!res.ok) {
    const problem = (await res.json().catch(() => ({}))) as { code?: string; detail?: string };
    if (res.status === 401) throw new Unauthorized(problem.detail);
    if (problem.code === "mfa-setup-required") throw new MfaSetupRequired(problem.detail);
    throw new ApiError(problem.detail ?? `${path}: ${res.status}`, res.status);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}
