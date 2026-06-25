using AugmentMetrics.Api.Models;
using AugmentMetrics.Api.Storage;

namespace AugmentMetrics.Api.Services;

public sealed record MetricsResult(
    IReadOnlyList<MetricRecord> Records,
    IReadOnlyList<string> CachedDays,
    IReadOnlyList<string> FetchedDays);

public interface IMetricsService
{
    Task<MetricsResult> GetMetricsAsync(
        DateOnly fromInclusive,
        DateOnly toInclusive,
        IReadOnlyCollection<string>? users,
        IReadOnlyCollection<string>? models,
        CancellationToken ct);
}

public sealed class MetricsService : IMetricsService
{
    private readonly IMetricsStore _store;
    private readonly IAugmentApiClient _api;
    private readonly IWriteQueue _queue;
    private readonly ILogger<MetricsService> _logger;

    public MetricsService(IMetricsStore store, IAugmentApiClient api, IWriteQueue queue, ILogger<MetricsService> logger)
    {
        _store = store;
        _api = api;
        _queue = queue;
        _logger = logger;
    }

    public async Task<MetricsResult> GetMetricsAsync(
        DateOnly fromInclusive,
        DateOnly toInclusive,
        IReadOnlyCollection<string>? users,
        IReadOnlyCollection<string>? models,
        CancellationToken ct)
    {
        if (toInclusive < fromInclusive)
            throw new ArgumentException("'to' must be on or after 'from'.");

        var fromStr = Format(fromInclusive);
        var toStr = Format(toInclusive);

        // 1. Check SQLite for which days are already cached.
        var cachedDays = (await _store.GetCollectedDaysInRangeAsync(fromStr, toStr, ct)).ToHashSet();
        var allDays = EnumerateDays(fromInclusive, toInclusive).ToList();
        var missingDays = allDays.Where(d => !cachedDays.Contains(d)).ToList();

        if (missingDays.Count == 0)
        {
            _logger.LogInformation("Cache hit for {From}..{To} (all {Count} day(s) cached)", fromStr, toStr, allDays.Count);
            var cachedRecords = await _store.QueryAsync(fromStr, toStr, users, models, ct);
            return new MetricsResult(cachedRecords, allDays, Array.Empty<string>());
        }

        _logger.LogInformation("Cache miss for {From}..{To}: {Missing}/{Total} day(s) missing",
            fromStr, toStr, missingDays.Count, allDays.Count);

        // 2. Group missing days into the smallest enclosing contiguous sub-ranges.
        var subRanges = GroupContiguous(missingDays);

        // 3. Fetch each sub-range from the Augment API (sequential pagination per FR-5).
        var fetchedRecords = new List<MetricRecord>();
        foreach (var (subFrom, subTo, subDays) in subRanges)
        {
            var records = await _api.FetchRangeAsync(subFrom, subTo, ct);
            fetchedRecords.AddRange(records);

            // Enqueue write per sub-range so a partial fetch can still persist what succeeded.
            _queue.TryEnqueue(new WriteJob(subDays, records));
        }

        // 4. Merge cached + freshly fetched, applying user/model filters.
        var merged = await _store.QueryAsync(fromStr, toStr, users, models, ct);
        var fresh = ApplyFilters(fetchedRecords, users, models);
        var combined = new List<MetricRecord>(merged.Count + fresh.Count);
        combined.AddRange(merged);
        combined.AddRange(fresh);
        combined.Sort(static (a, b) =>
        {
            var c = string.CompareOrdinal(a.Date, b.Date);
            if (c != 0) return c;
            c = string.CompareOrdinal(a.User, b.User);
            return c != 0 ? c : string.CompareOrdinal(a.Model, b.Model);
        });

        return new MetricsResult(combined, cachedDays.ToList(), missingDays);
    }

    private static IReadOnlyList<MetricRecord> ApplyFilters(
        IReadOnlyList<MetricRecord> records,
        IReadOnlyCollection<string>? users,
        IReadOnlyCollection<string>? models)
    {
        IEnumerable<MetricRecord> q = records;
        if (users is { Count: > 0 }) q = q.Where(r => users.Contains(r.User));
        if (models is { Count: > 0 }) q = q.Where(r => models.Contains(r.Model));
        return q.ToList();
    }

    private static IEnumerable<string> EnumerateDays(DateOnly from, DateOnly to)
    {
        for (var d = from; d <= to; d = d.AddDays(1)) yield return Format(d);
    }

    private static List<(string From, string To, IReadOnlyList<string> Days)> GroupContiguous(List<string> sortedDays)
    {
        var result = new List<(string, string, IReadOnlyList<string>)>();
        if (sortedDays.Count == 0) return result;

        var current = new List<string> { sortedDays[0] };
        for (var i = 1; i < sortedDays.Count; i++)
        {
            var prev = DateOnly.Parse(sortedDays[i - 1]);
            var curr = DateOnly.Parse(sortedDays[i]);
            if (curr == prev.AddDays(1))
            {
                current.Add(sortedDays[i]);
            }
            else
            {
                result.Add((current[0], current[^1], current));
                current = new List<string> { sortedDays[i] };
            }
        }
        result.Add((current[0], current[^1], current));
        return result;
    }

    private static string Format(DateOnly d) => d.ToString("yyyy-MM-dd");
}
