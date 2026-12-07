#!/usr/bin/env sh
# Mutation tests for the production smoke predicates (#67): each control is removed or altered in a
# canned observation and the check must fail; the intact observation must pass.  sh scripts/test-smoke-checks.sh
set -u
cd "$(dirname "$0")/.." || exit 2
. scripts/lib/smoke-checks.sh
fail=0
pass() { if eval "$2" > /dev/null 2>&1; then echo "  ok    $1"; else echo "  FAIL  $1 (should pass)"; fail=1; fi; }
reject() { if eval "$2" > /dev/null 2>&1; then echo "  FAIL  $1 (should fail)"; fail=1; else echo "  ok    $1"; fi; }

export GOOD; GOOD=$(printf 'HTTP/2 200\r\nstrict-transport-security: max-age=31536000; includeSubDomains\r\nx-content-type-options: nosniff\r\nx-frame-options: DENY\r\n')
pass   "intact headers: HSTS"                   "printf '%s' \"\$GOOD\" | has_hsts"
pass   "intact headers: nosniff"                "printf '%s' \"\$GOOD\" | has_nosniff"
pass   "intact headers: frame protection"       "printf '%s' \"\$GOOD\" | has_frame_protection"
reject "HSTS missing"                           "printf '%s' \"\$GOOD\" | grep -vi strict-transport | has_hsts"
reject "HSTS without subdomains"                "printf '%s' \"\$GOOD\" | sed 's/; includeSubDomains//' | has_hsts"
reject "nosniff missing"                        "printf '%s' \"\$GOOD\" | grep -vi x-content-type | has_nosniff"
reject "frame protection missing"               "printf '%s' \"\$GOOD\" | grep -vi x-frame | has_frame_protection"
reject "frame protection ALLOWALL"              "printf '%s' \"\$GOOD\" | sed 's/DENY/ALLOWALL/' | has_frame_protection"
pass   "frame-ancestors 'none' accepted"        "printf 'content-security-policy: default-src x; frame-ancestors '\"'\"'none'\"'\"'\r\n' | has_frame_protection"
reject "frame-ancestors * rejected"             "printf 'content-security-policy: frame-ancestors *\r\n' | has_frame_protection"

pass   "TLS 1.1: server protocol version alert" "echo 'error:0A00042E:SSL routines::tlsv1 alert protocol version' | openssl_version_refused"
reject "TLS 1.1: connection refused"            "echo 'connect:errno=111' | openssl_version_refused"
reject "TLS 1.1: client can't offer it"         "echo 'error:0A0000BF:SSL routines::no protocols available' | openssl_version_refused"
reject "TLS 1.1: handshake completed"           "printf -- '-----BEGIN CERTIFICATE-----\nProtocol  : TLSv1.1\n' | openssl_version_refused"
export CERT; CERT=$(printf 'subject=CN=conspectus.cyclebyte.dev\nissuer=CN=conspectus.cyclebyte.dev\nVerify return code: 0 (ok)\n')
pass   "fixture certificate verified"           "printf '%s' \"\$CERT\" | cert_is conspectus.cyclebyte.dev"
reject "untrusted certificate"                  "printf '%s' \"\$CERT\" | sed 's/0 (ok)/21 (unable to verify the first certificate)/' | cert_is conspectus.cyclebyte.dev"
reject "another certificate (Traefik default)"  "printf '%s' \"\$CERT\" | sed 's/CN=conspectus.cyclebyte.dev/CN=TRAEFIK DEFAULT CERT/' | cert_is conspectus.cyclebyte.dev"

export PORTS; PORTS=$(printf '0.0.0.0:80\n0.0.0.0:443\n0.0.0.0:8883\n:::80\n:::443\n:::8883\n')
pass   "only 80/443/8883 (IPv4 and IPv6)"       "printf '%s\n' \"\$PORTS\" | only_ports_published 80 443 8883"
reject "extra port on IPv6 only"                "printf '%s\n:::5432\n' \"\$PORTS\" | only_ports_published 80 443 8883"
reject "extra port on a specific address"       "printf '%s\n127.0.0.1:9090\n' \"\$PORTS\" | only_ports_published 80 443 8883"
reject "an expected port missing"               "printf '0.0.0.0:80\n0.0.0.0:443\n' | only_ports_published 80 443 8883"

[ "$fail" -eq 0 ] && echo "Smoke predicate tests passed." || { echo "Smoke predicate tests FAILED"; exit 1; }
