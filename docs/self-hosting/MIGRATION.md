# Matbex self-hosting migration

From Lovable + Supabase (hosted) to a stack you own and run: **React web app → Matbex API (Node/Fastify) → PostgreSQL 16**.
This document records what was found, what changed, how to cut over production, and what to do next.

---

## 1. Starting point (analysis)

| Area | Hosted setup found in the repo |
| --- | --- |
| Size | ~344k lines of TS/TSX, 1,310 source files |
| Data access | 522 frontend files called the Supabase SDK directly: 266 tables, 162 RPCs, 56 functions invoked |
| Database | 569 Supabase migrations + 44 Lovable/drizzle migrations; 333 relations, 461 SQL functions, 833 RLS policies (`auth.uid()` used ~1,700 times) |
| Auth | Supabase Auth: password, email links, TOTP MFA, admin user APIs |
| Storage | 14 buckets (+2 created by hand in the dashboard), 115 storage RLS policies |
| Realtime | 25 tables in the realtime publication, 27 subscriptions in the UI |
| Edge functions | 101 Deno functions (Stripe, Checkout.com, Hala, ZATCA, Twilio, Resend, reports, terminal API, POS sync…) |
| Scheduling | `pg_cron` + `pg_net` calling functions over HTTP; most schedules were created in the dashboard |
| Lovable lock-in | `lovable-tagger`, `@lovable.dev/mcp-js` (MCP + OAuth consent page), preview-auth broker, Lovable AI gateway (journals, Arabic CMS translation), Lovable connector gateway (Twilio, Semrush), Lovable managed email (`@lovable.dev/email-js`, auth email hook), `*.lovable.app` hosts in CORS / tenant routing / PWA guards |

**Key observation:** the business logic and security model live in Postgres (SQL functions + RLS), not in the
SDK. That made a *strangler* migration possible: keep the database contract, replace everything around it.

## 2. Target architecture

```
Browser / Android ──► Caddy (TLS) ──► web (nginx, static build)
                                 └──► api (Node 22, Fastify) ──► PostgreSQL 16
                                          │   └──► PostgREST (private, :3000)
                                          ├──► S3 / MinIO / local disk
                                          ├──► Resend · Anthropic · Stripe · Twilio · …
                                          └──► jobs (cron + net.http queue, leader-elected)
```

| Concern | Implementation | Code |
| --- | --- | --- |
| Client SDK | `@matbex/client`, zero dependencies, same call shapes the app already used | `packages/client` |
| Auth | Own service: bcrypt passwords (existing hashes keep working), HS256 access JWT + rotating refresh tokens with reuse detection, email confirm / recovery / invite / magic link / email change, TOTP MFA (aal2), admin API | `server/src/auth` |
| Data API | `/rest/v1` gateway → PostgREST running privately; RLS + `auth.uid()` unchanged | `server/src/rest` |
| Storage | `/storage/v1`; metadata in `storage.objects` with the **same RLS policies**; bytes in S3/MinIO or local disk; signed URLs | `server/src/storage` |
| Realtime | `/realtime/v1/websocket`; NOTIFY triggers on publication tables; rows re-read **as each subscriber** so RLS applies | `server/src/realtime` |
| Server functions | Former edge functions run in-process under `/functions/v1/<name>` (Web `Request`/`Response` kept) | `server/functions`, `server/src/functions/host.ts` |
| Jobs | `cron.job` rows executed by the API; `net.http_post()` queued and delivered (function URLs dispatched in-process) | `server/src/jobs` |
| Email | Resend, suppression list + send log in Postgres, React Email templates reused | `server/src/email` |
| AI | Anthropic Claude via AI SDK (`generateObject`) and Messages API | `server/functions/_runtime/ai.ts` |
| MCP | `/mcp` Streamable HTTP, bearer = Matbex access token, 4 read-only tools | `server/src/mcp` |
| DB platform | Roles, `auth`/`storage`/`cron`/`net`/`realtime` schemas recreated in plain SQL | `db/platform` |
| Migrations | Ordered runner with checksums, baseline mode, PostgREST schema reload | `db/migrate.mjs` |
| Types | Generator from the live schema (replaces the vendor CLI); CI drift check | `scripts/generate-db-types.mjs` |

