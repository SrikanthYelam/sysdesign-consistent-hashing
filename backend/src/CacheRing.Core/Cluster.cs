using System.Collections.Immutable;
using System.Diagnostics;

namespace CacheRing.Core;

/// <summary>
/// Routes reads and writes to the cache nodes and changes the cluster's shape.
///
/// Commands that change state run one at a time. Reads take no lock: they use the
/// placement current when they start. Values carry database versions and nodes
/// ignore older ones, so a slow read can't overwrite a newer write.
/// At least one node always stays on the ring, so every key has an owner.
/// </summary>
public sealed class Cluster
{
    public const int DefaultVnodes = 12;
    public const int MaxVnodes = 64;
    public const int MaxKeys = 500;
    public const int MaxKeyLength = 64;
    public const int InitialNodes = 3;
    public const int SeedKeys = 40;
    /// <summary>Failed health checks in a row before a node leaves the ring.</summary>
    public const int FailureThreshold = 3;

    private readonly ImmutableSortedDictionary<string, ICacheNode> _pool;
    private readonly IOriginStore _origin;
    private readonly SemaphoreSlim _commands = new(1, 1);
    private readonly Lock _swap = new();
    private readonly Dictionary<string, (int Failures, long LastSuccess)> _health = [];
    private ClusterState? _vnodeGestureStart;
    private volatile View _view;

    private sealed record View(ClusterState State, Placement Placement, ClusterSnapshot Snapshot);

    /// <param name="pool">Every server that could join. The first three form the initial cluster.</param>
    /// <param name="origin">The database behind the cache.</param>
    public Cluster(IEnumerable<ICacheNode> pool, IOriginStore origin)
    {
        _pool = pool.ToImmutableSortedDictionary(n => n.Id, n => n, StringComparer.Ordinal);
        _origin = origin;
        _view = CreateView(ClusterState.Initial(_pool.Keys.Take(InitialNodes)));
    }

    public Telemetry Telemetry { get; } = new();

    public ClusterSnapshot Snapshot => _view.Snapshot;

    /// <summary>Raised after every change. Handlers must not block.</summary>
    public event Action? Changed;

    // ---- Reads and writes -------------------------------------------------

    public async Task<OperationResult> GetAsync(string? rawKey)
    {
        var key = NormalizeKey(rawKey);
        var started = Stopwatch.GetTimestamp();
        var view = _view;
        var quorum = view.State.Replication.ReadQuorum;
        var replicas = ReplicasOf(view, key);

        // Ask every replica. Stop once R have answered and one of them has a value.
        // A miss is only believed after hearing from all that respond, because a node
        // that just took over a range starts out empty.
        var answers = new List<(string Id, CacheEntry? Entry)>(replicas.Count);
        CacheEntry? newest = null;
        await foreach (var read in Task.WhenEach(replicas.Select(id => TryReadAsync(id, key))))
        {
            var (id, answered, entry) = await read;
            if (!answered) continue;
            answers.Add((id, entry));
            if (entry is not null && (newest is null || entry.Version > newest.Version)) newest = entry;
            if (newest is not null && answers.Count >= quorum) break;
        }

        var quorumMet = answers.Count >= quorum;
        Outcome outcome;
        if (quorumMet && newest is not null)
        {
            outcome = Outcome.Hit;
            // Read repair: bring replicas with nothing, or an older version, up to date.
            var stale = answers.Where(a => a.Entry is null || a.Entry.Version < newest.Version);
            await FillAsync(stale.Select(a => a.Id), newest);
        }
        else
        {
            Telemetry.RecordDatabaseRead();
            var stored = await _origin.GetAsync(key);
            outcome = stored is null ? Outcome.Absent : quorumMet ? Outcome.MissRefilled : Outcome.Unreachable;
            if (stored is not null && await FillAsync(answers.Select(a => a.Id), stored)) MarkWarm(key);
        }

        var latency = Stopwatch.GetElapsedTime(started).TotalMilliseconds;
        Telemetry.RecordRead(outcome, latency);
        return new OperationResult(
            "GET", key, Murmur3.Hash(key), replicas[0], outcome, replicas,
            [.. answers.Select(a => a.Id)], quorumMet, latency);

        async Task<bool> FillAsync(IEnumerable<string> ids, CacheEntry entry)
        {
            // If keys moved meanwhile, these may no longer be the right nodes.
            if (_view.Placement != view.Placement) return false;
            return (await Task.WhenAll(ids.Select(id => TrySetAsync(id, key, entry)))).Contains(true);
        }
    }

