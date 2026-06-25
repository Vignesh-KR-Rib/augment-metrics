# Augment Metrics — Requirements Analysis

## 1. Scope
A self-hosted dashboard that collects per-user credit usage from the Augment Analytics API, persists it locally in SQLite, and visualizes it. Reads are DB-first: cached days are served from SQLite, missing days are fetched from the Augment API and returned to the UI immediately while a background task persists them. Single-user / local tool; auth on the dashboard itself is out of scope but the design must remain pluggable.

## 2. Architecture
- **Frontend**: existing Angular 21 SPA in `frontend/`. Charting via `@swimlane/ngx-charts`.
- **Backend**: **ASP.NET Core (Minimal APIs)** project in `backend/`, targeting `net10.0`. Owns the Augment bearer token and a local **SQLite** database. Exposes a small REST API consumed by the SPA.
- **Storage**: SQLite file at `backend/data/metrics.db` (resolved relative to the build output, i.e. `backend/bin/<Config>/<Tfm>/data/metrics.db` in Development). Accessed via `Microsoft.Data.Sqlite` behind an `IMetricsStore` abstraction. SQLite is opened in WAL mode; a single writer task (`WriteWorker` `IHostedService`) serializes writes via a bounded `Channel<WriteJob>`.
- **Dev workflow**: `npm run start` runs Angular (port 4200) and `dotnet run --project backend` runs the API. Default dev bind is `http://127.0.0.1:5030` (see `backend/Properties/launchSettings.json`); the production bind URL is configurable via `ASPNETCORE_URLS` and is intended to be assigned an unused port at deploy time. Angular `proxy.conf.json` forwards `/api/*` to the backend.
- **Boundary**: the bearer token never reaches the browser. The SPA only talks to the backend.

## 3. Functional Requirements

### 3.1 Data Flow (DB-first, async write-back)
- FR-1. The user requests metrics from the UI via a date-range picker (`from`, `to`). There is no separate "Collect" step — fetch is implicit.
- FR-2. The maximum selectable `to` date is **yesterday UTC** (today must not be requestable). The same maximum applies to the dashboard's display date filter.
- FR-3. On each metrics request the backend:
  1. **Checks SQLite first** for the requested `[from, to]` range using the `collected_days` manifest table.
  2. Computes the set of UTC days that are **missing** from the cache.
  3. If no days are missing → returns the cached records immediately (cache hit).
  4. If some/all days are missing → groups them into the smallest enclosing contiguous sub-ranges, calls the **Augment API** synchronously for those sub-ranges, **merges the fresh records with the cached records in memory**, and **returns the merged result to the UI**.
  5. Immediately after the response is returned, **enqueues an asynchronous background task** that persists the freshly fetched records and updates the `collected_days` manifest in SQLite. The HTTP response does **not** wait for this write.
- FR-4. Each Augment call uses `by_date=true&by_model=true&page_size=500` and follows `pagination.next_cursor` until `pagination.has_more=false`.
- FR-5. Pagination is sequential (no concurrency, no inter-request delay).
- FR-6. **Atomic background write**: the background task writes per sub-range inside a single SQLite transaction — records insert + manifest update commit together, or neither commits. A failed background write logs the error and leaves the affected days marked "not collected" so the next request will refetch them.
- FR-7. If all requested days are already cached, the backend returns immediately from SQLite and schedules no background work.
- FR-8. The backend exposes the following minimal API endpoints (all under `/api`):
  - `GET /api/metrics?from=&to=&users=&models=` → filtered records. Implements the FR-3 DB-first + async-save flow. `users` / `models` are optional, comma-separated.
  - `GET /api/manifest` → `{ collectedDays: ["YYYY-MM-DD", ...] }` read directly from SQLite.
  - `GET /api/users` → distinct user identifiers in SQLite.
  - `GET /api/models` → distinct model names in SQLite.
  - `GET /api/today` → server's current UTC date (used by the UI to compute "yesterday").

### 3.2 Dashboard
- FR-9. Display date-range picker with presets **Last 7 / 30 / 90 days** and **Custom**; default **Last 7 days**; max end date = yesterday UTC.
- FR-10. **Multi-select user filter** populated from `GET /api/users`.
- FR-11. **Multi-select model filter** populated from `GET /api/models`.
- FR-12. Charts and visuals (all respect the date range + the user/model filters; daily granularity):
  - **Summary cards**: average credits per day across the selected range, total credits, and filtered record count.
  - **Time series (line)**: total credits per day.
  - **Grouped bar**: credits per day, grouped side-by-side by model (top 7 + "Other"). Implemented with `ngx-charts-bar-vertical-2d`.
  - **Line chart by model**: model usage over time (top 7 + "Other") — also obeys the user filter so it shows usage for the selected users only.
  - **Per-user leaderboard (table)**: columns = User, Total Credits (desc by default), Active Days; sortable on every column.
  - **Distribution (horizontal bar)**: total credits per user (top N) for the selected range.
- FR-13. Empty-state messaging when no data exists for the selected range (e.g. the Augment API returned zero records for those days); CTA suggests widening the date range.
- FR-14. **Saved filters**: the user can name and save the current users + models combination to browser `localStorage` (key `augment-metrics:saved-filters:v1`). Saved filters are listed as chips; clicking a chip applies the saved selection, and an inline `×` deletes it. Saving with an existing name overwrites that entry. Saving an empty/whitespace-only name is a no-op. Saved filters survive the "reset" button (which only clears the active selection state).

