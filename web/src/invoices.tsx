// Supplier invoices, matched three ways against what was ordered and what arrived, and the list of what to pay.
import {
  Button,
  Callout,
  Checkbox,
  DataTable,
  EmptyState,
  PageHeader,
  Panel,
  SelectField,
  StatusBadge,
  TextField,
  useLocalePreference,
  type Column,
} from "@openasy/ui";
import { FileDown, Receipt, Wallet } from "lucide-react";
import { useState } from "react";
import type { Ctx } from "./App.tsx";
import type { Invoice, InvoiceState, Order, Payables } from "./api.ts";
import { day, Download, InvoiceBadge, issueText, money, Notice, parseMoney, parseQty, post, qty, today, useLoad, type Note } from "./common.tsx";
import { useT } from "./i18n.ts";
import { FormDialog } from "./orders.tsx";
import { StateFilter } from "./requests.tsx";

/** Approve a held invoice anyway, or reject one: both need a reason, which its history keeps. */
function DecideInvoiceDialog({
  ctx,
  invoice,
  kind,
  onClose,
  onDone,
}: {
  ctx: Ctx;
  invoice: Invoice;
  kind: "approve" | "reject";
  onClose: () => void;
  onDone: (i: Invoice) => void;
}) {
  const t = useT();
  const [note, setNote] = useState("");
  return (
    <FormDialog
      title={t(`invoices.${kind}Title`, { number: invoice.number })}
      description={t(`invoices.${kind}Detail`)}
      submit={t(`invoices.${kind}`)}
      danger={kind === "reject"}
      disabled={!note.trim()}
      onClose={onClose}
      onSubmit={async () => onDone(await ctx.call<Invoice>(`/api/v1/invoices/${invoice.id}/${kind}`, post({ note: note.trim() })))}
    >
      <TextField label={t("orders.reason")} value={note} onChange={(e) => setNote(e.target.value)} />
    </FormDialog>
  );
}

/** One invoice next to its order: ordered, received and invoiced, line by line. */
export function InvoiceMatch({ ctx, id, order, onChanged }: { ctx: Ctx; id: string; order: Order; onChanged: () => void }) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [inv, , setInv] = useLoad<Invoice>(ctx.call, `/api/v1/invoices/${id}`);
  const [deciding, setDeciding] = useState<"approve" | "reject" | null>(null);
  if (!inv) return <Panel title={inv === null ? t("common.loadFailed") : t("common.loading")} />;
  type Row = Invoice["lines"][number] & { ordered: number; received: number; orderPrice: number; ok: boolean };
  const rows: Row[] = inv.lines.map((l) => {
    const ol = order.lines.find((x) => x.id === l.line);
    return { ...l, ordered: ol?.quantity ?? 0, received: ol?.received ?? 0, orderPrice: ol?.unitPrice ?? 0, ok: !inv.issues.some((i) => i.line === l.line) };
  });
  const columns: Column<Row>[] = [
    { id: "what", header: t("requests.description"), cell: (r) => r.description },
    { id: "ordered", header: t("orders.ordered"), cell: (r) => qty(r.ordered, locale), align: "right" },
    { id: "received", header: t("orders.received"), cell: (r) => qty(r.received, locale), align: "right" },
    { id: "invoiced", header: t("orders.invoiced"), cell: (r) => qty(r.quantity, locale), align: "right" },
    { id: "orderPrice", header: t("invoices.orderPrice"), cell: (r) => money(r.orderPrice, inv.currency, locale), align: "right", mono: true },
    { id: "price", header: t("invoices.invoicePrice"), cell: (r) => money(r.unitPrice, inv.currency, locale), align: "right", mono: true },
    {
      id: "ok",
      header: t("orders.state"),
      cell: (r) => <StatusBadge tone={r.ok ? "success" : "danger"}>{t(r.ok ? "invoices.lineOk" : "invoices.lineDiffers")}</StatusBadge>,
    },
  ];
  const title = `${t("invoices.match")}: ${inv.number}`;
  return (
    <Panel
      title={title}
      description={`${day(inv.date, locale)} · ${t("invoices.due")} ${day(inv.due, locale)} · ${money(inv.total, inv.currency, locale)}`}
      aria-label={title}
      flush
      actions={
        <span className="inline-flex items-center gap-1.5">
          <InvoiceBadge state={inv.state} t={t} />
          {ctx.me.buyer && inv.state === "held" && (
            <Button size="xs" onClick={() => setDeciding("approve")}>
              {t("invoices.approve")}
            </Button>
          )}
          {ctx.me.buyer && inv.state !== "paid" && inv.state !== "rejected" && (
            <Button size="xs" onClick={() => setDeciding("reject")}>
              {t("invoices.reject")}
            </Button>
          )}
        </span>
      }
    >
      <DataTable label={title} columns={columns} rows={rows} getRowId={(r) => r.id} />
      {(inv.issues.length > 0 || inv.note) && (
        <ul className="pur-list pur-issues text-sm">
          {inv.issues.map((i, k) => (
            <li key={k} className="text-danger-text">
              {issueText(i, t, inv.currency, locale)}
            </li>
          ))}
          {inv.note && <li>{`${inv.decidedBy ?? inv.createdBy}: ${inv.note}`}</li>}
        </ul>
      )}
      {deciding && (
        <DecideInvoiceDialog
          ctx={ctx}
          invoice={inv}
          kind={deciding}
          onClose={() => setDeciding(null)}
          onDone={(x) => {
            setInv(x);
            setDeciding(null);
            ctx.onChanged();
            onChanged();
          }}
        />
      )}
    </Panel>
  );
}

