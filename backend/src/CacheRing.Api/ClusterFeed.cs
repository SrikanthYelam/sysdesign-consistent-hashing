using System.Collections.Concurrent;
using System.Net.ServerSentEvents;
using System.Runtime.CompilerServices;
using System.Threading.Channels;
using CacheRing.Core;

namespace CacheRing.Api;

/// <summary>
/// Live updates for browsers. Each subscriber gets the latest snapshot and telemetry, not
/// every intermediate one, so a slow client can't build up a queue.
/// </summary>
public sealed class ClusterFeed
{
    private readonly Cluster _cluster;
    private readonly ConcurrentDictionary<Channel<bool>, bool> _subscribers = new();
    private volatile TelemetrySample? _telemetry;

    public ClusterFeed(Cluster cluster)
    {
        _cluster = cluster;
        cluster.Changed += Notify;
    }

    public void PublishTelemetry(TelemetrySample sample)
    {
        _telemetry = sample;
        Notify();
    }

    public async IAsyncEnumerable<SseItem<object>> SubscribeAsync([EnumeratorCancellation] CancellationToken stop)
    {
        var wake = Channel.CreateBounded<bool>(new BoundedChannelOptions(1) { FullMode = BoundedChannelFullMode.DropWrite });
        _subscribers[wake] = true;
        wake.Writer.TryWrite(true);
        ClusterSnapshot? sentSnapshot = null;
        TelemetrySample? sentTelemetry = null;
        try
        {
            while (await WaitAsync(wake.Reader, stop))
            {
                wake.Reader.TryRead(out _);
                var snapshot = _cluster.Snapshot;
                if (snapshot != sentSnapshot) yield return new SseItem<object>(sentSnapshot = snapshot, "snapshot");
                if (_telemetry is { } telemetry && !ReferenceEquals(telemetry, sentTelemetry))
                    yield return new SseItem<object>(sentTelemetry = telemetry, "telemetry");
            }
        }
        finally
        {
            _subscribers.TryRemove(wake, out _);
        }
    }

    /// <summary>False when the client has left or the server is stopping.</summary>
    private static async Task<bool> WaitAsync(ChannelReader<bool> reader, CancellationToken stop)
    {
        try { return await reader.WaitToReadAsync(stop); }
        catch (OperationCanceledException) { return false; }
    }

    private void Notify()
    {
        foreach (var subscriber in _subscribers.Keys) subscriber.Writer.TryWrite(true);
    }
}

public sealed class HealthMonitor(Cluster cluster, ILogger<HealthMonitor> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stop)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(500));
        while (await timer.WaitForNextTickAsync(stop))
        {
            try { await cluster.CheckHealthAsync(); }
            catch (Exception e) { logger.LogError(e, "Health check failed"); }
        }
    }
}

public sealed class TelemetrySampler(Cluster cluster, ClusterFeed feed) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stop)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(1));
        while (await timer.WaitForNextTickAsync(stop)) feed.PublishTelemetry(cluster.Telemetry.Sample());
    }
}
