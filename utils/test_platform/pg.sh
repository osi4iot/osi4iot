#!/bin/bash
# A PostgreSQL to spend, prepared with the post_init.sh of its image as Patroni does. $1: superuser, $2: preloaded libraries
set -e
B=$(dirname $(find / -name initdb -type f 2>/dev/null | head -1)); export PATH=$B:$PATH
initdb -D /tmp/d -U $1 --auth-local=trust --auth-host=scram-sha-256 >/dev/null
echo "host all all all scram-sha-256" >> /tmp/d/pg_hba.conf
pg_ctl -D /tmp/d -w -o "-k /tmp -c listen_addresses='' -c shared_preload_libraries=$2" start >/dev/null
bash /post_init.sh "host=/tmp user=$1 dbname=postgres" || { echo POST_INIT FAILED; exit 1; }
pg_ctl -D /tmp/d -w stop >/dev/null
exec postgres -D /tmp/d -k /tmp -c listen_addresses='*' -c shared_preload_libraries=$2 -c max_connections=200
