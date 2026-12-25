// Budgets and reports: what each department has spent and promised, spend by supplier, department, category or month,
// how suppliers deliver, what a thing has cost over time, and the CSV files for the accountant.
import {
  BarList,
  Callout,
  DataTable,
  EmptyState,
  KpiCard,
  KpiGrid,
  PageHeader,
  Panel,
  SearchInput,
  SegmentedControl,
  SelectField,
  TextField,
  useLocalePreference,
  type Column,
} from "@openasy/ui";
import { FileDown, PiggyBank } from "lucide-react";
import { useState } from "react";
import type { Ctx } from "./App.tsx";
import type { Budget, Named, SpendReport, SupplierStats } from "./api.ts";
import { day, Download, money, pct, qty, useLoad } from "./common.tsx";
import { useT } from "./i18n.ts";

const thisYear = () => new Date().getFullYear();

export function BudgetsPage(ctx: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const years = [...new Set([thisYear(), ...(ctx.settings?.config?.budgets.map((b) => b.year) ?? [])])].sort((a, b) => b - a);
  const [year, setYear] = useState(thisYear());
  const [data] = useLoad<{ year: number; budgets: Budget[] }>(ctx.call, `/api/v1/budgets?year=${year}`);
  const rows = data?.budgets ?? [];
  const sum = (k: "amount" | "spent" | "committed" | "remaining") =>
    money(
      rows.reduce((n, b) => n + b[k], 0),
      "TRY",
      locale,
    );
  const cell = (n: number) => money(n, "TRY", locale);
  const columns: Column<Budget>[] = [
    {
      id: "name",
      header: t("requests.budget"),
      cell: (b) => (
        <span className="flex flex-col">
          <span className="font-medium">{b.name}</span>
          <span className="text-2xs text-fg-muted">{b.department.name}</span>
        </span>
      ),
      sortValue: (b) => b.name,
    },
    { id: "amount", header: t("budgets.amount"), cell: (b) => cell(b.amount), align: "right", mono: true, sortValue: (b) => b.amount },
    { id: "spent", header: t("budgets.spent"), cell: (b) => cell(b.spent), align: "right", mono: true, sortValue: (b) => b.spent },
    { id: "committed", header: t("budgets.committed"), cell: (b) => cell(b.committed), align: "right", mono: true, sortValue: (b) => b.committed },
    { id: "pending", header: t("budgets.pending"), cell: (b) => cell(b.pending), align: "right", mono: true, sortValue: (b) => b.pending },
    {
      id: "remaining",
      header: t("budgets.remaining"),
      cell: (b) => <span className={b.remaining < b.amount * 0.1 ? "text-danger-text" : ""}>{cell(b.remaining)}</span>,
      align: "right",
      mono: true,
      sortValue: (b) => b.remaining,
    },
    { id: "used", header: t("budgets.used"), cell: (b) => (b.amount ? pct((b.spent + b.committed) / b.amount, locale) : "–"), align: "right" },
  ];
  return (
    <>
      <PageHeader
        title={t("budgets.title")}
        description={t("budgets.description")}
        actions={
          years.length > 1 && (
            <SelectField
              label={t("budgets.year")}
              value={String(year)}
              onChange={(e) => setYear(Number(e.target.value))}
              options={years.map((y) => ({ value: String(y), label: String(y) }))}
            />
          )
        }
      />
      {data === null ? (
        <Callout tone="danger" title={t("common.loadFailed")} />
      ) : data && !rows.length ? (
        <EmptyState icon={<PiggyBank />} title={t("budgets.none", { year })}>
          {t("budgets.noneDetail")}
        </EmptyState>
      ) : (
        <>
          <KpiGrid className="mb-2.5">
            <KpiCard label={t("budgets.amount")} value={sum("amount")} icon={PiggyBank} />
            <KpiCard label={t("budgets.spent")} value={sum("spent")} />
            <KpiCard label={t("budgets.committed")} value={sum("committed")} />
            <KpiCard label={t("budgets.remaining")} value={sum("remaining")} />
          </KpiGrid>
          <DataTable label={t("budgets.title")} columns={columns} rows={rows} getRowId={(b) => b.id} loading={data === undefined} />
        </>
      )}
    </>
  );
}

interface PriceLine {
  description: string;
  sku: string | null;
  supplier: Named;
  order: string;
  at: string;
  quantity: number;
  unit: string;
  unitPrice: number;
  currency: string;
}

const BY = ["supplier", "department", "category", "month"] as const;

