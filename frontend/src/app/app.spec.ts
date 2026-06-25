import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';

import { App } from './app';
import { MetricRecord } from './models/metrics';

const SAVED_FILTERS_KEY = 'augment-metrics:saved-filters:v1';
const FILTERS_KEY = 'augment-metrics:filters:v1';

// Node 25 ships an experimental localStorage built-in that fails when no
// --localstorage-file is configured. Replace it with an in-memory shim shared
// by both the app under test and the test code itself.
function installLocalStorageShim(): void {
  const store = new Map<string, string>();
  const shim: Storage = {
    get length() { return store.size; },
    clear() { store.clear(); },
    getItem(key: string) { return store.has(key) ? store.get(key)! : null; },
    key(i: number) { return [...store.keys()][i] ?? null; },
    removeItem(key: string) { store.delete(key); },
    setItem(key: string, value: string) { store.set(key, String(value)); },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true, value: shim, writable: true,
  });
}
installLocalStorageShim();

function makeRecord(date: string, user: string, model: string, credits: number): MetricRecord {
  return { date, user, isServiceAccount: false, model, credits };
}

function createApp() {
  const fixture = TestBed.createComponent(App);
  // Skip detectChanges to bypass ngOnInit + HTTP; we drive signals directly.
  const c = fixture.componentInstance as any;
  return { fixture, c };
}

describe('App', () => {
  beforeEach(async () => {
    localStorage.removeItem(SAVED_FILTERS_KEY);
    localStorage.removeItem(FILTERS_KEY);
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideNoopAnimations(),
      ],
    }).compileComponents();
  });

  afterEach(() => {
    localStorage.removeItem(SAVED_FILTERS_KEY);
    localStorage.removeItem(FILTERS_KEY);
  });

  it('should create the app', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    expect(fixture.componentInstance).toBeTruthy();
    const http = TestBed.inject(HttpTestingController);
    http.expectOne('/api/today').flush({ today: '2026-04-30' });
    await fixture.whenStable();
    http.expectOne(req => req.url === '/api/metrics').flush({ records: [], cachedDays: [], fetchedDays: [] });
    http.verify();
  });

  it('should render the dashboard title', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const http = TestBed.inject(HttpTestingController);
    http.expectOne('/api/today').flush({ today: '2026-04-30' });
    await fixture.whenStable();
    fixture.detectChanges();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('h1')?.textContent).toContain('Augment Metrics');
    http.expectOne(req => req.url === '/api/metrics').flush({ records: [], cachedDays: [], fetchedDays: [] });
    http.verify();
  });
});

describe('App: derived stats', () => {
  beforeEach(async () => {
    localStorage.removeItem(SAVED_FILTERS_KEY);
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideNoopAnimations(),
      ],
    }).compileComponents();
  });

  it('rangeDays returns 0 when from/to are empty', () => {
    const { c } = createApp();
    expect(c.rangeDays()).toBe(0);
  });

  it('rangeDays counts days inclusively', () => {
    const { c } = createApp();
    c.from.set('2026-04-23');
    c.to.set('2026-04-29');
    expect(c.rangeDays()).toBe(7);

    c.to.set('2026-04-23');
    expect(c.rangeDays()).toBe(1);
  });

  it('totalCredits sums credits across filtered records', () => {
    const { c } = createApp();
    c.records.set([
      makeRecord('2026-04-23', 'a@x.com', 'Sonnet', 10),
      makeRecord('2026-04-23', 'b@x.com', 'Opus', 5.5),
      makeRecord('2026-04-24', 'a@x.com', 'Sonnet', 4.5),
    ]);
    expect(c.totalCredits()).toBe(20);
  });

  it('totalCredits respects user/model selection', () => {
    const { c } = createApp();
    c.records.set([
      makeRecord('2026-04-23', 'a@x.com', 'Sonnet', 10),
      makeRecord('2026-04-23', 'b@x.com', 'Opus', 5),
      makeRecord('2026-04-24', 'a@x.com', 'Opus', 3),
    ]);
    c.selectedUsers.set(['a@x.com']);
    expect(c.totalCredits()).toBe(13);
    c.selectedModels.set(['Sonnet']);
    expect(c.totalCredits()).toBe(10);
  });

  it('averageCreditsPerDay = totalCredits / rangeDays', () => {
    const { c } = createApp();
    c.from.set('2026-04-23');
    c.to.set('2026-04-26'); // 4 days
    c.records.set([
      makeRecord('2026-04-23', 'a@x.com', 'Sonnet', 10),
      makeRecord('2026-04-24', 'a@x.com', 'Sonnet', 30),
    ]);
    expect(c.averageCreditsPerDay()).toBe(10); // 40 / 4
  });

  it('averageCreditsPerDay is 0 when range is empty', () => {
    const { c } = createApp();
    c.records.set([makeRecord('2026-04-23', 'a@x.com', 'Sonnet', 10)]);
    expect(c.averageCreditsPerDay()).toBe(0);
  });

  it('modelUsageOverTime reflects user selection (filter parity)', () => {
    const { c } = createApp();
    c.records.set([
      makeRecord('2026-04-23', 'a@x.com', 'Sonnet', 10),
      makeRecord('2026-04-23', 'b@x.com', 'Sonnet', 100),
    ]);
    const beforeUserSel = c.modelUsageOverTime();
    const sonnetSeriesAll = beforeUserSel.find((s: any) => s.name === 'Sonnet');
    expect(sonnetSeriesAll?.series[0].value).toBe(110);

    c.selectedUsers.set(['a@x.com']);
    const afterUserSel = c.modelUsageOverTime();
    const sonnetSeriesA = afterUserSel.find((s: any) => s.name === 'Sonnet');
    expect(sonnetSeriesA?.series[0].value).toBe(10);
  });

  it('creditsPerDay aggregates by date across filtered records', () => {
    const { c } = createApp();
    c.records.set([
      makeRecord('2026-04-23', 'a@x.com', 'Sonnet', 10),
      makeRecord('2026-04-23', 'b@x.com', 'Opus', 5),
      makeRecord('2026-04-24', 'a@x.com', 'Sonnet', 7),
    ]);
    const series = c.creditsPerDay()[0].series;
    expect(series).toEqual([
      { name: new Date('2026-04-23'), value: 15 },
      { name: new Date('2026-04-24'), value: 7 },
    ]);
  });
});


