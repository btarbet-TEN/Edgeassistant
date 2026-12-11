#!/usr/bin/env bash
set -euo pipefail
umask 077
: "${EDGE_DRIVE_FOLDER_ID:?Missing restricted backup folder ID}"
: "${EDGE_DRIVE_ACCESS_TOKEN:?Missing short-lived Drive token}"
export RCLONE_CONFIG_EDGE_TYPE=drive RCLONE_CONFIG_EDGE_ROOT_FOLDER_ID="$EDGE_DRIVE_FOLDER_ID"
RCLONE_CONFIG_EDGE_TOKEN=$(jq -cn '{access_token:env.EDGE_DRIVE_ACCESS_TOKEN,token_type:"Bearer"}')
export RCLONE_CONFIG_EDGE_TOKEN
export RCLONE_CONFIG_EDGE_TEAM_DRIVE=0ALfbvpIX60DdUk9PVA
export RCLONE_CONFIG_EDGE_SCOPE=drive
case "${1:-}" in
  backup)
    : "${SUPABASE_DATABASE_URL:?Missing database connection}"
    tmp=$(mktemp -d)
    trap 'rm -rf -- "$tmp"' EXIT
    name="edge-production-chats-$(date -u +%F).jsonl.gz"
    node scripts/chat-backup.mjs export | gzip -c > "$tmp/$name"
    rclone copyto "$tmp/$name" "edge:$name"
    checksum=$(md5sum "$tmp/$name" | cut -d' ' -f1)
    remote=$(rclone md5sum "edge:$name" | cut -d' ' -f1)
    test "$checksum" = "$remote"
    ;;
  prune)
    # Include earlier OpenPGP archives in the same retention period.
    pattern='/edge-production-chats-[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9].jsonl.gz'
    rclone delete edge: --max-depth 1 --min-age 30d --drive-use-trash=false \
      --include "$pattern" --include "$pattern.gpg"
    ;;
  *) exit 2 ;;
esac
