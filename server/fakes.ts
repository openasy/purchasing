// Fakes of what Purchasing talks to, for the tests: HR on a local HTTP server, checked against HR's own openapi.json
// (the copy in siblings.json) and its bearer token, and a mail server that keeps what it is given. They are not the
// real products: what passes here is tested against these fakes and that file only.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import type { Mail, Mailer } from "./links.ts";

type Doc = {
  version: string;
  operations: Record<string, { requestBody?: any; responses: Record<string, any> }>;
  components: { schemas: object; responses: Record<string, any> };
};
const siblings = JSON.parse(readFileSync(new URL("./siblings.json", import.meta.url), "utf8")) as Record<"hr", Doc>;

export const HR_TOKEN = "hr-token-for-purchasing";

type Product = keyof typeof siblings;
const ajv = new Ajv2020({ strict: false, validateFormats: false, allErrors: true });
for (const [p, doc] of Object.entries(siblings)) ajv.addSchema({ $id: `sibling:${p}`, components: doc.components, operations: doc.operations });

/** The schema of one of an operation's answers, as the product's openapi.json gives it. */
export function schemaOf(product: Product, operation: string, status: number): ValidateFunction {
  const op = siblings[product].operations[operation];
  if (!op) throw new Error(`${operation} is not in siblings.json for ${product}`);
  let r = op.responses[String(status)];
  if (!r) throw new Error(`${product} ${operation} lists no ${status} answer`);
  if (r.$ref) r = siblings[product].components.responses[r.$ref.split("/").pop()];
  const schema = (r.content["application/json"] ?? r.content["application/problem+json"]).schema;
  return ajv.compile(JSON.parse(JSON.stringify(schema).replaceAll('"#/components/', `"sibling:${product}#/components/`)));
}

/** HR's Employee, with what a test leaves out filled in. */
export function hrEmployee(e: {
  id: string;
  name: string;
  workEmail: string | null;
  department?: { id: string; name: string } | null;
  manager?: { id: string; name: string } | null;
}) {
  const [firstName, ...rest] = e.name.split(" ");
  return {
    firstName: firstName ?? e.name,
    lastName: rest.join(" ") || e.name,
    preferredName: null,
    status: "active",
    startDate: "2024-01-01",
    position: null,
    location: null,
    reports: 0,
    parts: [],
    can: { edit: false, editContact: false, delete: false },
    createdAt: "2024-01-01T09:00:00.000Z",
    updatedAt: "2024-01-01T09:00:00.000Z",
    department: null,
    manager: null,
    ...e,
  };
}

/** HR's Department. */
export const hrDepartment = (id: string, name: string) => ({
  id,
  name,
  parentId: null,
  head: null,
  identityGroup: id,
  people: 1,
  createdAt: "2024-01-01T09:00:00.000Z",
  updatedAt: "2024-01-01T09:00:00.000Z",
});

export async function startFakes(o: { port?: number; host?: string } = {}) {
  const state = {
    hr: { employees: [] as unknown[], departments: [] as unknown[], status: 200, hits: [] as string[] },
    problems: [] as string[],
  };
  const reply = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": status >= 400 ? "application/problem+json" : "application/json" });
    res.end(JSON.stringify(body));
  };
  const problem = (status: number, detail: string) => ({
    type: "https://openasy.github.io/problems/x",
    title: "x",
    status,
    code: status === 401 ? "invalid-token" : "internal-error",
    detail,
  });
  /** Answers after checking the answer against the product's file, so a fake never drifts from it. */
  const answer = (res: ServerResponse, product: Product, operation: string, status: number, body: unknown) => {
    const v = schemaOf(product, operation, status);
    if (!v(body)) state.problems.push(`${product} ${operation} ${status}: ${JSON.stringify(v.errors)}`);
    reply(res, status, body);
  };
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const auth = req.headers.authorization;
    for (const [path, op, key] of [
      ["/hr/api/v1/employees", "GET /api/v1/employees", "employees"],
      ["/hr/api/v1/departments", "GET /api/v1/departments", "departments"],
    ] as const) {
      if (url.pathname !== path || req.method !== "GET") continue;
      state.hr.hits.push(url.pathname + url.search);
      if (auth !== `Bearer ${HR_TOKEN}`) return answer(res, "hr", op, 401, problem(401, "bad token"));
      if (state.hr.status !== 200) return reply(res, state.hr.status, problem(state.hr.status, "down"));
      return answer(res, "hr", op, 200, { [key]: state.hr[key] });
    }
    reply(res, 404, problem(404, "no such fake"));
  });
  await new Promise<void>((resolve) => server.listen(o.port ?? 0, o.host, resolve));
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  return { base, state, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}
export type Fakes = Awaited<ReturnType<typeof startFakes>>;

/** A mail server that keeps what it is sent, or fails while `down` is set. */
export function fakeMailer() {
  const sent: Mail[] = [];
  let down = false;
  const mailer: Mailer = {
    async send(m) {
      if (down) throw new Error("connect ECONNREFUSED");
      sent.push(m);
    },
    close() {},
  };
  return { mailer, sent, setDown: (d: boolean) => void (down = d) };
}
