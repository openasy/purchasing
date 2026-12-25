// Integrations (HR and Mail, and what Inventory, Assets and Invoices can use) and the read-only settings file.
import { Callout, PageHeader, Panel, StatusBadge, useLocalePreference } from "@openasy/ui";
import type { Ctx } from "./App.tsx";
import type { Integrations, LinkState, Settings } from "./api.ts";
import { Code, money, useLoad, when } from "./common.tsx";
import { FileSettingsPage } from "./FileSettings.tsx";
import { useT } from "./i18n.ts";

const stateOf = (l: LinkState | undefined) => (!l?.configured ? "off" : l.errorAt && (!l.okAt || l.errorAt > l.okAt) ? "failing" : l.okAt ? "ok" : "waiting");
const TONE = { ok: "success", failing: "danger", waiting: "warning", off: "neutral" } as const;

export function IntegrationsPage(ctx: Ctx) {
  const t = useT();
  const [locale] = useLocalePreference();
  const [links] = useLoad<Integrations>(ctx.call, "/api/v1/integrations");
  if (links === undefined) return <PageHeader title={t("integrations.title")} description={t("common.loading")} />;
  const origin = window.location.origin;
  const both = [
    {
      name: "HR",
      detail: t("integrations.hr"),
      link: links?.hr,
      count: links && t("integrations.people", { count: links.hr.people }),
      setup: "hr: { url: http://hr:8080, token: PURCHASING_HR_TOKEN, every: 15m }",
    },
    {
      name: "Mail",
      detail: t("integrations.mail"),
      link: links?.mail,
      count: links && t("integrations.emails", { waiting: links.mail.waiting, failed: links.mail.failed }),
      setup: "mail: { host: mail, port: 587, security: starttls, user: purchasing,\n  password: PURCHASING_SMTP_PASSWORD, from: purchasing@example.com }",
    },
  ];
  const feeds = [
    { name: "Inventory", detail: t("integrations.inventory"), count: links?.inventory.lines, code: `GET ${origin}/api/v1/received?kind=stock&after=0` },
    { name: "Assets", detail: t("integrations.assets"), count: links?.assets.lines, code: `GET ${origin}/api/v1/received?kind=asset&after=0` },
  ];
  return (
    <>
      <PageHeader title={t("integrations.title")} description={t("integrations.description")} />
      {links === null && <Callout tone="danger" title={t("common.loadFailed")} className="mb-2.5" />}
      <div className="pur-halves grid gap-2.5">
        {both.map(({ name, detail, link, count, setup }) => {
          const state = stateOf(link);
          return (
            <Panel
              key={name}
              title={name}
              description={detail}
              aria-label={name}
              actions={<StatusBadge tone={TONE[state]}>{t(`integrations.state.${state}`)}</StatusBadge>}
            >
              {link?.configured ? (
                <div className="flex flex-col gap-1 text-xs text-fg-muted">
                  <span className="font-mono text-fg">{link.url}</span>
                  <span>{count}</span>
                  {link.okAt && <span>{t("integrations.okAt", { when: when(link.okAt, locale) })}</span>}
                  {state === "failing" && link.error && <span className="text-danger-text">{link.error}</span>}
                </div>
              ) : (
                <Code label={name}>{setup}</Code>
              )}
            </Panel>
          );
        })}
        {feeds.map((f) => (
          <Panel key={f.name} title={f.name} description={f.detail} aria-label={f.name}>
            <p className="pur-gap m-0 text-xs text-fg-muted">{t("integrations.offered", { count: f.count ?? 0 })}</p>
            <Code label={f.name}>{`${f.code}\nAuthorization: Bearer <a Purchasing token with the viewer role>`}</Code>
          </Panel>
        ))}
        <Panel title="Invoices" description={t("integrations.invoices")} aria-label="Invoices">
          <Code label="Invoices">{`POST ${origin}/api/v1/invoices\n{ "order": "PO-2026-0031", "number": "ABC2026000000123", "ettn": "...", "date": "2026-11-16" }\nAuthorization: Bearer <a Purchasing token with the editor role>`}</Code>
          <a href="/api/docs/" className="mt-2 block text-xs">
            {t("integrations.reference")}
          </a>
        </Panel>
      </div>
    </>
  );
}

export function SettingsFilePage({ settings }: Ctx & { settings: Settings }) {
  const t = useT();
  const [locale] = useLocalePreference();
  const f = settings.file;
  const c = settings.config;
  const applied = f?.appliedAt ? when(f.appliedAt, locale) : t("settings.notYet");
  const approver = (a: string) => (a === "manager" ? t("settings.manager") : a === "finance" ? t("requests.finance") : a);
  const categoryName = (id: string) => c?.categories.find((x) => x.id === id)?.name ?? id;
  return (
    <FileSettingsPage
      file="purchasing.yaml"
      applied={applied}
      yaml={settings.yaml || t("settings.noFile")}
      problems={
        <>
          {f?.error && (
            <Callout tone="danger" title={t("file.notApplied")} className="mb-2.5">
              {f.error}
            </Callout>
          )}
          {!!f?.warnings.length && (
            <Callout tone="warning" title={t("settings.warnings")} className="mb-2.5">
              <ul className="pur-list">
                {f.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </Callout>
          )}
        </>
      }
      groups={
        c
          ? [
              {
                title: t("settings.approvals"),
                description: t("settings.approvalsDetail"),
                items: [
                  ...c.approvals.rules.map((r, i) => ({
                    label: approver(r.approver),
                    value:
                      [
                        r.over > 0 && t("settings.over", { amount: money(r.over, "TRY", locale) }),
                        r.departments.length > 0 && r.departments.join(", "),
                        r.categories.length > 0 && r.categories.map(categoryName).join(", "),
                      ]
                        .filter(Boolean)
                        .join(" · ") || t("settings.everyRequest"),
                    path: `approvals.rules[${i}]`,
                  })),
                  {
                    label: t("requests.overBudget"),
                    value: c.approvals.overBudget === "none" ? t("settings.nobodyMore") : approver(c.approvals.overBudget),
                    path: "approvals.over_budget",
                  },
                ],
              },
              {
                title: t("settings.buying"),
                items: [
                  { label: t("settings.categories"), value: c.categories.map((x) => x.name).join(", "), path: "categories" },
                  { label: t("budgets.title"), value: c.budgets.map((b) => b.name).join(", ") || "–", path: "budgets" },
                  { label: t("settings.currencies"), value: ["TRY", ...c.currencies.filter((x) => x !== "TRY")].join(", "), path: "currencies" },
                  { label: t("settings.linkDays"), value: t("common.days", { count: c.orders.linkDays }), path: "orders.link_days" },
                  { label: t("orders.terms"), value: t("common.days", { count: c.orders.paymentDays }), path: "orders.payment_terms" },
                  { label: t("orders.deliverTo"), value: c.orders.deliverTo ?? "–", path: "orders.deliver_to" },
                ],
              },
              {
                title: t("settings.other"),
                items: [
                  { label: t("settings.company"), value: c.company.name, path: "company.name" },
                  { label: t("settings.language"), value: c.language, path: "language" },
                  { label: t("settings.csv"), value: `${c.exports.separator} · ${c.exports.decimal}`, path: "exports" },
                  { label: "HR", value: c.hr?.url ?? t("settings.fromFile", { count: c.people }), path: "hr" },
                  { label: "Mail", value: c.mail ? `${c.mail.host}:${c.mail.port} · ${c.mail.from}` : t("settings.off"), path: "mail" },
                ],
              },
            ]
          : []
      }
    />
  );
}
