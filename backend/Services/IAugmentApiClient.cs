using AugmentMetrics.Api.Models;

namespace AugmentMetrics.Api.Services;

public interface IAugmentApiClient
{
    /// <summary>
    /// Fetches all records for the inclusive UTC date range, walking pagination sequentially.
    /// </summary>
    Task<IReadOnlyList<MetricRecord>> FetchRangeAsync(string fromInclusive, string toInclusive, CancellationToken ct);
}

public sealed class AugmentOptions
{
    public string? ApiToken { get; set; }
    public string ApiBaseUrl { get; set; } = "https://api.augmentcode.com";
}
