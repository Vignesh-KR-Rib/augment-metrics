using AugmentMetrics.Api.Storage;

namespace AugmentMetrics.Api.Services;

/// <summary>
/// Single-reader hosted service that drains the write queue. Guarantees SQLite single-writer semantics
/// without blocking request threads. Survives request cancellation: jobs use the application's stopping token.
/// </summary>
public sealed class WriteWorker : BackgroundService
{
    private readonly IWriteQueue _queue;
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly ILogger<WriteWorker> _logger;

    public WriteWorker(IWriteQueue queue, IServiceScopeFactory scopeFactory, ILogger<WriteWorker> logger)
    {
        _queue = queue;
        _scopeFactory = scopeFactory;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        _logger.LogInformation("WriteWorker started");
        await foreach (var job in _queue.Reader.ReadAllAsync(stoppingToken))
        {
            try
            {
                using var scope = _scopeFactory.CreateScope();
                var store = scope.ServiceProvider.GetRequiredService<IMetricsStore>();
                await store.InsertBatchAsync(job.DaysCovered, job.Records, stoppingToken);
                _logger.LogInformation("Background write committed: {Days} day(s), {Records} record(s)",
                    job.DaysCovered.Count, job.Records.Count);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Background write failed for days {Days}; affected days remain uncollected and will be refetched on next request.",
                    string.Join(',', job.DaysCovered));
            }
        }
        _logger.LogInformation("WriteWorker stopping");
    }
}
