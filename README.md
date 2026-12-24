<p align="center"><img src="docs/brand/flowmetric-logo-light.png" alt="Flowmetric" width="360"></p>

<p align="center"><b>Delivery analytics for Jira teams.</b> Health scores, sprint and flow metrics, Monte Carlo forecasts, alerts and enterprise admin, from your Jira Cloud data.</p>

![Portfolio dashboard](docs/screenshots/portfolio.jpg)

---

## What it does

Flowmetric connects to Jira Cloud, copies issues, sprints and their full change history, and turns them into answers a delivery lead needs every day:

| Question | Where | How it's computed |
|---|---|---|
| Which projects need attention right now? | **Portfolio**: health heatmap (30 days), needs-attention list, sortable table, team roll-ups | Weighted health score from 5 parts (backlog 30%, sprint delivery 25%, predictability 15%, flow 15%, quality 15%) |
| Will this sprint finish? | **Overview / Sprints**: burndown with scope line, say/do, scope change, mid-sprint adds/removes, carry-over | Rebuilt from the Jira changelog ("what was in the sprint at minute 0"), not from today's snapshot |
| Where is work stuck? | **Flow**: cumulative flow diagram (zoomable), cycle-time scatter with P50/P85/P95, aging WIP, time in status, WIP, flow efficiency, bottleneck | Status history per issue, with "waiting" statuses you can configure |
| When will it be done? | **Forecast**: "when will N items be done" and "how many by date X" | 10,000 Monte Carlo runs over real daily throughput (no estimates), weekends skipped, seeded so results are repeatable |
| Is the backlog ready to work on? | **Backlog health**: 10 weighted readiness rules, click a bar to list those issues | Missing estimate/AC/assignee/epic, too big, stale, overdue, blocked/flagged, vague description... |
| Who's overloaded? Where did effort go? | **Team & quality**: workload vs WIP limit, allocation by type and epic, bug inflow/outflow, time to fix | |
| How did we get here? | **Health trend** for 30 days on day one, rebuilt from Jira history ("time travel"), then a daily snapshot | |

Every chart is clickable: a bar, a dot or a heatmap row opens the exact issues behind it (filters are kept in the URL, so every view is shareable).

### Enterprise features

