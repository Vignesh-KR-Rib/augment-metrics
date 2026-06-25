using System.Threading.Channels;
using AugmentMetrics.Api.Models;

namespace AugmentMetrics.Api.Services;

/// <summary>
/// One write job covering a contiguous sub-range. Days and records are committed atomically.
/// </summary>
public sealed record WriteJob(IReadOnlyList<string> DaysCovered, IReadOnlyList<MetricRecord> Records);

public interface IWriteQueue
{
    /// <summary>Non-blocking enqueue. Returns false if the queue is full.</summary>
    bool TryEnqueue(WriteJob job);

    ChannelReader<WriteJob> Reader { get; }
}

public sealed class WriteQueue : IWriteQueue
{
    private readonly Channel<WriteJob> _channel;
    private readonly ILogger<WriteQueue> _logger;

    public WriteQueue(ILogger<WriteQueue> logger)
    {
        _logger = logger;
        _channel = Channel.CreateBounded<WriteJob>(new BoundedChannelOptions(capacity: 256)
        {
            FullMode = BoundedChannelFullMode.Wait,
            SingleReader = true,
            SingleWriter = false,
        });
    }

    public ChannelReader<WriteJob> Reader => _channel.Reader;

    public bool TryEnqueue(WriteJob job)
    {
        if (_channel.Writer.TryWrite(job))
        {
            _logger.LogInformation("Enqueued write job: {Days} day(s), {Records} record(s)",
                job.DaysCovered.Count, job.Records.Count);
            return true;
        }
        _logger.LogWarning("Write queue full; dropping job for days {Days}", string.Join(',', job.DaysCovered));
        return false;
    }
}