URL paths (`/auth/v1`, `/rest/v1`, `/storage/v1`, `/functions/v1`) were intentionally kept, so the Android
terminal, the Flutter sample client, webhooks registered with Stripe/Checkout.com/Twilio and any raw `fetch`
calls only need a **base URL** change.

## 3. What was verified

| Check | Result |
| --- | --- |
| All 613 migrations + 2 new ones on vanilla PostgreSQL 16 | ✅ apply cleanly (2 historical files guarded, see §6) |
| Schema parity | Regenerated types match the production-generated `types.ts` (324/324 tables, 8/8 views, 290/290 functions; extra objects are only the new email queue and one function the old types lagged on) |
| End-to-end smoke test (`server/scripts/smoke-test.ts`) | ✅ 25/25 — signup/login/refresh/logout, admin API, RLS isolation, count/head, maybeSingle, rpc, permission denial, storage upload/RLS denial/public/signed/download/list/remove, public function, `FunctionsHttpError.context`, realtime with RLS (including a second user who must not receive the row), MFA enroll→aal2, MCP |
| Web typecheck (`tsc -p tsconfig.app.json`) | ✅ 0 errors |
| API typecheck | ✅ 0 errors |
| Web production build | ✅ |
| Unit tests (vitest) | 878 passed; the same 16 tests fail before and after the migration (pre-existing) |
| Server functions | 99/99 bundle and load (7 of them need their Resend/Stripe key set to initialise) |
| `npm run lint:edge-auth` | ✅ |

**Not verified here:** Docker images were not built (no Docker daemon in the build sandbox; compose files are
syntax-checked only), and nothing has run against production data yet — do the dry run in §5 first.

## 4. Environment

Everything is in `.env.example`. Generate secrets with `npm --prefix server run keys`.
`VITE_API_KEY` is the **anon** key (public, role `anon`) — never put `SERVICE_ROLE_KEY` in a `VITE_` variable.

### Matbex billing (Moyasar instead of Stripe)

* `MATBEX_MOYASAR_SECRET_KEY`: Matbex's own Moyasar secret key (`sk_live_…`), set with
  `pbpaste | ssh <server> "bash ~/set-env.sh MATBEX_MOYASAR_SECRET_KEY"`. Without it, Billing shows
  "Online payment for Matbex subscriptions is not set up yet". Restaurants' keys live per restaurant
  in Settings → Payments; never put a restaurant key in the environment.
* Existing Stripe customers (Smoke Grill, paid until 5 Dec 2026; Starter Walkthrough, 8 Dec 2026)
  were moved to Moyasar billing by migrations, and their Stripe subscriptions were cancelled
  outright on 2026-11-15. The hosted system's stripe-webhook may mark them cancelled before cutover;
  migration `moyasar_paid_accounts_active` sets still-paid Moyasar accounts back to active.
* `subscription-renewals` runs daily at 09:00 (reminders 7/3/1 days, past due after the date);
  keep it `null` in `JOB_SCHEDULES_JSON` on staging.

## 5. Production cutover runbook

Do a full dry run on a staging server with a copy of production first; time each step.

