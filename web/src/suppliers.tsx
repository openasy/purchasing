// Suppliers: who the company buys from, with their terms, contacts, documents that expire, and the prices paid.
import {
  Button,
  Callout,
  Checkbox,
  DataTable,
  EmptyState,
  KpiCard,
  KpiGrid,
  navigate,
  PageHeader,
  Panel,
  SelectField,
  StatusBadge,
  TextField,
  useLocalePreference,
  type Column,
} from "@openasy/ui";
import { ArrowLeft, Ban, Building2, CircleCheck, FileDown, FileText, Pencil, Plus, Trash2, Upload } from "lucide-react";
import { useState } from "react";
import type { Ctx } from "./App.tsx";
import type { Choices, Supplier } from "./api.ts";
import { day, daysTo, Download, History, money, Notice, patch, pct, post, qty, useLoad, type Note } from "./common.tsx";
import { useT, type T } from "./i18n.ts";
import { FormDialog } from "./orders.tsx";

function SupplierBadge({ state, t }: { state: Supplier["state"]; t: T }) {
  return <StatusBadge tone={state === "active" ? "success" : "danger"}>{t(`state.supplier.${state}`)}</StatusBadge>;
}

type Contact = { name: string; role: string; email: string; phone: string };

function SupplierDialog({ ctx, supplier, onClose, onDone }: { ctx: Ctx; supplier: Supplier | null; onClose: () => void; onDone: (s: Supplier) => void }) {
  const t = useT();
  const [choices] = useLoad<Choices>(ctx.call, "/api/v1/choices");
  const [v, setV] = useState({
    name: supplier?.name ?? "",
    taxNumber: supplier?.taxNumber ?? "",
    taxOffice: supplier?.taxOffice ?? "",
    email: supplier?.email ?? "",
    phone: supplier?.phone ?? "",
    address: supplier?.address ?? "",
    iban: supplier?.iban ?? "",
    notes: supplier?.notes ?? "",
  });
  const [currency, setCurrency] = useState(supplier?.currency ?? "TRY");
  const [terms, setTerms] = useState(supplier?.paymentDays == null ? "" : String(supplier.paymentDays));
  const [categories, setCategories] = useState<string[]>(supplier?.categories ?? []);
  const [contacts, setContacts] = useState<Contact[]>(
    supplier?.contacts.map((c) => ({ name: c.name, role: c.role ?? "", email: c.email ?? "", phone: c.phone ?? "" })) ?? [],
  );
  const field = (k: keyof typeof v, more: { type?: string; className?: string; mono?: boolean } = {}) => (
    <TextField label={t(`suppliers.${k}`)} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} {...more} />
  );
  const setContact = (i: number, k: keyof Contact, x: string) => setContacts(contacts.map((c, j) => (j === i ? { ...c, [k]: x } : c)));
  return (
    <FormDialog
      size="lg"
      title={supplier ? supplier.name : t("suppliers.add")}
      submit={t("common.save")}
      disabled={!v.name.trim() || (!!terms && !/^\d{1,3}$/.test(terms))}
      onClose={onClose}
      onSubmit={async () => {
        const body = {
          ...Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x.trim() || null])),
          currency,
          paymentDays: terms ? Number(terms) : null,
          categories,
          contacts: contacts
            .filter((c) => c.name.trim())
            .map((c) => ({ name: c.name.trim(), role: c.role.trim() || null, email: c.email.trim() || null, phone: c.phone.trim() || null })),
        };
        onDone(await ctx.call<Supplier>(supplier ? `/api/v1/suppliers/${supplier.id}` : "/api/v1/suppliers", supplier ? patch(body) : post(body)));
      }}
    >
      <div className="pur-form2 grid gap-2.5">
        {field("name", { className: "pur-span2" })}
        {field("taxNumber", { mono: true })}
        {field("taxOffice")}
        {field("email", { type: "email" })}
        {field("phone", { type: "tel" })}
        {field("iban", { className: "pur-span2", mono: true })}
        <TextField
          label={t("orders.termsInDays")}
          hint={t("suppliers.termsHint")}
          value={terms}
          onChange={(e) => setTerms(e.target.value)}
          inputMode="numeric"
        />
        <SelectField
          label={t("requests.currency")}
          value={currency}
          onChange={(e) => setCurrency(e.target.value)}
          options={(choices?.currencies ?? [currency]).map((c) => ({ value: c, label: c }))}
        />
        {field("address", { className: "pur-span2" })}
        {field("notes", { className: "pur-span2" })}
      </div>
      <fieldset className="pur-fieldset mt-3">
        <legend className="mb-1.5 text-sm font-medium">{t("suppliers.categories")}</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
          {(choices?.categories ?? []).map((c) => (
            <Checkbox
              key={c.id}
              label={c.name}
              checked={categories.includes(c.id)}
              onChange={(e) => setCategories(e.target.checked ? [...categories, c.id] : categories.filter((x) => x !== c.id))}
            />
          ))}
        </div>
      </fieldset>
      <h3 className="mt-3 mb-1.5 text-sm font-medium">{t("suppliers.contacts")}</h3>
      <ul className="pur-list flex flex-col gap-2">
        {contacts.map((c, i) => (
          <li key={i} className="pur-contact grid items-end gap-2">
            <TextField label={t("suppliers.contactName")} value={c.name} onChange={(e) => setContact(i, "name", e.target.value)} />
            <TextField label={t("suppliers.contactRole")} value={c.role} onChange={(e) => setContact(i, "role", e.target.value)} />
            <TextField label={t("suppliers.email")} type="email" value={c.email} onChange={(e) => setContact(i, "email", e.target.value)} />
            <TextField label={t("suppliers.phone")} type="tel" value={c.phone} onChange={(e) => setContact(i, "phone", e.target.value)} />
            <Button
              type="button"
              icon={<Trash2 />}
              aria-label={t("suppliers.removeContact", { name: c.name })}
              onClick={() => setContacts(contacts.filter((_, j) => j !== i))}
            />
          </li>
        ))}
      </ul>
      <Button type="button" size="sm" icon={<Plus />} className="mt-2" onClick={() => setContacts([...contacts, { name: "", role: "", email: "", phone: "" }])}>
        {t("suppliers.addContact")}
      </Button>
    </FormDialog>
  );
}

