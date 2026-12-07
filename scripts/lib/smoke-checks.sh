#!/usr/bin/env sh
# Predicates for scripts/production-smoke.sh (#67). Each takes observed data (headers, a curl exit code,
# port bindings) and succeeds only if the control is really present, so it can be tested against mutated
# inputs without booting the stack: sh scripts/test-smoke-checks.sh

# Response headers on stdin: HSTS (1 year, subdomains), nosniff, and frame protection (X-Frame-Options DENY
# or SAMEORIGIN, or a CSP frame-ancestors directive).
has_hsts() { tr -d '\r' | grep -qiE '^strict-transport-security: *max-age=31536000; *includeSubDomains'; }
has_nosniff() { tr -d '\r' | grep -qiE '^x-content-type-options: *nosniff *$'; }
has_frame_protection() {
  h=$(tr -d '\r')
  printf '%s\n' "$h" | grep -qiE '^x-frame-options: *(deny|sameorigin) *$' && return 0
  printf '%s\n' "$h" | grep -iE '^content-security-policy:' | grep -qiE "frame-ancestors +('none'|'self')"
}

# openssl s_client output of a TLS 1.1-only attempt made with a client that allows TLS 1.1 (SECLEVEL=0):
# the server must answer with a protocol-version alert. A refused connection, a timeout, a client that
# can't offer TLS 1.1 ("no protocols available") or a completed handshake all fail the check.
openssl_version_refused() { o=$(cat); printf '%s' "$o" | grep -qiE 'alert protocol version' && ! printf '%s' "$o" | grep -q 'BEGIN CERTIFICATE'; }

# openssl s_client output with -CAfile <fixture CA> -verify_return_error: the chain verified and the leaf
# is the intended certificate (its subject CN).
cert_is() { o=$(cat); printf '%s' "$o" | grep -q 'Verify return code: 0 (ok)' && printf '%s' "$o" | grep -qE "subject=.*CN ?= ?$1\b"; }

# Port bindings on stdin, one "HOST_IP:HOST_PORT" per line, from every container of the project and every
# address family (docker inspect). Only the allowed ports may be published, on any address.
only_ports_published() {
  allowed=" $* "
  bad=0; seen=""
  while IFS= read -r b; do
    [ -n "$b" ] || continue
    port=${b##*:}
    case "$allowed" in *" $port "*) seen="$seen $port" ;; *) echo "unexpected published port: $b" >&2; bad=1 ;; esac
  done
  [ "$bad" -eq 0 ] || return 1
  for p in "$@"; do case " $seen " in *" $p "*) ;; *) echo "expected port not published: $p" >&2; return 1 ;; esac; done
}