/** The supplier's invoice as it is written: number, dates, and each line's quantity, price and KDV. */
export function RecordInvoiceDialog({
  ctx,
  order,
  onClose,
  onDone,
}: {
  ctx: Ctx;
  order: Order;
  onClose: () => void;
  onDone: (i: Invoice, text: string) => void;
}) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [number, setNumber] = useState("");
  const [ettn, setEttn] = useState("");
  const [date, setDate] = useState(today());
  const [due, setDue] = useState("");
  const [total, setTotal] = useState("");
  // Starts from what arrived and is not invoiced yet, at the order's prices.
  const [lines, setLines] = useState<Record<string, { quantity: string; price: string; kdv: string }>>(
    Object.fromEntries(
      order.lines.map((l) => [
        l.id,
        { quantity: String(Math.max(0, l.received - l.invoiced) / 1000), price: String(l.unitPrice / 100), kdv: String(l.kdvRate) },
      ]),
    ),
  );
  const isNone = (v: string) => !v.trim() || /^0+([.,]0+)?$/.test(v.trim());
  const billed = order.lines
    .filter((l) => !isNone(lines[l.id]!.quantity))
    .map((l) => ({ line: l.id, quantity: parseQty(lines[l.id]!.quantity), unitPrice: parseMoney(lines[l.id]!.price), kdvRate: Number(lines[l.id]!.kdv) }));
  const stated = total.trim() ? parseMoney(total) : undefined;
  const ok = !!number.trim() && !!date && billed.length > 0 && billed.every((b) => b.quantity !== null && b.unitPrice !== null) && stated !== null;
  const set = (id: string, k: "quantity" | "price" | "kdv", v: string) => setLines({ ...lines, [id]: { ...lines[id]!, [k]: v } });
  const rates = [...new Set([...(ctx.settings?.config?.kdvRates ?? [0, 1, 10, 20]), ...order.lines.map((l) => l.kdvRate)])].sort((a, b) => a - b);
  const unit = order.currency === "TRY" ? "TL" : order.currency;
  return (
    <FormDialog
      size="lg"
      title={t("invoices.record")}
      description={t("invoices.recordDetail")}
      submit={t("invoices.record")}
      icon={<Receipt />}
      disabled={!ok}
      onClose={onClose}
      onSubmit={async () => {
        const i = await ctx.call<Invoice>(
          "/api/v1/invoices",
          post({
            order: order.id,
            number: number.trim(),
            date,
            lines: billed,
            ...(due && { due }),
            ...(ettn.trim() && { ettn: ettn.trim() }),
            ...(stated !== undefined && { total: stated }),
          }),
        );
        onDone(
          i,
          i.state === "matched"
            ? t("invoices.matchedNote", { number: i.number, due: day(i.due, locale) })
            : t("invoices.heldNote", { number: i.number, issue: i.issues.map((x) => issueText(x, t, i.currency, locale)).join("; ") }),
        );
      }}
    >
      <div className="pur-form2 grid gap-2.5">
        <TextField label={t("invoices.number")} value={number} onChange={(e) => setNumber(e.target.value)} />
        <TextField
          label={t("invoices.total")}
          hint={t("invoices.totalHint")}
          value={total}
          onChange={(e) => setTotal(e.target.value)}
          inputMode="decimal"
          adornment={unit}
        />
        <TextField label={t("invoices.date")} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        <TextField
          label={t("invoices.due")}
          hint={t("invoices.dueHint", { count: order.paymentDays })}
          type="date"
          value={due}
          onChange={(e) => setDue(e.target.value)}
        />
        <TextField label={t("invoices.ettn")} hint={t("invoices.ettnHint")} value={ettn} onChange={(e) => setEttn(e.target.value)} className="pur-span2" />
      </div>
      <ul className="pur-list mt-2.5 flex flex-col gap-3">
        {order.lines.map((l) => (
          <li key={l.id}>
            <span className="text-sm">
              {l.description}
              <span className="block text-xs text-fg-muted">
                {t("invoices.lineSoFar", {
                  received: qty(l.received, locale),
                  invoiced: qty(l.invoiced, locale),
                  price: money(l.unitPrice, order.currency, locale),
                })}
              </span>
            </span>
            <div className="pur-triple mt-1 grid gap-2">
              <TextField
                label={`${t("requests.quantity")}: ${l.description}`}
                value={lines[l.id]!.quantity}
                onChange={(e) => set(l.id, "quantity", e.target.value)}
                inputMode="decimal"
              />
              <TextField
                label={`${t("requests.unitPrice")}: ${l.description}`}
                value={lines[l.id]!.price}
                onChange={(e) => set(l.id, "price", e.target.value)}
                inputMode="decimal"
                adornment={unit}
              />
              <SelectField
                label={`${t("requests.kdvRate")}: ${l.description}`}
                value={lines[l.id]!.kdv}
                onChange={(e) => set(l.id, "kdv", e.target.value)}
                options={rates.map((r) => ({ value: String(r), label: `%${r}` }))}
              />
            </div>
          </li>
        ))}
      </ul>
    </FormDialog>
  );
}