1. **Provision** the new stack: `cp .env.example .env`, fill in, `docker compose up -d --build`.
2. **Create the schema:** `docker compose run --rm migrate` (platform bootstrap + all migrations).
3. **Freeze writes** on the old system (maintenance banner, stop POS sync, disable webhooks for a few minutes).
4. **Move the data** with one script (`server/scripts/migrate-from-supabase.mjs`). On Lovable Cloud there is no
   direct database access: take Lovable's full export and restore it with
   `server/scripts/restore-lovable-export.sh` first, then use that copy as `SOURCE_DATABASE_URL` (STAGING.md,
   "Data-move rehearsal"). Put the old project's details in
   `.env` (see the end of `.env.example`) or the environment, then:
   ```sh
   npm --prefix server run migrate:from-supabase                 # dry run: checks + plan, writes nothing
   npm --prefix server run migrate:from-supabase -- --yes        # copy
   ```
   It runs these steps in order and writes a JSON report (`migration-report-<time>.json`) with timings and counts:

   | Step | What it does |
   | --- | --- |
   | `preflight` | Refuses to run if source and target are the same database, the target has no migrations, the target user cannot disable triggers, or production has tables/columns the new schema lacks (`--allow-drift` to override). Prints sizes. |
   | `auth` | `auth.users` with their bcrypt hashes, plus TOTP factors. Sessions are not copied: everyone signs in once. |
   | `data` | Every `public` table, streamed with `COPY`. |
   | `sequences` | Sets every `public` sequence to production's value. |
   | `storage` | Upserts `storage.buckets`, copies `storage.objects` rows. |
   | `files` | Downloads each object through the old Storage API (service role key) into the new S3/MinIO bucket or local disk under `<bucket>/<name>`. Files already there with the right size are skipped. |
   | `cron` | Copies production's `cron.job` rows (most were created in the dashboard), upserted by `jobname`. Function-calling jobs run in-process with the new service key. |
   | `urls` | Lists stored values that still contain `https://<ref>.supabase.co`. Add `--rewrite-urls` to replace them with `API_URL`. Note that this also rewrites matching values inside `audit_logs` history. |
   | `verify` | Exact row counts for every copied table, old against new. Also checks that every production bucket and named cron job exists. Exits non-zero on any difference. |
   | `fixups` | Repeats the data fixes of migrations that ran before the data arrived (they ran on an empty database): standard chart of accounts and 6999 Cash Over/Short for tenants without them, historical write-offs tied to their sale, and every customer balance recomputed with the single rule (`20261110172707`). Each balance change is listed in the report. In a dry run it previews the balance changes from the source, read-only. |
   | `repairs` | Runs `db/post-copy-repairs.sql`: the data changes of newer migrations that the copy overwrote (plan prices and features, Moyasar billing state, the Enterprise-only delivery flag, required accounts, branch and supplier repairs). The data step lifts two rules older rows may break (CFD pair codes, one gateway config per branch); this step cleans the rows and restores them. Safe to run again. A migration that changes existing rows must be added to this file: `postCopyRepairs.test.ts` fails otherwise. It also repeats two data fixes first made on staging: journal entries wrongly left pending are marked posted (no ledger change), and failures of days that have posted are closed. |

   All writes run with `session_replication_role = replica`, so **no trigger fires**. This matters because:
   * `on_auth_user_created` would otherwise create a `profiles` row for each imported user, and the profiles copy would then fail on duplicate keys.
   * Posting and ledger triggers must not run again.
   * Realtime stays quiet during the copy.

   Each table copies in its own transaction. A failed or interrupted run can be rerun: finished tables are recorded in
   `.migration-state.json` and skipped, and files are skipped when already present. Use `--fresh` to recopy everything.
   Use `--steps`/`--skip` to run parts (e.g. `--steps files` to retry failed downloads) and `--exclude-table` to leave
   tables out.

   Connect to the old database with the **direct connection or the session pooler (port 5432)**, not the transaction
   pooler (6543). Connect to the new one as the database owner/superuser (the same `DATABASE_URL` the migrations use).
   No `pg_dump` is needed.

5. **Check production** (read-only, on the copy or against the source):
   `psql "$SOURCE_DATABASE_URL" -f docs/self-hosting/production-checks.sql` answers the questions the migration raised
   (VAT-exclusive branches stored without VAT, shifts that never closed, ZATCA status / QR VAT / chain gaps, exposed
   device keys, sales that lost their lines). `docs/self-hosting/customer-balance-review.sql` lists the customer
   balances `fixups` will change. Decide what to correct before cutover.
