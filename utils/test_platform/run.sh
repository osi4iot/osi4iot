#!/usr/bin/env bash
# A platform to spend, in containers of a Docker network of its own without the Internet: the two databases, NATS, Garage,
# auth_callout and admin_api, with the images of these two built here (and never published). It starts from zero and checks
# that two accounts do not reach each other: images/admin_api/scripts/testAccounts.ts by HTTP, nats.js in NATS.
#
#   ./run.sh          start, check and remove everything
#   ./run.sh up       start and leave it (it says its addresses)
#   ./run.sh load     start, measure it under load with several CPU limits (images/admin_api/scripts/loadTest.ts) and remove
#                     everything. HAProxy is then in front of the databases, as with Patroni; CORES=4 (default) is the size
#                     of the node: the last CPUs of this machine, so that what measures does not run on them
#   ./run.sh down     remove it
#
# It needs docker, go, node, openssl, the packages of images/admin_api (pnpm install) and the images of the platform for the
# databases, NATS and Garage. Its keys are made for each run, in a temporary folder; its passwords are only for it.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
R=$(cd "$HERE/../../images" && pwd)
W=${TMPDIR:-/tmp}/osi4iot_test_platform_$(id -u)
D=test.local
ACTION=${1:-check}
case "$ACTION" in check | up | load | down) ;; *) echo "Usage: $0 [up | load | down]" >&2; exit 2 ;; esac

down() {
    docker rm -f -v e2e_pgadmin e2e_pgmetrics e2e_nats e2e_garage e2e_auth e2e_admin e2e_haproxy e2e_frontend e2e_compute >/dev/null 2>&1 || true
    docker network rm e2e_net >/dev/null 2>&1 || true
    rm -rf "$W"
}
ip() { docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "e2e_$1"; }

down
[ "$ACTION" = down ] && exit 0
[ "$ACTION" = up ] || trap down EXIT

DB_HOST=pgadmin DB_PORT=5432 METRICS_HOST=pgmetrics METRICS_PORT=5432
[ "$ACTION" = load ] && DB_HOST=haproxy DB_PORT=5000 METRICS_HOST=haproxy METRICS_PORT=5100

docker build -q -t osi4iot-test/admin_api:local "$R/admin_api" >/dev/null &
ADMIN_BUILD=$!
docker build -q -t osi4iot-test/auth_callout:local "$R/auth_callout" >/dev/null &
AUTH_BUILD=$!
wait $ADMIN_BUILD
wait $AUTH_BUILD

# ── its configuration ────────────────────────────────────────
mkdir -p -m 755 "$W"
(cd "$R/auth_callout" && go run "$HERE/keys.go" "$W/node_key") >"$W/keys.env"
. "$W/keys.env"
openssl req -x509 -newkey rsa:2048 -nodes -days 30 -keyout "$W/key.pem" -out "$W/cert.pem" -subj "/CN=$D" \
    -addext "subjectAltName=DNS:$D,DNS:nats1.$D,DNS:nats1" 2>/dev/null
GK=GK$(openssl rand -hex 12)
GS=$(openssl rand -hex 32)

cat >"$W/nats.conf" <<EOF
server_name: nats1
listen: 0.0.0.0:4222
http_port: 8222
tls { cert_file: "/etc/nats/cert.pem", key_file: "/etc/nats/key.pem", verify: false }
jetstream { store_dir: "/data/nats", max_memory_store: 256M, max_file_store: 2G }
accounts {
  AUTH { users: [ { user: "natsadmin", password: "natspass" }, { nkey: "$NADMIN_PUB" } ], jetstream: enabled }
  APP { jetstream: enabled }
  SYS { users: [{ user: sys, password: "natspass" }] }
}
system_account: SYS
authorization { auth_callout { issuer: "$ISSUER_PUB", auth_users: [ "natsadmin" ], account: AUTH, xkey: "$XKEY_PUB" } }
EOF

