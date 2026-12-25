# purchasing

[![CI](https://github.com/openasy/purchasing/actions/workflows/ci.yml/badge.svg)](https://github.com/openasy/purchasing/actions/workflows/ci.yml)
[![Node.js 26 LTS](https://img.shields.io/badge/node-26%20LTS-339933?logo=nodedotjs&logoColor=white)](./.nvmrc)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue)](./LICENSE)

The [OpenAsy](https://github.com/openasy) Purchasing product: people ask for what they need, the people a file names
approve it, and the buyer turns it into an order, straight away or after comparing quotes. The supplier gets a link,
opens the order without signing in and confirms it. Goods are received in part or in full, the supplier's invoice is
matched against the order and what arrived, and what matches goes on the payment list. It does not pay anyone: the
money leaves from your bank.

```
purchasing.yaml ──▶ purchasing ◀── Inventory: GET /api/v1/received?kind=stock (what arrived)
                        │ ▲
                        │ └── e-Fatura or another tool: POST /api/v1/invoices, POST /api/v1/requests
                        ├──▶ HR: GET /api/v1/employees, /api/v1/departments (people, managers, departments)
                        └──▶ Mail, or any SMTP server (the link to an order, to its supplier)
```

Its pages follow the Purchasing screens in the [ui](https://github.com/openasy/ui) Storybook: my requests, what waits
for my approval, orders, receiving, quotes side by side, suppliers and their documents, invoices with their match,
payments, budgets and reports. The image also serves the API and its reference at `/api/docs/`.

## Requests and who approves them

A request has lines (what, how many, the unit, the unit price without KDV and the KDV rate), a department, a category
and the day it is needed. The form shows who would approve it before it is sent. A line can name its stock code, which
is how Inventory knows the product when it arrives.

**Every rule in `approvals.rules` that fits the request adds its approver, in order**: `manager` (the requester's
manager in HR, or in the file's `people`), `finance` (any member with the editor role) or one member by email; from an
amount in TRY without KDV, for some departments or categories. Nobody approves their own request, and the same person
approves once. An approver can approve, reject, or send it back to be changed, which starts a new round. A request over
what is left of its budget also needs `approvals.over_budget`.

A request in another currency says the rate it is approved at.

## Budgets

A budget is a department's amount for a year, for some categories or for all. A request falls in the budget of the year
it is needed in. **Spent** is what suppliers invoiced, **committed** is what approved requests and open orders still
hold, and what is left is the budget without both.

## Quotes, orders and the supplier's link

An approved request is ordered from a supplier within what was approved, or first asked of up to 20 suppliers. The
buyer writes to them and records each answer: a price a line, days to deliver, how long it is valid. The lowest and the
fastest are marked, and one click makes a draft order at the chosen prices. A blocked supplier gets neither.

Sending an order emails the supplier a link (`mail` in the file); without a mail server, the link is shown for you to
send. **The link opens that one order without signing in**, its PDF, and a form to confirm it with the day it arrives.
Its token is long, random and kept only as a hash; it ends after `orders.link_days`, when the order is cancelled, and
when it is sent again. An order nothing was received on can be cancelled, and its request ordered again; one that will
not be completed is closed, and what did not arrive goes back to the budget.

## Receiving and the three-way match

The requester or a buyer counts what arrived, in part or in full, with serial numbers if it has them. A supplier's
invoice is recorded line by line (or by the API with its ETTN) and compared with the order and what arrived:

- more invoiced than received, or than ordered,
- a unit price further from the order's than `matching.price_tolerance`,
- another KDV rate, or a total its lines do not add up to within `matching.amount_tolerance`.

One that matches goes on the payment list. One that does not is **held** and says why; it matches by itself when the
rest arrives, or an editor approves it with a reason, or rejects it.

**Payments** lists the matched invoices by due date with the supplier's IBAN. Download it as CSV for your bank, pay,
then mark them paid.

## Suppliers

Terms, tax number and IBAN (both with their check digits checked), contacts, categories and documents: contracts,
certificates, insurance and tax papers as PDF or images up to 10 MB, shown before they expire. Each supplier's page
shows its spend, how often it delivers on time and the prices paid. Suppliers are imported from CSV by their tax number
and exported.

## Who sees what

Roles are the members' roles under Members (ADR 0003). Everyone who may need something is a member with the **user**
role: they see their own requests and orders, approve what names them and receive what they asked for. **Viewers** see
every request, order, invoice, budget and report. **Editors** are the buyers and finance: they order, keep suppliers,
record invoices and mark them paid. **Admins** also manage members and tokens.

## What other products call, and what Purchasing calls

**HR.** With `hr` in the file, Purchasing reads people, their department and manager every `every` (15 minutes) with an
HR token of the viewer role. When HR cannot be reached, what was read last stays. Without HR, the file's `departments`
and `people` are used.

**Inventory** reads `GET /api/v1/received?after=<seq>&kind=stock` with a Purchasing token of the viewer role: each line
received, in order, with its stock code, quantity, price and serial numbers. Purchasing does not call Inventory, so
nothing is lost while it is down. `kind=asset` gives hardware the same way for Assets, which is not built yet, or for
your own tool. A category's `to` says which of the two its goods go to.

**Requests and invoices from elsewhere.** `POST /api/v1/requests` takes a request with an `externalId`, once.
`POST /api/v1/invoices` takes an incoming invoice with its `ettn`; with no lines it bills what was received.

The requests Purchasing sends HR are written to HR's `openapi.json`; the parts it calls are copied in
`server/siblings.json` (by `node scripts/siblings.ts`), and the fake the tests run against answers with them.

## The settings file

Everything but requests, suppliers, orders and invoices is in [config/purchasing.yaml](./config/purchasing.yaml), read
at start and again within a minute of a change, applied whole or not at all; a file with a mistake leaves the last good
version in place. `GET /api/v1/settings` shows it as applied. Amounts are in TRY without KDV.

| Key | Default | |
| --- | --- | --- |
| `time_zone`, `language` | `Europe/Istanbul`, `tr` | What today is; the language of orders, their PDF, their page and email: `en`, `tr`, `de` |
| `company` | | `{ name, tax_number, tax_office, address, email, phone }`, printed on orders |
| `currencies` | | Besides TRY, such as `[EUR, USD]` |
| `kdv_rates` | `[0, 1, 10, 20]` | |
| `numbers` | `PR`, `PO`, `RFQ`, `GR` | `{ request, order, rfq, receipt }`: the prefix of each number |
| `categories` | four to start with | `<id>: { name, account, to }`: `account` for the exports, `to` is `inventory`, `assets` or `none` |
| `approvals` | manager, finance over 50,000 | `{ rules: [{ approver, over, departments, categories }], over_budget }` |
| `budgets` | | `<id>: { name, department, categories, year, amount }` |
| `matching` | exact, 1.00 | `{ price_tolerance, amount_tolerance }`, such as `1%` and `1.00` |
| `orders` | 90 days, `30d` | `{ link_days, payment_terms, deliver_to, notes }` |
| `exports` | `;` and `,` | `{ separator, decimal }` for the CSV |
| `departments`, `people` | | `<id>: <name>`; `<email>: { name, department, manager }`, used until HR is linked |
| `hr` | | `{ url, token, every }`; `token` names a variable |
| `mail` | | `{ host, port, security, user, password, from, reply_to }`; `password` names a variable |

## Run

```bash
openssl rand -hex 32 > openasy-kek
$EDITOR config/purchasing.yaml
docker compose up -d
docker compose logs purchasing | grep 'no owner yet'
```

Open the link from the log once to create the owner account; there is no default password (ADR 0013). Owners and
admins who sign in with a password then add an authenticator app before anything else (ADR 0002). Everyone else is
invited as a member with the user role, or comes in through your identity provider.

| Variable | Default | |
| --- | --- | --- |
| `PORT` | `8080` | HTTP port |
| `PURCHASING_PUBLIC_URL` | `http://localhost:8080` | The address people and suppliers open, with `https://` behind your TLS proxy |
| `PURCHASING_CONFIG` | `/config/purchasing.yaml` | The settings file |
| the variables the file names | | HR's token and the mail server's password |
| `OPENASY_PRODUCTS` | | The install's other OpenAsy products, for the product switcher |
| `OPENASY_BACKUP_DIR` | `backups/` next to the database | Where the encrypted copies of the database go, one a day and one before each upgrade. Better on another disk; [how to restore one](https://github.com/openasy/auth#backups) |
| `OPENASY_BACKUP_KEEP` | `7,4,12` | How many daily, weekly and monthly copies to keep, or `off` |
| `OPENASY_ACCESS` | | The access file every product reads for roles, as in [@openasy/auth](https://github.com/openasy/auth) (ADR 0074) |
| `PURCHASING_SECRETS_KEY_FILE` | `/run/secrets/openasy-kek` | 32-byte key-encryption key: sign-in secrets |
| `PURCHASING_DB` | `/data/purchasing.db` | SQLite file (WAL), on the `/data` volume |
| `PURCHASING_METRICS_PORT` | | Serve `/metrics` on this port only (ADR 0026) |
| `PURCHASING_HEADLESS` | `false` | `true` serves no pages; the API stays |
| `PURCHASING_PASSWORD_SIGN_IN`, `OPENASY_OIDC_*` | | Sign-in, as in every OpenAsy product; `OPENASY_OIDC_DEFAULT_ROLE=user` lets everyone in your provider in |

The container runs as non-root with a read-only root filesystem, no capabilities and `no-new-privileges`. Metrics
include requests, orders and invoices by state, approvals waiting, late orders, emails waiting, and each link's last
result, without amounts. Sign-ins and changes are written to the log as audit events (ADR 0013); the supplier's link
token is not written to the request log.

## Develop

```bash
npm install
npm test           # the settings file, approvals and budgets, quotes, orders and their link, receiving and the match,
                   # suppliers and their documents, reports, HR against a fake, and every response against openapi.json
npm run openapi    # writes openapi.json after an API change; a test fails while it is out of date
npm run dev        # the pages, with the API on :8080
npm start          # the API on :8080, with PURCHASING_CONFIG=config/purchasing.yaml PURCHASING_DB=./data/purchasing.db
docker build -t purchasing:dev . && e2e/run.sh   # the image with a stub HR and mail server
```

HR and the mail server are tested against fakes only; HR's fake answers with the schemas HR publishes.

## Licence

AGPL-3.0 (ADR 0008).
