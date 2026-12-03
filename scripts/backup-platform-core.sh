#!/usr/bin/env bash
set -euo pipefail

platform_dir="${OPS_PLATFORM_DIR:-/data/ops-platform}"
backup_dir="$platform_dir/backups/core-daily"
umask 077
mkdir -p "$backup_dir"
exec 9>"$backup_dir/.backup.lock"
flock -n 9 || exit 0

set -a
. "$platform_dir/.env.production"
set +a
: "${DATABASE_URL:?DATABASE_URL must be configured}"

stamp=$(date -u +%Y%m%dT%H%M%SZ)
archive="$backup_dir/platform-core-$stamp.dump"
temp="$archive.part"
trap 'rm -f -- "$temp"' EXIT

pg_dump --format=custom --no-owner --no-acl \
  --exclude-table-data=public.app_logs \
  --exclude-table='public.app_logs_retained_*' \
  --exclude-table='public.app_logs_retired_*' \
  --dbname="${DATABASE_URL%%\?*}" --file="$temp"
pg_restore --list "$temp" >/dev/null
mv -- "$temp" "$archive"
sha256sum "$archive" > "$archive.sha256"
find "$backup_dir" -maxdepth 1 -type f \( -name 'platform-core-*.dump' -o -name 'platform-core-*.dump.sha256' \) -mtime +14 -delete
printf 'Core backup validated: %s\n' "$archive"
