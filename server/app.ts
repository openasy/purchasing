import { timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, normalize } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { atLeast, AuthError, identityOrigin, mergeOpenApi, sendProblem, type Auth, type Role } from "@openasy/auth";
import type { Feed } from "./feed.ts";
import { log } from "./log.ts";
import { countRequest, renderMetrics } from "./metrics.ts";
import type { ProductLink } from "./products.ts";
import type { Purchasing } from "./purchasing.ts";
import type { Reports } from "./reports.ts";
import { PurchasingError, type Actor, type ProblemCode } from "./store.ts";

export interface AppOptions {
  db: DatabaseSync;
  purchasing: Purchasing;
  reports: Reports;
  feed: Feed;
  version: string;
  /** Sign-in, sessions, members and API tokens (ADR 0002, 0003). */
  auth: Auth;
  /** For tests and local scripts: one shared token with the admin role. main.ts never sets it. */
  adminToken?: string;
  /** For tests only: bearer tokens that act as these members, with their email. main.ts never sets it. */
  testTokens?: Record<string, Actor>;
  /** Built web UI; omit to run headless (ADR 0018). */
  webDir?: string;
  /** Built API reference (Swagger UI), served at /api/docs. */
  docsDir?: string;
  /** The OpenAPI description, served at /api/openapi.json with this release's version. */
  openapi?: Record<string, unknown>;
  /** false when /metrics is served on its own port instead (ADR 0026). */
  serveMetrics?: boolean;
  /** The install's OpenAsy products and their addresses, from OPENASY_PRODUCTS, for the product switcher. */
  products?: ProductLink[];
}

function metricsText(p: Purchasing, version: string) {
  return renderMetrics(version, { ...p.gauges(), fileError: !!p.settings().file?.error });
}

/** Serves only /metrics, for a port that is not exposed with the rest (PURCHASING_METRICS_PORT). */
export function createMetricsHandler(p: Purchasing, version: string) {
  return (req: IncomingMessage, res: ServerResponse) => {
    if (new URL(req.url ?? "/", "http://localhost").pathname !== "/metrics") return problem(res, 404, "not-found");
    send(res, 200, metricsText(p, version), "text/plain; version=0.0.4");
  };
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".json": "application/json",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

// Identity keeps people's theme and language when they sign in through it; the pages read them there (ADR 0033).
const IDENTITY = identityOrigin(process.env);

/** The pages run nothing from elsewhere. */
const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "content-security-policy": `default-src 'self'; connect-src 'self'${IDENTITY ? ` ${IDENTITY}` : ""}; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; form-action 'self'; frame-ancestors 'none'`,
};

function send(res: ServerResponse, status: number, body: string | Buffer, type = "application/json", headers: Record<string, string> = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers, "content-type": type, "content-length": Buffer.byteLength(body) });
  res.end(body);
}

const json = (res: ServerResponse, status: number, data: unknown) => send(res, status, JSON.stringify(data));

const TITLES: Record<ProblemCode, string> = {
  "invalid-token": "Invalid token",
  "invalid-json": "Invalid JSON",
  "invalid-body": "Invalid request body",
  forbidden: "Forbidden",
  "not-found": "Not found",
  conflict: "Conflict",
  "not-available": "Not available",
  "link-failed": "Another service failed",
  "rate-limited": "Too many requests",
  "payload-too-large": "Payload too large",
  "unsupported-media-type": "Unsupported media type",
  "internal-error": "Internal error",
};

/** RFC 9457 Problem Details (ADR 0024). `code` is the stable part clients match on. */
function problem(res: ServerResponse, status: number, code: ProblemCode, detail?: string, headers: Record<string, string> = {}) {
  const body = { type: `https://openasy.github.io/problems/${code}`, title: TITLES[code], status, code, ...(detail && { detail }) };
  send(res, status, JSON.stringify(body), "application/problem+json", headers);
}

