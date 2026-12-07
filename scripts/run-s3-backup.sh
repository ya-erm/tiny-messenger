#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
secrets=/root/.config/tiny-messenger/s3-backup.env
test "$(stat -c %a "$secrets")" = 600
source deploy/release.env
install -d -m 700 /var/lib/tiny-messenger-s3-backup
exec docker run --rm --pull=never --name tiny-messenger-s3-backup \
  --memory=160m --memory-swap=160m --cpus=.25 --pids-limit=64 \
  --read-only --cap-drop=ALL --security-opt=no-new-privileges \
  --env-file "$secrets" --env NODE_OPTIONS=--max-old-space-size=96 \
  --mount "type=bind,src=$(pwd)/data,dst=/data,readonly" \
  --mount "type=bind,src=$(pwd)/scripts,dst=/app/scripts,readonly" \
  --mount "type=bind,src=$MESSENGER_DEPENDENCIES_DIR,dst=/app/node_modules,readonly" \
  --mount "type=bind,src=/var/lib/tiny-messenger-s3-backup,dst=/backups" \
  --workdir /app "$MESSENGER_RUNTIME_IMAGE" node scripts/nightly-s3-backup.mjs "$@"
