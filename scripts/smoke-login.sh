#!/usr/bin/env bash
# Checks the login against the production build (run `pnpm build` first).
set -euo pipefail

export ALLOWED_HOSTS=tickr.test DB_TYPE=sqlite
secret=smoke-secret-smoke-secret-smoke-secret
password=smoke-password
totp=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ
# Evaluates an expression with lib/auth.ts as `auth`
auth() {
  node_modules/.bin/tsx -e "import * as auth from './lib/auth'; (async () => console.log(await $1))()"
}
hash=$(auth "auth.hashPassword('$password')")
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
start 9881 SESSION_SECRET=$secret "AUTH_PASSWORD_HASH=$hash" AUTH_TOTP_SECRET=$totp
start 9882 SESSION_SECRET=$secret AUTH_PASSWORD_HASH= AUTH_TOTP_SECRET=
start 9883 SESSION_SECRET= AUTH_PASSWORD_HASH= AUTH_TOTP_SECRET=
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

u=http://127.0.0.1:9881
expect '303 /login' "$u/"
expect '303 /login' "$u/uploads/a.png"
host=localhost expect '303 /login' "$u/"
expect '200 ' "$u/login"
expect '200 ' "$u/icon.svg"
for path in manifest.webmanifest apple-icon.png icon-512.png; do
  expect '200 ' "$u/$path"
done
expect '401 ' -X POST -H 'Next-Action: x' "$u/"
expect '401 ' -X POST -H 'Next-Action: x' "$u/login"
expect '401 ' -X POST -H "$origin" "$u/api/upload"
expect '403 ' -X POST -H 'Origin: https://evil.test' "$u/login"
expect '303 /login?error=1' -X POST -H "$origin" -d "password=$password&code=abcdef" "$u/login"
code=$(auth "auth.totpCode('$totp')")
expect '303 /login?error=1' -X POST -H "$origin" -d "password=wrong&code=$code" "$u/login"
cookie=$(curl -sS -o /dev/null -D - -H "Host: $host" -H "$origin" -d "password=$password&code=$code" "$u/login" |
  grep -io '__Host-tickr-session=[^;]*')
host=evil.test expect '403 ' -b "$cookie" "$u/"
expect '200 ' -b "$cookie" "$u/"
expect '404 ' -b "$cookie" "$u/uploads/missing.png"
expect '303 /' -b "$cookie" "$u/login"
expect '303 /login' -b "${cookie}x" "$u/"

u=http://127.0.0.1:9882
# A partial config is locked, even on localhost
expect '403 ' -b "$cookie" "$u/"
expect '403 ' "$u/login"
host=localhost expect '403 ' "$u/"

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
