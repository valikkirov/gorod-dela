#!/usr/bin/env bash
# Run from the repository root. Never remove bundles used by cached pages.
set -euo pipefail
: "${BUCKET:?}" "${ENDPOINT:?}"
for page in dist/index.html dist/vk/index.html; do
  test -s "$page"
  test -d "${page%/*}/assets"
done
target="s3://$BUCKET"
for prefix in assets vk/assets; do
  aws s3 sync "dist/$prefix" "$target/$prefix" --endpoint-url "$ENDPOINT" \
    --cache-control 'public, max-age=31536000, immutable'
done
# Upload other static content without exposing stale entries or preview builds.
aws s3 sync dist "$target/" --endpoint-url "$ENDPOINT" --cache-control 'no-cache' \
  --exclude 'assets/*' --exclude 'vk/assets/*' --exclude 'preview/*' \
  --exclude 'index.html' --exclude 'vk/index.html'
# Force metadata refresh even if both files have the same size as last time.
for page in vk/index.html index.html; do
  aws s3 cp "dist/$page" "$target/$page" --endpoint-url "$ENDPOINT" \
    --content-type 'text/html; charset=utf-8' --cache-control 'no-store, max-age=0, must-revalidate'
done
