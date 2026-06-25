using AugmentMetrics.Api.Models;

namespace AugmentMetrics.Api.Storage;

/// <summary>
/// Storage abstraction for metrics persistence. SQLite is the only implementation today.
/// </summary>
public interface IMetricsStore
{
    Task InitializeAsync(CancellationToken ct);

    Task<IReadOnlyList<string>> GetCollectedDaysAsync(CancellationToken ct);

    Task<IReadOnlyList<string>> GetCollectedDaysInRangeAsync(string fromInclusive, string toInclusive, CancellationToken ct);

    Task<IReadOnlyList<MetricRecord>> QueryAsync(
        string fromInclusive,
        string toInclusive,
        IReadOnlyCollection<string>? users,
        IReadOnlyCollection<string>? models,
        CancellationToken ct);

    Task<IReadOnlyList<string>> GetDistinctUsersAsync(CancellationToken ct);

    Task<IReadOnlyList<string>> GetDistinctModelsAsync(CancellationToken ct);

    /// <summary>
    /// Inserts records and marks days as collected inside a single transaction.
    /// Either both succeed or both roll back.
    /// </summary>
    Task InsertBatchAsync(
        IReadOnlyCollection<string> daysCovered,
        IReadOnlyCollection<MetricRecord> records,
        CancellationToken ct);
}