- **Multi-tenant organizations.** A user can belong to several; data never mixes (every table and query is scoped by `org_id`, verified by a cross-tenant test).
- **RBAC** with 26 permissions, 5 built-in roles and **custom roles** with a permission-matrix editor. Team-scoped project visibility (members/viewers only see their teams' projects; a hidden project returns 404, not 403, so its existence isn't leaked). Escalation guards: you can't grant what you don't have; the last owner can't be removed or demoted.
- **Invitations** (one-time, 7-day, email-bound links), suspend/reactivate, leave org.
- **Audit log** of every sign-in (including failures and lockouts), permission change, connection, sync, export and key; filter + CSV export.
- **API keys** (`fm_live_…`, shown once, stored as SHA-256, optional expiry, can never exceed the creator's permissions or manage people/keys).
- **Alerts**: rules on 8 metrics per project or org-wide, cooldowns, dry-run, in-app + Slack + signed generic webhooks (HMAC-SHA256).
- **Live updates**: Server-Sent Events push sync progress and alerts; dashboards refresh themselves.
- **Three ways to connect Jira**: demo data, API token, Atlassian OAuth 2.0 (3LO) with automatic webhook registration and refresh.
- **Command palette** (Ctrl/⌘ K), dark mode, mobile layout, keyboard and screen-reader friendly (charts have ARIA labels, health is never shown by colour alone).
- **OpenAPI 3 docs** at `/api/docs`, Prometheus metrics at `/metrics`, health/readiness probes.

## Try it in 60 seconds

```bash
npm install
npm run dev            # API on :4000 (embedded Postgres, no setup) + web on :5173
```

Open http://localhost:5173 and click a demo role. All demo users use password `Demo@12345`:

| Sign in as | Sees |
|---|---|
| `owner@flowmetric.dev` | everything, including deleting the org |
| `admin@flowmetric.dev` | everything except deleting the org |
| `manager@flowmetric.dev` | all projects, can invite, manage teams, alerts, run syncs |
| `member@flowmetric.dev` | only the Experience team's projects (WEB, MOB) |
| `viewer@flowmetric.dev` | only Data & Reliability (DATA, OPS), read-only, no exports |

The demo org has 6 projects, 3 teams and ~900 issues with a year of realistic history, served by a mock Jira that speaks the real Jira REST shapes (including its pagination quirks and 429s).

## Deploy for free

The whole app is one Node service (API + React app + scheduler), so it fits a single free instance:

1. **Database**: create a free Postgres on [Neon](https://neon.tech) (or Supabase). Copy the connection string.
2. **Redis** (optional, recommended once you run 2+ instances): free database on [Upstash](https://upstash.com).
3. **App**: on [Render](https://render.com), *New → Blueprint* → this repo. `render.yaml` is included. Fill in `DATABASE_URL`, `REDIS_URL`, `ENCRYPTION_KEY` (`openssl rand -base64 32`), `APP_URL`/`API_URL` (your onrender.com URL).

Free-tier caveats: Render's free instance sleeps after 15 minutes idle (first request then takes about a minute). Vercel Hobby is non-commercial only. Free tiers are for demos and pilots, not for 10k concurrent users (see below).

Other options: `docker compose up --build` (Postgres + Redis + 2 API replicas + worker + nginx, on http://localhost:8080) or Kubernetes (`deploy/k8s/flowmetric.yaml`: HPA 3→30 pods, PDB, zone spreading, network policy, non-root read-only containers).

## Connect your real Jira

**API token** (any Jira Cloud site, including the free plan, ~2 minutes): create a token at id.atlassian.com → Security → API tokens, then *Jira connections → Connect with token*. Credentials are tested before saving and encrypted at rest (AES-256-GCM). Optionally limit to some project keys. For live updates, a Jira admin adds the webhook URL shown under *Webhook*; otherwise it syncs every 15 minutes.

> API tokens are right for **one company running its own Flowmetric**. Atlassian's security requirements say a product distributed to many customers must not collect their API tokens. For a multi-customer SaaS, use OAuth.

**Atlassian OAuth 2.0 (3LO)** (recommended for SaaS): create an app at developer.atlassian.com/console/myapps, set the callback to `{API_URL}/api/v1/oauth/jira/callback`, add the scopes from `.env.example` (classic `read:jira-work read:jira-user manage:jira-webhook` + granular Jira Software `read:board-scope:jira-software read:sprint:jira-software` + `offline_access`) and set `ATLASSIAN_CLIENT_ID/SECRET`. Users then click *Sign in with Atlassian*; if their account has several sites they pick one. Webhooks are registered automatically and refreshed before Jira's 30-day expiry.

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    W[React 19 SPA<br/>TanStack Query, ECharts]
  end
  subgraph "API pods (stateless, ROLE=api) x N"
    A[Express 5<br/>auth, RBAC, tenancy]
    M[Metrics engine<br/>@flowmetric/core]
    L1[(L1 LRU cache)]
  end
  subgraph "Worker (ROLE=worker) x 1"
    S[Scheduler: syncs, webhook refresh,<br/>alerts, daily snapshots]
    J[Jira client: retries, 429 backoff,<br/>pagination guards]
  end
  PG[(Postgres<br/>Neon / RDS / Cloud SQL)]
  R[(Redis: L2 cache, rate limits,<br/>pub/sub for live events)]
  JC[Jira Cloud]
  W -- HTTPS + SSE --> A --> M
  A --> L1 --> R
  A --> PG
  S --> J --> JC
  JC -- webhooks (HMAC) --> A
  S --> PG
  S -- events --> R -- events --> A
```

- **Monorepo**: `packages/core` (pure TypeScript metrics engine, 0 dependencies, unit-tested), `apps/api` (Express 5 + Postgres), `apps/web` (React 19 + Vite + Tailwind 4).
- **Postgres** for everything relational (tenants, RBAC, audit) and `jsonb` for raw Jira issues, with indexed columns for what we filter on. Why not MongoDB: permissions, memberships and audit are relational and need transactions; Jira's variable fields fit `jsonb` fine.
- **Embedded Postgres (PGlite)** when `DATABASE_URL` is empty, so dev and tests need zero setup and run the same SQL as production.
- **Metrics are computed in the API, cached, and invalidated by data version.** Cache keys include the project's `data_version` (bumped by every sync) and the day, so cached numbers can never be stale after a sync, and nothing needs manual purging.
- **One sync at a time per connection** (row claim), **one scheduler per cluster** (Postgres advisory lock). Safe to run many API pods and even an accidental second worker.

## Can it handle 10,000 concurrent users?

The design can; a free tier can't, and this README won't pretend otherwise.

**Measured** (`loadtest/quick-probe.mjs`, one Node process, embedded single-threaded database, load generator on the same 2-vCPU machine, no think time): **~300 requests/second with 0 errors**, p95 224 ms at 50 connections, 675 ms at 200.

**The math for 10k**: a person on a dashboard clicks every ~10 s, so 10,000 concurrent users ≈ **1,000–1,500 req/s**. From the measurement, that's roughly 4–6 API instances, more with headroom, on a real Postgres. That's what `deploy/k8s` does: HPA from 3 to 30 pods.

Why it scales horizontally:
- API pods are **stateless** (JWT access tokens, refresh state in Postgres, cache/rate-limits/events in Redis).
- **Reads are cached** per project + data version + day: 10k users looking at 6 projects compute each dashboard once, not 10k times. Cache misses are **single-flight** (one computation even if 500 requests arrive at once).
- **Jira is never called on a user request.** Only the worker talks to Jira, so user traffic can't burn the Jira rate limit.
- **Keyset pagination** (no `OFFSET`) for issue lists and the audit log; gzip; immutable hashed static assets.
- DB connections are capped per pod (`DATABASE_POOL_MAX`); at 30 pods put **PgBouncer** in front of Postgres.

**Prove it yourself** with k6 (`loadtest/k6-10k.js`): ramps to 10,000 virtual users with realistic think time; thresholds p95 < 500 ms, errors < 1%. Run it from several machines or k6 Cloud; set `RATE_LIMIT_SCALE=1000` on the server only for the test if all traffic comes from one IP.

## Security

- Passwords: bcrypt, 10+ chars with letters and numbers; **lockout** after 5 failures for 15 minutes; equal timing for unknown emails (no user enumeration).
- Sessions: 15-minute access token in memory only (never localStorage), refresh token in an **httpOnly, SameSite=Strict, path-scoped** cookie, **rotated** on every use with **reuse detection** (a replayed token kills the whole session family). Sign out everywhere; changing a password signs out other devices.
- CSRF: cookie endpoints require a custom header that browsers can't send cross-site.
- Jira credentials and OAuth tokens: AES-256-GCM at rest. Server refuses to start in production with development secrets.
- **SSRF guards**: Jira site URLs must be `*.atlassian.net`; alert webhooks can't target private/loopback/metadata IPs; Slack URLs must be `hooks.slack.com`.
- Webhooks from Jira verified by HMAC (`X-Hub-Signature`) or secret; debounced. Outgoing alert webhooks are signed per organization (`X-Flowmetric-Signature` = HMAC-SHA256 over `timestamp.body`, plus `X-Flowmetric-Timestamp` against replays) and never follow redirects.
- CSV exports neutralise spreadsheet formula injection (`=`, `+`, `-`, `@`).
- Strict CSP (no inline scripts), HSTS, frame-ancestors none, rate limits per IP/user/key, request IDs, PII-redacting logs.

### RBAC matrix (built-in roles)

| Permission | Owner | Admin | Manager | Member | Viewer |
|---|:-:|:-:|:-:|:-:|:-:|
| View organization settings (`org:read`) | ✓ | ✓ | ✓ | ✓ | ✓ |
| Change organization settings (`org:update`) | ✓ | ✓ |  |  |  |
| Delete the organization (`org:delete`) | ✓ |  |  |  |  |
| View members (`members:read`) | ✓ | ✓ | ✓ | ✓ | ✓ |
| Invite members (`members:invite`) | ✓ | ✓ | ✓ |  |  |
| Change member roles and status (`members:update`) | ✓ | ✓ |  |  |  |
| Remove members (`members:remove`) | ✓ | ✓ |  |  |  |
| View roles (`roles:read`) | ✓ | ✓ | ✓ | ✓ | ✓ |
| Create, edit and delete custom roles (`roles:manage`) | ✓ | ✓ |  |  |  |
| View teams (`teams:read`) | ✓ | ✓ | ✓ | ✓ | ✓ |
| Create and edit teams (`teams:manage`) | ✓ | ✓ | ✓ |  |  |
| View projects of my teams (`projects:read`) | ✓ | ✓ | ✓ | ✓ | ✓ |
| View every project in the organization (`projects:read_all`) | ✓ | ✓ | ✓ |  |  |
| Change project settings and team ownership (`projects:manage`) | ✓ | ✓ | ✓ |  |  |
| View issues and ticket health (`issues:read`) | ✓ | ✓ | ✓ | ✓ | ✓ |
| View dashboards and metrics (`metrics:read`) | ✓ | ✓ | ✓ | ✓ | ✓ |
| Run Monte Carlo forecasts (`forecast:run`) | ✓ | ✓ | ✓ | ✓ |  |
| Export data to CSV (`exports:create`) | ✓ | ✓ | ✓ | ✓ |  |
| View Jira connections and sync status (`integrations:read`) | ✓ | ✓ | ✓ | ✓ |  |
| Connect, change and remove Jira connections (`integrations:manage`) | ✓ | ✓ |  |  |  |
| Start a sync manually (`sync:run`) | ✓ | ✓ | ✓ |  |  |
| View alert rules (`alerts:read`) | ✓ | ✓ | ✓ | ✓ | ✓ |
| Create and edit alert rules (`alerts:manage`) | ✓ | ✓ | ✓ |  |  |
| View the audit log (`audit:read`) | ✓ | ✓ |  |  |  |
| Create and revoke API keys (`apikeys:manage`) | ✓ | ✓ |  |  |  |
| Share saved views with the organization (`views:share`) | ✓ | ✓ | ✓ |  |  |

The UI hides what you can't do; **the API checks every permission again** on every request.

## Edge cases handled

**Jira API**
- `/rest/api/3/search` was removed; uses `POST /rest/api/3/search/jql` with `nextPageToken`, and **guards against the known bugs** where a token repeats or `isLast` is missing (stops instead of looping forever).
- Points-based rate limits (enforced since March 2026): honours `Retry-After`, otherwise exponential backoff with jitter (max 4 retries); a `jira-quota-*` reason (hourly quota used up) stops the sync cleanly and marks the run *rate limited* instead of hammering.
- Changelogs embedded in search results are truncated for busy issues; those issues are completed with a paged changelog call (5 in parallel).
- Story points field differs per site and even per project (`customfield_10016` on team-managed, a separate "Story Points" field on company-managed boards): read from each board's estimation setting, with fallbacks. Sprint field may be missing (team-managed/Kanban projects): sprint views degrade, flow metrics still work.
- Issues moved between projects, deleted issues (full syncs remove them; webhooks remove them live), renamed statuses (status *categories* drive metrics), ADF rich-text descriptions.
- OAuth: rotating refresh tokens are refreshed under a row lock so two workers can't both use (and burn) the same one; account with several sites → site picker; revoked consent → "reconnect" state; dynamic webhooks re-registered before their 30-day expiry.
- Incremental sync with a 1-day overlap (clock skew, Jira's minute-level JQL precision).

**Metrics**
- Empty projects, brand-new projects (no invented trend history; predictability waits for 2 finished sprints), projects with no sprints, sprints with no estimates (switches to issue counts), sprints that haven't started, a sprint's first 25% (doesn't cry "behind" on day 1), reopened issues (only the last move to Done counts), issues that skip In Progress, zero throughput (forecast says "not possible" instead of infinity), reversed or huge date ranges (swapped, capped at 2 years).

**Product**
- Last owner can't leave/be demoted; can't grant roles above your own; deleting a role in use asks where to move its members; invites are single-use and bound to the email; suspended members lose access immediately (checked per request, not just at sign-in).
- Org switcher with per-org caches (switching orgs can never show the other org's data); expired session in another tab → silent refresh, single-flight.

## Project layout

```
packages/core     metrics engine (health, sprints, flow, Monte Carlo, insights, RBAC model, Jira normaliser) + 26 tests
apps/api          Express API, Postgres migrations, Jira client + mock, sync, scheduler, alerts + 26 integration tests
apps/web          React app: portfolio, 8 project tabs, admin, onboarding, profile + 7 tests
deploy/           k8s manifests, nginx for compose
loadtest/         k6 10k-user test, quick probe
docs/             screenshots, brand assets
```

Commands: `npm run dev`, `npm test` (59 tests), `npm run typecheck`, `npm run build`, `npm start`.

## Choices made for v1

These were decided without input and are easy to change:
- **Scope**: health dashboards, enterprise admin/RBAC and portfolio views first. AI-written insights are left out; the insights are rule-based and explainable. An LLM summary would be a small, optional addition on top of the same data.
- **Jira login**: all three modes; the demo comes first so anyone can try it without a Jira account.
- **Hosting**: free tiers (Neon + Upstash + Render) for now, with Docker/Kubernetes configs ready for real scale.

## Honest limitations

- **Tested against a real Jira Cloud site** (100 tickets, 3 sprints, API token): counts, story points and sprint numbers match Jira exactly; see [docs/REAL_JIRA_TEST.md](docs/REAL_JIRA_TEST.md). Atlassian OAuth and live webhooks still need a test with a registered app and a public URL.
- The 10k-user figure is an architecture and capacity estimate from a measured single-instance number, not a completed 10k run (k6 script included).
- The Docker image, compose file and Kubernetes manifests were written but not built or applied in this environment. CI builds the image.
- No SSO/SAML/SCIM, email delivery (invite links are copied) or billing yet; those would be the next enterprise steps.

## Screenshots

| | |
|---|---|
| ![Project overview](docs/screenshots/project-overview.jpg) | ![Flow](docs/screenshots/flow.jpg) |
| ![Forecast](docs/screenshots/forecast.jpg) | ![Sprints](docs/screenshots/sprints.jpg) |
| ![Backlog health](docs/screenshots/backlog-health.jpg) | ![Issues](docs/screenshots/issues.jpg) |
| ![Roles](docs/screenshots/roles.jpg) | ![Dark mode](docs/screenshots/dark-mode.jpg) |