6. **Rehearse first.** On staging, run the dry run, then `--yes`, and note each step's time from the report. Then
   run `npm --prefix server run smoke` against the new API, log in as an owner, cashier and accountant, run a sale on a
   POS terminal, post a day-end, and run P&L and VAT reports. Check the cron job list the script printed against
   what you expect to run, and remove any that should not (`delete from cron.job where jobname = ...`).

   **Done 2026-11-19** with the export of 2026-11-18 (7 tenants, 16 users, 51,111 sales), into a throwaway
   `rehearsal` database on staging (`deploy/staging-cutover-rehearsal.sh`; STAGING.md, "Cutover rehearsal"):
   schema from empty (687 migrations), dry run with no drift (8.9 s), then `--yes --fresh --skip files,urls`
   in **1 min 39 s**: preflight 6.7 s, auth 0.3 s, data 87 s (324 tables), storage rows 0.2 s, cron 0.4 s
   (20 jobs, all switched **on**), verify 2.8 s (**327/327 tables, 651,604 rows, 0 mismatches**), fixups 0.3 s
   (chart of accounts seeded for 4 tenants, 0 balance changes), repairs 0.4 s (**16 applied**). Smoke test
   27/27 against an API on that database. One harmless warning: the bulk truncate of the target hits a
   foreign key and falls back to clearing table by table. Not covered: the `files` step (Lovable's export has
   no files; 2,857 objects, 534 MB) and the hand checks above (roles, POS sale, day-end, reports).
   Production also holds three buckets of old database exports (`database_export_10_11_26`, `_15_11_26`,
   `_18_11_26`); they contain password hashes, so leave them out of the `files` step or delete them after.
7. **On cutover day:** freeze writes (step 3), then run `--yes --fresh` against production's new database, then
   `--steps urls --rewrite-urls --yes`. Do not switch DNS until `verify` passes with 0 mismatches.

