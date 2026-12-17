using System.Collections.Concurrent;
using CacheRing.Core;

namespace CacheRing.Tests;

internal sealed class FakeNode(string id) : ICacheNode
{
    public ConcurrentDictionary<string, CacheEntry> Data { get; } = new();
    public bool IsRunning { get; set; } = true;
    public string Id => id;

    public Task<CacheEntry?> GetAsync(string key) => Run(() => Data.GetValueOrDefault(key));

    public Task SetIfNewerAsync(string key, CacheEntry entry) => Run(() =>
        Data.AddOrUpdate(key, entry, (_, old) => entry.Version > old.Version ? entry : old));

    public Task<bool[]> ExistsAsync(IReadOnlyList<string> keys) => Run(() => keys.Select(Data.ContainsKey).ToArray());

    public Task DeleteAsync(IReadOnlyList<string> keys) => Run(() => keys.Count(k => Data.TryRemove(k, out _)));

    public Task FlushAsync() => Run(() =>
    {
        Data.Clear();
        return true;
    });

    public Task PingAsync() => Run(() => true);

    public Task CrashAsync()
    {
        IsRunning = false;
        Data.Clear();
        return Task.CompletedTask;
    }

    public Task StartAsync()
    {
        IsRunning = true;
        return Task.CompletedTask;
    }

    private Task<T> Run<T>(Func<T> action) =>
        IsRunning ? Task.FromResult(action()) : Task.FromException<T>(new NodeUnavailableException(id));
}

internal sealed class FakeOrigin : IOriginStore
{
    private readonly ConcurrentDictionary<string, CacheEntry> _rows = new();
    private int _reads;

    public int Reads => _reads;

    public Task<CacheEntry?> GetAsync(string key)
    {
        Interlocked.Increment(ref _reads);
        return Task.FromResult(_rows.GetValueOrDefault(key));
    }

    public Task<CacheEntry> PutAsync(string key, string value) => Task.FromResult(
        _rows.AddOrUpdate(key, new CacheEntry(value, 1), (_, old) => new CacheEntry(value, old.Version + 1)));

    public Task ResetAsync()
    {
        _rows.Clear();
        return Task.CompletedTask;
    }
}
