// Orders: what is approved and not ordered yet, the orders with the suppliers, one order with its deliveries and
// invoices, and the goods still expected.
import {
  Button,
  Callout,
  DataTable,
  Dialog,
  EmptyState,
  KpiCard,
  KpiGrid,
  navigate,
  PageHeader,
  Panel,
  SelectField,
  StatusBadge,
  Tabs,
  TextField,
  useLocalePreference,
  type Column,
} from "@openasy/ui";
import { ArrowLeft, FileDown, PackageCheck, Pencil, Receipt, Scale, Send, ShoppingCart, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { Ctx } from "./App.tsx";
import type { Choices, Invoice, Order, OrderLine, OrderState, Request } from "./api.ts";
import { Code, day, History, money, Notice, OrderBadge, parseMoney, parseQty, patch, post, qty, today, useLoad, when, type Note } from "./common.tsx";
import { InvoiceMatch, RecordInvoiceDialog } from "./invoices.tsx";
import { useT, type T } from "./i18n.ts";
import { AskQuotesDialog } from "./quotes.tsx";
import { StateFilter } from "./requests.tsx";

/** A dialog that sends one thing and stays open with the reason when it is refused. */
export function FormDialog({
  title,
  description,
  submit,
  icon,
  danger,
  disabled,
  size,
  onClose,
  onSubmit,
  children,
}: {
  title: string;
  description?: string;
  submit: string;
  icon?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  size?: "lg";
  onClose: () => void;
  onSubmit: () => Promise<void>;
  children: ReactNode;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog
      open
      size={size}
      onOpenChange={(o) => !o && onClose()}
      title={title}
      description={description}
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        onSubmit().catch((err: Error) => {
          setBusy(false);
          setError(err.message);
        });
      }}
      footer={
        <>
          <Button type="button" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant={danger ? "danger" : "primary"} icon={icon} disabled={busy || disabled}>
            {submit}
          </Button>
        </>
      }
    >
      {error && <Notice tone="danger">{error}</Notice>}
      {children}
    </Dialog>
  );
}

// ---------------------------------------------------------------- lists

function OrdersTable({ rows, label, loading, t }: { rows: Order[]; label: string; loading?: boolean; t: T }) {
  const [locale] = useLocalePreference();
  const columns: Column<Order>[] = [
    {
      id: "number",
      header: t("orders.order"),
      cell: (o) => (
        <span className="flex flex-col">
          <a href={`/orders/${o.id}`} className="font-medium">
            {o.number}
          </a>
          <span className="text-2xs text-fg-muted">{o.title}</span>
        </span>
      ),
      sortValue: (o) => o.number,
    },
    { id: "supplier", header: t("orders.supplier"), cell: (o) => o.supplier.name, sortValue: (o) => o.supplier.name },
    { id: "amount", header: t("orders.amount"), cell: (o) => money(o.net, o.currency, locale), align: "right", mono: true, sortValue: (o) => o.netTry },
    { id: "expected", header: t("orders.expected"), cell: (o) => (o.expected ? day(o.expected, locale) : "–"), sortValue: (o) => o.expected ?? "" },
    { id: "state", header: t("orders.state"), cell: (o) => <OrderBadge state={o.state} lateDays={o.lateDays} t={t} /> },
  ];
  return <DataTable label={label} columns={columns} rows={rows} getRowId={(o) => o.id} loading={loading} onRowClick={(o) => navigate(`/orders/${o.id}`)} />;
}

