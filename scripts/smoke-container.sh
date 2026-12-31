#!/usr/bin/env bash
# Use only disposable volumes and loopback inside the production container.
set -euo pipefail
export MSYS_NO_PATHCONV=1
cd "$(dirname "$0")/.."
fixture="$(pwd -W 2>/dev/null || pwd)/packages/node-opcua-adapter/src/test-fixture.ts"
engine=${CONTAINER_ENGINE:-docker}
image=${1:?usage: bash scripts/smoke-container.sh IMAGE}
name=ostudio-smoke-$$-$RANDOM
cleanup() {
  "$engine" rm -f "$name" >/dev/null 2>&1 || true
  "$engine" volume rm "$name-data" "$name-certs" >/dev/null 2>&1 || true
}
trap cleanup EXIT
"$engine" volume create "$name-data"
"$engine" volume create "$name-certs"
"$engine" run --rm --network none --read-only -v "$name-data:/data" --entrypoint node "$image" \
  -e 'require("fs").writeFileSync("/data/password", require("crypto").randomBytes(32).toString("hex"), {mode:0o600})'

for phase in save reload; do
  "$engine" run -d --name "$name" --network none --read-only --cap-drop ALL \
    --security-opt no-new-privileges -v "$name-data:/data" -v "$name-certs:/certs:ro" \
    --mount "type=bind,src=$fixture,dst=/app/test-fixture.ts,ro" \
    -e OSTUDIO_PUBLIC_ORIGIN=https://studio.invalid -e OSTUDIO_ADMIN_PASSWORD_FILE=/data/password "$image"
  if ! "$engine" exec -i -e TMPDIR=/data -e XDG_CONFIG_HOME=/data/fixture "$name" \
    node --input-type=module - "$phase" < scripts/smoke-container.mjs; then
    "$engine" logs --tail 20 "$name"
    exit 1
  fi
  "$engine" stop --time 15 "$name"
  test "$("$engine" inspect -f '{{.State.ExitCode}}' "$name")" = 0
  "$engine" rm "$name"
done
echo 'Container smoke passed: isolation, health, authentication, persistence and shutdown.'
