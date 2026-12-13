#!/usr/bin/env bash
# Nightly database dump, keeping 14 days on the VM. Install with `crontab -e`:
#   15 3 * * * BACKUP_BUCKET=gs://YOUR-BUCKET /home/YOU/InvestEdge/deploy/backup.sh
# With BACKUP_BUCKET set, each dump is also copied to that Cloud Storage bucket, so losing the VM
# doesn't lose the backups; the bucket's lifecycle rule decides how long they stay there (see
# docs/07-deployment.md). Without it, the copies live only on the database's own disk.
# It writes its own log to backups/backup.log (cron can't redirect into a folder that doesn't exist yet).
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p backups
log=backups/backup.log
exec >> "$log" 2>&1
[ "$(wc -l < "$log")" -gt 1000 ] && { tail -n 500 "$log" > "$log.tmp"; cat "$log.tmp" > "$log"; rm "$log.tmp"; }

bucket="${BACKUP_BUCKET:-}"
if [ -n "$bucket" ] && [[ "$bucket" != gs://* ]]; then
  echo "$(date -u +%FT%TZ) backup FAILED: BACKUP_BUCKET must look like gs://name, not $bucket"
  exit 1
fi

file="backups/investedge-$(date -u +%Y%m%d-%H%M%S).sql.gz"
trap 'rm -f "$file.tmp"; echo "$(date -u +%FT%TZ) backup FAILED"' ERR
docker compose -f compose.prod.yml exec -T db pg_dump -U investedge --no-owner investedge | gzip > "$file.tmp"
mv "$file.tmp" "$file"
find backups -name 'investedge-*.sql.gz' -mtime +14 -delete
echo "$(date -u +%FT%TZ) wrote $file"

if [ -n "$bucket" ]; then
  trap - ERR
  # The VM's service account writes to the bucket (storage read-write scope), so no key file is needed.
  if gcloud storage cp --quiet "$file" "${bucket%/}/"; then
    echo "$(date -u +%FT%TZ) uploaded $file to ${bucket%/}/"
  else
    echo "$(date -u +%FT%TZ) upload FAILED for $file (the local copy is kept)"
    exit 1
  fi
fi
