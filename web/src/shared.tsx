// What the supplier sees from the link in the email, without signing in: the order, its PDF, and a way to confirm it
// with the day it will arrive. The link stops working when it expires or the order is cancelled or sent again.
import {
  Button,
  Callout,
  DataTable,
  EmptyState,
  KpiCard,
  KpiGrid,
  PageHeader,
  Panel,
  TextField,
  toLocale,
  useLocalePreference,
  type Column,
} from "@openasy/ui";
import { CheckCheck, FileDown } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type SharedOrder } from "./api.ts";
import { day, Download, money, Notice, post, qty, today, useLoad, type Note } from "./common.tsx";
import { useT } from "./i18n.ts";

export function SharedOrderPage({ token }: { token: string }) {
  const t = useT();
  const [locale, setLocale] = useLocalePreference();
  const [o, , setO] = useLoad<SharedOrder>(api, `/api/v1/shared/orders/${token}`);
  const [expected, setExpected] = useState("");
  const [text, setText] = useState("");
  const [note, setNote] = useState<Note>(null);
  const [busy, setBusy] = useState(false);
  // The page is in the language the order was written in.
  const language = o?.language;
  useEffect(() => {
    if (language) setLocale(toLocale(language));
  }, [language, setLocale]);
  type Line = SharedOrder["lines"][number];
  const main = (content: React.ReactNode) => <main className="pur-page p-4">{content}</main>;
  if (o === undefined) return main(<PageHeader title={t("common.loading")} />);
  if (o === null) return main(<EmptyState title={t("shared.gone")}>{t("shared.goneDetail")}</EmptyState>);
  const columns: Column<Line>[] = [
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
    { id: "qty", header: t("requests.quantity"), cell: (l) => `${qty(l.quantity, locale)} ${l.unit}`, align: "right" },
    { id: "price", header: t("requests.unitPrice"), cell: (l) => money(l.unitPrice, o.currency, locale), align: "right", mono: true },
    { id: "kdv", header: t("requests.kdvRate"), cell: (l) => `%${l.kdvRate}`, align: "right" },
    { id: "net", header: t("requests.lineTotal"), cell: (l) => money(l.net, o.currency, locale), align: "right", mono: true },
  ];
  const open = o.state === "sent" || o.state === "partial";
  const confirm = () => {
    setBusy(true);
    void api<SharedOrder>(`/api/v1/shared/orders/${token}/acknowledge`, post({ expected: expected || null, note: text.trim() || null })).then(
      (x) => {
        setBusy(false);
        setO(x);
        setNote({ text: t("shared.confirmed", { name: x.buyer.name }) });
      },
      (err: Error) => {
        setBusy(false);
        setNote({ text: err.message, tone: "danger" });
      },
    );
  };
  return main(
    <>
      <PageHeader
        title={t("shared.title", { number: o.number })}
        description={t("shared.from", { buyer: o.buyer.name, supplier: o.supplier })}
        actions={
          <Download href={`/api/v1/shared/orders/${token}/pdf`}>
            <FileDown aria-hidden className="size-3.5" />
            {t("orders.pdf")}
          </Download>
        }
      />
      {note && <Notice tone={note.tone}>{note.text}</Notice>}
      <KpiGrid className="mb-2.5">
        <KpiCard
          label={t("requests.total")}
          value={money(o.total, o.currency, locale)}
          footer={`${t("requests.totalNet")}: ${money(o.net, o.currency, locale)}`}
        />
        <KpiCard label={t("orders.expected")} value={o.expected ? day(o.expected, locale) : "–"} />
        <KpiCard label={t("orders.terms")} value={t("common.days", { count: o.paymentDays })} />
      </KpiGrid>
      <DataTable label={t("requests.lines")} columns={columns} rows={o.lines} getRowId={(l) => `${l.description}-${l.sku ?? ""}-${l.net}`} />
      <div className="pur-halves mt-2.5 grid gap-2.5">
        <Panel title={t("requests.details")}>
          <dl className="pur-settings-list grid gap-x-3 gap-y-1.5 text-sm">
            {(
              [
                [t("shared.buyer"), [o.buyer.name, o.buyer.address].filter(Boolean).join(", ")],
                [t("shared.contact"), [o.buyer.email, o.buyer.phone].filter(Boolean).join(" · ")],
                [t("orders.deliverTo"), o.deliverTo],
                [t("orders.notes"), o.notes],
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
        {open ? (
          <Panel title={o.acknowledgedAt ? t("shared.change") : t("shared.confirm")} description={t("shared.confirmDetail")}>
            <form
              className="flex flex-col gap-2.5"
              onSubmit={(e) => {
                e.preventDefault();
                confirm();
              }}
            >
              {o.acknowledgedAt && (
                <Callout tone="success" title={t("orders.acknowledged")}>
                  {o.acknowledgedExpected && t("orders.supplierSays", { day: day(o.acknowledgedExpected, locale) })}
                </Callout>
              )}
              <TextField label={t("shared.arrives")} type="date" min={today()} value={expected} onChange={(e) => setExpected(e.target.value)} />
              <TextField label={t("shared.note")} value={text} onChange={(e) => setText(e.target.value)} />
              <Button type="submit" variant="primary" icon={<CheckCheck />} disabled={busy}>
                {t("shared.confirm")}
              </Button>
            </form>
          </Panel>
        ) : (
          <Panel title={t(`state.order.${o.state}`)} />
        )}
      </div>
      <p className="mb-0 text-xs text-fg-muted">{t("shared.expires", { day: day(o.linkExpires, locale) })}</p>
    </>,
  );
}
