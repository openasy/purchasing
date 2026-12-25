// What the pages share: data loading with the session, formatting money, quantities and days, and the badges records are
// shown with.
import { useAuth } from "@openasy/auth/react";
import { StatusBadge, type Tone } from "@openasy/ui";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  api,
  MfaSetupRequired,
  Unauthorized,
  type HistoryItem,
  type InvoiceState,
  type Issue,
  type OrderState,
  type RequestState,
  type StepState,
} from "./api.ts";
import type { T } from "./i18n.ts";
import { viewerLocale } from "./i18n.ts";

/** Data loading with the session; when it ends, the sign-in screen comes back. */
export function useApi() {
  const { expired, refresh } = useAuth();
  return useCallback(
    async <R,>(path: string, init?: RequestInit): Promise<R> => {
      try {
        return await api<R>(path, init);
      } catch (err) {
        if (err instanceof Unauthorized) expired();
        if (err instanceof MfaSetupRequired) void refresh();
        throw err;
      }
    },
    [expired, refresh],
  );
}
export type Call = ReturnType<typeof useApi>;

/** Loads a path when it changes; `reload` loads it again. undefined while loading, null when it failed. */
export function useLoad<R>(call: Call | typeof api, path: string | null) {
  const [data, setData] = useState<R | null>();
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    void call<R>(path).then(
      (d) => live && setData(d),
      () => live && setData(null),
    );
    return () => {
      live = false;
    };
  }, [call, path, n]);
  return [data, () => setN((x) => x + 1), setData] as const;
}

export const post = (body?: unknown): RequestInit => ({ method: "POST", ...(body !== undefined && { body: JSON.stringify(body) }) });
export const patch = (body: unknown): RequestInit => ({ method: "PATCH", body: JSON.stringify(body) });

/** A status line after something was done, read out by screen readers. */
export function Notice({ children, tone = "success" }: { children: ReactNode; tone?: "success" | "danger" }) {
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={`mb-2.5 rounded-md px-3 py-2 text-sm text-fg ${tone === "danger" ? "bg-danger-soft" : "bg-success-soft"}`}
    >
      {children}
    </div>
  );
}
export type Note = { text: string; tone?: "danger" } | null;

export function Code({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <pre aria-label={label} className="pur-code m-0 overflow-x-auto rounded-md bg-canvas px-2.5 py-2 font-mono text-2xs leading-relaxed text-fg">
      {children}
    </pre>
  );
}

// ---------------------------------------------------------------- formatting

/** Minor units as people read them: 4500000 TRY is "45,000.00 TL" in English and "45.000,00 TL" in Turkish. */
export function money(amount: number, currency = "TRY", locale: string = viewerLocale()) {
  return `${new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount / 100)} ${currency === "TRY" ? "TL" : currency}`;
}

/** An amount as typed in a field: "2400", "2.400,50" or "2,400.50"; minor units, or null when it is not one. */
export function parseMoney(raw: string): number | null {
  let s = raw.replace(/\s|TL|TRY|₺|EUR|USD|€|\$/gi, "");
  if (!s) return null;
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  const dec = lastComma > lastDot ? (/,\d{1,2}$/.test(s) ? "," : null) : lastDot > lastComma ? (/\.\d{1,2}$/.test(s) ? "." : null) : null;
  s = dec === "," ? s.replace(/\./g, "").replace(",", ".") : dec === "." ? s.replace(/,/g, "") : s.replace(/[.,]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const [w, f = ""] = s.split(".");
  return Number(w) * 100 + Number(f.padEnd(2, "0"));
}

/** A quantity kept in thousandths, as people read it: 1500 is 1.5 (1,5). */
export const qty = (q: number, locale: string = viewerLocale()) => new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }).format(q / 1000);

/** A quantity as typed: "12", "1,5"; thousandths, or null. */
export function parseQty(raw: string): number | null {
  const s = raw.trim().replace(",", ".");
  if (!/^\d{1,9}(\.\d{1,3})?$/.test(s)) return null;
  const n = Math.round(Number(s) * 1000);
  return n > 0 ? n : null;
}

