using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Web;
using AugmentMetrics.Api.Models;
using Microsoft.Extensions.Options;

namespace AugmentMetrics.Api.Services;

public sealed class AugmentApiClient : IAugmentApiClient
{
    private const string Path = "/analytics/v0/credit-usage-by-user";
    private const int PageSize = 500;

    private readonly HttpClient _http;
    private readonly AugmentOptions _options;
    private readonly ILogger<AugmentApiClient> _logger;

    public AugmentApiClient(HttpClient http, IOptions<AugmentOptions> options, ILogger<AugmentApiClient> logger)
    {
        _http = http;
        _options = options.Value;
        _logger = logger;
        _http.BaseAddress = new Uri(_options.ApiBaseUrl);
    }

    public async Task<IReadOnlyList<MetricRecord>> FetchRangeAsync(string fromInclusive, string toInclusive, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(_options.ApiToken))
            throw new InvalidOperationException("Augment API token is not configured (set Augment:ApiToken).");

        var results = new List<MetricRecord>();
        string? cursor = null;
        var page = 0;

        while (true)
        {
            ct.ThrowIfCancellationRequested();
            page++;

            var url = BuildUrl(fromInclusive, toInclusive, cursor);
            using var req = new HttpRequestMessage(HttpMethod.Get, url);
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _options.ApiToken);

            using var res = await _http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
            _logger.LogInformation("Augment API call {Url} -> {Status} (page {Page})", url, (int)res.StatusCode, page);

            if (!res.IsSuccessStatusCode)
            {
                var body = await res.Content.ReadAsStringAsync(ct);
                throw new HttpRequestException($"Augment API {((int)res.StatusCode)}: {body}");
            }

            var payload = await res.Content.ReadFromJsonAsync<AugmentApiResponse>(cancellationToken: ct)
                ?? throw new InvalidOperationException("Empty response from Augment API.");

            foreach (var r in payload.Records)
            {
                var user = !string.IsNullOrWhiteSpace(r.UserEmail) ? r.UserEmail! : (r.ServiceAccountName ?? "unknown");
                var isServiceAccount = string.IsNullOrWhiteSpace(r.UserEmail) && !string.IsNullOrWhiteSpace(r.ServiceAccountName);
                results.Add(new MetricRecord(user, isServiceAccount, r.Date, r.ModelName, r.Credits));
            }

            if (payload.Pagination is null || !payload.Pagination.HasMore || string.IsNullOrEmpty(payload.Pagination.NextCursor))
                break;

            cursor = payload.Pagination.NextCursor;
        }

        _logger.LogInformation("Augment API range {From}..{To} returned {Count} records across {Pages} page(s)",
            fromInclusive, toInclusive, results.Count, page);
        return results;
    }

    private static string BuildUrl(string from, string to, string? cursor)
    {
        var qs = HttpUtility.ParseQueryString(string.Empty);
        qs["start_date"] = from;
        qs["end_date"] = to;
        qs["by_date"] = "true";
        qs["by_model"] = "true";
        qs["page_size"] = PageSize.ToString();
        if (!string.IsNullOrEmpty(cursor)) qs["cursor"] = cursor;
        return $"{Path}?{qs}";
    }
}