7b. **Ledger fixes** (accounting decisions of 2026-11-11), right after the data move, before switching:
   `DATABASE_URL=... node server/scripts/cutover-ledger-fixes.mjs` reports what it will do; add `--apply`
   to do it. Per business it creates a **draft** journal (reference `CUTOVER-AR`, pending, nothing posted)
   that moves customer receipts wrongly credited to 1100 (delivery-platform receivables) to 1130 Customer
   Accounts and sets 1130 to what customers owe, against 1999 Cutover Clearing; an owner or manager approves
   it on the pending journal entries screen once the accountant agrees. It also marks unpaid cash/bank
   expenses that have a receipt attached as paid (Accounts Payable → payment account); those without a
   receipt stay open. Invoice payments missing from the ledger are recorded in the same draft,
   DR 1010 Bank / CR 1130 (accountant sign-off 2026-11-12, as was 1130 = customer balances). Safe to re-run.
   Lists for the accountant: `accountant-review/` (not in git). Report on the production copy (staging,
   2026-11-11): 2,541 SAR of settlement credits to move from 1100; 1130 set to 1,330 SAR, the customer
   balances (open tab sales are 1,841; manual adjustments and custom-invoice payments make up the
   difference), 3,871 via Cutover Clearing; none of the 10 invoice payments (4,823 SAR) is in the ledger;
   30 receipted expenses (41,558.19 SAR) to mark paid, 4 without a receipt (3,330 SAR) left open.
   The same run also drafts `CUTOVER-DLV-REV`: delivery revenue End of Day posted to 4100 Beverage Sales,
   moved to 4020 (9,193.05 SAR on the production copy).
   It drafts `CUTOVER-DEA-<branch>` too: daily-sales day-end adjustments ("unrecorded sales") posted
   DR Cash / CR 6999 on top of End of Day, which already books the counted cash as sales, so that cash
   was counted twice (285,194.64 SAR on the production copy, June-November 2026). The draft reverses it,
   DR 6999 / CR 1000, per branch; migration 20261113115807 stops new ones. Depreciation catches up by
   itself: the nightly job (fixed in 20261113120709) posts every missed month from each asset's
   in-service month (May-October 2026 on the production copy: 4,478.79 SAR).
   **Accountant decision, not changed by `--apply`:** expenses older than 30 days still waiting for
   approval are not in the ledger or the P&L. On the production copy (2026-11-13): Smoke Grill, 187
   cashier entries, 57,270 SAR (April 39 / 19,859; May 133 / 35,111, May's only expenses; June 15 /
   2,300), no account assigned, about three quarters food purchases (supplier "sale man" payments, meat)
   and the rest overheads (gas, water, charcoal); 167 marked unpaid, some apparently on supplier credit.
   `--csv=<file>` writes them; the list is `accountant-review/unapproved-expenses-smoke-grill.csv`. The
   accountant decides per month: food as inventory purchases / COGS, overheads as expenses, and whether
   each was paid from cash or is owed to the supplier.
   **Accountant decision: rent, utilities and salaries** (migration 20261114213009, CFO review
   2026-11-14). Rent and utilities are set up as overhead items (Smoke Grill: 9,214 SAR/month Main
   Branch, 8,000.33 Al-Wadi) but were only ever expensed by one daily overhead closing (3 Aug, 616.58).
   The accountant posts each past month from Accounting → Daily Overhead → Month-end overhead accrual
   (DR rent/electricity/internet / CR 2100 Accrued Liabilities, month end; 6015 Rent Expense is created
   on Smoke Grill's chart, where 6000 is Salaries). From which month is their call: the business was
   taken over on 24 May with 26,250 SAR of rent prepaid for 3 months (1300 Prepaid Rent, never
   released); once those months are accrued, a manual journal DR 2100 / CR 1300 uses the prepayment.
   The 4 recorded overhead payments (Jan 2,180; Jul 1,700) never reached the ledger (the posting
   function was broken) and are listed on the same card to post. Salaries are booked on the payment date
   until now; from this migration a salary paid after its period's month is expensed at the period end
   via 2150 Payroll Payable. 27 payroll records are not in the ledger: 11 for the period ending
   12 Jan 2026 (18,950, from before the takeover: one, Hameed's, has its period start typed as
   12 Dec 2026), and 16 for 16-31 Aug (13,086.67, paid 1 Sept). They are posted from Staff → Payroll
   Journal, or left out if they were paid outside the business.
   **Past VAT quarters were filed and paid outside Matbex** (account holder, 2026-11-16). Nothing in Matbex
   records those payments, so 2200 VAT Payable still shows them as owed (64,174.77 SAR on the production
   copy, Smoke Grill). For each quarter already paid (Smoke Grill: Q2 2026 from 16 April, Q3 2026) the
   accountant opens Accounting → VAT Return, chooses the quarter and uses **Record payment** with the date,
   the amount actually paid, the bank account and the SADAD number (DR 2200 / CR bank). The ledger's figures
   for those quarters (Q2: output 8,739.93; Q3: output 31,880.53, input 10,446.55, net 21,433.98) are not
   final while sales days are unposted (about 13,400 and 19,700 SAR of VAT); once the days are posted, any
   difference between the return as filed and the ledger is a VAT return adjustment, not a second payment.
   Earlier periods (Matam ilhan, December 2025 - January 2026) likewise, if VAT was paid for them.
7c. **Billing settings:** Matbex's own billing is Moyasar (see "Matbex billing" above); `STRIPE_PRICE_GROWTH`
   and `BRANCH_BILLING_ENABLED` are no longer needed (price per branch is worked out at each Moyasar payment).
8. **Switch:** point DNS / `VITE_API_URL`, rebuild the web app and Android APK (`vars.VITE_API_URL`/`VITE_API_KEY`
    in GitHub), update webhook URLs at Checkout.com, Hala, Twilio and delivery platforms to
    `https://<API_DOMAIN>/functions/v1/<name>` (Deliverect: the register URL in the partner integration
    settings is `https://<API_DOMAIN>/functions/v1/deliverect/register`; Moyasar needs nothing: each payment
    carries its own notification URL).
9. Keep the old project read-only for a rollback window (e.g. 14 days), then decommission.

### Staging

The staging server is described in STAGING.md (staging.matbex.com).

A staging server is a production-shaped copy used for the rehearsal: same compose stack
(`docker compose up -d --build`, plus `-f docker-compose.observability.yml`), its own domain
behind Cloudflare (e.g. `staging-api.<domain>` and `staging.<domain>`, see CLOUDFLARE.md), its own
secrets (`npm --prefix server run keys`; never production's), `STORAGE_DRIVER` pointing at a
staging bucket, and no outbound side effects: leave `RESEND_API_KEY`, Twilio, Stripe live keys
and `ZATCA_BASE_URL` empty (ZATCA runs in simulation), and do not register payment or delivery
webhooks against it. Disable the copied cron jobs that send messages before starting the worker.

Locally verified on 2026-11-10: all migrations apply to an empty database, the data move copies
the local data into it with 0 verify mismatches, and `fixups` restores write-off links and
corrected balances it was given in their old state.

## 6. Changes to existing code worth knowing

* **Security fix:** `public.current_cron_token()` (the scheduler secret) was executable by `anon` because explicit
  default grants survive `REVOKE … FROM PUBLIC`. Anyone could read it via `/rest/v1/rpc/current_cron_token` and call
  scheduler-only functions. Migration `20261109000000_harden_cron_token_execute.sql` revokes it. **This very likely
  affects the current production project too — rotate the token (`cron_auth_tokens`) and apply the same REVOKE there now.**
* **Bug fix:** `create-branch` referenced an undefined `corsHeaders`, so every response threw. Fixed.
* Two dashboard-only buckets (`fine-evidence`, `zatca-application-docs`) now have a migration.
* Historical migrations guarded for fresh installs: `20260727110737` (data fix for one production user, now
  conditional) and `20260805084715` (skips aggregates when rewriting function bodies).
* Frontend: `supabase` → `db` (`@/integrations/db/client`), `VITE_SUPABASE_*` → `VITE_API_URL` / `VITE_API_KEY`,
  Lovable OAuth consent page and preview-auth broker removed, tenant preview hosts now come from `VITE_PREVIEW_DOMAIN`.
* Functions: codemod (`server/scripts/codemod-functions.mjs`) mapped Deno/URL imports to npm packages; Twilio,
  Semrush, AI and email now call providers directly. Run ID header renamed `X-AI-Run-ID`.
* `drizzle/`, `drizzle.config.ts`, `supabase/config.toml`, `.lovable/`, bun lockfiles and the committed `.env` were removed;
  public (no-JWT) functions are listed in `server/functions/functions.config.json`.

## 7. Known gaps and follow-ups

| Item | Notes |
| --- | --- |
| Realtime payloads | INSERT/UPDATE deliver the full row (RLS-checked); UPDATE `old` and DELETE carry only `id`. Filters supported: `eq, neq, lt, lte, gt, gte, in`. |
| Auth scope | No social/OAuth/SSO or phone-OTP login (none were used by the app). Customer OTP for ordering is a separate function and unchanged. |
| SECURITY DEFINER audit | Done: 436 → 44 functions callable by `anon`, new functions private by default. A second pass (2026-11-22) read every definer function a logged-in user can call and fixed 40 with missing or wrong caller checks; CI now runs `db/check-definer-access.mjs`. See `FUNCTION_ACCESS_REVIEW.md`. |
| Function typing | `npm --prefix server run typecheck:functions` reports 29 loose-typing issues in the ported function code (Deno never type-checked them strictly; runtime unaffected). |
| Docs | `docs/terminal-api*`, Android and runbook docs still mention the old host; the paths are unchanged, only the base URL differs. |
| Image transforms | The hosted image-resize endpoint is not replicated; the app already rewrites public storage URLs to `VITE_STORAGE_CDN_HOST` (Cloudflare), and nothing requests resized images (uploads are shrunk in the browser). At cutover, point the `cdn.matbex.com` Worker's origin at `https://api.matbex.com`; until then it serves the old hosted storage, so files uploaded only on staging are not reachable through it. |
| Horizontal scaling | Run several `api` replicas behind Caddy; jobs are leader-elected via an advisory lock. Realtime fan-out is per instance and driven by Postgres NOTIFY, so it already works across replicas. |

## 8. Roadmap — finishing the strangler

Phase 1 (this change) removes every vendor dependency while keeping the database contract.
The browser still talks to tables through `/rest/v1`. To move to explicit, versioned endpoints:

1. **Pick a domain** (suggested order: auth/profile → POS sales → expenses → payroll → accounting/ZATCA → reports).
2. Add typed routes under `server/src/api/v1/<domain>` (zod-validated input, SQL via `asCaller()` so RLS still applies,
   or service role + explicit tenant checks).
3. Add matching functions to a small typed client (`packages/client` or `src/lib/api`), switch the hooks for that domain.
4. Block the domain's tables from the browser by adding them to `BLOCKED_TABLES` in `server/src/rest/gateway.ts`.
5. Repeat until `/rest/v1` can be closed entirely; PostgREST can then be removed.

Other recommended next steps: centralised logging/metrics (pino → Loki/Grafana), nightly `pg_dump` + WAL archiving
(e.g. pgBackRest) with restore drills, Sentry for the web app, and rate limits per tenant at the API.
