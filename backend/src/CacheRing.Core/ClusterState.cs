using System.Collections.Immutable;

namespace CacheRing.Core;

/// <summary>
/// Everything the control plane knows. Replaced as a whole on every change.
/// Keys maps each key shown in the UI to whether every replica has lost its value ("cold").
/// </summary>
internal sealed record ClusterState(
    RoutingMode Mode,
    int Vnodes,
    ImmutableSortedDictionary<string, NodeStatus> Nodes,
    ImmutableSortedDictionary<string, bool> Keys,
    Replication Replication,
    ClusterChange? LastChange,
    long PlacementVersion,
    long Revision)
{
    public static ClusterState Initial(IEnumerable<string> nodeIds) => new(
        RoutingMode.Ring,
        Cluster.DefaultVnodes,
        nodeIds.ToImmutableSortedDictionary(id => id, _ => NodeStatus.Up, StringComparer.Ordinal),
        ImmutableSortedDictionary.Create<string, bool>(StringComparer.Ordinal),
        new Replication(1, 1, 1),
        null, 0, 0);

    public IEnumerable<string> ActiveIds => Nodes.Where(n => n.Value != NodeStatus.Down).Select(n => n.Key);

    public Placement PlacementFor(RoutingMode mode) => new(mode, ActiveIds, Vnodes);

    /// <summary>How many keys change owner between two states, under both strategies.</summary>
    public static ModeDiffs Compare(ClusterState before, ClusterState after)
    {
        return new ModeDiffs(Diff(RoutingMode.Ring), Diff(RoutingMode.Modulo));

        RebalanceDiff Diff(RoutingMode mode)
        {
            var (from, to) = (before.PlacementFor(mode), after.PlacementFor(mode));
            var moved = after.Keys.Keys
                .Select(key => (key, hash: Murmur3.Hash(key)))
                .Select(k => new KeyMove(k.key, from.Owner(k.hash), to.Owner(k.hash)))
                .Where(m => m.From != m.To)
                .ToList();
            return new RebalanceDiff(moved, after.Keys.Count - moved.Count, after.Keys.Count);
        }
    }

    public ClusterSnapshot ToSnapshot(Placement placement, int maxNodes) => new(
        Mode,
        Vnodes,
        [.. Nodes.Select(n => new NodeView(n.Key, n.Value))],
        placement.ActiveNodeIds,
        placement.Ring,
        [.. Keys.Select(k => (k.Key, Hash: Murmur3.Hash(k.Key), Cold: k.Value))
            .Select(k => new KeyView(k.Key, k.Hash, placement.Owner(k.Hash), k.Cold))],
        LastChange,
        PlacementVersion,
        Replication,
        maxNodes,
        Revision);
}
