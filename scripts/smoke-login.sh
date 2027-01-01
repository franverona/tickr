#!/usr/bin/env bash
# Checks the login against the production build (run `pnpm build` first).
set -euo pipefail

export ALLOWED_HOSTS=tickr.test DB_TYPE=sqlite
secret=smoke-secret-smoke-secret-smoke-secret
log=$(mktemp)
pids=()
cleanup() {
  status=$?
  kill "${pids[@]}" 2>/dev/null || true
  [ $status -eq 0 ] || cat "$log"
}
trap cleanup EXIT

start() {
  env "${@:2}" node_modules/.bin/next start -H 127.0.0.1 -p "$1" >> "$log" 2>&1 &
  pids+=($!)
}
start 9881 SESSION_SECRET=$secret 'AUTH_PASSKEYS=[{"id":"smoke","publicKey":"AAAA"}]'
start 9882 SESSION_SECRET=$secret
start 9883 SESSION_SECRET= AUTH_PASSKEYS=
for port in 9881 9882 9883; do
  curl -sS -o /dev/null --retry 30 --retry-connrefused --retry-delay 1 "http://127.0.0.1:$port/"
done

# expect <"status location"> <curl args...>, sent with $host as the Host
host=tickr.test
expect() {
  got=$(curl -sS -o /dev/null -w '%{http_code} %header{location}' -H "Host: $host" "${@:2}")
  # The redirect keeps the server's own origin
  got=$(sed -E 's#https?://[^/]+##' <<< "$got")
  [ "$got" = "$1" ] || { echo "expected '$1', got '$got': ${*:2}"; exit 1; }
}
origin='Origin: https://tickr.test'
payload="$((($(date +%s) + 60) * 1000)).smoke"
signature=$(printf %s "session.$payload" | openssl dgst -sha256 -hmac $secret -binary | base64 | tr '+/' '-_' | tr -d '=')
cookie="__Host-tickr-session=$payload.$signature"

u=http://127.0.0.1:9881
expect '303 /login' "$u/"
expect '303 /login' "$u/uploads/a.png"
host=localhost expect '303 /login' "$u/"
expect '200 ' "$u/login"
expect '200 ' "$u/icon.svg"
expect '401 ' -X POST -H 'Next-Action: x' "$u/"
expect '401 ' -X POST -H 'Next-Action: x' "$u/login"
expect '401 ' -X POST -H "$origin" "$u/api/upload"
expect '403 ' -X POST -H 'Origin: https://evil.test' "$u/login/options"
expect '200 ' -X POST -H "$origin" "$u/login/options"
expect '401 ' -X POST -H "$origin" -d '{}' "$u/login"
expect '409 ' -X POST -H "$origin" "$u/login/setup/options"
host=evil.test expect '403 ' -b "$cookie" "$u/"
expect '200 ' -b "$cookie" "$u/"
expect '404 ' -b "$cookie" "$u/uploads/missing.png"
expect '303 /' -b "$cookie" "$u/login"
expect '303 /login' -b "${cookie}x" "$u/"

u=http://127.0.0.1:9882
expect '303 /login/setup' -b "$cookie" "$u/"
expect '401 ' -X POST -H 'Next-Action: x' "$u/"
expect '200 ' "$u/login/setup"
expect '200 ' -X POST -H "$origin" "$u/login/setup/options"

u=http://127.0.0.1:9883
expect '403 ' "$u/"
expect '403 ' "$u/login"
host=localhost expect '200 ' "$u/"
# Every script tag needs the nonce from the header, or the page loads blank
page=$(curl -sS -D - -H 'Host: localhost' "$u/")
nonce=$(grep -i '^content-security-policy:' <<< "$page" | grep -o "nonce-[a-f0-9-]*" | cut -d- -f2-)
[ -n "$nonce" ] || { echo 'no CSP nonce'; exit 1; }
if grep -o '<script[^>]*>' <<< "$page" | grep -v "nonce=\"$nonce\""; then
  echo 'script without the nonce'
  exit 1
fi
echo 'Login smoke test passed'
