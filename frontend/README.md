# AugmentMetrics — Frontend

Angular 21 SPA that visualizes Augment credit-usage metrics served by the .NET backend in `../backend`.

## Development server

```bash
npm start
```

Runs `ng serve --proxy-config proxy.conf.json`. Open http://localhost:4200/. The dev server proxies `/api/*` to the backend at `http://127.0.0.1:5030`, so start the backend (`dotnet run --project ../backend`) in parallel.

## Building

```bash
ng build
```

Build artifacts land in `dist/`. The production build optimizes for performance.

## Running unit tests

```bash
ng test
```

Uses the [Vitest](https://vitest.dev/) runner via `@angular/build:unit-test`, with jsdom as the DOM environment. Tests live in `src/app/*.spec.ts` and cover:

- Component bootstrap and title rendering.
- Derived/computed signals on `App`: `creditsPerDay`, `totalCredits`, `rangeDays`, `averageCreditsPerDay`, and `modelUsageOverTime` (verifies that all charts honor both user *and* model selection).
- Saved-filter behavior: `saveCurrentFilter`, `applySavedFilter`, `deleteSavedFilter`, hydration from `localStorage`, and resilience to corrupt storage.

The spec installs an in-memory `localStorage` shim before any test runs, because Node 25 ships an experimental built-in `localStorage` whose `removeItem` is unusable when no `--localstorage-file` is configured.

## Dashboard features (high level)

- Date-range presets (7/30/90/Custom) with a UTC max of "yesterday".
- Multi-select user and model filters; every chart and stat reacts to both.
- Summary cards: **average credits / day** over the selected range and total credits.
- Charts: total credits per day (line), credits per day grouped by model (multi-bar via `ngx-charts-bar-vertical-2d`), model usage over time (line, top 7 + Other), total credits per model (horizontal bar), top-N users (horizontal bar), per-user leaderboard (sortable table).
- **Saved filters**: name and save the current users+models combo to `localStorage` (`augment-metrics:saved-filters:v1`); apply or delete with one click. Survives the *reset* button (which only clears the active selection state stored under `augment-metrics:filters:v1`).

## Additional Resources

For more information on using the Angular CLI, see the [Angular CLI Overview and Command Reference](https://angular.dev/tools/cli).