    /// <summary>Writes to the database first, then to every replica.</summary>
    public Task<IReadOnlyList<OperationResult>> PutAsync(IEnumerable<string> rawKeys) => RunAsync(async () =>
    {
        var keys = rawKeys.Select(NormalizeKey).Distinct().ToList();
        var existing = _view.State.Keys;
        if (existing.Count + keys.Count(k => !existing.ContainsKey(k)) > MaxKeys)
            throw new ClusterException($"The cluster tracks up to {MaxKeys} keys. Reset it to start over.");
        return await WriteAsync(keys);
    });

    private async Task<IReadOnlyList<OperationResult>> WriteAsync(IReadOnlyList<string> keys)
    {
        var view = _view;
        var results = await Task.WhenAll(keys.Select(async key =>
        {
            var started = Stopwatch.GetTimestamp();
            var replicas = ReplicasOf(view, key);
            var entry = await _origin.PutAsync(key, $"{key} written {DateTimeOffset.UtcNow:O}");
            var stored = await Task.WhenAll(replicas.Select(id => TrySetAsync(id, key, entry)));
            string[] acked = [.. replicas.Where((_, i) => stored[i])];
            return new OperationResult(
                "SET", key, Murmur3.Hash(key), replicas[0],
                view.State.Keys.ContainsKey(key) ? Outcome.Updated : Outcome.Stored,
                replicas, acked, acked.Length >= view.State.Replication.WriteQuorum,
                Stopwatch.GetElapsedTime(started).TotalMilliseconds);
        }));
        Update(s => s with { Keys = s.Keys.SetItems(results.Select(r => KeyValuePair.Create(r.Key, r.AckedBy.Count == 0))) });
        return results;
    }

    // ---- Commands ---------------------------------------------------------

    public Task SetModeAsync(RoutingMode mode) => RunAsync(async () =>
    {
        if (mode != _view.State.Mode) await ChangePlacementAsync(s => s with { Mode = mode });
    });

    /// <param name="count">Virtual nodes per server.</param>
    /// <param name="continuing">Part of one slider drag: migration is measured from where it began.</param>
    public Task SetVnodesAsync(int count, bool continuing) => RunAsync(async () =>
    {
        if (count is < 1 or > MaxVnodes)
            throw new ClusterException($"Virtual nodes must be a whole number from 1 to {MaxVnodes}.");
        var current = _view.State;
        if (count == current.Vnodes) return;
        var start = (continuing ? _vnodeGestureStart : null) ?? current;
        await ChangePlacementAsync(
            s => s with { Vnodes = count }, ChangeKind.Vnodes, $"Vnodes {start.Vnodes} → {count}", since: start);
        _vnodeGestureStart = start;
    });

    public Task SetReplicationAsync(Replication r) => RunAsync(async () =>
    {
        if (r.Replicas is < 1 or > InitialNodes)
            throw new ClusterException($"Replicas must be from 1 to {InitialNodes}.");
        if (r.ReadQuorum < 1 || r.ReadQuorum > r.Replicas || r.WriteQuorum < 1 || r.WriteQuorum > r.Replicas)
            throw new ClusterException("Read and write quorums must be from 1 to the number of replicas.");
        var before = _view;
        await CopyKeysAsync(before, CreateView(before.State with { Replication = r }));
        Update(s => s with { Replication = r });
        await DeleteMovedKeysAsync(before, _view);
        await RefreshColdKeysAsync();
    });

    public Task<string> AddNodeAsync() => RunAsync(async () =>
    {
        var spares = _pool.Keys.Where(id => !_view.State.Nodes.ContainsKey(id)).ToList();
        if (spares.Count == 0) throw new ClusterException($"All {_pool.Count} cache servers are already in the cluster.");
        foreach (var id in spares)
        {
            if (!await TryEmptyAsync(id)) continue;
            _health.Remove(id);
            await ChangePlacementAsync(s => s with { Nodes = s.Nodes.Add(id, NodeStatus.Up) }, ChangeKind.Add, $"Added {id}");
            return id;
        }
        throw new ClusterException($"No spare server is running. Tried {string.Join(", ", spares)}.");
    });

    public Task RemoveNodeAsync(string id) => RunAsync(async () =>
    {
        if (RequireMember(id) != NodeStatus.Down) RequireAnotherHealthy(id);
        await ChangePlacementAsync(s => s with { Nodes = s.Nodes.Remove(id) }, ChangeKind.Remove, $"Removed {id}");
        await TryEmptyAsync(id);
    });

    /// <summary>
    /// Kills the process and returns. The node stays on the ring until health checks
    /// notice, exactly as if it had failed by itself.
    /// </summary>
    public Task CrashNodeAsync(string id) => RunAsync(async () =>
    {
        if (RequireMember(id) == NodeStatus.Down) return;
        RequireAnotherHealthy(id);
        await _pool[id].CrashAsync();
    });

