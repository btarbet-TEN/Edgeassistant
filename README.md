# Elementary Music EDGE® Assistant

Next.js chat for ThriveCart Learn. Airtable is the editorial source. Gemini Flash-Lite is the first model selected for live evaluation. The direct API integration supports versions 2.5 and 3.1. The app also supports Claude and has a shared monthly request ceiling. Browser placement can be tested without an AI key, Airtable token, or Postgres.

## Install EDGE Assistant in ThriveCart

Use these production snippets in ThriveCart Learn. Save a copy of the previous snippets before replacing them. Test both placements with an ordinary member account. The separate staging project requires Vercel staff sign-in.

**Dedicated Assistant lesson**

```html
<iframe
  src="https://elementary-music-edge-ai-review.vercel.app/"
  title="Elementary Music EDGE® Assistant"
  width="100%"
  height="680"
  style="width:100%;height:680px;max-height:80vh;border:0;border-radius:12px;display:block;"
  referrerpolicy="strict-origin-when-cross-origin"
  loading="lazy"
></iframe>
```

**Main module library custom HTML block**

```html
<script src="https://elementary-music-edge-ai-review.vercel.app/widget.js" defer></script>
```

Open the library as a member. Visit lessons through Learn navigation, open lessons directly, and reload. Verify the script survives the HTML editor, the avatar appears on each target page, and it starts collapsed on each fresh page. Check the launcher, close button, keyboard focus, scrolling, and member links on desktop and mobile. If Learn only loads the block on its own page, put the same snippet into a Learn-wide custom-code placement if the account offers one. The loader guards against duplicate snippets on one page. The supplied portrait is bundled at `public/avatar.png`. The placeholder is used if the portrait fails to load.

For an isolated placement test set `EMBED_TEST_PAGE=1`, add the hosted test page's own origin to `ALLOWED_PARENT_ORIGINS`, and visit `/embed-test`. This page simulates the two placements. It intentionally bypasses Learn itself. Certificate and support requests work without model or catalog credentials. Keep this route disabled for member deployments.

## Catalog and operations

- Provide an Airtable PAT scoped to record reads on the existing base, and set `AIRTABLE_CATALOG_SCOPE=base` to read both catalog tables in full. Filtered-view deployments can supply two view IDs instead. The app syncs Resources and Masterclasses by stable field ID and checks for changes at most five minutes after the last refresh when requests continue. It retains the last successful snapshot in Supabase Postgres and retries failures on demand. Idle deployments refresh on the next search.
- The lesson migration table `TCL -> TCA` had 68 records marked **Not Started** when inspected. It is excluded. The default URL policy allows only member lesson links on `thatmusicteacher.thrivecart.com`. Google Drive and Docs links require review with a regular member account before making them eligible. Approve rows in Airtable and configure any additional eligible origins only after confirming their access controls.
- The reusable lexical index scores titles, descriptions and transcripts with the current question and up to three prior member messages. The model receives up to eight candidates and the IDs of workshops with matching transcript terms. Transcript text stays on the server. Cards come only from the shortlist and are assembled server-side with a maximum of three unique records. Account, broken-link, and certificate routes have fixed app responses.
- Configure Supabase Postgres before enabling AI in production. Set `MODEL=gemini-2.5-flash-lite` or `MODEL=gemini-3.1-flash-lite` and set `AI_GATEWAY_USE_OIDC=1` on the approved Vercel project. A direct Google API deployment can use `GEMINI_API_KEY` instead. AI calls are limited to one per turn with a 15-second provider timeout, zero retries, and an 800-token output limit. The arrival-month ceiling defaults to 6,000 model-eligible turns and is shared across instances. Configure Vercel/provider spend alerts on the actual account and review monthly budget, daily errors, no-match rate, click volume, and response time after launch.
- Admin sign-in uses a Google OAuth web client. Register the deployment’s exact `/admin/oauth/callback` URL in Google Cloud. In Vercel set `ADMIN_GOOGLE_CLIENT_ID`, `ADMIN_GOOGLE_CLIENT_SECRET`, `ADMIN_GOOGLE_ORIGIN` (the HTTPS origin without the path), and `ADMIN_GOOGLE_EMAILS` (comma-separated exact addresses). Removing an address revokes its app sessions on redeploy.
- At `/admin`, reviewers can read and flag a conversation for frustration, repeated follow-ups, or an unresolved request. The Export chats control downloads CSV for the last 30, 90, or 365 days, or all time, streamed from a database cursor. A confirmed deletion removes the transcript, indexes, and flags while retaining non-identifying daily totals. New conversations are retained indefinitely. Chat history from the in-memory prototype isn’t migrated. The Supabase Free plan requires independently retained logical backups for recovery. Restore into an isolated database and reconcile subsequent deletions before using restored data.
- The admin reports token usage, cost, errors, no-match turns and aggregate resource clicks. Per-conversation response time is shown on each exchange. Model cost reporting depends on the model identifier having a current entry in `lib/pricing.ts`.

## Supabase connection

Apply the SQL in `supabase/migrations` using a privileged migration connection. It creates a private schema and a non-login `edge_assistant_app` role. Create a dedicated login role with a strong password and grant it membership in `edge_assistant_app`. Keep its connection string server-side in `SUPABASE_DATABASE_URL`. On Vercel use Supabase’s **transaction pooler** with verified TLS (`sslmode=verify-full`) and the dedicated login in place of the default Postgres owner. The app disables prepared statements for transaction pooling.

Set `SUPABASE_DATABASE_CA` to the PEM certificate downloaded from Supabase’s Database Settings when the pooler certificate chain requires a Supabase root. The app uses that root only for the database connection.