interface Imported {
  added: number;
  updated: number;
  skipped: Array<{ row: number; reason: string }>;
}

function ImportDialog({ ctx, onClose, onDone }: { ctx: Ctx; onClose: () => void; onDone: (r: Imported) => void }) {
  const t = useT();
  const [csv, setCsv] = useState("");
  return (
    <FormDialog
      title={t("suppliers.importTitle")}
      description={t("suppliers.importDetail")}
      submit={t("suppliers.import")}
      icon={<Upload />}
      disabled={!csv.trim()}
      onClose={onClose}
      onSubmit={async () => onDone(await ctx.call<Imported>("/api/v1/suppliers/import", post({ csv })))}
    >
      <TextField label={t("suppliers.csvFile")} type="file" accept=".csv,text/csv" onChange={(e) => void e.target.files?.[0]?.text().then(setCsv)} />
      {csv && <pre className="pur-code pur-scroll mt-2.5 mb-0 rounded-md bg-canvas px-2.5 py-2 font-mono text-2xs text-fg">{csv.slice(0, 2000)}</pre>}
    </FormDialog>
  );
}

export function SuppliersPage(ctx: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [data, reload] = useLoad<{ suppliers: Supplier[] }>(ctx.call, "/api/v1/suppliers");
  const [dialog, setDialog] = useState<"add" | "import" | null>(null);
  const [note, setNote] = useState<Note>(null);
  const [skipped, setSkipped] = useState<Imported["skipped"]>([]);
  const names = new Map(ctx.settings?.config?.categories.map((c) => [c.id, c.name]));
  const columns: Column<Supplier>[] = [
    {
      id: "name",
      header: t("orders.supplier"),
      cell: (s) => (
        <a href={`/suppliers/${s.id}`} className="font-medium">
          {s.name}
        </a>
      ),
      sortValue: (s) => s.name,
    },
    { id: "tax", header: t("suppliers.taxNumber"), cell: (s) => s.taxNumber ?? "–", mono: true },
    { id: "categories", header: t("suppliers.categories"), cell: (s) => s.categories.map((c) => names.get(c) ?? c).join(", ") },
    { id: "terms", header: t("orders.terms"), cell: (s) => (s.paymentDays === null ? "–" : t("common.days", { count: s.paymentDays })), align: "right" },
    {
      id: "ontime",
      header: t("suppliers.onTime"),
      cell: (s) => (s.stats.onTime === null ? "–" : pct(s.stats.onTime, locale)),
      align: "right",
      sortValue: (s) => s.stats.onTime ?? -1,
    },
    {
      id: "spend",
      header: t("suppliers.spend"),
      cell: (s) => money(s.stats.spend, "TRY", locale),
      align: "right",
      mono: true,
      sortValue: (s) => s.stats.spend,
    },
    {
      id: "state",
      header: t("orders.state"),
      cell: (s) => (
        <span className="inline-flex flex-wrap gap-1">
          <SupplierBadge state={s.state} t={t} />
          {s.documentsExpiring > 0 && <StatusBadge tone="warning">{t("suppliers.documentsExpiring", { count: s.documentsExpiring })}</StatusBadge>}
        </span>
      ),
    },
  ];
  const add = (
    <Button variant="primary" icon={<Plus />} onClick={() => setDialog("add")}>
      {t("suppliers.add")}
    </Button>
  );
  return (
    <>
      <PageHeader
        title={t("suppliers.title")}
        description={t("suppliers.description")}
        actions={
          <>
            <Download href="/api/v1/exports/suppliers">
              <FileDown aria-hidden className="size-3.5" />
              {t("suppliers.export")}
            </Download>
            {ctx.me.buyer && (
              <>
                <Button icon={<Upload />} onClick={() => setDialog("import")}>
                  {t("suppliers.import")}
                </Button>
                {add}
              </>
            )}
          </>
        }
      />
      {note && <Notice tone={note.tone}>{note.text}</Notice>}
      {skipped.length > 0 && (
        <Callout tone="warning" title={t("suppliers.skipped", { count: skipped.length })} className="mb-2.5">
          <ul className="pur-list">
            {skipped.map((s) => (
              <li key={s.row}>{t("suppliers.skippedRow", { row: s.row, reason: s.reason })}</li>
            ))}
          </ul>
        </Callout>
      )}
      {data === null ? (
        <Callout tone="danger" title={t("common.loadFailed")} />
      ) : data && !data.suppliers.length ? (
        <EmptyState icon={<Building2 />} title={t("suppliers.none")} action={ctx.me.buyer && add}>
          {t("suppliers.noneDetail")}
        </EmptyState>
      ) : (
        <DataTable
          label={t("suppliers.title")}
          columns={columns}
          rows={data?.suppliers ?? []}
          getRowId={(s) => s.id}
          loading={data === undefined}
          onRowClick={(s) => navigate(`/suppliers/${s.id}`)}
        />
      )}
      {dialog === "add" && <SupplierDialog ctx={ctx} supplier={null} onClose={() => setDialog(null)} onDone={(s) => navigate(`/suppliers/${s.id}`)} />}
      {dialog === "import" && (
        <ImportDialog
          ctx={ctx}
          onClose={() => setDialog(null)}
          onDone={(r) => {
            setNote({ text: t("suppliers.imported", { added: r.added, updated: r.updated }) });
            setSkipped(r.skipped);
            setDialog(null);
            reload();
          }}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------- one supplier

const KINDS = ["contract", "certificate", "tax", "insurance", "other"] as const;

function DocumentDialog({ ctx, supplier, onClose, onDone }: { ctx: Ctx; supplier: Supplier; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<string>("contract");
  const [expires, setExpires] = useState("");
  return (
    <FormDialog
      title={t("suppliers.addDocument")}
      description={t("suppliers.documentDetail")}
      submit={t("suppliers.addDocument")}
      icon={<Upload />}
      disabled={!file || !name.trim()}
      onClose={onClose}
      onSubmit={async () => {
        const q = new URLSearchParams({ name: name.trim(), kind, filename: file!.name, ...(expires && { expires }) });
        await ctx.call(`/api/v1/suppliers/${supplier.id}/documents?${q.toString()}`, {
          method: "POST",
          body: file,
          headers: { "content-type": file!.type || "application/octet-stream" },
        });
        onDone();
      }}
    >
      <div className="flex flex-col gap-2.5">
        <TextField
          label={t("suppliers.file")}
          type="file"
          onChange={(e) => {
            const f = e.target.files?.[0] ?? null;
            setFile(f);
            if (f && !name) setName(f.name.replace(/\.[^.]+$/, ""));
          }}
        />
        <TextField label={t("suppliers.documentName")} value={name} onChange={(e) => setName(e.target.value)} />
        <SelectField
          label={t("suppliers.kind")}
          value={kind}
          onChange={(e) => setKind(e.target.value)}
          options={KINDS.map((k) => ({ value: k, label: t(`suppliers.kinds.${k}`) }))}
        />
        <TextField label={t("suppliers.expiresOn")} type="date" value={expires} onChange={(e) => setExpires(e.target.value)} />
      </div>
    </FormDialog>
  );
}

function BlockDialog({ ctx, supplier, onClose, onDone }: { ctx: Ctx; supplier: Supplier; onClose: () => void; onDone: (s: Supplier) => void }) {
  const t = useT();
  const [reason, setReason] = useState("");
  return (
    <FormDialog
      title={t("suppliers.blockTitle", { name: supplier.name })}
      description={t("suppliers.blockDetail")}
      submit={t("suppliers.block")}
      icon={<Ban />}
      danger
      disabled={!reason.trim()}
      onClose={onClose}
      onSubmit={async () => onDone(await ctx.call<Supplier>(`/api/v1/suppliers/${supplier.id}`, patch({ state: "blocked", blockedReason: reason.trim() })))}
    >
      <TextField label={t("orders.reason")} value={reason} onChange={(e) => setReason(e.target.value)} />
    </FormDialog>
  );
}

export function SupplierPage(ctx: Ctx & { id: string }) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [s, reload, setS] = useLoad<Supplier>(ctx.call, `/api/v1/suppliers/${encodeURIComponent(ctx.id)}`);
  const [dialog, setDialog] = useState<"edit" | "document" | "block" | null>(null);
  const [note, setNote] = useState<Note>(null);
  if (s === undefined) return <PageHeader title={t("common.loading")} />;
  if (s === null) return <EmptyState title={t("suppliers.notFound")}>{t("orders.notFoundDetail")}</EmptyState>;
  const failed = (err: Error) => setNote({ text: err.message, tone: "danger" });
  const done = (x: Supplier) => {
    setS(x);
    setDialog(null);
    setNote({ text: t("common.saved") });
  };
  type Price = NonNullable<Supplier["prices"]>[number];
  const priceColumns: Column<Price>[] = [
    { id: "what", header: t("requests.description"), cell: (p) => p.description, sortValue: (p) => p.description },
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
        title={s.name}
        meta={<SupplierBadge state={s.state} t={t} />}
        description={[s.taxNumber && `${t("suppliers.taxNumber")} ${s.taxNumber}`, s.taxOffice, s.email, s.phone].filter(Boolean).join(" · ")}
        actions={
          <>
            <Button icon={<ArrowLeft />} onClick={() => history.back()}>
              {t("common.back")}
            </Button>
            {ctx.me.buyer && (
              <>
                {s.state === "active" ? (
                  <Button icon={<Ban />} onClick={() => setDialog("block")}>
                    {t("suppliers.block")}
                  </Button>
                ) : (
                  <Button
                    icon={<CircleCheck />}
                    onClick={() => void ctx.call<Supplier>(`/api/v1/suppliers/${s.id}`, patch({ state: "active", blockedReason: null })).then(done, failed)}
                  >
                    {t("suppliers.unblock")}
                  </Button>
                )}
                <Button icon={<Pencil />} onClick={() => setDialog("edit")}>
                  {t("requests.edit")}
                </Button>
              </>
            )}
          </>
        }
      />
      {note && <Notice tone={note.tone}>{note.text}</Notice>}
      {s.state === "blocked" && (
        <Callout tone="danger" title={t("suppliers.isBlocked")} className="mb-2.5">
          {s.blockedReason}
        </Callout>
      )}
      <KpiGrid className="mb-2.5">
        <KpiCard label={t("suppliers.spend")} value={money(s.stats.spend, "TRY", locale)} footer={t("suppliers.orders", { count: s.stats.orders })} />
        <KpiCard
          label={t("suppliers.onTime")}
          value={s.stats.onTime === null ? "–" : pct(s.stats.onTime, locale)}
          tone={s.stats.onTime !== null && s.stats.onTime < 0.8 ? "warning" : undefined}
        />
        <KpiCard
          label={t("suppliers.late")}
          value={String(s.stats.late)}
          footer={s.stats.averageDelayDays ? `${t("reports.delay")}: ${t("common.days", { count: Math.round(s.stats.averageDelayDays) })}` : undefined}
        />
        <KpiCard label={t("orders.terms")} value={s.paymentDays === null ? "–" : t("common.days", { count: s.paymentDays })} footer={`IBAN ${s.iban ?? "–"}`} />
      </KpiGrid>
      <div className="pur-halves mb-2.5 grid gap-2.5">
        <Panel title={t("suppliers.contacts")}>
          {s.contacts.length ? (
            <ul className="pur-list flex flex-col gap-1.5 text-sm" aria-label={t("suppliers.contacts")}>
              {s.contacts.map((c, i) => (
                <li key={i} className="flex flex-wrap justify-between gap-2">
                  <span>{[c.name, c.role].filter(Boolean).join(" · ")}</span>
                  <span className="text-fg-muted">{[c.email, c.phone].filter(Boolean).join(" · ")}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="m-0 text-sm text-fg-muted">{t("suppliers.noContacts")}</p>
          )}
          {(s.address || s.notes) && <p className="mt-2 mb-0 text-sm text-fg-muted">{[s.address, s.notes].filter(Boolean).join(" · ")}</p>}
        </Panel>
        <Panel
          title={t("suppliers.documents")}
          actions={
            ctx.me.buyer && (
              <Button size="xs" icon={<Upload />} onClick={() => setDialog("document")}>
                {t("suppliers.addDocument")}
              </Button>
            )
          }
        >
          {s.documents?.length ? (
            <ul className="pur-list flex flex-col gap-1.5 text-sm" aria-label={t("suppliers.documents")}>
              {s.documents.map((d) => {
                const left = d.expires ? daysTo(d.expires) : null;
                return (
                  <li key={d.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5">
                      <FileText aria-hidden className="size-3.5 text-fg-muted" />
                      <a href={`/api/v1/suppliers/${s.id}/documents/${d.id}`} download>
                        {d.name}
                      </a>
                      <span className="text-xs text-fg-muted">{t(`suppliers.kinds.${d.kind as "other"}`, { defaultValue: d.kind })}</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      {d.expires && left !== null && (
                        <StatusBadge tone={left < 0 ? "danger" : left <= 30 ? "warning" : "neutral"}>
                          {left < 0
                            ? t("suppliers.expired", { day: day(d.expires, locale) })
                            : left <= 30
                              ? t("suppliers.expiresSoon", { count: left })
                              : t("suppliers.expires", { day: day(d.expires, locale) })}
                        </StatusBadge>
                      )}
                      {ctx.me.buyer && (
                        <Button
                          size="xs"
                          icon={<Trash2 />}
                          aria-label={t("suppliers.removeDocument", { name: d.name })}
                          onClick={() => {
                            if (window.confirm(t("suppliers.removeDocument", { name: d.name })))
                              void ctx.call(`/api/v1/suppliers/${s.id}/documents/${d.id}`, { method: "DELETE" }).then(reload, failed);
                          }}
                        />
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="m-0 text-sm text-fg-muted">{t("suppliers.noDocuments")}</p>
          )}
        </Panel>
      </div>
      {!!s.prices?.length && (
        <Panel title={t("suppliers.prices")} flush className="mb-2.5">
          <DataTable label={t("suppliers.prices")} columns={priceColumns} rows={s.prices} getRowId={(p) => `${p.order}-${p.description}-${p.unitPrice}`} />
        </Panel>
      )}
      {s.history && (
        <Panel title={t("common.history")}>
          <History items={s.history} t={t} />
        </Panel>
      )}
      {dialog === "edit" && <SupplierDialog ctx={ctx} supplier={s} onClose={() => setDialog(null)} onDone={done} />}
      {dialog === "block" && <BlockDialog ctx={ctx} supplier={s} onClose={() => setDialog(null)} onDone={done} />}
      {dialog === "document" && (
        <DocumentDialog
          ctx={ctx}
          supplier={s}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            reload();
            ctx.onChanged();
          }}
        />
      )}
    </>
  );
}