describe('App: saved filters', () => {
  beforeEach(async () => {
    localStorage.removeItem(SAVED_FILTERS_KEY);
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideNoopAnimations(),
      ],
    }).compileComponents();
  });

  afterEach(() => {
    localStorage.removeItem(SAVED_FILTERS_KEY);
  });

  it('saveCurrentFilter persists name + selections to localStorage', () => {
    const { c } = createApp();
    c.selectedUsers.set(['a@x.com', 'b@x.com']);
    c.selectedModels.set(['Sonnet']);
    c.newFilterName.set('  team-a  ');
    c.saveCurrentFilter();

    expect(c.savedFilters()).toEqual([
      { name: 'team-a', users: ['a@x.com', 'b@x.com'], models: ['Sonnet'] },
    ]);
    const raw = localStorage.getItem(SAVED_FILTERS_KEY);
    expect(raw).not.toBeNull();
    expect(JSON.parse(raw!)).toEqual(c.savedFilters());
    expect(c.newFilterName()).toBe('');
  });

  it('saveCurrentFilter ignores empty/whitespace-only names', () => {
    const { c } = createApp();
    c.newFilterName.set('   ');
    c.saveCurrentFilter();
    expect(c.savedFilters()).toEqual([]);
    expect(localStorage.getItem(SAVED_FILTERS_KEY)).toBeNull();
  });

  it('saveCurrentFilter replaces an existing filter with the same name and keeps list sorted', () => {
    const { c } = createApp();
    c.newFilterName.set('zebra');
    c.selectedUsers.set(['z@x.com']);
    c.saveCurrentFilter();

    c.newFilterName.set('alpha');
    c.selectedUsers.set(['a@x.com']);
    c.saveCurrentFilter();

    c.newFilterName.set('zebra');
    c.selectedUsers.set(['z2@x.com']);
    c.saveCurrentFilter();

    const names = c.savedFilters().map((f: any) => f.name);
    expect(names).toEqual(['alpha', 'zebra']);
    const zebra = c.savedFilters().find((f: any) => f.name === 'zebra');
    expect(zebra.users).toEqual(['z2@x.com']);
  });

  it('applySavedFilter sets selectedUsers and selectedModels', () => {
    const { c } = createApp();
    c.savedFilters.set([
      { name: 'team-a', users: ['a@x.com'], models: ['Sonnet'] },
    ]);
    c.selectedUsers.set([]);
    c.selectedModels.set([]);

    c.applySavedFilter('team-a');
    expect(c.selectedUsers()).toEqual(['a@x.com']);
    expect(c.selectedModels()).toEqual(['Sonnet']);
  });

  it('applySavedFilter is a no-op when the name is unknown', () => {
    const { c } = createApp();
    c.selectedUsers.set(['existing@x.com']);
    c.applySavedFilter('does-not-exist');
    expect(c.selectedUsers()).toEqual(['existing@x.com']);
  });

  it('deleteSavedFilter removes the entry and updates localStorage', () => {
    const { c } = createApp();
    c.newFilterName.set('keep');
    c.saveCurrentFilter();
    c.newFilterName.set('drop');
    c.saveCurrentFilter();

    c.deleteSavedFilter('drop');

    const names = c.savedFilters().map((f: any) => f.name);
    expect(names).toEqual(['keep']);
    const raw = JSON.parse(localStorage.getItem(SAVED_FILTERS_KEY)!);
    expect(raw.map((f: any) => f.name)).toEqual(['keep']);
  });

  it('hydrates savedFilters from localStorage on construction', () => {
    localStorage.setItem(
      SAVED_FILTERS_KEY,
      JSON.stringify([
        { name: 'team-x', users: ['x@x.com'], models: [] },
        { name: 'bad', users: 'not-an-array', models: [] },
        null,
      ]),
    );
    const { c } = createApp();
    expect(c.savedFilters()).toEqual([
      { name: 'team-x', users: ['x@x.com'], models: [] },
    ]);
  });

  it('ignores corrupt saved-filter storage without throwing', () => {
    localStorage.setItem(SAVED_FILTERS_KEY, 'not-json');
    expect(() => createApp()).not.toThrow();
  });
});