cat >"$W/garage.toml" <<EOF
metadata_dir = "/var/lib/garage/meta"
data_dir = "/var/lib/garage/data"
db_engine = "lmdb"
replication_factor = 1
consistency_mode = "consistent"
rpc_bind_addr = "0.0.0.0:3901"
rpc_secret = "$(openssl rand -hex 32)"
bootstrap_peers = []
[s3_api]
s3_region = "us-east-1"
api_bind_addr = "0.0.0.0:3900"
[admin]
api_bind_addr = "0.0.0.0:3903"
admin_token = "$(openssl rand -hex 16)"
metrics_token = "$(openssl rand -hex 16)"
EOF
printf 'bucket testbucket\nnode %s dc1 2000000000\nkey admin-api %s %s rw\n' "$GNODE" "$GK" "$GS" >"$W/garage_provision"

cat >"$W/auth.env" <<EOF
ENV=development
DOMAIN_NAME=$D
ACCESS_TOKEN_SECRET=access-secret-for-tests
PG_HOST=pgadmin
PG_PORT=5432
PG_USERNAME=superadm
PG_PASSWORD=superpass
PG_DBNAME=iot_platform_db
NATS_HOST=nats1
NATS_PORT=4222
NATS_PROTOCOL=nats
NATS_ADMIN_USERNAME=natsadmin
NATS_ADMIN_PASSWORD=natspass
NATS_ISSUER_SEED=$ISSUER_SEED
NATS_XKEY_SEED=$XKEY_SEED
VECTOR_NATS_NKEY_PUBLIC=$VECTOR_PUB
ADMIN_API_NATS_NKEY_PUBLIC=$ADMINAPI_PUB
PIPELINES_NATS_NKEY_PUBLIC=$PIPE_PUB
DEPLOY_CLI_NATS_NKEY_PUBLIC=$CLI_PUB
SYSTEM_MANAGER_NATS_NKEY_PUBLIC=$SYSMAN_PUB
FEM_RUNNER_NATS_NKEY_PUBLIC=$FEM_PUB
EOF

cat >"$W/admin.txt" <<EOF
REGISTRATION_TOKEN_LIFETIME=3600
REFRESH_TOKEN_LIFETIME=86400
REFRESH_TOKEN_SECRET=refresh-secret-for-tests
ACCESS_TOKEN_SECRET=access-secret-for-tests
ACCESS_TOKEN_LIFETIME=3600
MQTT_SSL_CERTS_VALIDITY_DAYS=365
ENCRYPTION_SECRET_KEY=$(openssl rand -hex 32)
PLATFORM_ADMIN_FIRST_NAME="Plat"
PLATFORM_ADMIN_SURNAME="Admin"
PLATFORM_ADMIN_USER_NAME=padmin
PLATFORM_ADMIN_EMAIL=padmin@example.org
PLATFORM_ADMIN_PASSWORD=Admin-pass-1
PLATFORM_ADMIN_NATS_PUBLIC=$PADMIN_PUB
POSTGRES_USER=superadm
POSTGRES_PASSWORD=superpass
POSTGRES_DB=iot_platform_db
POSTGRES_HOST=$DB_HOST
POSTGRES_PORT=$DB_PORT
POSTGRES_READ_PORT=$DB_PORT
TIMESCALE_USER=superadm
TIMESCALE_PASSWORD=superpass
TIMESCALE_DB=iot_data_db
TIMESCALE_HOST=$METRICS_HOST
TIMESCALE_PORT=$METRICS_PORT
TIMESCALE_READ_PORT=$METRICS_PORT
NATS_SEED_SERVERS_URL=nats://nats1.$D:4222
NATS_SEED=$ADMINAPI_SEED
NOTIFICATIONS_EMAIL_USER=nobody@example.org
NOTIFICATIONS_EMAIL_PASSWORD=x
MAIN_ORGANIZATION_TELEGRAM_CHAT_ID=
TELEGRAM_BOTTOKEN=
AWS_ACCESS_KEY_ID=$GK
AWS_SECRET_ACCESS_KEY=$GS
EOF