export const pct = (share: number, locale: string = viewerLocale()) =>
  new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(share);

export const day = (d: string, locale: string = viewerLocale()) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export const when = (iso: string, locale: string = viewerLocale()) =>
  new Date(iso).toLocaleString(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Today as YYYY-MM-DD in the browser's zone. */
export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Days from today to a day; negative when it is past. */
export const daysTo = (d: string) => Math.round((Date.parse(`${d}T00:00:00Z`) - Date.parse(`${today()}T00:00:00Z`)) / 86_400_000);

// ---------------------------------------------------------------- badges

export const REQUEST_TONE: Record<RequestState, Tone> = {
  draft: "neutral",
  pending: "warning",
  approved: "success",
  rejected: "danger",
  ordered: "info",
  cancelled: "neutral",
};
export const ORDER_TONE: Record<OrderState, Tone> = {
  draft: "neutral",
  sent: "info",
  partial: "warning",
  received: "success",
  closed: "neutral",
  cancelled: "neutral",
};
export const INVOICE_TONE: Record<InvoiceState, Tone> = { matched: "success", held: "danger", approved: "warning", rejected: "neutral", paid: "info" };
export const STEP_TONE: Record<StepState, Tone> = {
  waiting: "neutral",
  pending: "warning",
  approved: "success",
  rejected: "danger",
  returned: "warning",
  cancelled: "neutral",
};

export function RequestBadge({ state, t }: { state: RequestState; t: T }) {
  return <StatusBadge tone={REQUEST_TONE[state]}>{t(`state.request.${state}`)}</StatusBadge>;
}

export function OrderBadge({ state, lateDays, t }: { state: OrderState; lateDays: number; t: T }) {
  return (
    <span className="inline-flex flex-wrap gap-1">
      <StatusBadge tone={ORDER_TONE[state]}>{t(`state.order.${state}`)}</StatusBadge>
      {lateDays > 0 && <StatusBadge tone="danger">{t("orders.late", { count: lateDays })}</StatusBadge>}
    </span>
  );
}

export function InvoiceBadge({ state, t }: { state: InvoiceState; t: T }) {
  return <StatusBadge tone={INVOICE_TONE[state]}>{t(`state.invoice.${state}`)}</StatusBadge>;
}

/** Why an invoice is held, in words. Quantities are thousandths; prices and totals minor units. */
export function issueText(i: Issue, t: T, currency = "TRY", locale: string = viewerLocale()) {
  const n = (x: number | null) =>
    x === null ? "" : i.code === "price" || i.code === "total" ? money(x, currency, locale) : i.code === "kdv" ? `%${x}` : qty(x, locale);
  const text = t(`issue.${i.code}`, { invoiced: n(i.invoiced), expected: n(i.expected) });
  return i.description ? `${i.description}: ${text}` : text;
}

/** A record's history, newest last. */
export function History({ items, t }: { items: HistoryItem[]; t: T }) {
  return (
    <ol className="pur-list flex flex-col gap-1.5 text-xs" aria-label={t("common.history")}>
      {items.map((h, i) => (
        <li key={i} className="flex flex-col">
          <span>
            <span className="font-medium">{h.by}</span> · {t(`history.${h.action as "created"}`, { defaultValue: h.action })}
          </span>
          <span className="text-fg-muted">
            {when(h.at)}
            {h.text ? ` · ${h.text}` : ""}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** A link that downloads a file from the API, styled as a small button. */
export function Download({ href, children, disabled }: { href: string; children: ReactNode; disabled?: boolean }) {
  return disabled ? (
    <span className="inline-flex h-7 items-center gap-1 rounded-md border border-line px-2 text-xs text-fg-muted opacity-60" aria-disabled="true">
      {children}
    </span>
  ) : (
    <a
      href={href}
      download
      className="inline-flex h-7 items-center gap-1 rounded-md border border-line-strong px-2 text-xs text-fg no-underline hover:bg-subtle"
    >
      {children}
    </a>
  );
}
