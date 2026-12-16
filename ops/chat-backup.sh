#!/usr/bin/env bash
set -euo pipefail
umask 077
: "${EDGE_DRIVE_FOLDER_ID:?Missing restricted backup folder ID}"
: "${EDGE_DRIVE_ACCESS_TOKEN:?Missing short-lived Drive token}"
export RCLONE_CONFIG_EDGE_TYPE=drive RCLONE_CONFIG_EDGE_ROOT_FOLDER_ID="$EDGE_DRIVE_FOLDER_ID"
RCLONE_CONFIG_EDGE_TOKEN=$(jq -cn '{access_token:env.EDGE_DRIVE_ACCESS_TOKEN,token_type:"Bearer"}')
export RCLONE_CONFIG_EDGE_TOKEN
shared_drive=0ALfbvpIX60DdUk9PVA
export RCLONE_CONFIG_EDGE_SCOPE=drive
case "${1:-}" in
  backup)
    export RCLONE_CONFIG_EDGE_TEAM_DRIVE="$shared_drive"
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
    # The service account can list this folder without being a member of the
    # whole Shared Drive. Setting team_drive makes rclone query the drive itself.
    folder=$(printf 'Authorization: Bearer %s\n' "$EDGE_DRIVE_ACCESS_TOKEN" |
      curl -fsS --retry 3 -H @- --get --data-urlencode 'supportsAllDrives=true' \
        --data-urlencode 'fields=driveId,trashed,capabilities(canListChildren,canDeleteChildren,canTrashChildren)' \
        "https://www.googleapis.com/drive/v3/files/$EDGE_DRIVE_FOLDER_ID")
    jq -e --arg drive "$shared_drive" \
      '.driveId == $drive and .trashed == false and .capabilities.canListChildren' <<< "$folder" >/dev/null
    jq -c '.capabilities' <<< "$folder"
    # Include earlier OpenPGP archives in the same retention period.
    pattern='/edge-production-chats-[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9].jsonl.gz'
    rclone delete edge: --max-depth 1 --min-age 30d --drive-use-trash=false \
      --include "$pattern" --include "$pattern.gpg"
    ;;
  *) exit 2 ;;
esac
