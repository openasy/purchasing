// Prometheus text exposition, written by hand: a few lines, no client library needed. No metric carries an amount or a
// name.
const requests = new Map<string, number>();

export function countRequest(method: string, route: string, status: number) {
  const key = `method="${method}",route="${route}",status="${status}"`;
  requests.set(key, (requests.get(key) ?? 0) + 1);
}

export interface Gauges {
  requests: Record<string, number>;
  orders: Record<string, number>;
  invoices: Record<string, number>;
  pendingSteps: number;
  lateOrders: number;
  outbox: number;
  /** 1 when the last call to the link worked (or none was made), 0 when it failed. */
  links: Record<string, number>;
  counters: { decisions: Map<string, number>; emails: Map<string, number>; matches: Map<string, number>; syncs: Map<string, number> };
  /** 1 when the settings file on disk could not be applied and an older version is in use. */
  fileError: boolean;
}

export function renderMetrics(version: string, g: Gauges): string {
  const counter = (name: string, help: string, label: string, m: Map<string, number>) => [
    `# HELP ${name} ${help}`,
    `# TYPE ${name} counter`,
    ...[...m].map(([k, n]) => `${name}{${label}="${k}"} ${n}`),
  ];
  const lines = [
    "# HELP openasy_build_info Build information.",
    "# TYPE openasy_build_info gauge",
    `openasy_build_info{product="purchasing",version="${version}"} 1`,
    "# HELP openasy_http_requests_total HTTP requests handled.",
    "# TYPE openasy_http_requests_total counter",
    ...[...requests].map(([labels, n]) => `openasy_http_requests_total{${labels}} ${n}`),
    "# HELP openasy_purchasing_requests Purchase requests, by state.",
    "# TYPE openasy_purchasing_requests gauge",
    ...["draft", "pending", "approved", "rejected", "ordered", "cancelled"].map((s) => `openasy_purchasing_requests{state="${s}"} ${g.requests[s] ?? 0}`),
    "# HELP openasy_purchasing_orders Orders, by state.",
    "# TYPE openasy_purchasing_orders gauge",
    ...["draft", "sent", "partial", "received", "closed", "cancelled"].map((s) => `openasy_purchasing_orders{state="${s}"} ${g.orders[s] ?? 0}`),
    "# HELP openasy_purchasing_invoices Supplier invoices, by state.",
    "# TYPE openasy_purchasing_invoices gauge",
    ...["matched", "held", "approved", "rejected", "paid"].map((s) => `openasy_purchasing_invoices{state="${s}"} ${g.invoices[s] ?? 0}`),
    "# HELP openasy_purchasing_pending_steps Approval steps waiting for someone.",
    "# TYPE openasy_purchasing_pending_steps gauge",
    `openasy_purchasing_pending_steps ${g.pendingSteps}`,
    "# HELP openasy_purchasing_orders_late Sent orders past their expected day with goods still to come.",
    "# TYPE openasy_purchasing_orders_late gauge",
    `openasy_purchasing_orders_late ${g.lateOrders}`,
    "# HELP openasy_purchasing_outbox Emails waiting to be sent.",
    "# TYPE openasy_purchasing_outbox gauge",
    `openasy_purchasing_outbox ${g.outbox}`,
    "# HELP openasy_purchasing_link_up 1 when the last call to HR or the mail server worked.",
    "# TYPE openasy_purchasing_link_up gauge",
    ...Object.entries(g.links).map(([k, v]) => `openasy_purchasing_link_up{link="${k}"} ${v}`),
    ...counter("openasy_purchasing_decisions_total", "Approval decisions, by result.", "result", g.counters.decisions),
    ...counter("openasy_purchasing_emails_total", "Order emails, by result.", "result", g.counters.emails),
    ...counter("openasy_purchasing_matches_total", "Invoices matched or held.", "result", g.counters.matches),
    ...counter("openasy_purchasing_syncs_total", "Reads of HR's people, by result.", "result", g.counters.syncs),
    "# HELP openasy_purchasing_config_error 1 when the settings file could not be applied and its last good version is in use.",
    "# TYPE openasy_purchasing_config_error gauge",
    `openasy_purchasing_config_error ${g.fileError ? 1 : 0}`,
    "# HELP process_uptime_seconds Seconds since the process started.",
    "# TYPE process_uptime_seconds gauge",
    `process_uptime_seconds ${process.uptime().toFixed(0)}`,
  ];
  return lines.join("\n") + "\n";
}
