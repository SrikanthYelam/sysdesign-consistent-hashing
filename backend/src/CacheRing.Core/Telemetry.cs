using System.Collections.Concurrent;

namespace CacheRing.Core;

/// <summary>Rates and latencies cover the last sampled second; hits and misses count from the last reset.</summary>
public sealed record TelemetrySample(
    int ReadsPerSecond, int DatabaseReadsPerSecond, double? P50Ms, double? P99Ms,
    long Hits, long Misses, double? LastDetectionMs);

/// <summary>Thread-safe counters. Call <see cref="Sample"/> once per second, from one thread.</summary>
public sealed class Telemetry
{
    private ConcurrentQueue<double> _latencies = new();
    private long _hits, _misses, _databaseReads, _sampledDatabaseReads;

    /// <summary>From a node's last good health check until it was taken off the ring.</summary>
    public double? LastDetectionMs { get; set; }

    public void RecordRead(Outcome outcome, double latencyMs)
    {
        if (outcome == Outcome.Hit) Interlocked.Increment(ref _hits);
        else Interlocked.Increment(ref _misses);
        _latencies.Enqueue(latencyMs);
    }

    public void RecordDatabaseRead() => Interlocked.Increment(ref _databaseReads);

    public void Reset()
    {
        Interlocked.Exchange(ref _hits, 0);
        Interlocked.Exchange(ref _misses, 0);
        LastDetectionMs = null;
    }

    public TelemetrySample Sample()
    {
        double[] latencies = [.. Interlocked.Exchange(ref _latencies, new())];
        Array.Sort(latencies);
        var databaseReads = Interlocked.Read(ref _databaseReads);
        var sample = new TelemetrySample(
            latencies.Length,
            (int)(databaseReads - _sampledDatabaseReads),
            Percentile(latencies, 0.50),
            Percentile(latencies, 0.99),
            Interlocked.Read(ref _hits),
            Interlocked.Read(ref _misses),
            LastDetectionMs);
        _sampledDatabaseReads = databaseReads;
        return sample;
    }

    private static double? Percentile(double[] sorted, double p) =>
        sorted.Length == 0 ? null : sorted[(int)Math.Ceiling(p * sorted.Length) - 1];
}