export function OrdersPage(ctx: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [filter, setFilter] = useState<"all" | "draft" | "open" | "done">("all");
  const states: Record<typeof filter, OrderState[]> = { all: [], draft: ["draft"], open: ["sent", "partial"], done: ["received", "closed", "cancelled"] };
  const [data] = useLoad<{ orders: Order[] }>(ctx.call, `/api/v1/orders${filter === "all" ? "" : `?state=${states[filter].join(",")}`}`);
  const [ready] = useLoad<{ requests: Request[] }>(ctx.call, ctx.me.buyer ? "/api/v1/requests?scope=all&state=approved" : null);
  const [ordering, setOrdering] = useState<Request | null>(null);
  const [asking, setAsking] = useState<Request | null>(null);
  return (
    <>
      <PageHeader title={t("orders.title")} description={t("orders.description")} />
      <div className="flex flex-col gap-2.5">
        {!!ready?.requests.length && (
          <Panel title={t("orders.readyToOrder")} aria-label={t("orders.readyToOrder")}>
            <ul className="pur-list flex flex-col gap-2" aria-label={t("orders.readyToOrder")}>
              {ready.requests.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span className="flex flex-col">
                    <a href={`/requests/${r.id}`} className="font-medium">
                      {r.title}
                    </a>
                    <span className="text-xs text-fg-muted">{`${r.number} · ${r.requester.name} · ${money(r.net, r.currency, locale)}`}</span>
                  </span>
                  <span className="flex gap-1.5">
                    {r.rfq?.state === "open" ? (
                      <Button size="sm" icon={<Scale />} onClick={() => navigate(`/quotes/${r.rfq!.id}`)}>
                        {t("orders.compare")}
                      </Button>
                    ) : (
                      <Button size="sm" icon={<Scale />} onClick={() => setAsking(r)}>
                        {t("orders.askForQuotes")}
                      </Button>
                    )}
                    <Button size="sm" variant="primary" icon={<ShoppingCart />} onClick={() => setOrdering(r)}>
                      {t("orders.create")}
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          </Panel>
        )}
        <div>
          <StateFilter
            label={t("orders.state")}
            value={filter}
            onChange={setFilter}
            states={(["all", "draft", "open", "done"] as const).map((x) => ({ value: x, label: t(`orders.filter.${x}`) }))}
          />
          {data === null ? (
            <Callout tone="danger" title={t("common.loadFailed")} />
          ) : data && !data.orders.length ? (
            <EmptyState icon={<ShoppingCart />} title={t("orders.none")}>
              {t("orders.noneDetail")}
            </EmptyState>
          ) : (
            <OrdersTable rows={data?.orders ?? []} label={t("orders.title")} loading={data === undefined} t={t} />
          )}
        </div>
      </div>
      {ordering && <CreateOrderDialog ctx={ctx} request={ordering} onClose={() => setOrdering(null)} />}
      {asking && <AskQuotesDialog ctx={ctx} request={asking} onClose={() => setAsking(null)} />}
    </>
  );
}

export function ReceivingPage(ctx: Ctx) {
  const t = useT();
  const [data] = useLoad<{ orders: Order[] }>(ctx.call, "/api/v1/orders?state=open");
  return (
    <>
      <PageHeader title={t("receiving.title")} description={t("receiving.description")} />
      {data === null ? (
        <Callout tone="danger" title={t("common.loadFailed")} />
      ) : data && !data.orders.length ? (
        <EmptyState icon={<PackageCheck />} title={t("receiving.none")}>
          {t("receiving.noneDetail")}
        </EmptyState>
      ) : (
        <OrdersTable rows={data?.orders ?? []} label={t("receiving.title")} loading={data === undefined} t={t} />
      )}
    </>
  );
}

// ---------------------------------------------------------------- dialogs

function CreateOrderDialog({ ctx, request, onClose }: { ctx: Ctx; request: Request; onClose: () => void }) {
  const t = useT();
  const [choices] = useLoad<Choices>(ctx.call, "/api/v1/choices");
  const [supplier, setSupplier] = useState(request.supplier?.id ?? "");
  const [expected, setExpected] = useState(request.neededBy && request.neededBy >= today() ? request.neededBy : "");
  const [prices, setPrices] = useState<Record<string, string>>(Object.fromEntries(request.lines.map((l) => [l.id, String(l.unitPrice / 100)])));
  const parsed = request.lines.map((l) => ({ line: l.id, unitPrice: parseMoney(prices[l.id] ?? "") }));
  const ok = !!supplier && parsed.every((p) => p.unitPrice !== null);
  return (
    <FormDialog
      size="lg"
      title={t("orders.createFor", { number: request.number })}
      description={t("orders.createDetail")}
      submit={t("orders.create")}
      icon={<ShoppingCart />}
      disabled={!ok}
      onClose={onClose}
      onSubmit={async () => {
        const o = await ctx.call<Order>("/api/v1/orders", post({ request: request.id, supplier, expected: expected || null, prices: parsed }));
        ctx.onChanged();
        navigate(`/orders/${o.id}`);
      }}
    >
      <div className="pur-form2 grid gap-2.5">
        <SelectField
          label={t("orders.supplier")}
          value={supplier}
          onChange={(e) => setSupplier(e.target.value)}
          options={[{ value: "", label: t("orders.pickSupplier") }, ...(choices?.suppliers ?? []).map((s) => ({ value: s.id, label: s.name }))]}
        />
        <TextField label={t("orders.expected")} type="date" value={expected} onChange={(e) => setExpected(e.target.value)} />
      </div>
      <PriceList lines={request.lines} currency={request.currency} prices={prices} onChange={setPrices} t={t} />
    </FormDialog>
  );
}

/** A unit price for each line of a request or an order. */
export function PriceList({
  lines,
  currency,
  prices,
  onChange,
  t,
}: {
  lines: Array<{ id: string; description: string; quantity: number; unit: string }>;
  currency: string;
  prices: Record<string, string>;
  onChange: (p: Record<string, string>) => void;
  t: T;
}) {
  const [locale] = useLocalePreference();
  return (
    <ul className="pur-list mt-2.5 flex flex-col gap-2">
      {lines.map((l) => (
        <li key={l.id} className="pur-pair grid items-end gap-2">
          <span className="text-sm">
            {l.description}
            <span className="block text-xs text-fg-muted">{`${qty(l.quantity, locale)} ${l.unit}`}</span>
          </span>
          <TextField
            label={`${t("orders.unitPrice")}: ${l.description}`}
            value={prices[l.id] ?? ""}
            onChange={(e) => onChange({ ...prices, [l.id]: e.target.value })}
            inputMode="decimal"
            adornment={currency === "TRY" ? "TL" : currency}
          />
        </li>
      ))}
    </ul>
  );
}

function EditOrderDialog({ ctx, order, onClose, onDone }: { ctx: Ctx; order: Order; onClose: () => void; onDone: (o: Order) => void }) {
  const t = useT();
  const [expected, setExpected] = useState(order.expected ?? "");
  const [deliverTo, setDeliverTo] = useState(order.deliverTo ?? "");
  const [notes, setNotes] = useState(order.notes ?? "");
  const [terms, setTerms] = useState(String(order.paymentDays));
  const [prices, setPrices] = useState<Record<string, string>>(Object.fromEntries(order.lines.map((l) => [l.id, String(l.unitPrice / 100)])));
  const parsed = order.lines.map((l) => ({ line: l.id, unitPrice: parseMoney(prices[l.id] ?? "") }));
  return (
    <FormDialog
      size="lg"
      title={t("orders.editTitle", { number: order.number })}
      description={t("orders.editDetail")}
      submit={t("common.save")}
      disabled={!/^\d{1,3}$/.test(terms) || parsed.some((p) => p.unitPrice === null)}
      onClose={onClose}
      onSubmit={async () =>
        onDone(
          await ctx.call<Order>(
            `/api/v1/orders/${order.id}`,
            patch({ expected: expected || null, deliverTo: deliverTo.trim() || null, notes: notes.trim() || null, paymentDays: Number(terms), prices: parsed }),
          ),
        )
      }
    >
      <div className="pur-form2 grid gap-2.5">
        <TextField label={t("orders.expected")} type="date" value={expected} onChange={(e) => setExpected(e.target.value)} />
        <TextField label={t("orders.termsInDays")} value={terms} onChange={(e) => setTerms(e.target.value)} inputMode="numeric" />
        <TextField label={t("orders.deliverTo")} value={deliverTo} onChange={(e) => setDeliverTo(e.target.value)} className="pur-span2" />
        <TextField label={t("orders.notes")} value={notes} onChange={(e) => setNotes(e.target.value)} className="pur-span2" />
      </div>
      <PriceList lines={order.lines} currency={order.currency} prices={prices} onChange={setPrices} t={t} />
    </FormDialog>
  );
}

function SendDialog({
  ctx,
  order,
  onClose,
  onDone,
}: {
  ctx: Ctx;
  order: Order;
  onClose: () => void;
  onDone: (r: { order: Order; link: string; emailed: boolean }) => void;
}) {
  const t = useT();
  const [email, setEmail] = useState(order.sentTo ?? order.supplier.email ?? "");
  return (
    <FormDialog
      title={t("orders.send")}
      description={ctx.settings?.config?.mail ? t("orders.sendDetail") : t("orders.sendByHand")}
      submit={t("orders.send")}
      icon={<Send />}
      onClose={onClose}
      onSubmit={async () =>
        onDone(await ctx.call<{ order: Order; link: string; emailed: boolean }>(`/api/v1/orders/${order.id}/send`, post({ email: email.trim() || null })))
      }
    >
      <TextField label={t("orders.email")} type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
    </FormDialog>
  );
}

function ReceiveDialog({ ctx, order, onClose, onDone }: { ctx: Ctx; order: Order; onClose: () => void; onDone: (o: Order, lines: number) => void }) {
  const t = useT();
  const [locale] = useLocalePreference();
  const open = order.lines.filter((l) => l.received < l.quantity);
  const [on, setOn] = useState(today());
  const [note, setNote] = useState("");
  const [got, setGot] = useState<Record<string, string>>(Object.fromEntries(open.map((l) => [l.id, String((l.quantity - l.received) / 1000)])));
  const [serials, setSerials] = useState<Record<string, string>>({});
  // A line left empty or at 0 did not arrive.
  const isNone = (v: string) => !v.trim() || /^0+([.,]0+)?$/.test(v.trim());
  const arrived = open.filter((l) => !isNone(got[l.id] ?? "")).map((l) => ({ l, quantity: parseQty(got[l.id]!) }));
  const listOf = (id: string) =>
    (serials[id] ?? "")
      .split(/[\n,;]/)
      .map((s) => s.trim())
      .filter(Boolean);
  return (
    <FormDialog
      size="lg"
      title={t("receiving.dialogTitle", { number: order.number })}
      description={t("receiving.dialogDetail")}
      submit={t("receiving.receive")}
      icon={<PackageCheck />}
      disabled={!arrived.length || arrived.some((a) => a.quantity === null)}
      onClose={onClose}
      onSubmit={async () =>
        onDone(
          await ctx.call<Order>(
            `/api/v1/orders/${order.id}/receipts`,
            post({ receivedOn: on, note: note.trim() || null, lines: arrived.map(({ l, quantity }) => ({ line: l.id, quantity, serials: listOf(l.id) })) }),
          ),
          arrived.length,
        )
      }
    >
      <div className="pur-form2 grid gap-2.5">
        <TextField label={t("receiving.on")} type="date" value={on} max={today()} onChange={(e) => setOn(e.target.value)} />
        <TextField label={t("receiving.note")} value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      <ul className="pur-list mt-2.5 flex flex-col gap-3">
        {open.map((l) => (
          <li key={l.id} className="pur-pair grid items-end gap-2">
            <span className="text-sm">
              {l.description}
              <span className="block text-xs text-fg-muted">{`${t("receiving.left")}: ${qty(l.quantity - l.received, locale)} ${l.unit}`}</span>
            </span>
            <TextField
              label={`${t("orders.received")}: ${l.description}`}
              value={got[l.id] ?? ""}
              onChange={(e) => setGot({ ...got, [l.id]: e.target.value })}
              inputMode="decimal"
            />
            {order.goesTo && (
              <TextField
                label={`${t("receiving.serials")}: ${l.description}`}
                hint={t("receiving.serialsHint")}
                value={serials[l.id] ?? ""}
                onChange={(e) => setSerials({ ...serials, [l.id]: e.target.value })}
                className="pur-span2"
              />
            )}
          </li>
        ))}
      </ul>
    </FormDialog>
  );
}

function EndOrderDialog({
  ctx,
  order,
  kind,
  onClose,
  onDone,
}: {
  ctx: Ctx;
  order: Order;
  kind: "cancel" | "close";
  onClose: () => void;
  onDone: (o: Order) => void;
}) {
  const t = useT();
  const [reason, setReason] = useState("");
  return (
    <FormDialog
      title={t(`orders.${kind}Title`, { number: order.number })}
      description={t(`orders.${kind}Detail`)}
      submit={t(`orders.${kind}`)}
      danger={kind === "cancel"}
      disabled={!reason.trim()}
      onClose={onClose}
      onSubmit={async () => onDone(await ctx.call<Order>(`/api/v1/orders/${order.id}/${kind}`, post({ reason: reason.trim() })))}
    >
      <TextField label={t("orders.reason")} value={reason} onChange={(e) => setReason(e.target.value)} />
    </FormDialog>
  );
}

// ---------------------------------------------------------------- one order

export function GoesTo({ to, t }: { to: "inventory" | "assets" | null; t: T }) {
  return to && <StatusBadge tone="neutral">{t(to === "assets" ? "orders.toAssets" : "orders.toInventory")}</StatusBadge>;
}

type Tab = "lines" | "deliveries" | "invoices" | "history";

export function OrderPage(ctx: Ctx & { id: string }) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [o, reload, setO] = useLoad<Order>(ctx.call, `/api/v1/orders/${encodeURIComponent(ctx.id)}`);
  const [tab, setTab] = useState<Tab>("lines");
  const [note, setNote] = useState<Note>(null);
  const [link, setLink] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"edit" | "send" | "receive" | "invoice" | "cancel" | "close" | null>(null);
  if (o === undefined) return <PageHeader title={t("common.loading")} />;
  if (o === null) return <EmptyState title={t("orders.notFound")}>{t("orders.notFoundDetail")}</EmptyState>;
  const reader = ctx.settings !== null;
  const buyer = ctx.me.buyer;
  const done = (x: Order, text: string) => {
    setO(x);
    setNote({ text });
    setDialog(null);
    ctx.onChanged();
  };
  const columns: Column<OrderLine>[] = [
    {
      id: "what",
      header: t("requests.description"),
      cell: (l) => (
        <span className="flex flex-col">
          {l.description}
          {l.sku && <span className="font-mono text-2xs text-fg-muted">{l.sku}</span>}
        </span>
      ),
    },
    { id: "ordered", header: t("orders.ordered"), cell: (l) => `${qty(l.quantity, locale)} ${l.unit}`, align: "right" },
    { id: "received", header: t("orders.received"), cell: (l) => qty(l.received, locale), align: "right" },
    { id: "invoiced", header: t("orders.invoiced"), cell: (l) => qty(l.invoiced, locale), align: "right" },
    { id: "price", header: t("orders.unitPrice"), cell: (l) => money(l.unitPrice, o.currency, locale), align: "right", mono: true },
    { id: "net", header: t("requests.lineTotal"), cell: (l) => money(l.net, o.currency, locale), align: "right", mono: true },
  ];
  const canInvoice = buyer && o.state !== "draft" && o.state !== "cancelled";
  return (
    <>
      <PageHeader
        title={o.number}
        meta={<OrderBadge state={o.state} lateDays={o.lateDays} t={t} />}
        description={
          <>
            {`${o.title} · ${o.supplier.name} · `}
            <a href={`/requests/${o.request.id}`}>{o.request.number}</a>
          </>
        }
        actions={
          <>
            <Button icon={<ArrowLeft />} onClick={() => history.back()}>
              {t("common.back")}
            </Button>
            <Button icon={<FileDown />} onClick={() => window.open(`/api/v1/orders/${o.id}/pdf`, "_blank", "noopener")}>
              {t("orders.pdf")}
            </Button>
            {o.canEdit && (
              <Button icon={<Pencil />} onClick={() => setDialog("edit")}>
                {t("requests.edit")}
              </Button>
            )}
            {canInvoice && (
              <Button icon={<Receipt />} onClick={() => setDialog("invoice")}>
                {t("invoices.record")}
              </Button>
            )}
            {o.canReceive && (
              <Button variant="primary" icon={<PackageCheck />} onClick={() => setDialog("receive")}>
                {t("receiving.receive")}
              </Button>
            )}
            {buyer && ["draft", "sent", "partial"].includes(o.state) && (
              <Button variant={o.state === "draft" ? "primary" : undefined} icon={<Send />} onClick={() => setDialog("send")}>
                {o.state === "draft" ? t("orders.send") : t("orders.sendAgain")}
              </Button>
            )}
            {buyer && ["draft", "sent"].includes(o.state) && (
              <Button icon={<X />} onClick={() => setDialog("cancel")}>
                {t("orders.cancel")}
              </Button>
            )}
            {buyer && ["partial", "received"].includes(o.state) && <Button onClick={() => setDialog("close")}>{t("orders.close")}</Button>}
          </>
        }
      />
      {note && <Notice tone={note.tone}>{note.text}</Notice>}
      {link && (
        <Callout tone="info" title={t("orders.linkTitle")} className="mb-2.5">
          <Code label={t("orders.linkTitle")}>{link}</Code>
        </Callout>
      )}
      {o.closedReason && (
        <Callout tone="info" title={t(`state.order.${o.state}`)} className="mb-2.5">
          {o.closedReason}
        </Callout>
      )}
      <KpiGrid className="mb-2.5">
        <KpiCard
          label={t("requests.total")}
          value={money(o.total, o.currency, locale)}
          footer={`${t("requests.totalNet")}: ${money(o.net, o.currency, locale)}`}
        />
        <KpiCard
          label={t("orders.expected")}
          value={o.expected ? day(o.expected, locale) : "–"}
          tone={o.lateDays ? "danger" : undefined}
          footer={
            o.lateDays
              ? t("orders.late", { count: o.lateDays })
              : o.acknowledgedExpected
                ? t("orders.supplierSays", { day: day(o.acknowledgedExpected, locale) })
                : undefined
          }
        />
        <KpiCard
          label={t("orders.sentOn")}
          value={o.sentAt ? day(o.sentAt.slice(0, 10), locale) : "–"}
          footer={!o.sentAt ? undefined : o.acknowledgedAt ? t("orders.acknowledged") : o.viewedAt ? t("orders.viewed") : t("orders.notAcknowledged")}
        />
        <KpiCard label={t("orders.terms")} value={t("common.days", { count: o.paymentDays })} />
      </KpiGrid>
      {(o.acknowledgedNote || o.deliverTo || o.notes) && (
        <Panel title={t("requests.details")} className="mb-2.5">
          <dl className="pur-settings-list grid gap-x-3 gap-y-1.5 text-sm">
            {(
              [
                [t("orders.deliverTo"), o.deliverTo],
                [t("orders.notes"), o.notes],
                [t("orders.supplierNote"), o.acknowledgedNote],
              ] as const
            ).map(
              ([label, value]) =>
                value && (
                  <div key={label} className="contents">
                    <dt className="text-fg-muted">{label}</dt>
                    <dd className="m-0">{value}</dd>
                  </div>
                ),
            )}
          </dl>
        </Panel>
      )}
      <Tabs
        label={o.number}
        value={tab}
        onChange={setTab}
        items={[
          { value: "lines", label: t("requests.lines") },
          { value: "deliveries", label: t("orders.deliveries"), count: o.receipts?.length ?? 0 },
          { value: "invoices", label: t("invoices.title"), count: o.invoices?.length ?? 0 },
          { value: "history", label: t("common.history") },
        ]}
        className="mb-2.5"
      />
      {tab === "lines" && <DataTable label={t("requests.lines")} columns={columns} rows={o.lines} getRowId={(l) => l.id} />}
      {tab === "deliveries" &&
        (o.receipts?.length ? (
          <div className="flex flex-col gap-2.5">
            {o.receipts.map((r) => (
              <Panel key={r.id} title={r.number} description={[day(r.receivedOn, locale), r.by, r.note].filter(Boolean).join(" · ")}>
                <ul className="pur-list flex flex-col gap-1.5 text-sm">
                  {r.lines.map((x) => {
                    const l = o.lines.find((y) => y.id === x.line);
                    return (
                      <li key={x.line} className="flex flex-wrap justify-between gap-2">
                        <span className="flex flex-col">
                          {l?.description}
                          {x.serials.length > 0 && <span className="font-mono text-2xs text-fg-muted">{x.serials.join(", ")}</span>}
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <GoesTo to={x.goesTo} t={t} />
                          <span className="font-mono">{`${qty(x.quantity, locale)} ${l?.unit ?? ""}`}</span>
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </Panel>
            ))}
          </div>
        ) : (
          <EmptyState icon={<PackageCheck />} title={t("orders.noDeliveries")} />
        ))}
      {tab === "invoices" &&
        (o.invoices?.length ? (
          <div className="flex flex-col gap-2.5">
            {o.invoices.map((i) =>
              reader ? (
                <InvoiceMatch key={`${i.id}-${i.state}`} ctx={ctx} id={i.id} order={o} onChanged={reload} />
              ) : (
                <Panel
                  key={i.id}
                  title={i.number}
                  description={`${day(i.date, locale)} · ${money(i.total, o.currency, locale)} · ${t(`state.invoice.${i.state}`)}`}
                />
              ),
            )}
          </div>
        ) : (
          <EmptyState icon={<Receipt />} title={t("invoices.none")} />
        ))}
      {tab === "history" && (
        <Panel title={t("common.history")}>
          <History items={o.history ?? []} t={t} />
        </Panel>
      )}
      {dialog === "edit" && <EditOrderDialog ctx={ctx} order={o} onClose={() => setDialog(null)} onDone={(x) => done(x, t("common.saved"))} />}
      {dialog === "send" && (
        <SendDialog
          ctx={ctx}
          order={o}
          onClose={() => setDialog(null)}
          onDone={(r) => {
            const until = r.order.linkExpires ? day(r.order.linkExpires, locale) : "";
            setLink(r.emailed ? null : r.link);
            done(r.order, r.emailed ? t("orders.emailed", { email: r.order.sentTo ?? "", until }) : t("orders.linkOnly", { until }));
          }}
        />
      )}
      {dialog === "receive" && (
        <ReceiveDialog
          ctx={ctx}
          order={o}
          onClose={() => setDialog(null)}
          onDone={(x, n) => {
            const left = x.lines.filter((l) => l.received < l.quantity);
            done(x, left.length ? t("receiving.part", { count: n, left: left.map((l) => l.description).join(", ") }) : t("receiving.all"));
            setTab("deliveries");
          }}
        />
      )}
      {dialog === "invoice" && (
        <RecordInvoiceDialog
          ctx={ctx}
          order={o}
          onClose={() => setDialog(null)}
          onDone={(_: Invoice, text) => {
            setNote({ text });
            setDialog(null);
            setTab("invoices");
            reload();
            ctx.onChanged();
          }}
        />
      )}
      {(dialog === "cancel" || dialog === "close") && (
        <EndOrderDialog ctx={ctx} order={o} kind={dialog} onClose={() => setDialog(null)} onDone={(x) => done(x, t(`state.order.${x.state}`))} />
      )}
      {o.sentBy && (
        <p className="mb-0 mt-2.5 text-xs text-fg-muted">{t("orders.sentBy", { name: o.sentBy, to: o.sentTo ?? "–", when: when(o.sentAt!, locale) })}</p>
      )}
    </>
  );
}
