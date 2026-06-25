import { Component, computed, effect, inject, signal, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { CommonModule } from '@angular/common';
import { NgxChartsModule } from '@swimlane/ngx-charts';
import { firstValueFrom } from 'rxjs';

import { MetricsService } from './services/metrics.service';
import { MetricRecord } from './models/metrics';

type Preset = '7' | '30' | '90' | 'custom';

interface SeriesPoint { name: string; value: number; }
interface Series { name: string; series: SeriesPoint[]; }
// Date-keyed variant for line charts that opt into ngx-charts' [timeline]
// brush. The brush only renders when the X scale is detected as time, which
// requires the point names to be Date objects (not date strings).
interface TimePoint { name: Date; value: number; }
interface TimeSeries { name: string; series: TimePoint[]; }
interface LeaderRow { user: string; total: number; activeDays: number; }
type SortKey = 'user' | 'total' | 'activeDays';
interface SavedFilter { name: string; users: string[]; models: string[]; }

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, FormsModule, NgxChartsModule],
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App implements OnInit {
  private static readonly STORAGE_KEY = 'augment-metrics:filters:v1';
  private static readonly SAVED_FILTERS_KEY = 'augment-metrics:saved-filters:v1';
  private static readonly PALETTE = [
    '#a8385d', '#7aa3e5', '#a27ea8', '#aae3f5', '#adcded',
    '#a95963', '#8796c0', '#7ed3ed', '#50abcc', '#ad6886',
    '#56d364', '#d29922', '#f85149', '#bc8cff', '#ffa657',
  ];
  private static readonly OTHER_COLOR = '#6e7681';

  private readonly api = inject(MetricsService);
  private hydrated = false;

  protected readonly title = 'Augment Metrics';

  protected readonly today = signal<string>('');
  protected readonly maxTo = signal<string>('');
  protected readonly from = signal<string>('');
  protected readonly to = signal<string>('');
  protected readonly preset = signal<Preset>('7');

  protected readonly records = signal<MetricRecord[]>([]);
  protected readonly cachedDays = signal<string[]>([]);
  protected readonly fetchedDays = signal<string[]>([]);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly selectedUsers = signal<string[]>([]);
  protected readonly selectedModels = signal<string[]>([]);

  protected readonly userSearch = signal('');
  protected readonly modelSearch = signal('');

  protected readonly savedFilters = signal<SavedFilter[]>([]);
  protected readonly newFilterName = signal('');

  protected readonly sortKey = signal<SortKey>('total');
  protected readonly sortAsc = signal(false);

  protected readonly topUsersN = 15;
  protected readonly topUsersTimeN = 10;
  protected readonly topModelsN = 7;

  protected readonly chartScheme = 'cool' as any;

  // Chart-local date sub-range for the "Credits per day, by model" chart.
  // Defaults to the trailing `byModelPageSize` days of the global range
  // whenever it changes (see effect in constructor).
  protected readonly byModelPageSize = 5;
  protected readonly byModelFrom = signal<string>('');
  protected readonly byModelTo = signal<string>('');

  // Models the user has hidden via the custom toggleable legend on the
  // "Credits per day, by model" chart.
  protected readonly hiddenModels = signal<Set<string>>(new Set());

  // Users the user has hidden via the toggleable legend on the
  // "User credit usage over time" line chart.
  protected readonly hiddenUsers = signal<Set<string>>(new Set());

  protected readonly allUsers = computed(() =>
    Array.from(new Set(this.records().map(r => r.user))).sort(),
  );
  protected readonly allModels = computed(() =>
    Array.from(new Set(this.records().map(r => r.model))).sort(),
  );

  protected readonly visibleUsers = computed(() => {
    const q = this.userSearch().trim().toLowerCase();
    if (!q) return this.allUsers();
    return this.allUsers().filter(u => u.toLowerCase().includes(q));
  });
  protected readonly visibleModels = computed(() => {
    const q = this.modelSearch().trim().toLowerCase();
    if (!q) return this.allModels();
    return this.allModels().filter(m => m.toLowerCase().includes(q));
  });

  protected readonly filtered = computed<MetricRecord[]>(() => {
    const us = new Set(this.selectedUsers());
    const ms = new Set(this.selectedModels());
    return this.records().filter(r =>
      (us.size === 0 || us.has(r.user)) &&
      (ms.size === 0 || ms.has(r.model)),
    );
  });

  protected readonly creditsPerDay = computed<TimeSeries[]>(() => {
    const map = new Map<string, number>();
    for (const r of this.filtered()) {
      map.set(r.date, (map.get(r.date) ?? 0) + r.credits);
    }
    const series = Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, value]) => ({ name: new Date(name), value: round(value) }));
    return [{ name: 'Total Credits', series }];
  });

  protected readonly stackedByModel = computed(() => {
    const totalsByModel = new Map<string, number>();
    for (const r of this.filtered()) {
      totalsByModel.set(r.model, (totalsByModel.get(r.model) ?? 0) + r.credits);
    }
    const topModels = new Set(
      [...totalsByModel.entries()]
        .sort(([, a], [, b]) => b - a)
        .slice(0, this.topModelsN)
        .map(([m]) => m),
    );
    const dayMap = new Map<string, Map<string, number>>();
    for (const r of this.filtered()) {
      const bucket = topModels.has(r.model) ? r.model : 'Other';
      let inner = dayMap.get(r.date);
      if (!inner) { inner = new Map(); dayMap.set(r.date, inner); }
      inner.set(bucket, (inner.get(bucket) ?? 0) + r.credits);
    }
    const days = [...dayMap.keys()].sort();
    return days.map(day => ({
      name: day,
      series: [...(dayMap.get(day) ?? new Map())].map(([name, value]) => ({
        name, value: round(value),
      })),
    }));
  });

  protected readonly leaderboard = computed<LeaderRow[]>(() => {
    const map = new Map<string, { total: number; days: Set<string> }>();
    for (const r of this.filtered()) {
      let entry = map.get(r.user);
      if (!entry) { entry = { total: 0, days: new Set() }; map.set(r.user, entry); }
      entry.total += r.credits;
      entry.days.add(r.date);
    }
    const rows: LeaderRow[] = [...map.entries()].map(([user, e]) => ({
      user, total: round(e.total), activeDays: e.days.size,
    }));
    const k = this.sortKey();
    const dir = this.sortAsc() ? 1 : -1;
    rows.sort((a, b) => {
      const av = a[k]; const bv = b[k];
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
      return String(av).localeCompare(String(bv)) * dir;
    });
    return rows;
  });

  protected readonly distribution = computed<SeriesPoint[]>(() =>
    this.leaderboard().slice(0, this.topUsersN)
      .map(r => ({ name: r.user, value: r.total })),
  );

  protected readonly creditsByModel = computed<SeriesPoint[]>(() => {
    const map = new Map<string, number>();
    for (const r of this.filtered()) {
      map.set(r.model, (map.get(r.model) ?? 0) + r.credits);
    }
    return [...map.entries()]
      .map(([name, value]) => ({ name, value: round(value) }))
      .sort((a, b) => b.value - a.value);
  });

  protected readonly modelUsageOverTime = computed<TimeSeries[]>(() => {
    const data = this.filtered();

    const totalsByModel = new Map<string, number>();
    for (const r of data) {
      totalsByModel.set(r.model, (totalsByModel.get(r.model) ?? 0) + r.credits);
    }
    const topModels = new Set(
      [...totalsByModel.entries()]
        .sort(([, a], [, b]) => b - a)
        .slice(0, this.topModelsN)
        .map(([m]) => m),
    );

    const byModel = new Map<string, Map<string, number>>();
    const allDays = new Set<string>();
    for (const r of data) {
      const bucket = topModels.has(r.model) ? r.model : 'Other';
      let inner = byModel.get(bucket);
      if (!inner) { inner = new Map(); byModel.set(bucket, inner); }
      inner.set(r.date, (inner.get(r.date) ?? 0) + r.credits);
      allDays.add(r.date);
    }
    const sortedDays = [...allDays].sort();
    return [...byModel.entries()].map(([name, dayMap]) => ({
      name,
      series: sortedDays.map(d => ({ name: new Date(d), value: round(dayMap.get(d) ?? 0) })),
    }));
  });

  // Per-day-per-user series for the "User credit usage over time" line
  // chart. Uses the global filter and follows the top-N + Other pattern of
  // modelUsageOverTime so the legend stays manageable. Series are returned
  // sorted by total credits descending (Other always last) so the rendered
  // legend mirrors that order.
  protected readonly userUsageOverTime = computed<TimeSeries[]>(() => {
    const data = this.filtered();

    const totalsByUser = new Map<string, number>();
    for (const r of data) {
      totalsByUser.set(r.user, (totalsByUser.get(r.user) ?? 0) + r.credits);
    }
    const topUsers = new Set(
      [...totalsByUser.entries()]
        .sort(([, a], [, b]) => b - a)
        .slice(0, this.topUsersTimeN)
        .map(([u]) => u),
    );

    const byUser = new Map<string, Map<string, number>>();
    const bucketTotals = new Map<string, number>();
    const allDays = new Set<string>();
    for (const r of data) {
      const bucket = topUsers.has(r.user) ? r.user : 'Other';
      let inner = byUser.get(bucket);
      if (!inner) { inner = new Map(); byUser.set(bucket, inner); }
      inner.set(r.date, (inner.get(r.date) ?? 0) + r.credits);
      bucketTotals.set(bucket, (bucketTotals.get(bucket) ?? 0) + r.credits);
      allDays.add(r.date);
    }
    const sortedDays = [...allDays].sort();
    return [...byUser.entries()]
      .sort(([na, ma], [nb, mb]) => {
        if (na === 'Other') return 1;
        if (nb === 'Other') return -1;
        return (bucketTotals.get(nb) ?? 0) - (bucketTotals.get(na) ?? 0);
      })
      .map(([name, dayMap]) => ({
        name,
        series: sortedDays.map(d => ({ name: new Date(d), value: round(dayMap.get(d) ?? 0) })),
      }));
  });

  // Stable color assignment for the user line chart. Colors are keyed by
  // bucket name (top users + 'Other'), so toggling the legend keeps each
  // user's line on the same colour. Order follows the descending-total order
  // produced by userUsageOverTime so the palette stays in sync with the legend.
  protected readonly userColorMap = computed<Map<string, string>>(() => {
    const map = new Map<string, string>();
    const buckets = this.userUsageOverTime().map(s => s.name);
    let i = 0;
    for (const name of buckets) {
      if (name === 'Other') continue;
      map.set(name, App.PALETTE[i % App.PALETTE.length]);
      i++;
    }
    map.set('Other', App.OTHER_COLOR);
    return map;
  });

  protected readonly userCustomColors = computed(() =>
    [...this.userColorMap().entries()].map(([name, value]) => ({ name, value })),
  );

  // Legend chips for the user line chart, in the same descending-total order
  // as the underlying series (Other last).
  protected readonly userUsageLegendItems = computed<{ name: string; color: string }[]>(() => {
    const colors = this.userColorMap();
    return this.userUsageOverTime().map(s => ({
      name: s.name,
      color: colors.get(s.name) ?? App.OTHER_COLOR,
    }));
  });

  // Series actually fed into the chart, with hidden buckets removed.
  protected readonly userUsageDisplay = computed<TimeSeries[]>(() => {
    const hidden = this.hiddenUsers();
    return this.userUsageOverTime().filter(s => !hidden.has(s.name));
  });

  // Stable color assignment for the model bar chart, so toggling the
  // legend (or sub-range) does not reshuffle bar colors.
  protected readonly modelColorMap = computed<Map<string, string>>(() => {
    const names = [...this.allModels()].sort();
    const map = new Map<string, string>();
    names.forEach((n, i) => map.set(n, App.PALETTE[i % App.PALETTE.length]));
    map.set('Other', App.OTHER_COLOR);
    return map;
  });

  // ngx-charts customColors input shape: [{ name, value }].
  protected readonly modelCustomColors = computed(() =>
    [...this.modelColorMap().entries()].map(([name, value]) => ({ name, value })),
  );

  // Days that fall inside the chart-local sub-range, before any legend
  // toggling. Drives both the legend chip list and the rendered chart.
  private readonly stackedByModelInRange = computed(() => {
    const all = this.stackedByModel();
    const f = this.byModelFrom();
    const t = this.byModelTo();
    return all.filter(d => (!f || d.name >= f) && (!t || d.name <= t));
  });

  protected readonly stackedByModelLegendItems = computed<{ name: string; color: string }[]>(() => {
    const names = new Set<string>();
    for (const d of this.stackedByModelInRange()) {
      for (const s of d.series) names.add(s.name);
    }
    const colors = this.modelColorMap();
    return [...names].sort().map(name => ({
      name,
      color: colors.get(name) ?? App.OTHER_COLOR,
    }));
  });

  protected readonly stackedByModelDisplay = computed(() => {
    const hidden = this.hiddenModels();
    return this.stackedByModelInRange().map(d => ({
      name: d.name,
      series: d.series.filter(s => !hidden.has(s.name)),
    }));
  });

  protected readonly totalCredits = computed<number>(() => {
    let sum = 0;
    for (const r of this.filtered()) sum += r.credits;
    return round(sum);
  });

  protected readonly rangeDays = computed<number>(() => {
    const f = this.from(); const t = this.to();
    if (!f || !t) return 0;
    const [fy, fm, fd] = ymd(f);
    const [ty, tm, td] = ymd(t);
    const ms = Date.UTC(ty, tm, td) - Date.UTC(fy, fm, fd);
    const days = Math.floor(ms / 86_400_000) + 1;
    return days > 0 ? days : 0;
  });

  protected readonly averageCreditsPerDay = computed<number>(() => {
    const days = this.rangeDays();
    if (days <= 0) return 0;
    return round(this.totalCredits() / days);
  });

  constructor() {
    this.restore();
    effect(() => {
      const snap = {
        preset: this.preset(),
        from: this.from(),
        to: this.to(),
        selectedUsers: this.selectedUsers(),
        selectedModels: this.selectedModels(),
        userSearch: this.userSearch(),
        modelSearch: this.modelSearch(),
      };
      if (!this.hydrated) return;
      try { localStorage.setItem(App.STORAGE_KEY, JSON.stringify(snap)); } catch {}
    });
    // Snap the chart-local sub-range to the trailing `byModelPageSize` days of
    // the global range whenever the global range changes. Once the user pages
    // or narrows the range manually it sticks until the global range moves.
    effect(() => {
      const f = this.from();
      const t = this.to();
      if (!f || !t) { this.byModelFrom.set(''); this.byModelTo.set(''); return; }
      const window = this.defaultByModelWindow(f, t);
      this.byModelFrom.set(window.from);
      this.byModelTo.set(window.to);
    });
  }

  private defaultByModelWindow(globalFrom: string, globalTo: string): { from: string; to: string } {
    const candidate = addDays(globalTo, -(this.byModelPageSize - 1));
    const from = candidate < globalFrom ? globalFrom : candidate;
    return { from, to: globalTo };
  }

  async ngOnInit(): Promise<void> {
    try {
      const t = await firstValueFrom(this.api.today());
      this.today.set(t.today);
      const yesterday = addDays(t.today, -1);
      this.maxTo.set(yesterday);
      const restored = !!(this.from() && this.to());
      if (restored) await this.refresh();
      else this.applyPreset('7');
    } catch {
      this.error.set('Failed to contact backend. Is it running on port 5030?');
    } finally {
      this.hydrated = true;
    }
  }

  private restore(): void {
    try {
      const raw = localStorage.getItem(App.STORAGE_KEY);
      if (raw) {
        const s = JSON.parse(raw);
        if (s.preset === '7' || s.preset === '30' || s.preset === '90' || s.preset === 'custom') this.preset.set(s.preset);
        if (typeof s.from === 'string') this.from.set(s.from);
        if (typeof s.to === 'string') this.to.set(s.to);
        if (Array.isArray(s.selectedUsers)) this.selectedUsers.set(s.selectedUsers.filter((x: unknown) => typeof x === 'string'));
        if (Array.isArray(s.selectedModels)) this.selectedModels.set(s.selectedModels.filter((x: unknown) => typeof x === 'string'));
        if (typeof s.userSearch === 'string') this.userSearch.set(s.userSearch);
        if (typeof s.modelSearch === 'string') this.modelSearch.set(s.modelSearch);
      }
    } catch { /* ignore corrupt storage */ }
    try {
      const raw = localStorage.getItem(App.SAVED_FILTERS_KEY);
      if (!raw) return;
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return;
      const cleaned: SavedFilter[] = [];
      for (const f of arr) {
        if (f && typeof f.name === 'string' && Array.isArray(f.users) && Array.isArray(f.models)) {
          cleaned.push({
            name: f.name,
            users: f.users.filter((x: unknown) => typeof x === 'string'),
            models: f.models.filter((x: unknown) => typeof x === 'string'),
          });
        }
      }
      this.savedFilters.set(cleaned);
    } catch { /* ignore corrupt storage */ }
  }

  private persistSavedFilters(): void {
    try { localStorage.setItem(App.SAVED_FILTERS_KEY, JSON.stringify(this.savedFilters())); } catch {}
  }

  protected saveCurrentFilter(): void {
    const name = this.newFilterName().trim();
    if (!name) return;
    const next = this.savedFilters().filter(f => f.name !== name);
    next.push({ name, users: [...this.selectedUsers()], models: [...this.selectedModels()] });
    next.sort((a, b) => a.name.localeCompare(b.name));
    this.savedFilters.set(next);
    this.newFilterName.set('');
    this.persistSavedFilters();
  }

  protected applySavedFilter(name: string): void {
    const f = this.savedFilters().find(x => x.name === name);
    if (!f) return;
    this.selectedUsers.set([...f.users]);
    this.selectedModels.set([...f.models]);
  }

  protected deleteSavedFilter(name: string): void {
    this.savedFilters.set(this.savedFilters().filter(f => f.name !== name));
    this.persistSavedFilters();
  }

  protected resetFilters(): void {
    this.selectedUsers.set([]);
    this.selectedModels.set([]);
    this.userSearch.set('');
    this.modelSearch.set('');
    try { localStorage.removeItem(App.STORAGE_KEY); } catch {}
    this.applyPreset('7');
  }

  protected applyPreset(p: Preset): void {
    this.preset.set(p);
    if (p === 'custom') return;
    const days = Number(p);
    const to = this.maxTo();
    const from = addDays(to, -(days - 1));
    this.from.set(from);
    this.to.set(to);
    void this.refresh();
  }

  protected onCustomChange(): void {
    if (this.preset() !== 'custom') this.preset.set('custom');
    if (this.from() && this.to()) void this.refresh();
  }

  protected toggleSelection(list: 'users' | 'models', value: string, checked: boolean): void {
    const sig = list === 'users' ? this.selectedUsers : this.selectedModels;
    const next = new Set(sig());
    if (checked) next.add(value); else next.delete(value);
    sig.set([...next]);
  }

  protected clearSelection(list: 'users' | 'models'): void {
    (list === 'users' ? this.selectedUsers : this.selectedModels).set([]);
  }

  protected toggleModel(name: string): void {
    const next = new Set(this.hiddenModels());
    if (next.has(name)) next.delete(name); else next.add(name);
    this.hiddenModels.set(next);
  }

  protected showAllModels(): void {
    if (this.hiddenModels().size === 0) return;
    this.hiddenModels.set(new Set());
  }

  protected toggleUser(name: string): void {
    const next = new Set(this.hiddenUsers());
    if (next.has(name)) next.delete(name); else next.add(name);
    this.hiddenUsers.set(next);
  }

  protected showAllUsers(): void {
    if (this.hiddenUsers().size === 0) return;
    this.hiddenUsers.set(new Set());
  }

  protected resetByModelRange(): void {
    const f = this.from(); const t = this.to();
    if (!f || !t) return;
    const w = this.defaultByModelWindow(f, t);
    this.byModelFrom.set(w.from);
    this.byModelTo.set(w.to);
  }

  // Shift the chart-local window by `byModelPageSize` days while preserving
  // its current size. `direction` is -1 for previous, 1 for next. The window
  // is clamped to the global range.
  protected pageByModel(direction: -1 | 1): void {
    const gFrom = this.from(); const gTo = this.to();
    const cFrom = this.byModelFrom(); const cTo = this.byModelTo();
    if (!gFrom || !gTo || !cFrom || !cTo) return;
    const span = daysBetween(cFrom, cTo);
    const step = this.byModelPageSize * direction;
    let nextFrom = addDays(cFrom, step);
    let nextTo = addDays(nextFrom, span);
    if (nextFrom < gFrom) { nextFrom = gFrom; nextTo = clampDate(addDays(nextFrom, span), gFrom, gTo); }
    if (nextTo > gTo)     { nextTo = gTo;   nextFrom = clampDate(addDays(nextTo, -span), gFrom, gTo); }
    this.byModelFrom.set(nextFrom);
    this.byModelTo.set(nextTo);
  }

  protected canPageByModel(direction: -1 | 1): boolean {
    const gFrom = this.from(); const gTo = this.to();
    const cFrom = this.byModelFrom(); const cTo = this.byModelTo();
    if (!gFrom || !gTo || !cFrom || !cTo) return false;
    return direction === -1 ? cFrom > gFrom : cTo < gTo;
  }

  protected setSort(k: SortKey): void {
    if (this.sortKey() === k) this.sortAsc.set(!this.sortAsc());
    else { this.sortKey.set(k); this.sortAsc.set(k === 'user'); }
  }

  protected async refresh(): Promise<void> {
    if (!this.from() || !this.to()) return;
    this.loading.set(true);
    this.error.set(null);
    try {
      const res = await firstValueFrom(this.api.metrics(this.from(), this.to()));
      this.records.set(res.records);
      this.cachedDays.set(res.cachedDays);
      this.fetchedDays.set(res.fetchedDays);
    } catch (e: any) {
      this.error.set(e?.error?.error ?? e?.message ?? 'Failed to load metrics.');
      this.records.set([]);
    } finally {
      this.loading.set(false);
    }
  }
}

function round(n: number): number { return Math.round(n * 100) / 100; }

function addDays(yyyyMmDd: string, delta: number): string {
  const [y, m, d] = yyyyMmDd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

function ymd(yyyyMmDd: string): [number, number, number] {
  const [y, m, d] = yyyyMmDd.split('-').map(Number);
  return [y, m - 1, d];
}

function daysBetween(fromYmd: string, toYmd: string): number {
  const [fy, fm, fd] = ymd(fromYmd);
  const [ty, tm, td] = ymd(toYmd);
  return Math.round((Date.UTC(ty, tm, td) - Date.UTC(fy, fm, fd)) / 86_400_000);
}

function clampDate(yyyyMmDd: string, min: string, max: string): string {
  if (yyyyMmDd < min) return min;
  if (yyyyMmDd > max) return max;
  return yyyyMmDd;
}
