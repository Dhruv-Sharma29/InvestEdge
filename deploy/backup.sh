#!/usr/bin/env bash
# Nightly database dump, keeping 14 days. Install with `crontab -e`:
#   15 3 * * * /home/YOU/InvestEdge/deploy/backup.sh
# It writes its own log to backups/backup.log (cron can't redirect into a folder that doesn't exist yet).
# These copies live on the same disk as the database: they protect against mistakes,
# not against losing the VM. Download one now and then (see docs/07-deployment.md).
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p backups
log=backups/backup.log
exec >> "$log" 2>&1
[ "$(wc -l < "$log")" -gt 1000 ] && { tail -n 500 "$log" > "$log.tmp"; cat "$log.tmp" > "$log"; rm "$log.tmp"; }

file="backups/investedge-$(date -u +%Y%m%d-%H%M%S).sql.gz"
trap 'rm -f "$file.tmp"; echo "$(date -u +%FT%TZ) backup FAILED"' ERR
docker compose -f compose.prod.yml exec -T db pg_dump -U investedge --no-owner investedge | gzip > "$file.tmp"
mv "$file.tmp" "$file"
find backups -name 'investedge-*.sql.gz' -mtime +14 -delete
echo "$(date -u +%FT%TZ) wrote $file"