    /// <summary>Starts the process again. Health checks put the node back on the ring.</summary>
    public Task RecoverNodeAsync(string id) => RunAsync(async () =>
    {
        if (RequireMember(id) != NodeStatus.Up) await _pool[id].StartAsync();
    });

    /// <summary>Back to the initial nodes, vnodes, replication and keys. Keeps the routing mode.</summary>
    public Task ResetAsync() => RunAsync(async () =>
    {
        await Task.WhenAll(_pool.Keys.Select(RestartAndEmptyAsync));
        await _origin.ResetAsync();
        _health.Clear();
        Telemetry.Reset();
        Update(s => ClusterState.Initial(_pool.Keys.Take(InitialNodes)) with
        {
            Mode = s.Mode,
            PlacementVersion = s.PlacementVersion + 1,
        });
        await WriteAsync(SeedKeyNames());
    });

    // ---- Health -----------------------------------------------------------

    /// <summary>
    /// Pings every member once. One failure makes a node suspect and FailureThreshold in a
    /// row take it off the ring. One success brings it back, emptied first because it may
    /// hold values from before it left.
    /// </summary>
    public async Task CheckHealthAsync()
    {
        var pings = await Task.WhenAll(_view.State.Nodes.Keys.Select(
            async id => (id, ok: await TryAsync(id, n => n.PingAsync()))));
        await RunAsync(async () =>
        {
            foreach (var (id, ok) in pings)
            {
                if (_view.State.Nodes.TryGetValue(id, out var status)) await ApplyHealthAsync(id, status, ok);
            }
        });
    }

    private async Task ApplyHealthAsync(string id, NodeStatus status, bool ok)
    {
        var now = Stopwatch.GetTimestamp();
        if (ok)
        {
            _health[id] = (0, now);
            if (status == NodeStatus.Suspect)
            {
                SetStatus(id, NodeStatus.Up);
                await RefreshColdKeysAsync(); // it may have restarted empty
            }
            else if (status == NodeStatus.Down && await TryEmptyAsync(id))
            {
                await ChangePlacementAsync(
                    s => s with { Nodes = s.Nodes.SetItem(id, NodeStatus.Up) }, ChangeKind.Recover, $"{id} recovered");
            }
            return;
        }

        var (failures, lastSuccess) = _health.GetValueOrDefault(id, (0, now));
        _health[id] = (++failures, lastSuccess);
        if (status == NodeStatus.Up) SetStatus(id, NodeStatus.Suspect);
        if (status == NodeStatus.Down || failures < FailureThreshold) return;
        if (!_view.State.ActiveIds.Any(other => other != id)) return; // nowhere else to route
        Telemetry.LastDetectionMs = Stopwatch.GetElapsedTime(lastSuccess).TotalMilliseconds;
        await ChangePlacementAsync(
            s => s with { Nodes = s.Nodes.SetItem(id, NodeStatus.Down) }, ChangeKind.Crash, $"{id} crashed", copy: false);
    }

    // ---- Moving data ------------------------------------------------------

    /// <summary>
    /// Switches to a new placement. With <paramref name="copy"/>, tracked keys reach their new
    /// nodes first, so a planned change causes no misses. A lost node has nothing to copy.
    /// </summary>
    private async Task ChangePlacementAsync(
        Func<ClusterState, ClusterState> change, ChangeKind? kind = null, string label = "",
        bool copy = true, ClusterState? since = null)
    {
        var before = _view;
        if (copy) await CopyKeysAsync(before, CreateView(change(before.State)));
        Update(s =>
        {
            var next = change(s);
            return next with
            {
                PlacementVersion = s.PlacementVersion + 1,
                LastChange = kind is null ? s.LastChange : new(kind.Value, label, ClusterState.Compare(since ?? s, next)),
            };
        });
        _vnodeGestureStart = null;
        await DeleteMovedKeysAsync(before, _view);
        await RefreshColdKeysAsync();
    }

    private static IReadOnlyList<string> ReplicasOf(View view, string key) =>
        view.Placement.Replicas(Murmur3.Hash(key), view.State.Replication.Replicas);

    private Task CopyKeysAsync(View from, View to) => Task.WhenAll(from.State.Keys.Keys.Select(async key =>
    {
        var sources = ReplicasOf(from, key);
        var targets = ReplicasOf(to, key).Except(sources).ToList();
        if (targets.Count == 0) return;
        var reads = await Task.WhenAll(sources.Select(id => TryReadAsync(id, key)));
        if (reads.Select(r => r.Entry).MaxBy(e => e?.Version ?? -1) is { } newest)
            await Task.WhenAll(targets.Select(id => TrySetAsync(id, key, newest)));
    }));