async function serveFile(res: ServerResponse, dir: string, relative: string): Promise<boolean> {
  const file = normalize(join(dir, relative));
  if (!file.startsWith(normalize(dir)) || !extname(file)) return false;
  try {
    send(res, 200, await readFile(file), TYPES[extname(file)] ?? "application/octet-stream");
    return true;
  } catch {
    return false;
  }
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const declared = Number(req.headers["content-length"]);
  const tooLarge = () => new PurchasingError(413, "payload-too-large", `The body must be at most ${Math.round(limit / 1024)} KiB.`);
  if (Number.isFinite(declared) && declared > limit) throw tooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  // A body too large is read to its end and dropped, so the answer reaches a client still sending and the
  // connection stays usable; past four times the limit the connection is cut.
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > 4 * limit) {
      req.destroy();
      break;
    }
    if (size <= limit) chunks.push(chunk);
  }
  if (size > limit) throw tooLarge();
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage, limit: number): Promise<unknown> {
  const text = (await readBody(req, limit)).toString("utf8");
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new PurchasingError(400, "invalid-json", "The body must be JSON.");
  }
}

function tokenMatches(header: string | undefined, expected: string | undefined): boolean {
  if (!expected || !header?.startsWith("Bearer ")) return false;
  const a = Buffer.from(header.slice(7));
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const download = (filename: string) => ({ "content-disposition": `attachment; filename="${filename}"`, "cache-control": "no-store" });
const pdf = (filename: string) => ({
  "content-disposition": `inline; filename="${filename}"`,
  "content-security-policy": "default-src 'none'; sandbox",
  "cache-control": "private, no-store",
});

/** The role a route needs (ADR 0003); "none" for the version and the supplier's link. "user" is every member. */
type Access = "none" | Role;
interface Ctx {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  params: string[];
  who: Actor;
  body: () => Promise<unknown>;
  raw: () => Promise<Buffer>;
}
interface Route {
  method: string;
  path: string;
  auth: Access;
  limit?: number;
  handle: (ctx: Ctx) => unknown;
}

export function createApp({
  db,
  purchasing: p,
  reports,
  feed,
  version,
  auth,
  adminToken,
  testTokens = {},
  webDir,
  docsDir,
  openapi,
  serveMetrics = true,
  products = [],
}: AppOptions) {
  const spec = openapi && JSON.stringify({ ...mergeOpenApi(openapi), info: { ...(openapi.info as object), version } });
  const noContent = (res: ServerResponse) => {
    res.writeHead(204, SECURITY_HEADERS).end();
  };
  const created = (res: ServerResponse, data: unknown) => json(res, 201, data);
  const P = "/api/v1";

  const routes: Route[] = [
    { method: "GET", path: `${P}/version`, auth: "none", handle: () => ({ product: "purchasing", version }) },
    { method: "GET", path: `${P}/products`, auth: "user", handle: () => ({ products }) },
    { method: "GET", path: `${P}/me`, auth: "user", handle: ({ who }) => p.me(who) },
    { method: "GET", path: `${P}/summary`, auth: "user", handle: ({ who }) => p.summary(who) },
    { method: "GET", path: `${P}/choices`, auth: "user", handle: () => p.choices() },
    // The settings, as the file sets them. There is no route that changes them.
    { method: "GET", path: `${P}/settings`, auth: "viewer", handle: () => p.settings() },
    { method: "GET", path: `${P}/integrations`, auth: "viewer", handle: () => p.integrations() },
    { method: "GET", path: `${P}/people`, auth: "viewer", handle: () => ({ people: p.people() }) },
    { method: "GET", path: `${P}/budgets`, auth: "viewer", handle: ({ url }) => p.budgetsReport(url.searchParams) },

    // Requests and their approval.
    { method: "GET", path: `${P}/requests`, auth: "user", handle: ({ who, url }) => ({ requests: p.listRequests(who, url.searchParams) }) },
    {
      method: "POST",
      path: `${P}/requests`,
      auth: "user",
      handle: async ({ res, who, body }) => {
        const r = p.createRequest(who, await body());
        json(res, r.created ? 201 : 200, r.request);
      },
    },
    { method: "POST", path: `${P}/requests/plan`, auth: "user", handle: async ({ who, body }) => p.plan(who, await body()) },
    { method: "GET", path: `${P}/requests/:id`, auth: "user", handle: ({ who, params }) => p.getRequest(who, params[0]!) },
    { method: "PATCH", path: `${P}/requests/:id`, auth: "user", handle: async ({ who, params, body }) => p.updateRequest(who, params[0]!, await body()) },
    { method: "DELETE", path: `${P}/requests/:id`, auth: "user", handle: ({ res, who, params }) => (p.removeRequest(who, params[0]!), noContent(res)) },
    { method: "POST", path: `${P}/requests/:id/submit`, auth: "user", handle: ({ who, params }) => p.submit(who, params[0]!) },
    {
      method: "POST",
      path: `${P}/requests/:id/approve`,
      auth: "user",
      handle: async ({ who, params, body }) => p.decide(who, params[0]!, await body(), "approve"),
    },
    {
      method: "POST",
      path: `${P}/requests/:id/reject`,
      auth: "user",
      handle: async ({ who, params, body }) => p.decide(who, params[0]!, await body(), "reject"),
    },
    {
      method: "POST",
      path: `${P}/requests/:id/return`,
      auth: "user",
      handle: async ({ who, params, body }) => p.decide(who, params[0]!, await body(), "return"),
    },
    { method: "POST", path: `${P}/requests/:id/reassign`, auth: "editor", handle: async ({ who, params, body }) => p.reassign(who, params[0]!, await body()) },
    { method: "POST", path: `${P}/requests/:id/cancel`, auth: "user", handle: async ({ who, params, body }) => p.cancelRequest(who, params[0]!, await body()) },

    // Quotes.
    { method: "GET", path: `${P}/rfqs`, auth: "viewer", handle: ({ url }) => ({ rfqs: p.listRfqs(url.searchParams) }) },
    { method: "POST", path: `${P}/rfqs`, auth: "editor", handle: async ({ res, who, body }) => created(res, p.createRfq(who, await body())) },
    { method: "GET", path: `${P}/rfqs/:id`, auth: "viewer", handle: ({ params }) => p.getRfq(params[0]!) },
    {
      method: "POST",
      path: `${P}/rfqs/:id/suppliers`,
      auth: "editor",
      handle: async ({ who, params, body }) => p.inviteSupplier(who, params[0]!, await body()),
    },
    { method: "POST", path: `${P}/rfqs/:id/quotes`, auth: "editor", handle: async ({ who, params, body }) => p.recordQuote(who, params[0]!, await body()) },
    {
      method: "POST",
      path: `${P}/rfqs/:id/award`,
      auth: "editor",
      handle: async ({ res, who, params, body }) => created(res, p.award(who, params[0]!, await body())),
    },
    { method: "POST", path: `${P}/rfqs/:id/cancel`, auth: "editor", handle: ({ who, params }) => p.cancelRfq(who, params[0]!) },

    // Orders and what arrives.
    { method: "GET", path: `${P}/orders`, auth: "user", handle: ({ who, url }) => ({ orders: p.listOrders(who, url.searchParams) }) },
    { method: "POST", path: `${P}/orders`, auth: "editor", handle: async ({ res, who, body }) => created(res, p.createOrder(who, await body())) },
    { method: "GET", path: `${P}/orders/:id`, auth: "user", handle: ({ who, params }) => p.getOrder(who, params[0]!) },
    { method: "PATCH", path: `${P}/orders/:id`, auth: "editor", handle: async ({ who, params, body }) => p.updateOrder(who, params[0]!, await body()) },
    { method: "POST", path: `${P}/orders/:id/send`, auth: "editor", handle: async ({ who, params, body }) => p.sendOrder(who, params[0]!, await body()) },
    {
      method: "GET",
      path: `${P}/orders/:id/pdf`,
      auth: "user",
      handle: ({ res, who, params, url }) => {
        const f = p.pdfOf(who, params[0]!, url.searchParams.get("lang"));
        send(res, 200, f.pdf, "application/pdf", pdf(f.filename));
      },
    },
    { method: "POST", path: `${P}/orders/:id/cancel`, auth: "editor", handle: async ({ who, params, body }) => p.cancelOrder(who, params[0]!, await body()) },
    { method: "POST", path: `${P}/orders/:id/close`, auth: "editor", handle: async ({ who, params, body }) => p.closeOrder(who, params[0]!, await body()) },
    {
      method: "POST",
      path: `${P}/orders/:id/receipts`,
      auth: "user",
      handle: async ({ res, who, params, body }) => created(res, p.receive(who, params[0]!, await body())),
    },

    // What the supplier opens from the email: no sign-in, the link's token is the key.
    { method: "GET", path: `${P}/shared/orders/:token`, auth: "none", handle: ({ params }) => p.sharedOrder(params[0]!) },
    {
      method: "GET",
      path: `${P}/shared/orders/:token/pdf`,
      auth: "none",
      handle: ({ res, params, url }) => {
        const f = p.sharedPdf(params[0]!, url.searchParams.get("lang"));
        send(res, 200, f.pdf, "application/pdf", pdf(f.filename));
      },
    },
    {
      method: "POST",
      path: `${P}/shared/orders/:token/acknowledge`,
      auth: "none",
      limit: 16 * 1024,
      handle: async ({ params, body }) => p.acknowledge(params[0]!, await body()),
    },

    // Supplier invoices and paying them.
    { method: "GET", path: `${P}/invoices`, auth: "viewer", handle: ({ url }) => ({ invoices: p.listInvoices(url.searchParams) }) },
    { method: "POST", path: `${P}/invoices`, auth: "editor", handle: async ({ res, who, body }) => created(res, p.createInvoice(who, await body())) },
    { method: "GET", path: `${P}/invoices/:id`, auth: "viewer", handle: ({ params }) => p.getInvoice(params[0]!) },
    {
      method: "POST",
      path: `${P}/invoices/:id/approve`,
      auth: "editor",
      handle: async ({ who, params, body }) => p.approveInvoice(who, params[0]!, await body()),
    },
    {
      method: "POST",
      path: `${P}/invoices/:id/reject`,
      auth: "editor",
      handle: async ({ who, params, body }) => p.rejectInvoice(who, params[0]!, await body()),
    },
    { method: "GET", path: `${P}/payments`, auth: "viewer", handle: ({ url }) => p.payables(url.searchParams) },
    {
      method: "GET",
      path: `${P}/payments/file`,
      auth: "editor",
      handle: ({ res, url }) => {
        const f = reports.paymentFile(url.searchParams);
        send(res, 200, f.text, "text/csv; charset=utf-8", download(f.filename));
      },
    },
    { method: "POST", path: `${P}/payments/paid`, auth: "editor", handle: async ({ who, body }) => p.markPaid(who, await body()) },

    // Suppliers and their documents.
    { method: "GET", path: `${P}/suppliers`, auth: "viewer", handle: ({ url }) => ({ suppliers: p.listSuppliers(url.searchParams) }) },
    { method: "POST", path: `${P}/suppliers`, auth: "editor", handle: async ({ res, who, body }) => created(res, p.createSupplier(who, await body())) },
    {
      method: "POST",
      path: `${P}/suppliers/import`,
      auth: "editor",
      limit: 5 * 1024 * 1024,
      handle: async ({ who, body }) => p.importSuppliers(who, await body()),
    },
    { method: "GET", path: `${P}/suppliers/:id`, auth: "viewer", handle: ({ params }) => p.getSupplier(params[0]!) },
    { method: "PATCH", path: `${P}/suppliers/:id`, auth: "editor", handle: async ({ who, params, body }) => p.updateSupplier(who, params[0]!, await body()) },
    {
      method: "POST",
      path: `${P}/suppliers/:id/documents`,
      auth: "editor",
      limit: 10 * 1024 * 1024,
      handle: async ({ res, who, params, url, raw }) => created(res, p.addDocument(who, params[0]!, url.searchParams, await raw())),
    },
    {
      method: "GET",
      path: `${P}/suppliers/:id/documents/:doc`,
      auth: "viewer",
      handle: ({ res, params }) => {
        const f = p.documentFile(params[0]!, params[1]!);
        // Nothing in a document runs here: it is downloaded, under a sandbox.
        send(res, 200, f.data, f.contentType, {
          "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(f.filename)}`,
          "content-security-policy": "default-src 'none'; sandbox",
          "cache-control": "private, no-store",
          "cross-origin-resource-policy": "same-origin",
        });
      },
    },
    {
      method: "DELETE",
      path: `${P}/suppliers/:id/documents/:doc`,
      auth: "editor",
      handle: ({ res, who, params }) => (p.removeDocument(who, params[0]!, params[1]!), noContent(res)),
    },

    // Reports and exports.
    { method: "GET", path: `${P}/reports/spend`, auth: "viewer", handle: ({ url }) => reports.spend(url.searchParams) },
    { method: "GET", path: `${P}/reports/suppliers`, auth: "viewer", handle: () => reports.suppliers() },
    { method: "GET", path: `${P}/reports/prices`, auth: "viewer", handle: ({ url }) => reports.prices(url.searchParams) },
    {
      method: "GET",
      path: `${P}/exports/:kind`,
      auth: "viewer",
      handle: ({ res, params, url }) => {
        const e = reports.exportCsv(params[0]!, url.searchParams);
        send(res, 200, e.text, "text/csv; charset=utf-8", download(e.filename));
      },
    },

    // What Inventory and Assets read when they are installed: received goods and hardware, in order.
    { method: "GET", path: `${P}/received`, auth: "viewer", handle: ({ url }) => feed.received(url.searchParams) },
  ];

  const compiled = routes.map((r) => ({ ...r, re: new RegExp(`^${r.path.replace(/:[a-z]+/g, "([^/]+)")}$`) }));

  function authorize(req: IncomingMessage, access: Access): Actor {
    if (access === "none") return { id: "anonymous", name: "Anonymous", role: "viewer", email: null };
    if (tokenMatches(req.headers.authorization, adminToken)) return { id: "admin-token", name: "Admin token", role: "admin", email: null };
    for (const [token, actor] of Object.entries(testTokens)) {
      if (!tokenMatches(req.headers.authorization, token)) continue;
      if (!atLeast(actor.role, access)) throw new PurchasingError(403, "forbidden", `This needs the ${access} role or higher.`);
      return actor;
    }
    const a = auth.authorize(req, access);
    return a.kind === "session"
      ? { id: a.user.id, name: a.user.name, role: a.role, email: a.user.email.toLowerCase() }
      : { id: `token:${a.tokenId}`, name: a.name, role: a.role, email: null };
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<string> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;

    if (path === "/healthz") return (json(res, 200, { status: "ok" }), "/healthz");
    if (path === "/readyz") {
      try {
        db.prepare("SELECT 1").get();
        if (!p.config()) throw new Error("no settings");
        json(res, 200, { status: "ready" });
      } catch {
        json(res, 503, { status: "not ready" });
      }
      return "/readyz";
    }
    if (path === "/metrics") {
      if (serveMetrics) send(res, 200, metricsText(p, version), "text/plain; version=0.0.4");
      else problem(res, 404, "not-found");
      return "/metrics";
    }
    if (path === "/api/openapi.json" && spec) return (send(res, 200, spec), "/api/openapi.json");
    if (docsDir && (path === "/api/docs" || path.startsWith("/api/docs/"))) {
      if (path === "/api/docs") {
        res.writeHead(301, { ...SECURITY_HEADERS, location: "/api/docs/" }).end();
        return "/api/docs";
      }
      if (!(await serveFile(res, docsDir, path.slice("/api/docs/".length) || "index.html"))) problem(res, 404, "not-found");
      return "/api/docs";
    }

    if (await auth.handle(req, res)) return auth.routeName(req) ?? "/api/v1/auth/*";

    for (const r of compiled) {
      const m = path.match(r.re);
      if (!m || r.method !== req.method) continue;
      try {
        const who = authorize(req, r.auth);
        const params = m.slice(1).map(decodeURIComponent);
        const limit = r.limit ?? 1024 * 1024;
        const result = await r.handle({
          req,
          res,
          url,
          params,
          who,
          body: () => readJson(req, limit),
          raw: () => readBody(req, limit),
        });
        if (!res.headersSent && result !== undefined) json(res, 200, result);
      } catch (err) {
        if (err instanceof AuthError) {
          sendProblem(res, err);
          if (!req.complete) req.resume();
          return r.path;
        }
        if (!(err instanceof PurchasingError)) throw err;
        problem(res, err.status, err.code, err.message, err.retryAfter ? { "retry-after": String(err.retryAfter) } : {});
        if (!req.complete) req.resume();
      }
      return r.path;
    }

    if (path.startsWith("/api/")) return (problem(res, 404, "not-found"), "/api/*");

    if (webDir && (req.method === "GET" || req.method === "HEAD")) {
      if (!(await serveFile(res, webDir, path === "/" ? "index.html" : path))) send(res, 200, await readFile(join(webDir, "index.html")), TYPES[".html"]);
      return "/web";
    }
    problem(res, 404, "not-found");
    return "unmatched";
  }

  return async (req: IncomingMessage, res: ServerResponse) => {
    const started = performance.now();
    let routeName = "error";
    try {
      routeName = await route(req, res);
    } catch (err) {
      log("error", "request failed", { error: String(err), path: routeName });
      if (!res.headersSent) problem(res, 500, "internal-error");
    }
    countRequest(req.method ?? "GET", routeName, res.statusCode);
    // A path can carry a supplier's link token; only the route is logged.
    if (!["/healthz", "/metrics"].includes(routeName)) {
      log("info", "request", { method: req.method, route: routeName, status: res.statusCode, ms: Math.round(performance.now() - started) });
    }
  };
}