cat >"$W/admin.conf" <<EOF
PLATFORM_NAME=test_platform
DOMAIN_NAME=$D
PROTOCOL=https
DEPLOYMENT_LOCATION="Local deployment"
PLATFORM_PHRASE="Test"
MAIN_ORGANIZATION_NAME="Main Organization"
MAIN_ORGANIZATION_ACRONYM="MAIN"
MESSAGING_SYSTEM=nats
S3_BUCKET_TYPE="Local Garage"
S3_BUCKET_NAME=testbucket
AWS_REGION=us-east-1
AWS_ENDPOINT=http://garage:3900
AWS_PUBLIC_ENDPOINT=https://$D
EOF

# (the containers read them with users of their own)
find "$W" -maxdepth 1 -type f -exec chmod 644 {} +

# ── its containers ───────────────────────────────────────────
start() {
    local name=$1
    shift
    docker run -d --name "e2e_$name" --network e2e_net "$@" >/dev/null
}
docker network create --internal e2e_net >/dev/null

start pgadmin --network-alias pgadmin --memory=1g --entrypoint bash \
    -v "$HERE/pg.sh:/pg.sh:ro" -v "$R/patroni_admin/post_init.sh:/post_init.sh:ro" \
    -e SUPERADMIN_USER=superadm -e SUPERADMIN_PASSWORD=superpass -e POSTGRES_DB=iot_platform_db \
    -e PATRONI_ADMIN_REPLICATOR_PASSWORD=x -e PATRONI_ADMIN_REWIND_PASSWORD=x -e PIPELINES_RAG_PASSWORD=ragpass \
    ghcr.io/osi4iot/patroni_admin:18.4-alpine3.24 /pg.sh patroni_admin pg_textsearch
start pgmetrics --network-alias pgmetrics --memory=1g --entrypoint bash \
    -v "$HERE/pg.sh:/pg.sh:ro" -v "$R/patroni_metrics/post_init.sh:/post_init.sh:ro" \
    -v "$R/patroni_metrics/templates/init_metrics.sql.template:/etc/patroni/templates/init_metrics.sql.template:ro" \
    -e SUPERADMIN_USER=superadm -e SUPERADMIN_PASSWORD=superpass -e DATA_RETENTION_INTERVAL="90 days" \
    -e PATRONI_METRICS_REPLICATOR_PASSWORD=x -e PATRONI_METRICS_REWIND_PASSWORD=x \
    ghcr.io/osi4iot/patroni_metrics:2.29.1-pg18 /pg.sh patroni_metrics timescaledb
start nats --network-alias nats1 --network-alias "nats1.$D" --memory=512m --user 0 --entrypoint nats-server \
    -v "$W/nats.conf:/etc/nats/nats.conf:ro" -v "$W/cert.pem:/etc/nats/cert.pem:ro" -v "$W/key.pem:/etc/nats/key.pem:ro" \
    ghcr.io/osi4iot/nats:2.15.2-alpine -c /etc/nats/nats.conf
start garage --network-alias garage --memory=512m \
    -e GARAGE_CONFIG_FILE=/run/secrets/garage.toml -e GARAGE_PROVISION_FILE=/run/secrets/garage_provision \
    -e GARAGE_NODE_KEY_FILE=/run/secrets/garage_node_key -e GARAGE_ALLOW_WORLD_READABLE_SECRETS=true \
    -v "$W/garage.toml:/run/secrets/garage.toml:ro" -v "$W/garage_provision:/run/secrets/garage_provision:ro" \
    -v "$W/node_key:/run/secrets/garage_node_key:ro" ghcr.io/osi4iot/garage:v2.4.1-2

# (pg.sh listens on the network only once the database is prepared)
listening() {
    docker exec "e2e_$1" psql -h /tmp -U "$2" -d "$3" -Atc "SELECT 1 WHERE current_setting('listen_addresses') = '*'" 2>/dev/null | grep -q 1
}
for _ in $(seq 120); do
    listening pgadmin patroni_admin iot_platform_db && listening pgmetrics patroni_metrics iot_data_db && break
    sleep 0.5
done
for _ in $(seq 60); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' e2e_garage)" = healthy ] && break
    sleep 0.5
done

if [ "$ACTION" = load ]; then
    cat >"$W/haproxy.cfg" <<EOF
defaults
    mode tcp
    timeout connect 5s
    timeout client 30m
    timeout server 30m
listen admin
    bind *:5000
    server pgadmin pgadmin:5432
