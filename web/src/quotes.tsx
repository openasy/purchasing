// Quotes: one approved request asked of a few suppliers, their answers side by side, and the order to the one chosen.
import {
  Button,
  Callout,
  Checkbox,
  DataTable,
  EmptyState,
  navigate,
  PageHeader,
  Panel,
  SelectField,
  StatusBadge,
  TextField,
  useLocalePreference,
  type Column,
  type Tone,
} from "@openasy/ui";
import { ArrowLeft, Plus, Scale, Trophy, X } from "lucide-react";
import { useState } from "react";
import type { Ctx } from "./App.tsx";
import type { Choices, Order, Request, Rfq } from "./api.ts";
import { day, History, money, Notice, parseMoney, post, qty, today, useLoad, type Note } from "./common.tsx";
import { useT } from "./i18n.ts";
import { FormDialog, PriceList } from "./orders.tsx";

const RFQ_TONE: Record<Rfq["state"], Tone> = { open: "info", awarded: "success", cancelled: "neutral" };

/** Asks suppliers for quotes on an approved request. The buyer writes to them; their answers are recorded here. */
export function AskQuotesDialog({ ctx, request, onClose }: { ctx: Ctx; request: Request; onClose: () => void }) {
  const t = useT();
  const [choices] = useLoad<Choices>(ctx.call, "/api/v1/choices");
  const [picked, setPicked] = useState<string[]>(request.supplier ? [request.supplier.id] : []);
  const [due, setDue] = useState("");
  const [note, setNote] = useState("");
  return (
    <FormDialog
      title={t("quotes.askTitle", { number: request.number })}
      description={t("quotes.askDetail")}
      submit={t("orders.askForQuotes")}
      icon={<Scale />}
      disabled={!picked.length}
      onClose={onClose}
      onSubmit={async () => {
        const f = await ctx.call<Rfq>("/api/v1/rfqs", post({ request: request.id, suppliers: picked, due: due || null, note: note.trim() || null }));
        ctx.onChanged();
        navigate(`/quotes/${f.id}`);
      }}
    >
      {choices && !choices.suppliers.length ? (
        <Callout tone="info" title={t("suppliers.none")}>
          <a href="/suppliers">{t("suppliers.add")}</a>
        </Callout>
      ) : (
        <ul className="pur-list pur-scroll flex flex-col gap-1.5" aria-label={t("suppliers.title")}>
          {(choices?.suppliers ?? []).map((s) => (
            <li key={s.id}>
              <Checkbox
                label={s.name}
                checked={picked.includes(s.id)}
                onChange={(e) => setPicked(e.target.checked ? [...picked, s.id] : picked.filter((x) => x !== s.id))}
              />
            </li>
          ))}
        </ul>
      )}
      <div className="pur-form2 mt-2.5 grid gap-2.5">
        <TextField label={t("quotes.due")} type="date" min={today()} value={due} onChange={(e) => setDue(e.target.value)} />
        <TextField label={t("quotes.note")} value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
    </FormDialog>
  );
}