export function InvoicesPage(ctx: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [filter, setFilter] = useState<"all" | "held" | "topay" | "paid">("all");
  const states: Record<typeof filter, InvoiceState[]> = { all: [], held: ["held"], topay: ["matched", "approved"], paid: ["paid"] };
  const [data] = useLoad<{ invoices: Invoice[] }>(ctx.call, `/api/v1/invoices${filter === "all" ? "" : `?state=${states[filter].join(",")}`}`);
  const columns: Column<Invoice>[] = [
    { id: "number", header: t("invoices.number"), cell: (i) => i.number, mono: true, sortValue: (i) => i.number },
    { id: "supplier", header: t("orders.supplier"), cell: (i) => i.supplier.name, sortValue: (i) => i.supplier.name },
    { id: "order", header: t("orders.order"), cell: (i) => <a href={`/orders/${i.order.id}`}>{i.order.number}</a> },
    { id: "date", header: t("invoices.date"), cell: (i) => day(i.date, locale), sortValue: (i) => i.date },
    { id: "due", header: t("invoices.due"), cell: (i) => day(i.due, locale), sortValue: (i) => i.due },
    { id: "total", header: t("requests.total"), cell: (i) => money(i.total, i.currency, locale), align: "right", mono: true, sortValue: (i) => i.total },
    {
      id: "state",
      header: t("orders.state"),
      cell: (i) => (
        <span className="flex flex-col items-start gap-0.5">
          <InvoiceBadge state={i.state} t={t} />
          {i.state === "held" &&
            i.issues.map((x, k) => (
              <span key={k} className="text-2xs text-danger-text">
                {issueText(x, t, i.currency, locale)}
              </span>
            ))}
        </span>
      ),
    },
  ];
  return (
    <>
      <PageHeader title={t("invoices.title")} description={t("invoices.description")} />
      <StateFilter
        label={t("orders.state")}
        value={filter}
        onChange={setFilter}
        states={(["all", "held", "topay", "paid"] as const).map((x) => ({ value: x, label: t(`invoices.filter.${x}`) }))}
      />
      {data === null ? (
        <Callout tone="danger" title={t("common.loadFailed")} />
      ) : data && !data.invoices.length ? (
        <EmptyState icon={<Receipt />} title={t("invoices.none")}>
          {t("invoices.noneDetail")}
        </EmptyState>
      ) : (
        <DataTable label={t("invoices.title")} columns={columns} rows={data?.invoices ?? []} getRowId={(i) => i.id} loading={data === undefined} />
      )}
    </>
  );
}