## 4. Non-Functional Requirements
- NFR-1. **Security**: bearer token only ever loaded by the .NET process via user-secrets (Development) or environment variables / `appsettings.json` (Production); `appsettings.Development.json` and `backend/data/` are gitignored. Backend binds to `127.0.0.1` by default.
- NFR-2. **Idempotency**: re-requesting a range that is already fully cached performs no Augment API calls and schedules no background writes.
- NFR-3. **Resilience**: a failed Augment call fails the synchronous request without mutating the DB. A failed background write is rolled back atomically and the affected days remain "not collected" so the next request retries them.
- NFR-4. **Portability**: data access is encapsulated behind a `IMetricsStore` interface so the SQLite implementation can be swapped (e.g. for SQL Server or PostgreSQL) without touching collection or API code.
- NFR-5. **Observability**: backend logs (via `ILogger`) each Augment API call (URL, status, page count), each background write (days affected, record count, success/failure), and each cache hit/miss.
- NFR-6. **Time zone**: all date arithmetic is UTC; the UI labels date pickers as "(UTC)".
- NFR-7. **Async safety**: background writes must not block request threads, must run on a single-writer queue (SQLite is single-writer), and must survive an in-flight request being cancelled by the client.

## 5. External API
- **Endpoint**: `GET https://api.augmentcode.com/analytics/v0/credit-usage-by-user`
- **Auth**: `Authorization: Bearer <SERVICE_ACCOUNT_TOKEN>` (Enterprise Admin service account).
- **Query params used**: `start_date`, `end_date` (YYYY-MM-DD UTC), `by_date=true`, `by_model=true`, `page_size=500`, `cursor` (when paginating).
- **Response (assumed shape — confirm against first live call)**:
  ```json
  {
    "records": [
      { "user_email": "alice@example.com", "service_account_name": null,
        "date": "2026-04-15", "model_name": "claude-sonnet", "credits": 12.34 }
    ],
    "pagination": { "next_cursor": "...", "has_more": true },
    "metadata": { "effective_start_date": "...", "effective_end_date": "...",
                  "generated_at": "...", "returned_record_count": 500 }
  }
  ```

## 6. Data Model (SQLite)
File: `backend/data/metrics.db` (gitignored). Opened in WAL mode. Schema:

```sql
CREATE TABLE IF NOT EXISTS collected_days (
    day TEXT PRIMARY KEY                    -- 'YYYY-MM-DD' UTC
);

CREATE TABLE IF NOT EXISTS metrics (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    user                TEXT    NOT NULL,   -- user_email or service_account_name
    is_service_account  INTEGER NOT NULL,   -- 0 / 1
    date                TEXT    NOT NULL,   -- 'YYYY-MM-DD' UTC
    model               TEXT    NOT NULL,
    credits             REAL    NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_metrics_date  ON metrics(date);
CREATE INDEX IF NOT EXISTS ix_metrics_user  ON metrics(user);
CREATE INDEX IF NOT EXISTS ix_metrics_model ON metrics(model);
```

- `user` is `user_email` if present, else `service_account_name`.
- A row is only inserted by the background writer described in FR-3 / FR-6.
- Deduplication is implicit: a day is only fetched if it is not already in `collected_days`, so re-inserts cannot occur for that day.
- Each background write executes inside a single `BEGIN IMMEDIATE` … `COMMIT` transaction covering both `metrics` inserts and `collected_days` inserts for the affected sub-range.

## 7. Configuration
Configuration is layered: `appsettings.json` → `appsettings.Development.json` → environment variables → user-secrets (Development only). The Augment token must come from user-secrets or env vars; it must not be committed.

| Key (config path / env var)                                | Required | Default                        | Purpose                          |
|---|---|---|---|
| `Augment:ApiToken` / `Augment__ApiToken`                   | yes      | —                              | Service account bearer token     |
| `Augment:ApiBaseUrl` / `Augment__ApiBaseUrl`               | no       | `https://api.augmentcode.com`  | API base                         |
| `ASPNETCORE_URLS`                                          | no       | `http://127.0.0.1:5030` (dev)  | Bind URL (loopback by default; set to an unused port at deploy time) |
| `Storage:DbPath` / `Storage__DbPath`                       | no       | `data/metrics.db`              | SQLite database file path (relative paths resolve against the app base directory) |

## 8. Open Questions / Assumptions
- A-1. Response field names (`records[]`, `credits`, `user_email`, `service_account_name`, `model_name`) are inferred from public docs; confirm against the first live call and adjust the SQLite mapper if needed.
- A-2. A single user identity may appear as both `user_email` and `service_account_name` over time; we treat them as distinct identities (no merging).
- A-3. "Today" is determined by the **server clock in UTC**; the UI fetches the boundary from `GET /api/today` to avoid client/server skew.
- A-4. Deployment auth is out of scope but the backend keeps all sensitive state server-side so adding ASP.NET Core auth middleware later is non-breaking.
- A-5. The async background writer is implemented as an `IHostedService` consuming a bounded `Channel<WriteJob>`; this guarantees single-writer semantics for SQLite without blocking request threads.
