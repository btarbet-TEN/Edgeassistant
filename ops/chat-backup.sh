#!/usr/bin/env bash
set -euo pipefail
umask 077
: "${EDGE_DRIVE_FOLDER_ID:?Missing restricted backup folder ID}"
: "${RCLONE_CONFIG_EDGE_TOKEN:?Missing Drive credentials}"
export RCLONE_CONFIG_EDGE_TYPE=drive RCLONE_CONFIG_EDGE_ROOT_FOLDER_ID="$EDGE_DRIVE_FOLDER_ID"
export RCLONE_CONFIG_EDGE_SCOPE=drive
case "${1:-}" in
  backup)
    : "${BACKUP_PUBLIC_KEY:?Missing backup public key}"
    : "${SUPABASE_DATABASE_URL:?Missing database connection}"
    tmp=$(mktemp -d)
    trap 'rm -rf -- "$tmp"' EXIT
    mkdir -m 700 "$tmp/gnupg"
    printf '%s\n' "$BACKUP_PUBLIC_KEY" > "$tmp/recipient.asc"
    name="edge-production-chats-$(date -u +%F).jsonl.gz.gpg"
    node scripts/chat-backup.mjs export | gzip -c | gpg --homedir "$tmp/gnupg" --batch --no-options \
      --encrypt --recipient-file "$tmp/recipient.asc" --output "$tmp/$name"
    rclone copyto "$tmp/$name" "edge:$name"
    checksum=$(md5sum "$tmp/$name" | cut -d' ' -f1)
    remote=$(rclone md5sum "edge:$name" | cut -d' ' -f1)
    test "$checksum" = "$remote"
    ;;
  prune)
    # Only our date-stamped encrypted files at the root of this folder qualify.
    rclone delete edge: --max-depth 1 --min-age 30d --drive-use-trash=false \
      --include '/edge-production-chats-[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9].jsonl.gz.gpg'
    ;;
  *) exit 2 ;;
esac
