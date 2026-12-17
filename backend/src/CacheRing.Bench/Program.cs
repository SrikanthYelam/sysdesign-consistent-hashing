using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net.Http.Json;
using System.Text.Json;

// What happens to the database when one of four cache nodes dies?
// For each strategy: warm the cache, send reads at a fixed rate, kill Node-B after
// 5 seconds, and watch for another 15.

const int KillAt = 5;
const int Duration = 20;
const int TicksPerSecond = 100;
const double RecoveredHitRate = 0.95;

var rate = Setting("RATE", 2000);
var keyCount = Math.Clamp(Setting("KEYS", 5000), 1, 20_000); // rows seeded by the API
var runs = Setting("RUNS", 3);
using var http = new HttpClient(new SocketsHttpHandler { MaxConnectionsPerServer = 512 })
{
    BaseAddress = new Uri(Environment.GetEnvironmentVariable("API_URL") ?? "http://localhost:8093/api/cluster/"),
    Timeout = TimeSpan.FromSeconds(10),
};

await WaitForApiAsync();
Console.WriteLine($"{rate} reads/s over {keyCount} keys, 4 nodes, 64 vnodes, 1 copy per key. Node-B is killed at second {KillAt}.");
var summaries = new Dictionary<string, List<Summary>> { ["ring"] = [], ["modulo"] = [] };
for (var run = 1; run <= runs; run++)
{
    foreach (var mode in summaries.Keys)
    {
        var seconds = await MeasureAsync(mode, seed: run);
        summaries[mode].Add(Summarize(seconds));
        if (run == 1) PrintTimeline(mode, seconds);
    }
}

Console.WriteLine($"\nMedian of {runs} run(s), from the crash to the end");
Console.WriteLine($"{"",-34}{"ring",10}{"modulo",10}");
Row("Lowest hit rate in one second", s => s.LowestHitRate, "0.0%");
Row("Seconds until hit rate is 95%", s => s.SecondsToRecover, "0");
Row("Database reads", s => s.DatabaseReads, "#,0");
Row("Peak database reads per second", s => s.PeakDatabaseReads, "#,0");
Row("Worst p99 latency (ms)", s => s.WorstP99, "0.0");
Row("Failed requests", s => s.Failed, "0");
await PostAsync("reset");
await http.PutAsJsonAsync("mode", new { mode = "ring" });

async Task<Second[]> MeasureAsync(string mode, int seed)
{
    await PostAsync("reset");
    (await http.PutAsJsonAsync("mode", new { mode })).EnsureSuccessStatusCode();
    await PostAsync("nodes");
    (await http.PutAsJsonAsync("vnodes", new { count = 64, continuing = false })).EnsureSuccessStatusCode();
    await Parallel.ForAsync(1, keyCount + 1, new ParallelOptions { MaxDegreeOfParallelism = 64 },
        async (i, _) => await ReadAsync(i));

    var seconds = Enumerable.Range(0, Duration).Select(_ => new Second()).ToArray();
    var random = new Random(seed);
    var pending = new List<Task>(rate * Duration);
    var clock = Stopwatch.StartNew();
    Task? kill = null;
    for (var tick = 0; tick < Duration * TicksPerSecond; tick++)
    {
        var due = TimeSpan.FromSeconds((double)tick / TicksPerSecond) - clock.Elapsed;
        if (due > TimeSpan.Zero) await Task.Delay(due);
        if (tick == KillAt * TicksPerSecond) kill = PostAsync("nodes/Node-B/crash");
        // Open loop: send on schedule even if earlier reads are slow, as real traffic would.
        var second = seconds[tick / TicksPerSecond];
        var count = rate * (tick + 1) / TicksPerSecond - rate * tick / TicksPerSecond;
        for (var i = 0; i < count; i++) pending.Add(RecordAsync(second, random.Next(1, keyCount + 1)));
    }
    await Task.WhenAll(pending);
    await kill!;
    return seconds;
}

async Task RecordAsync(Second second, int key)
{
    var started = Stopwatch.GetTimestamp();
    try
    {
        if (await ReadAsync(key) == "hit") Interlocked.Increment(ref second.Hits);
        else Interlocked.Increment(ref second.DatabaseReads);
        second.Latencies.Enqueue(Stopwatch.GetElapsedTime(started).TotalMilliseconds);
    }
    catch (Exception e) when (e is HttpRequestException or TaskCanceledException)
    {
        Interlocked.Increment(ref second.Failed);
    }
}

async Task<string> ReadAsync(int key)
{
    var body = await http.GetFromJsonAsync<JsonElement>($"cache?key=loadtest:{key}");
    return body.GetProperty("result").GetProperty("outcome").GetString()!;
}

async Task PostAsync(string path) => (await http.PostAsync(path, null)).EnsureSuccessStatusCode();

async Task WaitForApiAsync()
{
    for (var attempt = 0; ; attempt++)
    {
        try
        {
            (await http.GetAsync("")).EnsureSuccessStatusCode();
            return;
        }
        catch (HttpRequestException) when (attempt < 30) { await Task.Delay(1000); }
    }
}

static Summary Summarize(Second[] seconds)
{
    var after = seconds[KillAt..];
    var lastBad = Array.FindLastIndex(after, s => s.HitRate < RecoveredHitRate);
    return new Summary(
        after.Min(s => s.HitRate), lastBad + 1, after.Sum(s => s.DatabaseReads),
        after.Max(s => s.DatabaseReads), after.Max(s => s.Percentile(0.99)), seconds.Sum(s => s.Failed));
}

static void PrintTimeline(string mode, Second[] seconds)
{
    Console.WriteLine($"\n{mode}, run 1\n{"second",8}{"hit rate",10}{"db reads",10}{"p50 ms",9}{"p99 ms",9}");
    for (var i = 0; i < seconds.Length; i++)
    {
        var s = seconds[i];
        Console.WriteLine($"{i,8}{s.HitRate,10:0.0%}{s.DatabaseReads,10:#,0}{s.Percentile(0.5),9:0.0}{s.Percentile(0.99),9:0.0}{(i == KillAt ? "  <- Node-B killed" : "")}");
    }
}

void Row(string label, Func<Summary, double> pick, string format) => Console.WriteLine(
    $"{label,-34}{Median(summaries["ring"], pick).ToString(format),10}{Median(summaries["modulo"], pick).ToString(format),10}");

static double Median(List<Summary> runs, Func<Summary, double> pick) => runs.Select(pick).Order().ElementAt(runs.Count / 2);

static int Setting(string name, int fallback) =>
    int.TryParse(Environment.GetEnvironmentVariable(name), out var value) && value > 0 ? value : fallback;

internal sealed record Summary(
    double LowestHitRate, int SecondsToRecover, int DatabaseReads, int PeakDatabaseReads, double WorstP99, int Failed);

internal sealed class Second
{
    public int Hits, DatabaseReads, Failed;
    public ConcurrentQueue<double> Latencies { get; } = new();
    public double HitRate => Hits + DatabaseReads == 0 ? 0 : (double)Hits / (Hits + DatabaseReads);

    public double Percentile(double p)
    {
        double[] sorted = [.. Latencies.Order()];
        return sorted.Length == 0 ? 0 : sorted[(int)Math.Ceiling(p * sorted.Length) - 1];
    }
}
