// Requests: what a member asks to buy, who approves it by the file's rules, and the decisions. A request is written as
// a draft, sent for approval, decided step by step, and once approved a buyer orders it.
import {
  Button,
  Callout,
  DataTable,
  Dialog,
  EmptyState,
  PageHeader,
  Panel,
  SegmentedControl,
  SelectField,
  StatusBadge,
  TextField,
  navigate,
  useLocalePreference,
  type Column,
} from "@openasy/ui";
import { ArrowLeft, CheckCheck, ClipboardList, Inbox, Plus, Send, Trash2, Undo2, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { Ctx } from "./App.tsx";
import type { Choices, LineInput, Plan, Request, Step } from "./api.ts";
import { day, History, money, Notice, parseMoney, parseQty, patch, post, qty, RequestBadge, STEP_TONE, useLoad, type Note } from "./common.tsx";
import { useT, type T } from "./i18n.ts";

// ---------------------------------------------------------------- lists

function RequestsTable({ rows, label, loading, t }: { rows: Request[]; label: string; loading?: boolean; t: T }) {
  const [locale] = useLocalePreference();
  const columns: Column<Request>[] = [
    {
      id: "title",
      header: t("requests.title"),
      cell: (r) => (
        <span className="flex flex-col">
          <a href={`/requests/${r.id}`} className="font-medium">
            {r.title}
          </a>
          <span className="font-mono text-2xs text-fg-muted">{r.number}</span>
        </span>
      ),
      sortValue: (r) => r.number,
    },
    { id: "requester", header: t("requests.requester"), cell: (r) => r.requester.name },
    { id: "department", header: t("requests.department"), cell: (r) => r.department?.name ?? "" },
    { id: "amount", header: t("requests.amount"), cell: (r) => money(r.net, r.currency, locale), align: "right", mono: true, sortValue: (r) => r.netTry },
    {
      id: "state",
      header: t("requests.state"),
      cell: (r) => (
        <span className="inline-flex flex-wrap gap-1">
          <RequestBadge state={r.state} t={t} />
          {r.overBudget && <StatusBadge tone="danger">{t("requests.overBudget")}</StatusBadge>}
        </span>
      ),
    },
    {
      id: "waiting",
      header: t("requests.waitingFor"),
      cell: (r) => {
        const s = r.steps.find((x) => x.state === "pending");
        return s ? (s.kind === "finance" ? t("requests.finance") : (s.approverName ?? s.approver)) : "";
      },
    },
  ];
  return <DataTable label={label} columns={columns} rows={rows} getRowId={(r) => r.id} loading={loading} onRowClick={(r) => navigate(`/requests/${r.id}`)} />;
}

export function MyRequestsPage(ctx: Ctx) {
  const t = useT();
  const [data] = useLoad<{ requests: Request[] }>(ctx.call, "/api/v1/requests?scope=mine");
  const [creating, setCreating] = useState(false);
  const button = (
    <Button variant="primary" icon={<Plus />} onClick={() => setCreating(true)}>
      {t("requests.new")}
    </Button>
  );
  return (
    <>
      <PageHeader title={t("requests.mine")} description={t("requests.mineDescription")} actions={button} />
      {data === null ? (
        <Callout tone="danger" title={t("common.loadFailed")} />
      ) : data && !data.requests.length ? (
        <EmptyState icon={<ClipboardList />} title={t("requests.none")} action={button}>
          {t("requests.noneDetail")}
        </EmptyState>
      ) : (
        <RequestsTable rows={data?.requests ?? []} label={t("requests.mine")} loading={data === undefined} t={t} />
      )}
      {creating && <RequestDialog ctx={ctx} open={creating} onOpenChange={setCreating} request={null} />}
    </>
  );
}

export function ApprovePage(ctx: Ctx) {
  const t = useT();
  const [waiting] = useLoad<{ requests: Request[] }>(ctx.call, "/api/v1/requests?scope=approve");
  const [decided] = useLoad<{ requests: Request[] }>(ctx.call, "/api/v1/requests?scope=decided");
  return (
    <>
      <PageHeader title={t("requests.toApprove")} description={t("requests.toApproveDescription")} />
      <div className="flex flex-col gap-2.5">
        {waiting === null ? (
          <Callout tone="danger" title={t("common.loadFailed")} />
        ) : waiting && !waiting.requests.length ? (
          <EmptyState icon={<Inbox />} title={t("requests.nothingToApprove")}>
            {t("requests.nothingToApproveDetail")}
          </EmptyState>
        ) : (
          <RequestsTable rows={waiting?.requests ?? []} label={t("requests.waitingForYou")} loading={waiting === undefined} t={t} />
        )}
        {!!decided?.requests.length && (
          <Panel title={t("requests.decidedByYou")} flush>
            <RequestsTable rows={decided.requests} label={t("requests.decidedByYou")} t={t} />
          </Panel>
        )}
      </div>
    </>
  );
}

// ---------------------------------------------------------------- who approves

function StepsPanel({ steps, t, title }: { steps: Array<Pick<Step, "kind" | "approver" | "approverName" | "why"> & Partial<Step>>; t: T; title?: string }) {
  return (
    <Panel title={title ?? t("requests.whoApproves")} description={t("requests.whoApprovesDetail")} aria-label={t("requests.whoApproves")}>
      {steps.length ? (
        <ol className="pur-list flex flex-col gap-2">
          {steps.map((s, i) => (
            <li key={i} className="flex items-start justify-between gap-2 text-sm">
              <span className="flex flex-col">
                <span className="font-medium">{`${i + 1}. ${s.kind === "finance" ? t("requests.finance") : (s.approverName ?? s.approver)}`}</span>
                <span className="text-xs text-fg-muted">{s.kind === "finance" ? `${s.why} ${t("requests.financeDetail")}` : s.why}</span>
                {s.comment && <span className="text-xs">“{s.comment}”</span>}
              </span>
              {s.state && <StatusBadge tone={STEP_TONE[s.state]}>{t(`state.step.${s.state}`)}</StatusBadge>}
            </li>
          ))}
        </ol>
      ) : (
        <p className="m-0 text-sm text-fg-muted">{t("requests.whoApprovesLater")}</p>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------- the form

interface LineDraft {
  description: string;
  sku: string;
  quantity: string;
  unit: string;
  unitPrice: string;
  kdvRate: string;
}
const emptyLine = (kdv = 20): LineDraft => ({ description: "", sku: "", quantity: "1", unit: "pcs", unitPrice: "", kdvRate: String(kdv) });

function linesFrom(drafts: LineDraft[]): LineInput[] | null {
  const out: LineInput[] = [];
  for (const d of drafts) {
    const quantity = parseQty(d.quantity);
    const unitPrice = parseMoney(d.unitPrice);
    if (!d.description.trim() || quantity === null || unitPrice === null) return null;
    out.push({ description: d.description.trim(), sku: d.sku.trim() || null, quantity, unit: d.unit.trim() || "pcs", unitPrice, kdvRate: Number(d.kdvRate) });
  }
  return out.length ? out : null;
}

function RequestDialog({ ctx, open, onOpenChange, request }: { ctx: Ctx; open: boolean; onOpenChange: (o: boolean) => void; request: Request | null }) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [choices] = useLoad<Choices>(ctx.call, "/api/v1/choices");
  const [title, setTitle] = useState(request?.title ?? "");
  const [reason, setReason] = useState(request?.reason ?? "");
  const [department, setDepartment] = useState(request?.department?.id ?? ctx.me.person?.department?.id ?? "");
  const [category, setCategory] = useState(request?.category.id ?? "");
  const [supplier, setSupplier] = useState(request?.supplier?.id ?? "");
  const [currency, setCurrency] = useState(request?.currency ?? "TRY");
  const [rate, setRate] = useState(request?.rate ?? "");
  const [neededBy, setNeededBy] = useState(request?.neededBy ?? "");
  const [lines, setLines] = useState<LineDraft[]>(
    request?.lines.map((l) => ({
      description: l.description,
      sku: l.sku ?? "",
      quantity: String(l.quantity / 1000),
      unit: l.unit,
      unitPrice: String(l.unitPrice / 100),
      kdvRate: String(l.kdvRate),
    })) ?? [emptyLine()],
  );
  const [plan, setPlan] = useState<Plan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cat = category || choices?.categories[0]?.id || "";
  const parsed = linesFrom(lines);
  const input = {
    title: title.trim() || (parsed?.[0]?.description ?? ""),
    reason: reason.trim() || null,
    department: department || null,
    category: cat,
    supplier: supplier || null,
    currency,
    ...(currency !== "TRY" && { rate: rate.replace(",", ".") }),
    neededBy: neededBy || null,
    lines: parsed ?? [],
  };
  // Who would approve it, asked again as the form changes.
  const planKey = JSON.stringify([input.department, input.category, input.currency, input.rate, input.neededBy, input.lines]);
  useEffect(() => {
    if (!parsed || !cat || (currency !== "TRY" && !rate)) return setPlan(null);
    const timer = setTimeout(() => {
      const { title: _t, reason: _r, supplier: _s, ...rest } = input;
      void ctx.call<Plan>("/api/v1/requests/plan", post(rest)).then(setPlan, () => setPlan(null));
    }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planKey]);

  const save = (send: boolean) => {
    setBusy(true);
    setError(null);
    const done = (r: Request) => {
      setBusy(false);
      onOpenChange(false);
      ctx.onChanged();
      navigate(`/requests/${r.id}`);
    };
    const failed = (err: Error) => {
      setBusy(false);
      setError(err.message);
    };
    if (request)
      void ctx
        .call<Request>(`/api/v1/requests/${request.id}`, patch(input))
        .then((r) => (send ? ctx.call<Request>(`/api/v1/requests/${r.id}/submit`, post()) : r))
        .then(done, failed);
    else void ctx.call<Request>("/api/v1/requests", post({ ...input, submit: send })).then(done, failed);
  };
  const setLine = (i: number, k: keyof LineDraft, v: string) => setLines(lines.map((l, j) => (j === i ? { ...l, [k]: v } : l)));

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={request ? request.number : t("requests.new")}
      description={t("requests.newDetail")}
      onSubmit={(e) => {
        e.preventDefault();
        save(true);
      }}
      footer={
        <>
          <Button type="button" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button type="button" disabled={busy || !parsed} onClick={() => save(false)}>
            {t("requests.saveDraft")}
          </Button>
          <Button type="submit" variant="primary" icon={<Send />} disabled={busy || !parsed}>
            {t("requests.send")}
          </Button>
        </>
      }
    >
      {error && <Notice tone="danger">{error}</Notice>}
      <div className="pur-form2 grid gap-2.5">
        <TextField label={t("requests.title")} value={title} onChange={(e) => setTitle(e.target.value)} className="pur-span2" />
        <SelectField
          label={t("requests.department")}
          value={department}
          onChange={(e) => setDepartment(e.target.value)}
          options={[{ value: "", label: t("common.none") }, ...(choices?.departments ?? []).map((d) => ({ value: d.id, label: d.name }))]}
        />
        <SelectField
          label={t("requests.category")}
          value={cat}
          onChange={(e) => setCategory(e.target.value)}
          options={(choices?.categories ?? []).map((c) => ({ value: c.id, label: c.name }))}
        />
        <SelectField
          label={t("requests.supplier")}
          value={supplier}
          onChange={(e) => setSupplier(e.target.value)}
          options={[{ value: "", label: t("requests.noSuggestion") }, ...(choices?.suppliers ?? []).map((s) => ({ value: s.id, label: s.name }))]}
        />
        <TextField label={t("requests.neededBy")} type="date" value={neededBy} onChange={(e) => setNeededBy(e.target.value)} />
        {(choices?.currencies.length ?? 1) > 1 && (
          <>
            <SelectField
              label={t("requests.currency")}
              value={currency}
              onChange={(e) => setCurrency(e.target.value)}
              options={(choices?.currencies ?? ["TRY"]).map((c) => ({ value: c, label: c }))}
            />
            {currency !== "TRY" && (
              <TextField label={t("requests.rate", { currency })} value={rate} onChange={(e) => setRate(e.target.value)} inputMode="decimal" />
            )}
          </>
        )}
        <TextField label={t("requests.reason")} value={reason} onChange={(e) => setReason(e.target.value)} className="pur-span2" />
      </div>
      <h3 className="mb-1.5 mt-3 text-sm font-medium">{t("requests.lines")}</h3>
      <ul className="pur-list flex flex-col gap-2">
        {lines.map((l, i) => (
          <li key={i} className="pur-line grid items-end gap-2">
            <TextField
              className="pur-what"
              label={t("requests.description")}
              value={l.description}
              onChange={(e) => setLine(i, "description", e.target.value)}
            />
            <TextField className="pur-sku" label={t("requests.sku")} value={l.sku} onChange={(e) => setLine(i, "sku", e.target.value)} mono />
            <TextField label={t("requests.quantity")} value={l.quantity} onChange={(e) => setLine(i, "quantity", e.target.value)} inputMode="decimal" />
            <TextField label={t("requests.unit")} value={l.unit} onChange={(e) => setLine(i, "unit", e.target.value)} />
            <TextField
              label={t("requests.unitPrice")}
              value={l.unitPrice}
              onChange={(e) => setLine(i, "unitPrice", e.target.value)}
              inputMode="decimal"
              adornment={currency === "TRY" ? "TL" : currency}
            />
            <SelectField
              label={t("requests.kdvRate")}
              value={l.kdvRate}
              onChange={(e) => setLine(i, "kdvRate", e.target.value)}
              options={(choices?.kdvRates ?? [0, 1, 10, 20]).map((r) => ({ value: String(r), label: `%${r}` }))}
            />
            <Button
              type="button"
              icon={<Trash2 />}
              aria-label={t("requests.removeLine")}
              disabled={lines.length === 1}
              onClick={() => setLines(lines.filter((_, j) => j !== i))}
            />
          </li>
        ))}
      </ul>
      <Button type="button" size="sm" icon={<Plus />} className="mt-2" onClick={() => setLines([...lines, emptyLine()])}>
        {t("requests.addLine")}
      </Button>
      {plan && (
        <div className="mt-2.5 flex flex-col gap-2.5">
          <p className="m-0 text-sm">
            {t("requests.totalNet")}: {money(plan.netTry, "TRY", locale)}
            {plan.budget &&
              ` · ${t("requests.budgetLeft", { left: money(plan.budget.remaining, "TRY", locale), amount: money(plan.budget.amount, "TRY", locale) })}`}
          </p>
          {plan.overBudget && (
            <Callout tone="warning" title={t("requests.overBudget")}>
              {t("requests.overBudgetDetail", {
                budget: plan.overBudget.budget,
                left: money(plan.overBudget.remaining, "TRY", locale),
                amount: money(plan.netTry, "TRY", locale),
              })}
            </Callout>
          )}
          <StepsPanel steps={plan.steps} t={t} />
        </div>
      )}
    </Dialog>
  );
}

// ---------------------------------------------------------------- one request

function DecideDialog({
  r,
  kind,
  onClose,
  onDone,
  ctx,
}: {
  r: Request;
  kind: "reject" | "return" | "cancel" | null;
  onClose: () => void;
  onDone: (r: Request, comment: string) => void;
  ctx: Ctx;
}) {
  const t = useT();
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  if (!kind) return null;
  const title =
    kind === "reject"
      ? t("requests.rejectTitle", { number: r.number })
      : kind === "return"
        ? t("requests.sendBackTitle", { number: r.number, name: r.requester.name })
        : t("requests.cancelTitle", { number: r.number });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={title}
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        void ctx.call<Request>(`/api/v1/requests/${r.id}/${kind}`, post({ comment })).then(
          (x) => onDone(x, comment),
          () => setBusy(false),
        );
      }}
      footer={
        <>
          <Button type="button" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant={kind === "return" ? "primary" : "danger"} disabled={busy || (kind !== "cancel" && !comment.trim())}>
            {kind === "reject" ? t("requests.reject") : kind === "return" ? t("requests.sendBack") : t("requests.cancelRequest")}
          </Button>
        </>
      }
    >
      <TextField
        label={kind === "reject" ? t("requests.whyRejected") : kind === "return" ? t("requests.whatToChange") : t("requests.whyCancel")}
        value={comment}
        onChange={(e) => setComment(e.target.value)}
      />
    </Dialog>
  );
}

export function RequestPage(ctx: Ctx & { id: string }) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [r, , setR] = useLoad<Request>(ctx.call, `/api/v1/requests/${encodeURIComponent(ctx.id)}`);
  const [note, setNote] = useState<Note>(null);
  const [deciding, setDeciding] = useState<"reject" | "return" | "cancel" | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  if (r === undefined) return <PageHeader title={t("common.loading")} />;
  if (r === null) return <EmptyState title={t("requests.notFound")}>{t("requests.notFoundDetail")}</EmptyState>;
  const who = (s: Step | undefined) => (!s ? "" : s.kind === "finance" ? t("requests.finance") : (s.approverName ?? s.approver ?? ""));
  const act = (path: string, done: (x: Request) => string) => {
    setBusy(true);
    void ctx.call<Request>(`/api/v1/requests/${r.id}/${path}`, post({})).then(
      (x) => {
        setBusy(false);
        setR(x);
        setNote({ text: done(x) });
        ctx.onChanged();
      },
      (err: Error) => {
        setBusy(false);
        setNote({ text: err.message, tone: "danger" });
      },
    );
  };
  const lineColumns: Column<Request["lines"][number]>[] = [
    { id: "description", header: t("requests.description"), cell: (l) => l.description },
    { id: "quantity", header: t("requests.quantity"), cell: (l) => `${qty(l.quantity, locale)} ${l.unit}`, align: "right" },
    { id: "unitPrice", header: t("requests.unitPrice"), cell: (l) => money(l.unitPrice, r.currency, locale), align: "right", mono: true },
    { id: "kdv", header: t("requests.kdvRate"), cell: (l) => `%${l.kdvRate}`, align: "right" },
    { id: "net", header: t("requests.lineTotal"), cell: (l) => money(l.net, r.currency, locale), align: "right", mono: true },
  ];
  return (
    <>
      <PageHeader
        title={r.title}
        meta={<RequestBadge state={r.state} t={t} />}
        description={[r.number, r.requester.name, r.department?.name, r.category.name].filter(Boolean).join(" · ")}
        actions={
          <>
            <Button icon={<ArrowLeft />} onClick={() => history.back()}>
              {t("common.back")}
            </Button>
            {r.canEdit && <Button onClick={() => setEditing(true)}>{t("requests.edit")}</Button>}
            {r.canEdit && (
              <Button variant="primary" icon={<Send />} disabled={busy} onClick={() => act("submit", (x) => t("requests.sent", { name: who(x.steps[0]) }))}>
                {t("requests.send")}
              </Button>
            )}
            {r.canDecide && (
              <>
                <Button icon={<Undo2 />} onClick={() => setDeciding("return")}>
                  {t("requests.sendBack")}
                </Button>
                <Button icon={<X />} onClick={() => setDeciding("reject")}>
                  {t("requests.reject")}
                </Button>
                <Button
                  variant="primary"
                  icon={<CheckCheck />}
                  disabled={busy}
                  onClick={() =>
                    act("approve", (x) =>
                      x.state === "approved" ? t("requests.approved") : t("requests.approvedNext", { next: who(x.steps.find((s) => s.state === "pending")) }),
                    )
                  }
                >
                  {t("requests.approve")}
                </Button>
              </>
            )}
            {r.canCancel && !r.canDecide && r.state !== "draft" && <Button onClick={() => setDeciding("cancel")}>{t("requests.cancelRequest")}</Button>}
          </>
        }
      />
      {note && <Notice tone={note.tone}>{note.text}</Notice>}
      {r.overBudget && (
        <Callout tone="warning" title={t("requests.overBudget")} className="mb-2.5">
          {t("requests.overBudgetDetail", {
            budget: r.overBudget.budget,
            left: money(r.overBudget.remaining, "TRY", locale),
            amount: money(r.netTry, "TRY", locale),
          })}
        </Callout>
      )}
      {r.state === "approved" && ctx.me.buyer && (
        <Callout tone="info" title={t("requests.readyToOrder")} className="mb-2.5">
          <a href="/orders">{t("requests.goToOrders")}</a>
        </Callout>
      )}
      <div className="pur-side grid gap-2.5">
        <div className="flex min-w-0 flex-col gap-2.5">
          <Panel title={t("requests.lines")} flush>
            <DataTable label={t("requests.lines")} columns={lineColumns} rows={r.lines} getRowId={(l) => l.id} />
          </Panel>
          <Panel title={t("requests.details")}>
            <dl className="pur-settings-list grid gap-x-3 gap-y-1.5 text-sm">
              {r.reason && (
                <>
                  <dt className="text-fg-muted">{t("requests.reason")}</dt>
                  <dd className="m-0">{r.reason}</dd>
                </>
              )}
              <dt className="text-fg-muted">{t("requests.neededBy")}</dt>
              <dd className="m-0">{r.neededBy ? day(r.neededBy, locale) : "–"}</dd>
              <dt className="text-fg-muted">{t("requests.budget")}</dt>
              <dd className="m-0">
                {r.budget
                  ? `${r.budget.name} · ${t("requests.budgetLeft", { left: money(r.budget.remaining, "TRY", locale), amount: money(r.budget.amount, "TRY", locale) })}`
                  : t("requests.noBudget")}
              </dd>
              <dt className="text-fg-muted">{t("requests.supplier")}</dt>
              <dd className="m-0">{r.supplier?.name ?? t("requests.noSuggestion")}</dd>
              <dt className="text-fg-muted">{t("requests.total")}</dt>
              <dd className="m-0 font-mono">
                {`${money(r.net, r.currency, locale)} + ${t("requests.kdvRate")} = ${money(r.total, r.currency, locale)}`}
                {r.rate && ` · ${t("requests.atRate", { rate: r.rate, amount: money(r.netTry, "TRY", locale) })}`}
              </dd>
              {r.order && (
                <>
                  <dt className="text-fg-muted">{t("requests.order")}</dt>
                  <dd className="m-0">
                    <a href={`/orders/${r.order.id}`}>{r.order.number}</a>
                  </dd>
                </>
              )}
              {r.rfq && ctx.me.buyer && (
                <>
                  <dt className="text-fg-muted">{t("requests.rfq")}</dt>
                  <dd className="m-0">
                    <a href={`/quotes/${r.rfq.id}`}>{r.rfq.number}</a>
                  </dd>
                </>
              )}
            </dl>
          </Panel>
        </div>
        <div className="flex min-w-0 flex-col gap-2.5">
          <StepsPanel steps={r.steps} t={t} />
          {r.history && (
            <Panel title={t("common.history")}>
              <History items={r.history} t={t} />
            </Panel>
          )}
        </div>
      </div>
      <DecideDialog
        r={r}
        kind={deciding}
        ctx={ctx}
        onClose={() => setDeciding(null)}
        onDone={(x, comment) => {
          setR(x);
          setNote({
            text:
              deciding === "reject"
                ? t("requests.rejected", { why: comment })
                : deciding === "return"
                  ? t("requests.sentBack", { name: r.requester.name, why: comment })
                  : t("requests.cancelled"),
          });
          setDeciding(null);
          ctx.onChanged();
        }}
      />
      {editing && <RequestDialog ctx={ctx} open={editing} onOpenChange={setEditing} request={r} />}
    </>
  );
}

/** A filter of a list by state, shared by the lists of requests a viewer reads. */
export function StateFilter<S extends string>({
  value,
  onChange,
  states,
  label,
}: {
  value: S;
  onChange: (s: S) => void;
  states: Array<{ value: S; label: string }>;
  label: string;
}) {
  return (
    <div className="mb-2.5 flex">
      <SegmentedControl label={label} value={value} onChange={onChange} options={states} />
    </div>
  );
}