export function PaymentsPage(ctx: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [due, setDue] = useState("");
  const [data, reload] = useLoad<Payables>(ctx.call, `/api/v1/payments${due ? `?due=${due}` : ""}`);
  // Everything on the list is picked until someone takes it off.
  const [off, setOff] = useState<string[]>([]);
  const [note, setNote] = useState<Note>(null);
  const [paying, setPaying] = useState(false);
  const [paidOn, setPaidOn] = useState(today());
  const picked = (data?.invoices ?? []).filter((i) => !off.includes(i.id));
  const sums = new Map<string, number>();
  for (const i of picked) sums.set(i.currency, (sums.get(i.currency) ?? 0) + i.total);
  const amount = [...sums].map(([c, n]) => money(n, c, locale)).join(" + ") || money(0, "TRY", locale);
  const file = `/api/v1/payments/file?${new URLSearchParams({ ...(due && { due }), invoices: picked.map((i) => i.id).join(",") }).toString()}`;
  return (
    <>
      <PageHeader
        title={t("payments.title")}
        description={t("payments.description")}
        actions={
          ctx.me.buyer && (
            <>
              <Download href={file} disabled={!picked.length}>
                <FileDown aria-hidden className="size-3.5" />
                {t("payments.download")}
              </Download>
              <Button variant="primary" icon={<Wallet />} disabled={!picked.length} onClick={() => setPaying(true)}>
                {t("payments.markPaid")}
              </Button>
            </>
          )
        }
      />
      {note && <Notice tone={note.tone}>{note.text}</Notice>}
      <TextField label={t("payments.dueBy")} type="date" value={due} onChange={(e) => setDue(e.target.value)} className="pur-date mb-2.5" />
      {!!data?.missingIban.length && (
        <Callout tone="warning" title={t("payments.missingIban")} className="mb-2.5">
          {data.missingIban.join(", ")}
        </Callout>
      )}
      {data === null ? (
        <Callout tone="danger" title={t("common.loadFailed")} />
      ) : data && !data.invoices.length ? (
        <EmptyState icon={<Wallet />} title={t("payments.none")}>
          {t("payments.noneDetail")}
        </EmptyState>
      ) : (
        <Panel title={t("payments.ready")} description={t("payments.selected", { count: picked.length, amount })}>
          <ul className="pur-list flex flex-col gap-2" aria-label={t("payments.ready")}>
            {(data?.invoices ?? []).map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-2">
                <Checkbox
                  label={`${i.supplier.name} · ${i.number}`}
                  description={`${t("invoices.due")} ${day(i.due, locale)} · IBAN ${i.supplier.iban ?? "–"}`}
                  checked={!off.includes(i.id)}
                  onChange={(e) => setOff(e.target.checked ? off.filter((x) => x !== i.id) : [...off, i.id])}
                />
                <span className="font-mono text-sm">{money(i.total, i.currency, locale)}</span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {paying && (
        <FormDialog
          title={t("payments.markPaid")}
          description={t("payments.markPaidDetail", { count: picked.length, amount })}
          submit={t("payments.markPaid")}
          icon={<Wallet />}
          disabled={!paidOn}
          onClose={() => setPaying(false)}
          onSubmit={async () => {
            const r = await ctx.call<{ paidOn: string; invoices: Invoice[] }>("/api/v1/payments/paid", post({ invoices: picked.map((i) => i.id), paidOn }));
            setNote({ text: t("payments.markedPaid", { count: r.invoices.length, day: day(r.paidOn, locale) }) });
            setPaying(false);
            reload();
            ctx.onChanged();
          }}
        >
          <TextField label={t("payments.paidOn")} type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
        </FormDialog>
      )}
    </>
  );
}
