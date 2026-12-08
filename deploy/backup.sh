#!/usr/bin/env bash
# Nightly database dump, keeping 14 days. Install with `crontab -e`:
#   15 3 * * * /home/YOU/InvestEdge/deploy/backup.sh >> /home/YOU/InvestEdge/backups/backup.log 2>&1
# These copies live on the same disk as the database: they protect against mistakes,
# not against losing the VM. Download one now and then (see docs/deployment.md).
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p backups
file="backups/investedge-$(date -u +%Y%m%d-%H%M%S).sql.gz"
docker compose -f compose.prod.yml exec -T db pg_dump -U investedge --no-owner investedge | gzip > "$file.tmp"
mv "$file.tmp" "$file"
find backups -name 'investedge-*.sql.gz' -mtime +14 -delete
echo "$(date -u +%FT%TZ) wrote $file"
