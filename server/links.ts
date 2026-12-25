// The other services Purchasing talks to, each behind a small interface so the tests can point it at a fake:
//
// - HR: people, their department and manager, read from GET /api/v1/employees?status=current (hr/openapi.json): each
//   employee's workEmail, department { id, name } and manager { id, name }, the manager's email found by their id in
//   the same list; and the departments' names from GET /api/v1/departments. Without HR, the file's `people` and
//   `departments` are used.
// - Mail: orders go to suppliers through the SMTP server in the file (Mail's, in an OpenAsy install).
//
// Inventory and Assets are not called: they read what was received from GET /api/v1/received here (see feed.ts), so
// Purchasing works the same whether they are installed or not. Invoices is not called either: it may hand incoming
// e-Fatura to POST /api/v1/invoices here.
import nodemailer, { type Transporter } from "nodemailer";
import type { Config } from "./config.ts";

export class LinkError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.status = status;
  }
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown, max = 200): string | null =>
  (typeof v === "string" || typeof v === "number") && String(v).trim() ? String(v).trim().slice(0, max) : null;
const EMAIL = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;
const mail = (v: unknown): string | null => {
  const s = str(v, 254);
  return s && EMAIL.test(s) ? s.toLowerCase() : null;
};

async function getJson(f: typeof fetch, url: string, token: string, product: string): Promise<unknown> {
  let res: Response;
  try {
    res = await f(url, { headers: { authorization: `Bearer ${token}`, accept: "application/json" }, signal: AbortSignal.timeout(10_000), redirect: "error" });
  } catch (err) {
    throw new LinkError(`${product} could not be reached: ${(err as Error).message}`);
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const detail = str(obj(body)?.detail, 300);
    throw new LinkError(`${product} answered ${res.status}${detail ? `: ${detail}` : ""}`, res.status);
  }
  return body;
}

// ------------------------------------------------------------------ HR

export interface HrPerson {
  email: string;
  name: string | null;
  department: string | null;
  departmentName: string | null;
  manager: string | null;
  active: boolean;
}

export interface HrLink {
  people(): Promise<HrPerson[]>;
  departments(): Promise<Array<{ id: string; name: string }>>;
}

export function hrLink(o: { url: string; token: string | undefined; fetch?: typeof fetch }): HrLink {
  const f = o.fetch ?? fetch;
  const token = () => {
    if (!o.token) throw new LinkError("The HR token is not set.");
    return o.token;
  };
  return {
    async people() {
      const body = obj(await getJson(f, `${o.url}/api/v1/employees?status=current`, token(), "HR"));
      if (!Array.isArray(body?.employees)) throw new LinkError("HR's answer has no employees list.");
      // HR names a manager by their record's id; their email is on their own record.
      const emailById = new Map<string, string>();
      for (const v of body.employees) {
        const e = obj(v);
        const id = str(e?.id, 64);
        const email = mail(e?.workEmail);
        if (id && email) emailById.set(id, email);
      }
      const out: HrPerson[] = [];
      for (const v of body.employees) {
        const e = obj(v);
        const email = mail(e?.workEmail);
        if (!e || !email) continue;
        const dept = obj(e.department);
        const managerId = str(obj(e.manager)?.id, 64);
        const manager = managerId ? (emailById.get(managerId) ?? null) : null;
        out.push({
          email,
          name: str(e.name, 120),
          department: dept ? str(dept.id, 64) : null,
          departmentName: dept ? str(dept.name, 120) : null,
          manager: manager === email ? null : manager,
          active: e.status !== "left",
        });
      }
      return out;
    },
    async departments() {
      const body = obj(await getJson(f, `${o.url}/api/v1/departments`, token(), "HR"));
      if (!Array.isArray(body?.departments)) throw new LinkError("HR's answer has no departments list.");
      return body.departments.flatMap((v) => {
        const d = obj(v);
        const id = str(d?.id, 64);
        const name = str(d?.name, 120);
        return id && name ? [{ id, name }] : [];
      });
    },
  };
}

// ------------------------------------------------------------------ Mail

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  send(mail: Mail): Promise<void>;
  close(): void;
}

export function smtpMailer(m: NonNullable<Config["mail"]>, password: string | undefined): Mailer {
  const t: Transporter = nodemailer.createTransport({
    host: m.host,
    port: m.port,
    secure: m.security === "tls",
    requireTLS: m.security === "starttls",
    ignoreTLS: m.security === "none",
    auth: m.user && password ? { user: m.user, pass: password } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
  return {
    async send(mail) {
      await t.sendMail({
        from: m.from,
        to: mail.to,
        ...(m.replyTo && { replyTo: m.replyTo }),
        subject: mail.subject,
        text: mail.text,
        headers: { "Auto-Submitted": "auto-generated" },
      });
    },
    close: () => t.close(),
  };
}
