import {
  AppShell,
  BrandProvider,
  Button,
  Callout,
  EmptyState,
  navigate,
  PageHeader,
  PRODUCT_IDS,
  toLocale,
  usePath,
  useLocalePreference,
  useThemePreference,
  type ProductId,
} from "@openasy/ui";
import {
  AccountSettings,
  AuditLog,
  AuthGate,
  BackupsSettings,
  MembersSettings,
  SignInSettings,
  TokensSettings,
  useAccountMenu,
  useAuth,
  useInstallBrand,
} from "@openasy/auth/react";
import colophon from "virtual:openasy-colophon";
import {
  Building2,
  ChartColumn,
  ClipboardList,
  DatabaseBackup,
  Inbox,
  KeyRound,
  LogIn,
  LogOut,
  PackageCheck,
  PiggyBank,
  Plug,
  Receipt,
  Scale,
  ScrollText,
  Settings as SettingsIcon,
  ShoppingCart,
  UserRound,
  Users,
  Wallet,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Me, Order, ProductLink, Request, Settings, Summary, Supplier } from "./api.ts";
import { useApi, type Call } from "./common.tsx";
import { useT, setViewerLocale } from "./i18n.ts";
import { InvoicesPage, PaymentsPage } from "./invoices.tsx";
import { OrderPage, OrdersPage, ReceivingPage } from "./orders.tsx";
import { IntegrationsPage, SettingsFilePage } from "./pages.tsx";
import { QuotesPage, RfqPage } from "./quotes.tsx";
import { BudgetsPage, ReportsPage } from "./reports.tsx";
import { ApprovePage, MyRequestsPage, RequestPage } from "./requests.tsx";
import { SharedOrderPage } from "./shared.tsx";
import { SupplierPage, SuppliersPage } from "./suppliers.tsx";

const PAGES = [
  "requests",
  "approve",
  "orders",
  "receiving",
  "quotes",
  "suppliers",
  "invoices",
  "payments",
  "budgets",
  "reports",
  "integrations",
  "settings",
  "account",
  "members",
  "signin",
  "tokens",
  "audit-log",
  "backups",
] as const;
type Page = (typeof PAGES)[number];
type Route = { page: Page } | { page: "request" | "order" | "rfq" | "supplier"; id: string };
/** The first path segments that are pages of this UI, for followLinks. */
export const PATHS = [...PAGES];
/** Pages for viewers and above: buyers, finance, and whoever checks spending. */
const BUYING: readonly string[] = [
  "receiving",
  "quotes",
  "rfq",
  "suppliers",
  "supplier",
  "invoices",
  "payments",
  "budgets",
  "reports",
  "integrations",
  "settings",
];