listen metrics
    bind *:5100
    server pgmetrics pgmetrics:5432
EOF
    chmod 644 "$W/haproxy.cfg"
    start haproxy --network-alias haproxy --memory=125m -v "$W/haproxy.cfg:/usr/local/etc/haproxy/haproxy.cfg:ro" \
        ghcr.io/osi4iot/haproxy:2.8-alpine
    start frontend --memory=500m --entrypoint nginx ghcr.io/osi4iot/frontend_nats:2.0.61 -g "daemon off;"
fi

start auth --memory=256m -v "$W/auth.env:/auth_callout/config.env:ro" osi4iot-test/auth_callout:local
start admin --network-alias admin_api --memory=1g -e REPLICA=1 -e NODE_EXTRA_CA_CERTS=/ca.pem \
    -v "$W/cert.pem:/ca.pem:ro" -v "$W/admin.txt:/run/secrets/admin_api.txt:ro" -v "$W/admin.conf:/run/configs/admin_api.conf:ro" \
    osi4iot-test/admin_api:local
ready() { docker logs e2e_admin 2>&1 | grep "listening on port" >/dev/null; }
for _ in $(seq 120); do
    ready && break
    sleep 0.5
done
ready || { echo "admin_api did not start:" >&2; docker logs e2e_admin 2>&1 | tail -20 >&2; exit 1; }

DSN=postgres://superadm:superpass@$(ip pgadmin):5432/iot_platform_db
if [ "$ACTION" = up ]; then
    echo "admin_api: http://$(ip admin):3200 (padmin / Admin-pass-1)"
    echo "administration database: $DSN"
    echo "NATS: nats://$(ip nats):4222 (its certificate: $W/cert.pem)"
    exit 0
fi

if [ "$ACTION" = load ]; then
    # (as pipelines calculating: more processes than CPUs, always busy)
    start compute --memory=64m --entrypoint sh ghcr.io/osi4iot/nats:2.15.2-alpine -c 'for i in 1 2 3 4 5 6 7 8; do (while :; do :; done) & done; wait'
    docker pause e2e_compute >/dev/null
    cd "$R/admin_api"
    ALL=$(nproc) CORES=${CORES:-4}
    [ "$ALL" -gt $((CORES + 1)) ] || { echo "This machine needs more than $((CORES + 1)) CPUs" >&2; exit 1; }
    CERT=$W/cert.pem CORES=$CORES FIRST_CORE=$((ALL - CORES)) ADMIN_API_URL=http://$(ip admin):3200 FRONTEND_URL=http://$(ip frontend) \
        ADMIN_LOGIN=padmin ADMIN_PASSWORD=Admin-pass-1 NATS_HOST=$(ip nats) \
        METRICS_URL=postgres://superadm:superpass@$(ip haproxy):5100/iot_data_db TEST_DATABASE_URL=$DSN \
        taskset -c 0-$((ALL - CORES - 1)) npx ts-node --transpile-only ./scripts/loadTest.ts
    exit 0
fi

# ── the checks ───────────────────────────────────────────────
cd "$R/admin_api"
ADMIN_API_URL=http://$(ip admin):3200 ADMIN_LOGIN=padmin ADMIN_PASSWORD=Admin-pass-1 TEST_DATABASE_URL=$DSN pnpm -s test:accounts
# (the account A is still there when that test ends)
q() { docker exec e2e_pgadmin psql -h /tmp -U patroni_admin -d iot_platform_db -Atc "$1"; }
CERT=$W/cert.pem ADMIN_API_URL=http://$(ip admin):3200 node "$HERE/nats.js" "$(ip nats)" "$(q "SELECT login FROM platform.\"user\" WHERE login LIKE 'markaadmin%'")" \
    "$(q "SELECT g.group_uid FROM platform.\"group\" g JOIN platform.account a ON a.id = g.account_id WHERE a.name LIKE 'marka%'")" \
    "$(q "SELECT group_uid FROM platform.\"group\" ORDER BY id LIMIT 1")" \
    "$(q "SELECT login FROM platform.\"user\" WHERE login LIKE 'markaviewer%'")"
