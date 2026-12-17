using System.Net.Sockets;
using CacheRing.Core;
using StackExchange.Redis;

namespace CacheRing.Api;

/// <summary>
/// A cache node backed by one Redis server. Entries are hashes with a version (v) and data (d).
/// The container runs a small loop that waits for a connection on <see cref="StartPort"/>
/// after Redis exits and then starts it again (see docker-compose.yml).
/// </summary>
public sealed class RedisCacheNode : ICacheNode, IAsyncDisposable
{
    private const int StartPort = 7000;

    private const string SetIfNewer = """
        local current = redis.call('HGET', KEYS[1], 'v')
        if current and tonumber(current) >= tonumber(ARGV[1]) then return 0 end
        redis.call('HSET', KEYS[1], 'v', ARGV[1], 'd', ARGV[2])
        return 1
        """;

    private static readonly RedisValue[] Fields = ["v", "d"];

    private readonly string _host;
    private readonly ConnectionMultiplexer _redis;
    private readonly IDatabase _db;

    private RedisCacheNode(string id, string host, ConnectionMultiplexer redis)
    {
        (Id, _host, _redis) = (id, host, redis);
        _db = redis.GetDatabase();
    }

    public string Id { get; }

    public static async Task<RedisCacheNode> ConnectAsync(string id, string host)
    {
        var options = new ConfigurationOptions
        {
            EndPoints = { host },
            AllowAdmin = true, // SHUTDOWN
            AbortOnConnectFail = false,
            ConnectTimeout = 500,
            AsyncTimeout = 400,
            // A cache should fail fast and let the caller go to the database, not queue.
            BacklogPolicy = BacklogPolicy.FailFast,
            ReconnectRetryPolicy = new LinearRetry(250),
            HeartbeatInterval = TimeSpan.FromMilliseconds(250),
        };
        return new RedisCacheNode(id, host, await ConnectionMultiplexer.ConnectAsync(options));
    }

    public Task<CacheEntry?> GetAsync(string key) => RunAsync(async () =>
    {
        var values = await _db.HashGetAsync(key, Fields);
        return values[0].IsNull ? null : new CacheEntry(values[1]!, (long)values[0]);
    });

    public Task SetIfNewerAsync(string key, CacheEntry entry) =>
        RunAsync(() => _db.ScriptEvaluateAsync(SetIfNewer, [key], [entry.Version, entry.Value]));

    public Task<bool[]> ExistsAsync(IReadOnlyList<string> keys) =>
        RunAsync(() => Task.WhenAll(keys.Select(k => _db.KeyExistsAsync(k))));

    public Task DeleteAsync(IReadOnlyList<string> keys) =>
        RunAsync(() => _db.KeyDeleteAsync([.. keys.Select(k => (RedisKey)k)]));

    public Task FlushAsync() => RunAsync(() => _db.ExecuteAsync("FLUSHDB"));

    public Task PingAsync() => RunAsync(() => _db.PingAsync());

    public Task CrashAsync() => Task.Run(() =>
    {
        try { _redis.GetServers()[0].Shutdown(ShutdownMode.Never); }
        catch (Exception e) when (IsUnavailable(e)) { } // the connection drops, or it was already gone
    });

    public async Task StartAsync()
    {
        using var client = new TcpClient();
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(1));
        try { await client.ConnectAsync(_host, StartPort, timeout.Token); }
        catch (Exception e) when (e is SocketException or OperationCanceledException)
        {
            throw new ClusterException(
                $"{Id}'s container isn't running. Start it with: docker compose start {Id.ToLowerInvariant()}");
        }
    }

    public ValueTask DisposeAsync() => _redis.DisposeAsync();

    private async Task<T> RunAsync<T>(Func<Task<T>> command)
    {
        try { return await command(); }
        catch (Exception e) when (IsUnavailable(e)) { throw new NodeUnavailableException(Id, e); }
    }

    private static bool IsUnavailable(Exception e) => e is RedisException or TimeoutException or ObjectDisposedException;
}
