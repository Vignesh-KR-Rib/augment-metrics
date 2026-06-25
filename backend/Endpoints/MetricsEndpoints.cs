using AugmentMetrics.Api.Services;
using AugmentMetrics.Api.Storage;

namespace AugmentMetrics.Api.Endpoints;

public static class MetricsEndpoints
{
    public static IEndpointRouteBuilder MapMetricsEndpoints(this IEndpointRouteBuilder app)
    {
        // Routes are registered at the root of the API host. Under IIS the API
        // is mounted as a sub-application at /api, so PathBase=/api is supplied
        // by AspNetCoreModule and the public URLs end up as /api/today, etc.
        // In dev (Kestrel) the frontend proxy strips the /api prefix.
        var api = app.MapGroup("");

        api.MapGet("/today", () => Results.Ok(new { today = DateTime.UtcNow.ToString("yyyy-MM-dd") }));

        api.MapGet("/manifest", async (IMetricsStore store, CancellationToken ct) =>
        {
            var days = await store.GetCollectedDaysAsync(ct);
            return Results.Ok(new { collectedDays = days });
        });

        api.MapGet("/users", async (IMetricsStore store, CancellationToken ct) =>
            Results.Ok(await store.GetDistinctUsersAsync(ct)));

        api.MapGet("/models", async (IMetricsStore store, CancellationToken ct) =>
            Results.Ok(await store.GetDistinctModelsAsync(ct)));

        api.MapGet("/metrics", async (
            string from,
            string to,
            string? users,
            string? models,
            IMetricsService metrics,
            CancellationToken ct) =>
        {
            if (!DateOnly.TryParseExact(from, "yyyy-MM-dd", out var fromDate))
                return Results.BadRequest(new { error = "Invalid 'from' date; expected YYYY-MM-DD." });
            if (!DateOnly.TryParseExact(to, "yyyy-MM-dd", out var toDate))
                return Results.BadRequest(new { error = "Invalid 'to' date; expected YYYY-MM-DD." });

            var yesterdayUtc = DateOnly.FromDateTime(DateTime.UtcNow).AddDays(-1);
            if (toDate > yesterdayUtc)
                return Results.BadRequest(new { error = "'to' must be on or before yesterday UTC." });
            if (fromDate > toDate)
                return Results.BadRequest(new { error = "'from' must be on or before 'to'." });

            var userList = SplitCsv(users);
            var modelList = SplitCsv(models);

            try
            {
                var result = await metrics.GetMetricsAsync(fromDate, toDate, userList, modelList, ct);
                return Results.Ok(new
                {
                    records = result.Records,
                    cachedDays = result.CachedDays,
                    fetchedDays = result.FetchedDays,
                });
            }
            catch (InvalidOperationException ex)
            {
                return Results.Problem(ex.Message, statusCode: StatusCodes.Status500InternalServerError);
            }
            catch (HttpRequestException ex)
            {
                return Results.Problem(ex.Message, statusCode: StatusCodes.Status502BadGateway);
            }
        });

        return app;
    }

    private static IReadOnlyCollection<string>? SplitCsv(string? csv)
    {
        if (string.IsNullOrWhiteSpace(csv)) return null;
        return csv.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
    }
}