function parseRoute(path: string): Route {
  const [page, id] = path
    .replace(/^\//, "")
    .split("/")
    .map((x) => decodeURIComponent(x));
  if (id && page === "requests") return { page: "request", id };
  if (id && page === "orders") return { page: "order", id };
  if (id && page === "quotes") return { page: "rfq", id };
  if (id && page === "suppliers") return { page: "supplier", id };
  if ((PAGES as readonly string[]).includes(page ?? "")) return { page: page as Page };
  return { page: "requests" };
}

export interface Ctx {
  call: Call;
  me: Me;
  summary: Summary | undefined;
  /** The settings file as applied: for viewers and above only. */
  settings: Settings | null;
  /** Counts in the menu may have changed. */
  onChanged: () => void;
}

/** Account, Members, Sign-in and API tokens: the screens come from @openasy/auth. */
function AuthSettingsPage({ page }: { page: "account" | "members" | "signin" | "tokens" | "audit-log" | "backups" }) {
  const t = useT();
  const { signOut, can } = useAuth();
  if (page !== "account" && !can("admin")) return <EmptyState title={t("auth.adminsOnly")}>{t("auth.askAnAdmin")}</EmptyState>;
  return (
    <>
      <PageHeader
        title={t(`auth.${page}`)}
        description={t(`auth.${page}Detail`)}
        actions={
          page === "account" && (
            <Button icon={<LogOut />} onClick={() => void signOut()}>
              {t("auth.signOut")}
            </Button>
          )
        }
      />
      {page === "account" ? (
        <AccountSettings />
      ) : page === "members" ? (
        <MembersSettings />
      ) : page === "signin" ? (
        <SignInSettings />
      ) : page === "tokens" ? (
        <TokensSettings />
      ) : page === "audit-log" ? (
        <AuditLog />
      ) : (
        <BackupsSettings />
      )}
    </>
  );
}

function Product() {
  const msg = useT();
  const [theme, setTheme] = useThemePreference();
  const [, setLocale] = useLocalePreference();
  const { me: auth, can } = useAuth();
  const account = useAccountMenu();
  const reader = can("viewer");
  const route = parseRoute(usePath());
  const [me, setMe] = useState<Me>();
  const [summary, setSummary] = useState<Summary>();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [products, setProducts] = useState<Array<ProductLink & { id: ProductId }>>([]);
  const call = useApi();

  useEffect(() => {
    void call<{ products: ProductLink[] }>("/api/v1/products").then(
      (r) =>
        setProducts(r.products.filter((p): p is ProductLink & { id: ProductId } => p.id !== "purchasing" && (PRODUCT_IDS as readonly string[]).includes(p.id))),
      () => {},
    );
  }, [call]);

  const reload = useCallback(() => {
    void call<Me>("/api/v1/me").then(setMe, () => {});
    void call<Summary>("/api/v1/summary").then(setSummary, () => {});
    if (reader) void call<Settings>("/api/v1/settings").then(setSettings, () => {});
  }, [call, reader]);
  useEffect(() => {
    reload();
    const timer = setInterval(reload, 60_000);
    return () => clearInterval(timer);
  }, [reload]);

  // The search window (Cmd+K) finds requests and orders by number or title, and suppliers by name.
  const onSearch = useMemo(
    () => async (q: string, signal: AbortSignal) => {
      const s = q.toLocaleLowerCase();
      const [requests, orders, suppliers] = await Promise.all([
        call<{ requests: Request[] }>(`/api/v1/requests?scope=${reader ? "all" : "mine"}&q=${encodeURIComponent(q)}`, { signal }).catch(() => ({
          requests: [],
        })),
        call<{ orders: Order[] }>(`/api/v1/orders?q=${encodeURIComponent(q)}`, { signal }).catch(() => ({ orders: [] })),
        reader
          ? call<{ suppliers: Supplier[] }>(`/api/v1/suppliers?q=${encodeURIComponent(q)}`, { signal }).catch(() => ({ suppliers: [] }))
          : { suppliers: [] },
      ]);
      return [
        ...requests.requests
          .slice(0, 5)
          .map((r) => ({ id: r.id, label: r.title, detail: r.number, kind: msg("search.request"), icon: ClipboardList, href: `/requests/${r.id}` })),
        ...orders.orders
          .slice(0, 5)
          .map((o) => ({ id: o.id, label: o.number, detail: o.supplier.name, kind: msg("search.order"), icon: ShoppingCart, href: `/orders/${o.id}` })),
        ...suppliers.suppliers
          .filter((x) => x.name.toLocaleLowerCase().includes(s))
          .slice(0, 5)
          .map((x) => ({ id: x.id, label: x.name, detail: x.taxNumber ?? "", kind: msg("search.supplier"), icon: Building2, href: `/suppliers/${x.id}` })),
      ];
    },
    [call, msg, reader],
  );

  const b = summary?.buying;
  const nav = [
    { id: "requests", label: msg("nav.requests"), icon: ClipboardList, count: summary?.mine.draft || undefined },
    { id: "approve", label: msg("nav.approve"), icon: Inbox, count: summary?.toApprove || undefined },
    { id: "orders", label: msg("nav.orders"), icon: ShoppingCart, count: b?.readyToOrder || undefined },
    ...(reader
      ? [
          { id: "receiving", label: msg("nav.receiving"), icon: PackageCheck, count: b?.late || undefined },
          { id: "quotes", label: msg("nav.quotes"), icon: Scale, count: b?.openRfqs || undefined },
          { id: "suppliers", label: msg("nav.suppliers"), icon: Building2, count: b?.documentsExpiring || undefined },
          { id: "invoices", label: msg("nav.invoices"), icon: Receipt, count: b?.held || undefined },
          { id: "payments", label: msg("nav.payments"), icon: Wallet, count: b?.toPay || undefined },
          { id: "budgets", label: msg("nav.budgets"), icon: PiggyBank },
          { id: "reports", label: msg("nav.reports"), icon: ChartColumn },
        ]
      : []),
  ];
  const footerNav = [
    ...(reader
      ? [
          { id: "integrations", label: msg("nav.integrations"), icon: Plug },
          { id: "settings", label: msg("nav.settings"), icon: SettingsIcon },
        ]
      : []),
    ...(can("admin")
      ? [
          { id: "members", label: msg("nav.members"), icon: Users },
          { id: "signin", label: msg("nav.signIn"), icon: LogIn },
          { id: "tokens", label: msg("nav.apiTokens"), icon: KeyRound },
          { id: "audit-log", label: msg("nav.auditLog"), icon: ScrollText },
          { id: "backups", label: msg("nav.backups"), icon: DatabaseBackup },
        ]
      : []),
    { id: "account", label: msg("nav.account"), icon: UserRound },
  ];
  const active =
    route.page === "request"
      ? "requests"
      : route.page === "order"
        ? "orders"
        : route.page === "rfq"
          ? "quotes"
          : route.page === "supplier"
            ? "suppliers"
            : route.page;
  const roleName = msg(`roles.${(["owner", "admin", "editor", "viewer", "user"].includes(auth.user.role) ? auth.user.role : "user") as "user"}`);
  const ctx = me && { call, me, summary, settings, onChanged: reload };
  const buyingOnly = BUYING.includes(route.page) && !reader;

  return (
    <AppShell
      product="purchasing"
      onSearch={onSearch}
      about={colophon}
      nav={nav}
      activeNav={active}
      onNavigate={(id) => navigate(`/${id}`)}
      connectedProducts={products.map((p) => p.id)}
      onSwitchProduct={(id) => {
        const to = products.find((p) => p.id === id);
        if (to) window.location.assign(to.url);
      }}
      footerNav={account.settings(footerNav)}
      user={{ name: auth.user.name, role: roleName, ...account.user }}
      theme={theme}
      onThemeChange={setTheme}
      onLanguageChange={(code) => setLocale(toLocale(code))}
    >
      {settings?.file?.error && route.page !== "settings" && (
        <Callout tone="danger" title={msg("file.notApplied")} className="mb-2.5">
          {settings.file.error}
        </Callout>
      )}
      {route.page === "account" ||
      route.page === "members" ||
      route.page === "signin" ||
      route.page === "tokens" ||
      route.page === "audit-log" ||
      route.page === "backups" ? (
        <AuthSettingsPage page={route.page} />
      ) : buyingOnly ? (
        <EmptyState title={msg("auth.buyersOnly")}>{msg("auth.buyersOnlyDetail")}</EmptyState>
      ) : !ctx ? (
        <PageHeader title={msg("common.loading")} />
      ) : route.page === "request" ? (
        <RequestPage key={route.id} {...ctx} id={route.id} />
      ) : route.page === "approve" ? (
        <ApprovePage {...ctx} />
      ) : route.page === "order" ? (
        <OrderPage key={route.id} {...ctx} id={route.id} />
      ) : route.page === "orders" ? (
        <OrdersPage {...ctx} />
      ) : route.page === "receiving" ? (
        <ReceivingPage {...ctx} />
      ) : route.page === "rfq" ? (
        <RfqPage key={route.id} {...ctx} id={route.id} />
      ) : route.page === "quotes" ? (
        <QuotesPage {...ctx} />
      ) : route.page === "supplier" ? (
        <SupplierPage key={route.id} {...ctx} id={route.id} />
      ) : route.page === "suppliers" ? (
        <SuppliersPage {...ctx} />
      ) : route.page === "invoices" ? (
        <InvoicesPage {...ctx} />
      ) : route.page === "payments" ? (
        <PaymentsPage {...ctx} />
      ) : route.page === "budgets" ? (
        <BudgetsPage {...ctx} />
      ) : route.page === "reports" ? (
        <ReportsPage {...ctx} />
      ) : route.page === "integrations" ? (
        <IntegrationsPage {...ctx} />
      ) : route.page === "settings" ? (
        ctx.settings ? (
          <SettingsFilePage {...ctx} settings={ctx.settings} />
        ) : (
          <PageHeader title={msg("common.loading")} />
        )
      ) : (
        <MyRequestsPage {...ctx} />
      )}
    </AppShell>
  );
}

export function App() {
  const installBrand = useInstallBrand();
  const [theme] = useThemePreference();
  const [locale] = useLocalePreference();
  setViewerLocale(locale);
  const path = usePath();
  // The supplier opens their order from the email's link without signing in.
  const shared = /^\/po\/([A-Za-z0-9_-]{20,64})$/.exec(path);
  return (
    // The install's brand from config/brand.env (ADR 0053); OpenAsy's own look where it sets none.
    <BrandProvider theme={theme} locale={locale} brand={{ name: "OpenAsy", organization: undefined, ...installBrand }} className="min-h-screen">
      {shared ? (
        <SharedOrderPage token={shared[1]!} />
      ) : (
        <AuthGate product="OpenAsy Purchasing">
          <Product />
        </AuthGate>
      )}
    </BrandProvider>
  );
}

export type { Call };
