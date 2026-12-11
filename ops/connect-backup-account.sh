#!/usr/bin/env bash
# Run once in Google Cloud Shell as an administrator of the backup project.
set -euo pipefail
project=edge-assistant-backups
account=edge-backup@edge-assistant-backups.iam.gserviceaccount.com
pool=edge-backup-github
provider=github
repo_id=1407334774
owner_id=299561556
workflow='btarbet-TEN/Edgeassistant/.github/workflows/chat-backup.yml@refs/heads/release/edge-production'

gcloud services enable iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com drive.googleapis.com --project="$project"
project_number=$(gcloud projects describe "$project" --format='value(projectNumber)')
[[ "$project_number" =~ ^[0-9]+$ ]]
gcloud iam service-accounts describe "$account" --project="$project" --format='value(email)'

location=(--project="$project" --location=global)
if ! gcloud iam workload-identity-pools describe "$pool" "${location[@]}" >/dev/null 2>&1; then
  gcloud iam workload-identity-pools create "$pool" "${location[@]}" --display-name='EDGE backup workflow'
fi
provider_flags=("${location[@]}" --workload-identity-pool="$pool")
condition="assertion.repository_id == '$repo_id' && assertion.repository_owner_id == '$owner_id' && assertion.workflow_ref == '$workflow' && assertion.ref == 'refs/heads/release/edge-production' && assertion.event_name in ['schedule', 'workflow_dispatch']"
settings=(--issuer-uri=https://token.actions.githubusercontent.com --attribute-mapping=google.subject=assertion.sub,attribute.repository_id=assertion.repository_id --attribute-condition="$condition")
if gcloud iam workload-identity-pools providers describe "$provider" "${provider_flags[@]}" >/dev/null 2>&1; then
  gcloud iam workload-identity-pools providers update-oidc "$provider" "${provider_flags[@]}" "${settings[@]}"
else
  gcloud iam workload-identity-pools providers create-oidc "$provider" "${provider_flags[@]}" "${settings[@]}"
fi
pool_path="projects/$project_number/locations/global/workloadIdentityPools/$pool"
gcloud iam service-accounts add-iam-policy-binding "$account" --project="$project" \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/$pool_path/attribute.repository_id/$repo_id" --format=none
printf '\nBackup connection configured. Project number: %s\n' "$project_number"
