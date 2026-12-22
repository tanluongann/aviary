#!/usr/bin/env bash
# Publish the built UI to the app bucket with long-lived immutable caching for hashed assets and
# no-store/no-cache for the shell and worker, then invalidate the mutable paths at CloudFront.
# Usage: infra/terraform/upload-ui.sh <dist-dir> <app-bucket> [cloudfront-distribution-id]
set -euo pipefail
dist="${1:?usage: upload-ui.sh <dist-dir> <app-bucket> [cloudfront-distribution-id]}"
bucket="${2:?usage: upload-ui.sh <dist-dir> <app-bucket> [cloudfront-distribution-id]}"
distribution="${3:-}"
test -f "$dist/index.html" || { echo "no index.html in $dist" >&2; exit 1; }

# `downloads/` is the release mirror written by the release-publishing CD, not part of the UI build; keep it
# out of the sync (the filters also protect destination-only keys from --delete).
aws s3 sync "$dist" "s3://$bucket" --delete \
  --exclude index.html --exclude admin.html --exclude admin --exclude downloads.html --exclude sw.js --exclude manifest.webmanifest --exclude "downloads/*" \
  --cache-control "public, max-age=31536000, immutable"
aws s3 cp "$dist/index.html" "s3://$bucket/index.html" --cache-control "no-store"
[ -f "$dist/downloads.html" ] && aws s3 cp "$dist/downloads.html" "s3://$bucket/downloads.html" --content-type "text/html; charset=utf-8" --cache-control "no-store"
# The standalone administration console: /admin (extensionless key for CloudFront/S3) and admin.html
if [ -f "$dist/admin.html" ]; then
  aws s3 cp "$dist/admin.html" "s3://$bucket/admin.html" --cache-control "no-store"
  aws s3 cp "$dist/admin.html" "s3://$bucket/admin" --content-type "text/html; charset=utf-8" --cache-control "no-store"
fi
[ -f "$dist/sw.js" ] && aws s3 cp "$dist/sw.js" "s3://$bucket/sw.js" --cache-control "no-cache"
[ -f "$dist/manifest.webmanifest" ] && aws s3 cp "$dist/manifest.webmanifest" "s3://$bucket/manifest.webmanifest" --cache-control "no-cache"

if [ -n "$distribution" ]; then
  aws cloudfront create-invalidation --distribution-id "$distribution" --paths "/" "/index.html" "/downloads.html" "/admin" "/admin.html" "/sw.js" "/manifest.webmanifest" "/icons/*"
fi
