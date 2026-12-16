#!/usr/bin/env bash
# The certificates relay_servers.py serves, for RelayTransportTests.swift, made in DIR with the
# system's openssl (LibreSSL on macOS): EC P-256, SHA-256, two days.
#   ca, rogue-ca     two authorities: the workflow trusts ca for the run; rogue-ca nobody does
#   relay            a relay's certificate for localhost (and 127.0.0.1), signed by ca
#   rogue-relay      the same, signed by rogue-ca
#   host             a Host's own self-signed certificate, which only a pin accepts
#   other            another self-signed certificate: a pin of the wrong key
set -euo pipefail
# The command that failed, said: its log is then enough to tell which certificate and why.
trap 'echo "relay_certificates.sh: failed at line $LINENO: $BASH_COMMAND" >&2' ERR
dir="$1"
mkdir -p "$dir"
cd "$dir"
cat > openssl.cnf <<'CNF'
[req]
prompt = no
distinguished_name = dn
[dn]
CN = AlphaAvatar transport test
[ca]
basicConstraints = critical, CA:TRUE
keyUsage = critical, keyCertSign, cRLSign
subjectKeyIdentifier = hash
[relay]
basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature
extendedKeyUsage = serverAuth
subjectAltName = DNS:localhost, IP:127.0.0.1
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid
[host]
basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature
extendedKeyUsage = serverAuth
subjectAltName = DNS:alphaavatar-host
CNF
key() { openssl ecparam -name prime256v1 -genkey -noout -out "$1.key"; }
own() { # NAME EXTENSIONS SUBJECT: self-signed
  key "$1"
  openssl req -x509 -new -key "$1.key" -sha256 -days 2 -subj "/CN=$3" -config openssl.cnf -extensions "$2" -out "$1.pem"
}
signed() { # NAME AUTHORITY: a relay's, signed by AUTHORITY
  key "$1"
  openssl req -new -key "$1.key" -subj "/CN=localhost" -config openssl.cnf -out "$1.csr"
  openssl x509 -req -in "$1.csr" -CA "$2.pem" -CAkey "$2.key" -CAcreateserial -days 2 -sha256 \
    -extfile openssl.cnf -extensions relay -out "$1.pem"
}
own ca ca "AlphaAvatar transport test authority"
own rogue-ca ca "AlphaAvatar transport test rogue authority"
signed relay ca
signed rogue-relay rogue-ca
own host host "AlphaAvatar transport test Host"
own other host "AlphaAvatar transport test other Host"