export function ReportsPage(ctx: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [by, setBy] = useState<(typeof BY)[number]>("supplier");
  const [from, setFrom] = useState(`${thisYear()}-01-01`);
  const [to, setTo] = useState(`${thisYear()}-12-31`);
  const [q, setQ] = useState("");
  const range = from && to && from <= to ? `from=${from}&to=${to}` : null;
  const [spend] = useLoad<SpendReport>(ctx.call, range && `/api/v1/reports/spend?by=${by}&${range}`);
  const [suppliers] = useLoad<{ suppliers: Array<Named & SupplierStats> }>(ctx.call, "/api/v1/reports/suppliers");
  const [prices] = useLoad<{ lines: PriceLine[] }>(ctx.call, q.trim().length > 1 ? `/api/v1/reports/prices?q=${encodeURIComponent(q.trim())}` : null);
  const delivered = (suppliers?.suppliers ?? []).filter((s) => s.orders > 0);
  const title = t("reports.spendBy", { by: t(`reports.by.${by}`) });
  const name = (x: SpendReport["items"][number]) =>
    by === "month"
      ? new Date(`${x.id}-15T12:00:00Z`).toLocaleDateString(locale, { month: "long", year: "numeric", timeZone: "UTC" })
      : x.id === "none"
        ? t("reports.noDepartment")
        : x.name;
  const columns: Column<Named & SupplierStats>[] = [
    { id: "name", header: t("orders.supplier"), cell: (s) => <a href={`/suppliers/${s.id}`}>{s.name}</a>, sortValue: (s) => s.name },
    {
      id: "ontime",
      header: t("suppliers.onTime"),
      cell: (s) => (s.onTime === null ? "–" : pct(s.onTime, locale)),
      align: "right",
      sortValue: (s) => s.onTime ?? -1,
    },
    { id: "late", header: t("suppliers.late"), cell: (s) => s.late, align: "right", sortValue: (s) => s.late },
    {
      id: "delay",
      header: t("reports.delay"),
      cell: (s) => (s.averageDelayDays ? t("common.days", { count: Math.round(s.averageDelayDays) }) : "–"),
      align: "right",
      sortValue: (s) => s.averageDelayDays ?? 0,
    },
  ];
  const priceColumns: Column<PriceLine>[] = [
    { id: "what", header: t("requests.description"), cell: (p) => p.description },
    { id: "supplier", header: t("orders.supplier"), cell: (p) => p.supplier.name, sortValue: (p) => p.supplier.name },
    { id: "at", header: t("suppliers.boughtOn"), cell: (p) => day(p.at.slice(0, 10), locale), sortValue: (p) => p.at },
    { id: "order", header: t("orders.order"), cell: (p) => <a href={`/orders/${p.order}`}>{p.order}</a> },
    { id: "qty", header: t("requests.quantity"), cell: (p) => `${qty(p.quantity, locale)} ${p.unit}`, align: "right" },
    {
      id: "price",
      header: t("requests.unitPrice"),
      cell: (p) => money(p.unitPrice, p.currency, locale),
      align: "right",
      mono: true,
      sortValue: (p) => p.unitPrice,
    },
  ];
  return (
    <>
      <PageHeader
        title={t("reports.title")}
        description={t("reports.description")}
        actions={(["requests", "orders", "invoices"] as const).map((k) => (
          <Download key={k} href={`/api/v1/exports/${k}?${range ?? ""}`} disabled={!range}>
            <FileDown aria-hidden className="size-3.5" />
            {t(`reports.export.${k}`)}
          </Download>
        ))}
      />
      <div className="mb-2.5 flex flex-wrap items-end gap-2.5">
        <TextField label={t("reports.from")} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <TextField label={t("reports.to")} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        <SegmentedControl label={t("reports.groupBy")} value={by} onChange={setBy} options={BY.map((x) => ({ value: x, label: t(`reports.by.${x}`) }))} />
      </div>
      {spend === null && <Callout tone="danger" title={t("common.loadFailed")} className="mb-2.5" />}
      <div className="pur-halves mb-2.5 grid gap-2.5">
        {(["invoiced", "ordered"] as const).map((k) => (
          <Panel
            key={k}
            title={`${title}: ${t(`reports.${k}`)}`}
            description={spend ? t("reports.totalNet", { amount: money(spend.total[k], "TRY", locale) }) : undefined}
          >
            {spend && spend.items.some((x) => x[k] > 0) ? (
              <BarList
                label={`${title}: ${t(`reports.${k}`)}`}
                items={spend.items.filter((x) => x[k] > 0).map((x) => ({ id: x.id, label: name(x), value: x[k] }))}
                format={(v) => money(v, "TRY", locale)}
              />
            ) : (
              <p className="m-0 text-sm text-fg-muted">{spend === undefined ? t("common.loading") : t("reports.nothing")}</p>
            )}
          </Panel>
        ))}
      </div>
      <Panel title={t("reports.deliveries")} flush className="mb-2.5">
        <DataTable label={t("reports.deliveries")} columns={columns} rows={delivered} getRowId={(s) => s.id} loading={suppliers === undefined} />
      </Panel>
      <Panel title={t("reports.prices")} description={t("reports.pricesDetail")}>
        <SearchInput
          label={t("reports.pricesSearch")}
          placeholder={t("reports.pricesSearch")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          className="mb-2.5"
        />
        {q.trim().length > 1 && prices && (
          <DataTable label={t("reports.prices")} columns={priceColumns} rows={prices.lines} getRowId={(p) => `${p.order}-${p.description}-${p.unitPrice}`} />
        )}
      </Panel>
    </>
  );
}
