namespace CacheRing.Core;

public enum RoutingMode { Ring, Modulo }

public sealed record RingPoint(uint Hash, string NodeId, int VnodeIndex);

/// <summary>
/// Decides which nodes hold a key, for one fixed set of active nodes.
/// Immutable, so readers can use it without locking while a new one is prepared.
/// </summary>
public sealed class Placement
{
    private readonly RoutingMode _mode;

    public Placement(RoutingMode mode, IEnumerable<string> activeNodeIds, int vnodesPerNode)
    {
        _mode = mode;
        ActiveNodeIds = [.. activeNodeIds.Order(StringComparer.Ordinal)];
        Ring =
        [
            .. ActiveNodeIds
                .SelectMany(id => Enumerable.Range(0, vnodesPerNode)
                    .Select(i => new RingPoint(Murmur3.Hash($"{id}#{i}"), id, i)))
                .OrderBy(p => p.Hash)
                .ThenBy(p => p.NodeId, StringComparer.Ordinal),
        ];
    }

    /// <summary>In bucket order: modulo routes to ActiveNodeIds[hash % N].</summary>
    public IReadOnlyList<string> ActiveNodeIds { get; }

    /// <summary>Virtual nodes sorted by hash. Also built in modulo mode, where it isn't used for routing.</summary>
    public IReadOnlyList<RingPoint> Ring { get; }

    /// <summary>Index of the first point at or above <paramref name="hash"/>, wrapping to 0. O(log V).</summary>
    public int FindVnode(uint hash)
    {
        int lo = 0, hi = Ring.Count;
        while (lo < hi)
        {
            var mid = (lo + hi) >>> 1;
            if (Ring[mid].Hash < hash) lo = mid + 1;
            else hi = mid;
        }
        return lo == Ring.Count ? 0 : lo;
    }

    /// <summary>
    /// Up to <paramref name="count"/> distinct nodes for a key, owner first. Ring mode walks
    /// clockwise, skipping nodes already chosen; modulo mode takes the following buckets.
    /// </summary>
    public IReadOnlyList<string> Replicas(uint hash, int count)
    {
        count = Math.Min(count, ActiveNodeIds.Count);
        var chosen = new List<string>(count);
        if (count == 0) return chosen;

        if (_mode == RoutingMode.Modulo)
        {
            var bucket = (int)(hash % (uint)ActiveNodeIds.Count);
            for (var i = 0; i < count; i++) chosen.Add(ActiveNodeIds[(bucket + i) % ActiveNodeIds.Count]);
            return chosen;
        }

        for (var i = FindVnode(hash); chosen.Count < count; i = (i + 1) % Ring.Count)
        {
            if (!chosen.Contains(Ring[i].NodeId)) chosen.Add(Ring[i].NodeId);
        }
        return chosen;
    }

    public string Owner(uint hash) => Replicas(hash, 1)[0];
}
