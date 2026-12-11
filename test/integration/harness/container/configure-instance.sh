#!/bin/bash
# Configures the Db2 instance inside the test container. Runs as db2inst1
# after the image's own setup has completed.
#
#   configure-instance.sh <tls-port> <authentication> <database>
#
# Enables a TLS listener on <tls-port> with a self-signed certificate for
# CN=localhost (written to ~/db2node-tls/server.arm as PEM) and sets the
# instance AUTHENTICATION type, then restarts the instance.
set -euo pipefail

TLS_PORT="$1"
AUTH="$2"
DATABASE="$3"
DIR="$HOME/db2node-tls"
KDB="$DIR/server.kdb"
LABEL=db2node
GSK="$HOME/sqllib/gskit/bin/gsk8capicmd_64"
export LD_LIBRARY_PATH="$HOME/sqllib/lib64/gskit:${LD_LIBRARY_PATH:-}"

if [ ! -f "$KDB" ]; then
  mkdir -p "$DIR"
  # The keystore password only protects a throwaway test key.
  PW="db2node-$RANDOM$RANDOM"
  "$GSK" -keydb -create -db "$KDB" -pw "$PW" -type cms -stash
  "$GSK" -cert -create -db "$KDB" -stashed -label "$LABEL" \
    -dn "CN=localhost" -san_dnsname localhost -san_ipaddr 127.0.0.1 \
    -size 2048 -sigalg SHA256_WITH_RSA -expire 365
  "$GSK" -cert -extract -db "$KDB" -stashed -label "$LABEL" \
    -target "$DIR/server.arm" -format ascii
fi

db2 update dbm cfg using SSL_SVR_KEYDB "$KDB" SSL_SVR_STASH "$DIR/server.sth" \
  SSL_SVR_LABEL "$LABEL" SSL_SVCENAME "$TLS_PORT"
# With SSL_VERSIONS unset, 11.5 GSKit offers no cipher Node's OpenSSL accepts.
# Older 11.5 fix packs do not know TLSV13: fall back to TLS 1.2 alone.
db2 update dbm cfg using SSL_VERSIONS TLSV12,TLSV13 ||
  db2 update dbm cfg using SSL_VERSIONS TLSV12
db2 update dbm cfg using AUTHENTICATION "$AUTH"
db2set DB2COMM=SSL,TCPIP
db2stop force
db2start
db2 activate db "$DATABASE"