    private Task DeleteMovedKeysAsync(View from, View to) => Task.WhenAll(
        from.State.Keys.Keys
            .SelectMany(key => ReplicasOf(from, key).Except(ReplicasOf(to, key)).Select(id => (id, key)))
            .GroupBy(x => x.id, x => x.key)
            .Select(group => TryAsync(group.Key, n => n.DeleteAsync([.. group]))));

    /// <summary>Asks the nodes which tracked keys they really hold.</summary>
    private async Task RefreshColdKeysAsync()
    {
        var view = _view;
        var held = await Task.WhenAll(view.State.Keys.Keys
            .SelectMany(key => ReplicasOf(view, key).Select(id => (id, key)))
            .GroupBy(x => x.id, x => x.key)
            .Select(async group =>
            {
                string[] keys = [.. group];
                bool[] exists = new bool[keys.Length];
                await TryAsync(group.Key, async n => exists = await n.ExistsAsync(keys));
                return keys.Where((_, i) => exists[i]);
            }));
        var warm = held.SelectMany(keys => keys).ToHashSet();
        Update(s => s with { Keys = s.Keys.SetItems(s.Keys.Keys.Select(k => KeyValuePair.Create(k, !warm.Contains(k)))) });
    }

    // ---- Helpers ----------------------------------------------------------

    private Task RunAsync(Func<Task> command) => RunAsync(async () =>
    {
        await command();
        return true;
    });

    private async Task<T> RunAsync<T>(Func<Task<T>> command)
    {
        await _commands.WaitAsync();
        try { return await command(); }
        finally { _commands.Release(); }
    }

    private View CreateView(ClusterState state)
    {
        var placement = state.PlacementFor(state.Mode);
        return new View(state, placement, state.ToSnapshot(placement, _pool.Count));
    }

    private void Update(Func<ClusterState, ClusterState> change)
    {
        lock (_swap)
        {
            var before = _view;
            var view = CreateView(change(before.State) with { Revision = before.State.Revision + 1 });
            // Keep the same Placement object unless keys may have moved; reads compare it.
            _view = view.State.PlacementVersion == before.State.PlacementVersion
                ? view with { Placement = before.Placement }
                : view;
        }
        Changed?.Invoke();
    }

    private void SetStatus(string id, NodeStatus status) =>
        Update(s => s with { Nodes = s.Nodes.SetItem(id, status) });

    private void MarkWarm(string key)
    {
        if (_view.State.Keys.GetValueOrDefault(key))
            Update(s => s.Keys.ContainsKey(key) ? s with { Keys = s.Keys.SetItem(key, false) } : s);
    }

    private async Task<bool> TryAsync(string id, Func<ICacheNode, Task> action)
    {
        try
        {
            await action(_pool[id]);
            return true;
        }
        catch (NodeUnavailableException)
        {
            return false;
        }
    }

    private async Task<(string Id, bool Answered, CacheEntry? Entry)> TryReadAsync(string id, string key)
    {
        CacheEntry? entry = null;
        var answered = await TryAsync(id, async n => entry = await n.GetAsync(key));
        return (id, answered, entry);
    }

    private Task<bool> TrySetAsync(string id, string key, CacheEntry entry) =>
        TryAsync(id, n => n.SetIfNewerAsync(key, entry));

    private Task<bool> TryEmptyAsync(string id) => TryAsync(id, n => n.FlushAsync());

    private async Task RestartAndEmptyAsync(string id)
    {
        if (await TryEmptyAsync(id)) return;
        try { await _pool[id].StartAsync(); }
        catch (ClusterException) { return; } // its container is stopped; health checks will report it
        for (var i = 0; i < 30 && !await TryEmptyAsync(id); i++) await Task.Delay(100);
    }

    private NodeStatus RequireMember(string id) =>
        _view.State.Nodes.TryGetValue(id, out var status) ? status : throw new ClusterException($"{id} is not in the cluster.");

    private void RequireAnotherHealthy(string id)
    {
        if (!_view.State.Nodes.Any(n => n.Key != id && n.Value == NodeStatus.Up))
            throw new ClusterException($"{id} is the last healthy node, so its keys would have nowhere to go.");
    }

    private static string NormalizeKey(string? raw)
    {
        var key = raw?.Trim();
        if (string.IsNullOrEmpty(key)) throw new ClusterException("Enter a key first, for example user:4092.");
        return key.Length <= MaxKeyLength ? key : throw new ClusterException($"Keys can have up to {MaxKeyLength} characters.");
    }

    private static List<string> SeedKeyNames()
    {
        string[] prefixes = ["user", "session", "cart", "product", "feed", "token"];
        return [.. Enumerable.Range(0, SeedKeys).Select(i => $"{prefixes[i % prefixes.Length]}:{1000 + i * 199}")];
    }
}