export function QuotesPage(ctx: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [data] = useLoad<{ rfqs: Rfq[] }>(ctx.call, "/api/v1/rfqs");
  const columns: Column<Rfq>[] = [
    {
      id: "number",
      header: t("quotes.rfq"),
      cell: (f) => (
        <span className="flex flex-col">
          <a href={`/quotes/${f.id}`} className="font-medium">
            {f.request.title}
          </a>
          <span className="font-mono text-2xs text-fg-muted">{`${f.number} · ${f.request.number}`}</span>
        </span>
      ),
      sortValue: (f) => f.number,
    },
    { id: "in", header: t("quotes.title"), cell: (f) => t("quotes.in", { got: f.quotes, of: f.suppliers.length }) },
    { id: "due", header: t("quotes.due"), cell: (f) => (f.due ? day(f.due, locale) : "–"), sortValue: (f) => f.due ?? "" },
    {
      id: "lowest",
      header: t("quotes.lowest"),
      cell: (f) => {
        const s = f.suppliers.find((x) => x.id === f.lowest);
        return s?.quote ? `${money(s.quote.net, f.request.currency, locale)} · ${s.name}` : "–";
      },
    },
    {
      id: "state",
      header: t("orders.state"),
      cell: (f) => (
        <span className="inline-flex items-center gap-1.5">
          <StatusBadge tone={RFQ_TONE[f.state]}>{t(`state.rfq.${f.state}`)}</StatusBadge>
          {f.order && <a href={`/orders/${f.order.id}`}>{f.order.number}</a>}
        </span>
      ),
    },
  ];
  return (
    <>
      <PageHeader title={t("quotes.title")} description={t("quotes.description")} />
      {data === null ? (
        <Callout tone="danger" title={t("common.loadFailed")} />
      ) : data && !data.rfqs.length ? (
        <EmptyState icon={<Scale />} title={t("quotes.none")}>
          {t("quotes.noneDetail")}
        </EmptyState>
      ) : (
        <DataTable
          label={t("quotes.title")}
          columns={columns}
          rows={data?.rfqs ?? []}
          getRowId={(f) => f.id}
          loading={data === undefined}
          onRowClick={(f) => navigate(`/quotes/${f.id}`)}
        />
      )}
    </>
  );
}

function QuoteDialog({ ctx, rfq, supplier, onClose, onDone }: { ctx: Ctx; rfq: Rfq; supplier: string; onClose: () => void; onDone: (f: Rfq) => void }) {
  const t = useT();
  const [sid, setSid] = useState(supplier);
  const of = (id: string) => rfq.suppliers.find((s) => s.id === id)?.quote ?? null;
  const pricesOf = (id: string) =>
    Object.fromEntries(rfq.lines.map((l) => [l.id, String((of(id)?.prices.find((p) => p.line === l.id)?.unitPrice ?? l.unitPrice) / 100)]));
  const [prices, setPrices] = useState<Record<string, string>>(pricesOf(supplier));
  const [days, setDays] = useState(String(of(supplier)?.deliveryDays ?? ""));
  const [valid, setValid] = useState(of(supplier)?.validUntil ?? "");
  const [note, setNote] = useState(of(supplier)?.note ?? "");
  const parsed = rfq.lines.map((l) => ({ line: l.id, unitPrice: parseMoney(prices[l.id] ?? "") }));
  return (
    <FormDialog
      size="lg"
      title={t("quotes.add")}
      description={t("quotes.addDetail")}
      submit={t("common.save")}
      disabled={parsed.some((p) => p.unitPrice === null) || (!!days && !/^\d{1,3}$/.test(days))}
      onClose={onClose}
      onSubmit={async () =>
        onDone(
          await ctx.call<Rfq>(
            `/api/v1/rfqs/${rfq.id}/quotes`,
            post({ supplier: sid, prices: parsed, deliveryDays: days ? Number(days) : null, validUntil: valid || null, note: note.trim() || null }),
          ),
        )
      }
    >
      <div className="pur-form2 grid gap-2.5">
        <SelectField
          label={t("orders.supplier")}
          value={sid}
          onChange={(e) => {
            setSid(e.target.value);
            setPrices(pricesOf(e.target.value));
          }}
          options={rfq.suppliers.map((s) => ({ value: s.id, label: s.name }))}
        />
        <TextField label={t("quotes.deliveryDays")} value={days} onChange={(e) => setDays(e.target.value)} inputMode="numeric" />
        <TextField label={t("quotes.validUntil")} type="date" value={valid} onChange={(e) => setValid(e.target.value)} />
        <TextField label={t("quotes.note")} value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      <PriceList lines={rfq.lines} currency={rfq.request.currency} prices={prices} onChange={setPrices} t={t} />
    </FormDialog>
  );
}

