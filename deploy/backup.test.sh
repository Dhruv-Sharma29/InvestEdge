#!/usr/bin/env bash
# Runs backup.sh against stub `docker` and `gcloud` commands: no database, no bucket, no network.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/repo/deploy" "$work/bin"
cp "$here/backup.sh" "$work/repo/deploy/"
cat > "$work/bin/docker" <<'EOF'
#!/usr/bin/env bash
echo "-- dump"
EOF
cat > "$work/bin/gcloud" <<'EOF'
#!/usr/bin/env bash
echo "$*" >> "$GCLOUD_CALLS"
[ "${GCLOUD_FAIL:-}" != 1 ]
EOF
chmod +x "$work/bin/"*
export PATH="$work/bin:$PATH" GCLOUD_CALLS="$work/gcloud-calls"
run() { (cd "$work/repo" && env "$@" deploy/backup.sh) }
fail() { echo "backup test FAILED: $1"; cat "$work/repo/backups/backup.log" 2>/dev/null; exit 1; }
dumps() { find "$work/repo/backups" -name 'investedge-*.sql.gz' | wc -l | tr -d ' '; }
reset() { rm -rf "$work/repo/backups" "$GCLOUD_CALLS"; }

# No bucket: a local dump only.
run BACKUP_BUCKET= || fail "plain backup exited non-zero"
[ "$(dumps)" = 1 ] || fail "expected one local dump"
gunzip -c "$work/repo/backups/"investedge-*.sql.gz | grep -q -- '-- dump' || fail "dump content missing"
[ ! -e "$GCLOUD_CALLS" ] || fail "gcloud ran without a bucket"

# A bucket: the same dump is copied there.
reset
run BACKUP_BUCKET=gs://ie-backups/ || fail "backup with bucket exited non-zero"
grep -Eq '^storage cp --quiet backups/investedge-[0-9]{8}-[0-9]{6}\.sql\.gz gs://ie-backups/$' "$GCLOUD_CALLS" || fail "wrong gcloud call: $(cat "$GCLOUD_CALLS")"
grep -q 'uploaded backups/investedge-' "$work/repo/backups/backup.log" || fail "upload not logged"

# A failed upload exits non-zero, says so, and keeps the local copy.
reset
if run BACKUP_BUCKET=gs://ie-backups GCLOUD_FAIL=1; then fail "a failed upload exited 0"; fi
[ "$(dumps)" = 1 ] || fail "local copy not kept after a failed upload"
grep -q 'upload FAILED' "$work/repo/backups/backup.log" || fail "failed upload not logged"

# A malformed bucket is refused before dumping.
reset
if run BACKUP_BUCKET=ie-backups; then fail "a bucket without gs:// was accepted"; fi
[ "$(dumps)" = 0 ] || fail "dumped despite a bad bucket"

echo "backup tests passed"
