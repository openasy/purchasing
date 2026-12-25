#!/bin/bash
# End-to-end: the image runs with purchasing.yaml linking a stub HR, which answers as its openapi.json says, and a mail
# server. Ali asks for cables, his manager from HR approves, the owner orders them and sends the order; the supplier
# opens the link in the email and confirms; the goods arrive in two parts, the invoice is held until the second, and is
# paid. Needs Docker and Node, and the image to test (default purchasing:dev). Exits non-zero on failure.
set -eu
IMAGE=${1:-purchasing:dev}
PORT=${E2E_PORT:-47635}
STUBS=${E2E_STUBS_PORT:-47636}
HERE=$(cd "$(dirname "$0")/.." && pwd)
D=$(mktemp -d)
cleanup() {
  docker stop -t 2 e2e-purchasing e2e-purchasing-stubs >/dev/null 2>&1 || true
  docker network rm e2e-purchasing >/dev/null 2>&1 || true
}
cleanup
trap cleanup EXIT
docker network create e2e-purchasing >/dev/null
openssl rand -hex 32 > "$D/kek"
chmod 644 "$D/kek"
mkdir -p "$D/config"
cat > "$D/config/purchasing.yaml" <<YAML
time_zone: Europe/Istanbul
language: en
company: { name: Example Ltd, email: buying@example.com }
categories:
  office: { name: Office supplies, account: "770", to: inventory }
  hardware: { name: Hardware, account: "255", to: assets }
approvals: { rules: [{ approver: manager }, { approver: finance, over: 50000 }] }
budgets: { sales: { name: Sales, department: sales, year: $(date +%Y), amount: 100000 } }
hr: { url: http://e2e-purchasing-stubs:4100/hr, token: PURCHASING_HR_TOKEN, every: 5m }
mail: { host: e2e-purchasing-stubs, port: 4125, security: none, from: buying@example.com }
YAML
chmod -R a+rX "$D/config"
docker run --rm -d --name e2e-purchasing-stubs --network e2e-purchasing -p "127.0.0.1:$STUBS:4101" -v "$HERE:/src:ro" -w /src node:26.15-trixie-slim node e2e/stubs.ts >/dev/null
for _ in $(seq 1 30); do docker logs e2e-purchasing-stubs 2>&1 | grep -q 'ready' && break; sleep 1; done
docker run --rm -d --name e2e-purchasing --network e2e-purchasing -p "127.0.0.1:$PORT:8080" -e PURCHASING_PUBLIC_URL="http://localhost:$PORT" \
  -e PURCHASING_HR_TOKEN=hr-token-for-purchasing \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
  -v "$D/kek:/run/secrets/openasy-kek:ro" -v "$D/config:/config:ro" "$IMAGE" >/dev/null
for _ in $(seq 1 30); do curl -sf "localhost:$PORT/readyz" >/dev/null && break; sleep 1; done
curl -sf "localhost:$PORT/healthz" | grep -q '"ok"' && echo "ok   /healthz"
curl -sf "localhost:$PORT/metrics" | grep -q 'openasy_build_info{product="purchasing"' && echo "ok   /metrics"
SETUP=$(docker logs e2e-purchasing 2>&1 | grep -o "http://localhost:$PORT/?setup=[A-Za-z0-9_-]*" | tail -1)
node "$HERE/e2e/flow.ts" "$SETUP" "http://127.0.0.1:$STUBS" || { docker logs e2e-purchasing | grep -v '"msg":"request"' | head -40; exit 1; }