function InviteDialog({ ctx, rfq, onClose, onDone }: { ctx: Ctx; rfq: Rfq; onClose: () => void; onDone: (f: Rfq) => void }) {
  const t = useT();
  const [choices] = useLoad<Choices>(ctx.call, "/api/v1/choices");
  const left = (choices?.suppliers ?? []).filter((s) => !rfq.suppliers.some((x) => x.id === s.id));
  const [sid, setSid] = useState("");
  return (
    <FormDialog
      title={t("quotes.invite")}
      submit={t("quotes.invite")}
      icon={<Plus />}
      disabled={!sid}
      onClose={onClose}
      onSubmit={async () => onDone(await ctx.call<Rfq>(`/api/v1/rfqs/${rfq.id}/suppliers`, post({ supplier: sid })))}
    >
      <SelectField
        label={t("orders.supplier")}
        value={sid}
        onChange={(e) => setSid(e.target.value)}
        options={[{ value: "", label: t("orders.pickSupplier") }, ...left.map((s) => ({ value: s.id, label: s.name }))]}
      />
    </FormDialog>
  );
}

export function RfqPage(ctx: Ctx & { id: string }) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [f, , setF] = useLoad<Rfq>(ctx.call, `/api/v1/rfqs/${encodeURIComponent(ctx.id)}`);
  const [note, setNote] = useState<Note>(null);
  const [quoting, setQuoting] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  const [busy, setBusy] = useState(false);
  if (f === undefined) return <PageHeader title={t("common.loading")} />;
  if (f === null) return <EmptyState title={t("quotes.notFound")}>{t("orders.notFoundDetail")}</EmptyState>;
  const editable = f.state === "open" && ctx.me.buyer;
  const cur = f.request.currency;
  const quoted = f.suppliers.flatMap((s) => (s.quote?.deliveryDays != null ? [s.quote.deliveryDays] : []));
  const fastest = quoted.length > 1 ? Math.min(...quoted) : null;
  const failed = (err: Error) => {
    setBusy(false);
    setNote({ text: err.message, tone: "danger" });
  };
  const award = (supplier: string) => {
    setBusy(true);
    void ctx.call<Order>(`/api/v1/rfqs/${f.id}/award`, post({ supplier })).then((o) => {
      ctx.onChanged();
      navigate(`/orders/${o.id}`);
    }, failed);
  };
  type Row = Rfq["suppliers"][number];
  const columns: Column<Row>[] = [
    {
      id: "supplier",
      header: t("orders.supplier"),
      cell: (s) => (
        <span className="inline-flex flex-wrap items-center gap-1">
          <a href={`/suppliers/${s.id}`}>{s.name}</a>
          {s.state === "blocked" && <StatusBadge tone="danger">{t("state.supplier.blocked")}</StatusBadge>}
          {s.quote?.note && <span className="block text-xs text-fg-muted">{s.quote.note}</span>}
        </span>
      ),
    },
    ...f.lines.map((l): Column<Row> => ({
      id: l.id,
      header: `${l.description} (${qty(l.quantity, locale)} ${l.unit})`,
      cell: (s) => {
        const p = s.quote?.prices.find((x) => x.line === l.id);
        return p ? money(p.unitPrice, cur, locale) : "";
      },
      align: "right",
      mono: true,
    })),
    {
      id: "net",
      header: t("requests.totalNet"),
      cell: (s) =>
        s.quote ? (
          <span className="inline-flex items-center gap-1">
            {money(s.quote.net, cur, locale)}
            {f.quotes > 1 && s.id === f.lowest && <StatusBadge tone="success">{t("quotes.lowest")}</StatusBadge>}
          </span>
        ) : (
          <span className="text-fg-muted">{t("quotes.noQuote")}</span>
        ),
      align: "right",
      sortValue: (s) => s.quote?.net ?? Number.MAX_SAFE_INTEGER,
    },
    {
      id: "days",
      header: t("quotes.delivery"),
      cell: (s) =>
        s.quote?.deliveryDays != null && (
          <span className="inline-flex items-center gap-1">
            {t("common.days", { count: s.quote.deliveryDays })}
            {s.quote.deliveryDays === fastest && <StatusBadge tone="info">{t("quotes.fastest")}</StatusBadge>}
          </span>
        ),
    },
    ...(f.suppliers.some((s) => s.quote?.validUntil)
      ? [{ id: "valid", header: t("quotes.validUntil"), cell: (s) => (s.quote?.validUntil ? day(s.quote.validUntil, locale) : "") } satisfies Column<Row>]
      : []),
    ...(editable
      ? [
          {
            id: "act",
            header: t("quotes.choose"),
            cell: (s: Row) => (
              <span className="inline-flex gap-1">
                <Button size="xs" onClick={() => setQuoting(s.id)} aria-label={`${s.quote ? t("quotes.change") : t("quotes.add")}: ${s.name}`}>
                  {s.quote ? t("quotes.change") : t("quotes.add")}
                </Button>
                {s.quote && s.state === "active" && (
                  <Button
                    size="xs"
                    variant="primary"
                    icon={<Trophy />}
                    disabled={busy}
                    aria-label={t("quotes.award", { name: s.name })}
                    onClick={() => award(s.id)}
                  >
                    {t("orders.create")}
                  </Button>
                )}
              </span>
            ),
          } satisfies Column<Row>,
        ]
      : []),
  ];
  return (
    <>
      <PageHeader
        title={`${f.number} · ${f.request.title}`}
        meta={<StatusBadge tone={RFQ_TONE[f.state]}>{t(`state.rfq.${f.state}`)}</StatusBadge>}
        description={
          <>
            <a href={`/requests/${f.request.id}`}>{f.request.number}</a>
            {` · ${t("quotes.in", { got: f.quotes, of: f.suppliers.length })}${f.due ? ` · ${t("quotes.due")} ${day(f.due, locale)}` : ""}`}
          </>
        }
        actions={
          <>
            <Button icon={<ArrowLeft />} onClick={() => history.back()}>
              {t("common.back")}
            </Button>
            {editable && (
              <>
                <Button
                  icon={<X />}
                  disabled={busy}
                  onClick={() => {
                    setBusy(true);
                    void ctx.call<Rfq>(`/api/v1/rfqs/${f.id}/cancel`, post({})).then((x) => {
                      setBusy(false);
                      setF(x);
                      ctx.onChanged();
                    }, failed);
                  }}
                >
                  {t("quotes.cancel")}
                </Button>
                <Button icon={<Plus />} onClick={() => setInviting(true)}>
                  {t("quotes.invite")}
                </Button>
              </>
            )}
          </>
        }
      />
      {note && <Notice tone={note.tone}>{note.text}</Notice>}
      {f.order && (
        <Callout tone="info" title={t("quotes.awarded")} className="mb-2.5">
          <a href={`/orders/${f.order.id}`}>{f.order.number}</a>
        </Callout>
      )}
      {f.note && <p className="pur-gap m-0 text-sm">{f.note}</p>}
      <DataTable label={t("orders.compare")} columns={columns} rows={f.suppliers} getRowId={(s) => s.id} minWidth={640} />
      {f.history && (
        <Panel title={t("common.history")} className="mt-2.5">
          <History items={f.history} t={t} />
        </Panel>
      )}
      {quoting && (
        <QuoteDialog
          ctx={ctx}
          rfq={f}
          supplier={quoting}
          onClose={() => setQuoting(null)}
          onDone={(x) => {
            setF(x);
            setQuoting(null);
            setNote({ text: t("common.saved") });
          }}
        />
      )}
      {inviting && (
        <InviteDialog
          ctx={ctx}
          rfq={f}
          onClose={() => setInviting(false)}
          onDone={(x) => {
            setF(x);
            setInviting(false);
          }}
        />
      )}
    </>
  );
}
