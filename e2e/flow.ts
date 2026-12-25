// The steps of e2e/run.sh that use the API: the owner signs in with a second factor, as in a browser, and invites Ali and
// his manager Emily. Ali's request goes to Emily because HR says so; the owner turns it into an order and sends it, the
// supplier confirms it from the email's link, Ali receives it in two parts, and its invoice is held, matched and paid.
import { createHmac } from "node:crypto";

const [setupLink, stubs] = process.argv.slice(2) as [string, string];
const base = new URL(setupLink).origin;
const PASSWORD = "correct horse battery";
let failed = false;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failed = true;
};

/** A browser: a cookie jar, the product's own origin. */
function browser() {
  const cookies = new Map<string, string>();
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, {
      method,
      headers: {
        origin: base,
        "user-agent": "Mozilla/5.0 (X11; Linux) Firefox/140.0",
        cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
        ...(body !== undefined && { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      cookies.set(pair!.slice(0, pair!.indexOf("=")), pair!.slice(pair!.indexOf("=") + 1));
    }
    const type = res.headers.get("content-type") ?? "";
    return { status: res.status, body: (type.includes("json") ? await res.json() : await res.text()) as any };
  };
  return { call };
}

const totp = (secret: string) => {
  const a = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of secret.replace(/=+$/, "")) bits += a.indexOf(ch).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const h = createHmac("sha1", key).update(msg).digest();
  return String((h.readUInt32BE(h[19]! & 15) & 0x7fffffff) % 1e6).padStart(6, "0");
};
const addTotp = async (b: ReturnType<typeof browser>) => {
  const { body } = await b.call("POST", "/api/v1/auth/me/totp", {});
  await b.call("POST", "/api/v1/auth/me/totp/confirm", { code: totp(body.secret) });
};

const owner = browser();
await owner.call("POST", "/api/v1/auth/setup", {
  token: new URL(setupLink).searchParams.get("setup"),
  name: "Olivia Owner",
  email: "owner@example.com",
  password: PASSWORD,
});
await addTotp(owner);
const member = async (email: string, name: string) => {
  const invited = await owner.call("POST", "/api/v1/auth/members", { email, name, role: "user" });
  const b = browser();
  await b.call("POST", `/api/v1/auth/links/${new URL(invited.body.link).searchParams.get("link")}`, { password: PASSWORD });
  await addTotp(b);
  return b;
};
const ali = await member("ali@example.com", "Ali Demir");
const emily = await member("emily@example.com", "Emily Stone");
const until = async <T>(read: () => Promise<T | null | undefined | false>): Promise<T | null> => {
  for (let i = 0; i < 20; i++) {
    const v = await read();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return null;
};
const read = await until(async () => (await owner.call("GET", "/api/v1/integrations")).body.hr.people === 2);
check(!!read, "people come from HR");
if (!read) {
  console.log(JSON.stringify((await owner.call("GET", "/api/v1/integrations")).body.hr));
  process.exit(1);
}
check((await ali.call("GET", "/api/v1/me")).body.person?.department?.id === "sales", "Ali's department is HR's");

const supplier = await owner.call("POST", "/api/v1/suppliers", {
  name: "Anadolu Kablo",
  email: "orders@anadolu.example",
  iban: "TR330006100519786457841326",
  paymentDays: 15,
});
check(supplier.status === 201, "the owner adds a supplier");
check((await ali.call("GET", "/api/v1/suppliers")).status === 403, "a member does not see the suppliers");

const request = await ali.call("POST", "/api/v1/requests", {
  title: "Cables for the new desks",
  category: "office",
  department: "sales",
  lines: [{ description: "USB-C cable", sku: "CBL-USB-C", quantity: 100_000, unit: "pcs", unitPrice: 45_00, kdvRate: 20 }],
  submit: true,
});
check(request.status === 201 && request.body.state === "pending" && request.body.steps.length === 1, "Ali's request waits for one approval");
check((await ali.call("POST", `/api/v1/requests/${request.body.id}/approve`, {})).status >= 400, "Ali cannot approve his own");
const approved = await emily.call("POST", `/api/v1/requests/${request.body.id}/approve`, {});
check(approved.body.state === "approved", "his manager in HR approves it");

const order = await owner.call("POST", "/api/v1/orders", { request: request.body.id, supplier: supplier.body.id });
check(order.status === 201 && order.body.state === "draft" && order.body.net === 4500_00, "it becomes a draft order");
const sent = await owner.call("POST", `/api/v1/orders/${order.body.id}/send`, {});
check(sent.body.order?.state === "sent", "the owner sends it");
const mail = await until(async () => ((await (await fetch(stubs)).json()) as any).mails.find((m: any) => m.to === "orders@anadolu.example"));
const text = mail?.data.replace(/=\n/g, "").replace(/=3D/g, "=") ?? "";
const link = /http:\/\/localhost:\d+\/po\/([A-Za-z0-9_-]+)/.exec(text);
check(!!link, "the supplier gets the link by email");

const token = link?.[1];
const seen = await fetch(`${base}/api/v1/shared/orders/${token}`);
check(seen.status === 200 && ((await seen.json()) as any).number === order.body.number, "the link opens the order without signing in");
const pdf = Buffer.from(await (await fetch(`${base}/api/v1/shared/orders/${token}/pdf`)).arrayBuffer());
check(pdf.subarray(0, 5).toString() === "%PDF-", "and its PDF");
const day = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
const ack = await fetch(`${base}/api/v1/shared/orders/${token}/acknowledge`, {
  method: "POST",
  headers: { "content-type": "application/json", origin: base },
  body: JSON.stringify({ expected: day, note: "Two boxes" }),
});
check(ack.status === 200 && ((await ack.json()) as any).acknowledgedExpected === day, "the supplier confirms it with a day");

const line = order.body.lines[0].id;
const today = new Date().toISOString().slice(0, 10);
const part = await ali.call("POST", `/api/v1/orders/${order.body.id}/receipts`, { lines: [{ line, quantity: 60_000 }] });
check(part.status === 201 && part.body.state === "partial", "Ali receives a part");
const invoice = await owner.call("POST", "/api/v1/invoices", {
  order: order.body.id,
  number: "ANK-2026-1",
  date: today,
  total: 5400_00,
  lines: [{ line, quantity: 100_000, unitPrice: 45_00 }],
});
check(invoice.body.state === "held" && invoice.body.issues[0]?.code === "quantity", "the invoice for all of it is held");
check((await owner.call("POST", "/api/v1/payments/paid", { invoices: [invoice.body.id] })).status === 409, "and cannot be marked paid");
await ali.call("POST", `/api/v1/orders/${order.body.id}/receipts`, { lines: [{ line, quantity: 40_000 }] });
check((await owner.call("GET", `/api/v1/invoices/${invoice.body.id}`)).body.state === "matched", "once the rest arrives it matches by itself");
const list = await owner.call("GET", "/api/v1/payments/file");
check(typeof list.body === "string" && list.body.includes("TR330006100519786457841326"), "the payment list has the supplier's IBAN");
check((await owner.call("POST", "/api/v1/payments/paid", { invoices: [invoice.body.id] })).status === 200, "the owner marks it paid");

const feed = (await owner.call("GET", "/api/v1/received?kind=stock")).body.items;
check(
  feed.length === 2 && feed.every((x: any) => x.line.sku === "CBL-USB-C") && feed[0].quantity + feed[1].quantity === 100_000,
  "Inventory can read both deliveries by stock code",
);
const budget = (await owner.call("GET", "/api/v1/budgets")).body.budgets[0];
check(budget?.spent === 4500_00, "the budget shows it spent");
check(((await (await fetch(stubs)).json()) as any).problems.length === 0, "HR was asked as its API says");

process.exit(failed ? 1 : 0);
