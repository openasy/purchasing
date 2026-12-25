import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { backupBeforeUpgrade } from "@openasy/auth";

// Forward-only migrations (ADR 0010): append new entries, never edit or remove old ones.
// Amounts are whole numbers of their currency's minor units (kuruş for TRY), quantities whole thousandths, and rates
// millionths of a lira for one unit of the currency. *_try columns hold an amount in kuruş at the request's rate, for
// approvals and budgets.
const MIGRATIONS = [
  `-- People and their managers, from HR or the file, for who approves.
   CREATE TABLE people (
     email TEXT PRIMARY KEY,
     name TEXT,
     department TEXT,
     department_name TEXT,
     manager_email TEXT,
     source TEXT NOT NULL CHECK (source IN ('hr', 'file')),
     active INTEGER NOT NULL DEFAULT 1,
     updated_at TEXT NOT NULL
   );
   -- Departments HR names, by id.
   CREATE TABLE departments (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   -- The counters numbers are made from: PR:2026 is the last request number of 2026.
   CREATE TABLE counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL);

   -- Who the company buys from. contacts is a JSON list of { name, role, email, phone }; categories a JSON list of ids.
   CREATE TABLE suppliers (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     tax_number TEXT UNIQUE,
     tax_office TEXT,
     email TEXT,
     phone TEXT,
     address TEXT,
     iban TEXT,
     currency TEXT NOT NULL DEFAULT 'TRY',
     payment_days INTEGER,
     categories TEXT NOT NULL DEFAULT '[]',
     contacts TEXT NOT NULL DEFAULT '[]',
     notes TEXT,
     state TEXT NOT NULL CHECK (state IN ('active', 'blocked')) DEFAULT 'active',
     blocked_reason TEXT,
     created_by TEXT NOT NULL,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE INDEX suppliers_name ON suppliers (name COLLATE NOCASE);
   -- A supplier's documents: contracts, certificates, the tax certificate. The file is kept here.
   CREATE TABLE documents (
     id TEXT PRIMARY KEY,
     supplier_id TEXT NOT NULL REFERENCES suppliers (id) ON DELETE CASCADE,
     name TEXT NOT NULL,
     kind TEXT NOT NULL,
     expires TEXT,
     filename TEXT NOT NULL,
     content_type TEXT NOT NULL,
     size INTEGER NOT NULL,
     data BLOB NOT NULL,
     uploaded_by TEXT NOT NULL,
     uploaded_at TEXT NOT NULL
   );
   CREATE INDEX documents_supplier ON documents (supplier_id);

   -- A purchase request. state: draft, pending (waiting for approval), approved, rejected, ordered, cancelled. round
   -- counts the times it was sent; each round has its own steps.
   CREATE TABLE requests (
     id TEXT PRIMARY KEY,
     number TEXT NOT NULL UNIQUE,
     title TEXT NOT NULL,
     reason TEXT,
     requester_id TEXT NOT NULL,
     requester_email TEXT,
     requester_name TEXT NOT NULL,
     department TEXT,
     category TEXT NOT NULL,
     budget_id TEXT,
     supplier_id TEXT REFERENCES suppliers (id),
     currency TEXT NOT NULL DEFAULT 'TRY',
     rate INTEGER NOT NULL DEFAULT 1000000,
     needed_by TEXT,
     state TEXT NOT NULL CHECK (state IN ('draft', 'pending', 'approved', 'rejected', 'ordered', 'cancelled')),
     round INTEGER NOT NULL DEFAULT 0,
     net INTEGER NOT NULL DEFAULT 0,
     kdv INTEGER NOT NULL DEFAULT 0,
     net_try INTEGER NOT NULL DEFAULT 0,
     source TEXT,
     external_id TEXT UNIQUE,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     submitted_at TEXT,
     decided_at TEXT
   );
   CREATE INDEX requests_state ON requests (state);
   CREATE INDEX requests_requester ON requests (requester_id);
   CREATE TABLE request_lines (
     id TEXT PRIMARY KEY,
     request_id TEXT NOT NULL REFERENCES requests (id) ON DELETE CASCADE,
     position INTEGER NOT NULL,
     description TEXT NOT NULL,
     sku TEXT,
     quantity INTEGER NOT NULL,
     unit TEXT NOT NULL,
     unit_price INTEGER NOT NULL,
     kdv_rate INTEGER NOT NULL,
     net INTEGER NOT NULL
   );
   CREATE INDEX request_lines_request ON request_lines (request_id, position);
   -- Approval steps, one after the other. state: waiting (a later step), pending (its turn), approved, rejected,
   -- returned, cancelled (left when the round ended).
   CREATE TABLE steps (
     id TEXT PRIMARY KEY,
     request_id TEXT NOT NULL REFERENCES requests (id) ON DELETE CASCADE,
     round INTEGER NOT NULL,
     position INTEGER NOT NULL,
     kind TEXT NOT NULL CHECK (kind IN ('manager', 'finance', 'member')),
     approver_email TEXT,
     why TEXT NOT NULL,
     state TEXT NOT NULL CHECK (state IN ('waiting', 'pending', 'approved', 'rejected', 'returned', 'cancelled')),
     by_id TEXT,
     by_name TEXT,
     at TEXT,
     comment TEXT
   );
   CREATE INDEX steps_request ON steps (request_id, round, position);
   CREATE INDEX steps_approver ON steps (approver_email, state);

   -- Quotes asked from a few suppliers for an approved request. state: open, awarded, cancelled.
   CREATE TABLE rfqs (
     id TEXT PRIMARY KEY,
     number TEXT NOT NULL UNIQUE,
     request_id TEXT NOT NULL REFERENCES requests (id),
     due TEXT,
     note TEXT,
     state TEXT NOT NULL CHECK (state IN ('open', 'awarded', 'cancelled')),
     order_id TEXT,
     created_by TEXT NOT NULL,
     created_at TEXT NOT NULL
   );
   CREATE TABLE rfq_suppliers (
     rfq_id TEXT NOT NULL REFERENCES rfqs (id) ON DELETE CASCADE,
     supplier_id TEXT NOT NULL REFERENCES suppliers (id),
     PRIMARY KEY (rfq_id, supplier_id)
   );
   -- One supplier's quote: prices is a JSON map of the request's line ids to unit prices.
   CREATE TABLE quotes (
     rfq_id TEXT NOT NULL REFERENCES rfqs (id) ON DELETE CASCADE,
     supplier_id TEXT NOT NULL REFERENCES suppliers (id),
     prices TEXT NOT NULL,
     net INTEGER NOT NULL,
     delivery_days INTEGER,
     valid_until TEXT,
     note TEXT,
     recorded_by TEXT NOT NULL,
     recorded_at TEXT NOT NULL,
     PRIMARY KEY (rfq_id, supplier_id)
   );

   -- An order to a supplier, from one approved request. state: draft, sent, partial (some received), received,
   -- closed (nothing more is expected), cancelled. link_hash is the SHA-256 of the supplier's link token.
   CREATE TABLE orders (
     id TEXT PRIMARY KEY,
     number TEXT NOT NULL UNIQUE,
     request_id TEXT NOT NULL REFERENCES requests (id),
     supplier_id TEXT NOT NULL REFERENCES suppliers (id),
     title TEXT NOT NULL,
     currency TEXT NOT NULL,
     rate INTEGER NOT NULL,
     state TEXT NOT NULL CHECK (state IN ('draft', 'sent', 'partial', 'received', 'closed', 'cancelled')),
     expected TEXT,
     deliver_to TEXT,
     payment_days INTEGER NOT NULL,
     notes TEXT,
     net INTEGER NOT NULL DEFAULT 0,
     kdv INTEGER NOT NULL DEFAULT 0,
     net_try INTEGER NOT NULL DEFAULT 0,
     sent_at TEXT,
     sent_by TEXT,
     sent_to TEXT,
     link_hash TEXT UNIQUE,
     link_expires TEXT,
     viewed_at TEXT,
     acknowledged_at TEXT,
     acknowledged_expected TEXT,
     acknowledged_note TEXT,
     received_at TEXT,
     closed_reason TEXT,
     created_by TEXT NOT NULL,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE INDEX orders_state ON orders (state);
   CREATE INDEX orders_supplier ON orders (supplier_id);
   CREATE TABLE order_lines (
     id TEXT PRIMARY KEY,
     order_id TEXT NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
     position INTEGER NOT NULL,
     description TEXT NOT NULL,
     sku TEXT,
     quantity INTEGER NOT NULL,
     unit TEXT NOT NULL,
     unit_price INTEGER NOT NULL,
     kdv_rate INTEGER NOT NULL,
     net INTEGER NOT NULL,
     received INTEGER NOT NULL DEFAULT 0,
     invoiced INTEGER NOT NULL DEFAULT 0
   );
   CREATE INDEX order_lines_order ON order_lines (order_id, position);

   -- Goods received against an order, in part or in full. A receipt line's seq orders what Inventory and Assets read.
   CREATE TABLE receipts (
     id TEXT PRIMARY KEY,
     number TEXT NOT NULL UNIQUE,
     order_id TEXT NOT NULL REFERENCES orders (id),
     received_on TEXT NOT NULL,
     note TEXT,
     by_id TEXT,
     by_name TEXT NOT NULL,
     at TEXT NOT NULL
   );
   CREATE TABLE receipt_lines (
     seq INTEGER PRIMARY KEY AUTOINCREMENT,
     id TEXT NOT NULL UNIQUE,
     receipt_id TEXT NOT NULL REFERENCES receipts (id),
     order_line_id TEXT NOT NULL REFERENCES order_lines (id),
     quantity INTEGER NOT NULL,
     serials TEXT NOT NULL DEFAULT '[]',
     goes_to TEXT CHECK (goes_to IN ('inventory', 'assets'))
   );
   CREATE INDEX receipt_lines_receipt ON receipt_lines (receipt_id);

   -- A supplier's invoice for an order, matched against it and what was received. state: matched, held (it does not
   -- match yet), approved (held, and finance approved it), rejected, paid. issues is a JSON list.
   CREATE TABLE invoices (
     seq INTEGER PRIMARY KEY AUTOINCREMENT,
     id TEXT NOT NULL UNIQUE,
     supplier_id TEXT NOT NULL REFERENCES suppliers (id),
     order_id TEXT NOT NULL REFERENCES orders (id),
     number TEXT NOT NULL,
     ettn TEXT UNIQUE,
     date TEXT NOT NULL,
     due TEXT NOT NULL,
     currency TEXT NOT NULL,
     net INTEGER NOT NULL,
     kdv INTEGER NOT NULL,
     total INTEGER NOT NULL,
     stated_total INTEGER,
     state TEXT NOT NULL CHECK (state IN ('matched', 'held', 'approved', 'rejected', 'paid')),
     issues TEXT NOT NULL DEFAULT '[]',
     note TEXT,
     decided_by TEXT,
     decided_at TEXT,
     paid_on TEXT,
     paid_by TEXT,
     created_by TEXT NOT NULL,
     created_at TEXT NOT NULL,
     UNIQUE (supplier_id, number)
   );
   CREATE INDEX invoices_state ON invoices (state, due);
   CREATE INDEX invoices_order ON invoices (order_id);
   CREATE TABLE invoice_lines (
     id TEXT PRIMARY KEY,
     invoice_id TEXT NOT NULL REFERENCES invoices (id) ON DELETE CASCADE,
     order_line_id TEXT NOT NULL REFERENCES order_lines (id),
     quantity INTEGER NOT NULL,
     unit_price INTEGER NOT NULL,
     kdv_rate INTEGER NOT NULL,
     net INTEGER NOT NULL
   );
   CREATE INDEX invoice_lines_invoice ON invoice_lines (invoice_id);

   -- What happened to a request, order, quote request, invoice or supplier, for its history and the audit log.
   CREATE TABLE events (
     id INTEGER PRIMARY KEY,
     kind TEXT NOT NULL CHECK (kind IN ('request', 'order', 'rfq', 'invoice', 'supplier')),
     ref TEXT NOT NULL,
     at TEXT NOT NULL,
     by_id TEXT,
     by_name TEXT NOT NULL,
     action TEXT NOT NULL,
     text TEXT
   );
   CREATE INDEX events_ref ON events (kind, ref, id);

   -- Emails waiting to go out through the SMTP server in the file, tried again after 1, 2, 4 minutes and so on.
   CREATE TABLE outbox (
     id INTEGER PRIMARY KEY,
     order_id TEXT,
     to_addr TEXT NOT NULL,
     subject TEXT NOT NULL,
     body TEXT NOT NULL,
     state TEXT NOT NULL CHECK (state IN ('waiting', 'sent', 'failed')),
     tries INTEGER NOT NULL DEFAULT 0,
     error TEXT,
     next_at TEXT NOT NULL,
     created_at TEXT NOT NULL,
     sent_at TEXT
   );
   CREATE INDEX outbox_waiting ON outbox (state, next_at);`,
];

/** Opens the product's single SQLite file in WAL mode (ADR 0011) and migrates it forward. */
export function openDb(path: string): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
  const row = db.prepare("SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations").get() as { v: number };
  if (row.v > 0 && row.v < MIGRATIONS.length) backupBeforeUpgrade(db);
  for (let v = row.v; v < MIGRATIONS.length; v++) {
    db.exec("BEGIN");
    try {
      db.exec(MIGRATIONS[v]!);
      db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(v + 1, new Date().toISOString());
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
  return db;
}
