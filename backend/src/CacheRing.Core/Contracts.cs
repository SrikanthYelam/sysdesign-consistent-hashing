namespace CacheRing.Core;

// These records are serialized as-is (camelCase, kebab-case enums) and match
// src/engine/types.ts in the web app.

public enum NodeStatus
{
    Up,
    /// <summary>Failing health checks but still on the ring, so requests to it fail.</summary>
    Suspect,
    /// <summary>Taken off the ring.</summary>
    Down,
}

public enum ChangeKind { Add, Remove, Crash, Recover, Vnodes }

public enum Outcome
{
    Stored,
    Updated,
    Hit,
    /// <summary>No replica had it; read from the database and cached again.</summary>
    MissRefilled,
    /// <summary>Too few replicas answered, so the database was read instead.</summary>
    Unreachable,
    /// <summary>Not in the cache or the database.</summary>
    Absent,
}

/// <summary>N, R and W. R + W &gt; N makes every read overlap the latest acknowledged write.</summary>
public sealed record Replication(int Replicas, int ReadQuorum, int WriteQuorum);

public sealed record NodeView(string Id, NodeStatus Status);
public sealed record KeyView(string Key, uint Hash, string OwnerId, bool Cold);
public sealed record KeyMove(string Key, string From, string To);
public sealed record RebalanceDiff(IReadOnlyList<KeyMove> Moved, int Stayed, int Total);
public sealed record ModeDiffs(RebalanceDiff Ring, RebalanceDiff Modulo);
public sealed record ClusterChange(ChangeKind Kind, string Label, ModeDiffs Diff);

public sealed record ClusterSnapshot(
    RoutingMode Mode,
    int VnodesPerNode,
    IReadOnlyList<NodeView> Nodes,
    IReadOnlyList<string> ActiveNodeIds,
    IReadOnlyList<RingPoint> Ring,
    IReadOnlyList<KeyView> Keys,
    ClusterChange? LastChange,
    long PlacementVersion,
    Replication Replication,
    int MaxNodes,
    long Revision);

public sealed record OperationResult(
    string Op,
    string Key,
    uint Hash,
    string OwnerId,
    Outcome Outcome,
    IReadOnlyList<string> Replicas,
    IReadOnlyList<string> AckedBy,
    bool QuorumMet,
    double LatencyMs);

/// <summary>A cached value. The database assigns versions, so the highest is always the newest.</summary>
public sealed record CacheEntry(string Value, long Version);

/// <summary>The command isn't valid for the current cluster state. The message is shown to the user.</summary>
public sealed class ClusterException(string message) : Exception(message);

/// <summary>A cache node didn't answer.</summary>
public sealed class NodeUnavailableException(string nodeId, Exception? inner = null)
    : Exception($"{nodeId} is unavailable.", inner);

/// <summary>One cache server. Data methods throw <see cref="NodeUnavailableException"/> when it can't be reached.</summary>
public interface ICacheNode
{
    string Id { get; }
    Task<CacheEntry?> GetAsync(string key);
    /// <summary>Stores the entry unless the node already has the same or a newer version.</summary>
    Task SetIfNewerAsync(string key, CacheEntry entry);
    Task<bool[]> ExistsAsync(IReadOnlyList<string> keys);
    Task DeleteAsync(IReadOnlyList<string> keys);
    Task FlushAsync();
    Task PingAsync();
    /// <summary>Kills the server process, losing its data.</summary>
    Task CrashAsync();
    /// <summary>Starts a crashed process. Throws <see cref="ClusterException"/> if its container isn't running.</summary>
    Task StartAsync();
}

/// <summary>The database behind the cache: the source of truth for values and versions.</summary>
public interface IOriginStore
{
    Task<CacheEntry?> GetAsync(string key);
    Task<CacheEntry> PutAsync(string key, string value);
    /// <summary>Deletes the demo keys. Load-test rows stay.</summary>
    Task ResetAsync();
}