Preview and Production rows use separate database scopes. This keeps test transcripts out of production exports and keeps their rate limits independent.

## Cost worksheet

Illustrative model-only estimates assume 2,500 input and 250 output tokens per AI turn at the current code's Haiku 4.5 price inputs of $1/$5 per million tokens. Replace the assumptions with measured usage before choosing a provider. For a second candidate compare matched replay turns using its current input and output prices, relevance scores and p95 latency.

| Scenario | AI turns/month | Model/month | New transcripts/month | Transcript data at year one |
|---|---:|---:|---:|---:|
| Light | 400 | $1.50 | 1.6 MB | 19.2 MB |
| Planning | 2,000 | $7.50 | 8 MB | 96 MB |
| Busy | 6,000 | $22.50 | 24 MB | 288 MB |

Transcript estimates assume 4 KB of data per AI turn. Postgres indexes, catalog snapshots, usage counters, and backup copies are additional. Verify Supabase plan limits and backup charges against the selected project. [Supabase pricing](https://supabase.com/pricing)

For all three scenarios the application adds $0 in platform fees if the existing Vercel plan absorbs the traffic. A new Pro team has a $20 monthly platform fee including one deploying seat and $20 of usage credit. Use measured function time, invocations, build minutes and transfer to check headroom. The in-process index and standard Observability have $0 incremental vendor fees under these assumptions. Paid monitoring and backups are outside the estimates above. [Vercel Pro plan](https://vercel.com/docs/plans/pro-plan) · [Vercel Observability](https://vercel.com/docs/observability) · [Anthropic API pricing](https://platform.claude.com/docs/en/about-claude/pricing)

Verify model-provider data retention and training terms for the account and API product in use.

## Verification and cutover

```sh
npm ci
npm run lint
npm test
npm run build
ALLOWED_PARENT_ORIGINS=http://127.0.0.1:3001 npm start
node --import tsx scripts/test-embeds.ts
node --import tsx scripts/test-burst.ts
```

Run the 11 exported conversations against the approved catalog with a regular member account. Score exact, partial and no-match results. Pay special attention to December planning follow-ups, song notation, sixth-grade storytelling, certificate requests and broken links. Confirm the title and member destination for every recommendation. The repo's `npm run test:questions` is a supplementary question set.

Run the 10/25/50 burst script in an isolated staging environment with `--live` to spend model calls on the three test prompts. Inspect the provider's throttling logs and the script's outcomes and p95. The default script tests support traffic only. On a hosted deployment use the expected test network setup, since the production per-IP limiter can reject synthetic traffic from a single IP. Confirm Airtable cold and warm outages, model timeouts and failed transcript writes against staging. Verify reviewer access, flags and deletion. Record and review all results before replacing the Zapier snippets.

Keep the saved snippets for rollback as long as Zapier is available. After retirement, use this member-facing fallback if needed.

```html
<a href="mailto:hello@tarbeteducationnetwork.com">Email us for help finding an Elementary Music EDGE® resource</a>
```

### Regression checks

- Run `npm test` for deterministic routing, recommendation filtering, and link suppression.
- Run `npm run test:links -- "december"` with the catalog token configured to probe matching destinations anonymously. Omit the title filter to scan the catalog. Sign-in responses, redirects, and successful anonymous responses still require a regular member check for production approval.
- On the authenticated AI review Preview, `/api/review-check?case=regressions` reruns the current catalog cases against live Airtable.

### Weekly recovery copy

The GitHub Actions workflow is scheduled for Sundays at 07:31 UTC. It exports production conversations, flags, deletion markers, and exchanges from one consistent Postgres snapshot. The runner creates a gzip archive in a private temporary directory, uploads it to the restricted TEN Google Drive folder over HTTPS, verifies the Drive checksum, and removes the temporary copy on exit. Google manages encryption at rest. Anyone with read access to the folder can download and read the chats. Daily cleanup moves matching archives to Drive Trash once they reach 30 days. Drive normally deletes them after another 30 days in Trash. GitHub may delay scheduled runs.

1. Set the GitHub default branch to `release/edge-production`. Restrict repository write access to trusted maintainers.
2. Set Actions secret `SUPABASE_DATABASE_URL` to the restricted pooler URI with TLS and `SUPABASE_DATABASE_CA` to its CA certificate when required.
3. Give `edge-backup@edge-assistant-backups.iam.gserviceaccount.com` Content manager access on the restricted TEN backup folder so it can move expired archives to Trash. In Google Cloud Shell run `bash ops/connect-backup-account.sh` from this checkout. It authorizes the production backup workflow to request a short-lived Drive token. Set the printed number in Actions variable `EDGE_BACKUP_PROJECT_NUMBER`, set `EDGE_DRIVE_FOLDER_ID` to the folder ID, then set `EDGE_BACKUPS_ENABLED` to `true`.
4. Run **Private chat backup** from GitHub Actions and confirm the dated archive appears in the restricted folder. Check the workflow periodically. GitHub can pause scheduled workflows on inactive public repositories.

To recover, download the archive to a trusted encrypted disk. Apply the migrations to a fresh local PostgreSQL database and set `RESTORE_DATABASE_URL` to its local connection string. In Bash, replace the date in the filename and run the following commands.

```bash
set -euo pipefail
archive=edge-production-chats-YYYY-MM-DD.jsonl.gz
gzip -t "$archive"
gzip -dc "$archive" | node scripts/chat-backup.mjs restore
```

Verify the recovered chat count and flags, reconcile subsequent deletions, and remove the downloaded copy when finished.
