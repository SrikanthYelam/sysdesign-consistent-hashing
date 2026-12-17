using CacheRing.Core;

namespace CacheRing.Tests;

public class ClusterTests : IAsyncLifetime
{
    private readonly Dictionary<string, FakeNode> _nodes =
        new[] { "Node-A", "Node-B", "Node-C", "Node-D", "Node-E" }.ToDictionary(id => id, id => new FakeNode(id));
    private readonly FakeOrigin _origin = new();
    private readonly Cluster _cluster;

    public ClusterTests() => _cluster = new Cluster(_nodes.Values, _origin);
    public Task InitializeAsync() => _cluster.ResetAsync();
    public Task DisposeAsync() => Task.CompletedTask;

    private ClusterSnapshot Snapshot => _cluster.Snapshot;
    private NodeStatus StatusOf(string id) => Snapshot.Nodes.Single(n => n.Id == id).Status;
    private string KeyOwnedBy(string id) => Snapshot.Keys.First(k => k.OwnerId == id).Key;
    private int CopiesOf(string key) => _nodes.Values.Count(n => n.Data.ContainsKey(key));

    private async Task CheckHealth(int times)
    {
        for (var i = 0; i < times; i++) await _cluster.CheckHealthAsync();
    }

    private async Task AssertEveryReadHits()
    {
        foreach (var k in Snapshot.Keys) Assert.Equal(Outcome.Hit, (await _cluster.GetAsync(k.Key)).Outcome);
    }

    /// <summary>Every tracked key is stored on its owner and nowhere else.</summary>
    private void AssertDataMatchesPlacement() => Assert.All(Snapshot.Keys, k =>
    {
        Assert.False(k.Cold);
        Assert.Equal([k.OwnerId], _nodes.Values.Where(n => n.Data.ContainsKey(k.Key)).Select(n => n.Id));
    });

    [Fact]
    public void Starts_with_three_nodes_and_forty_cached_keys()
    {
        Assert.Equal(["Node-A", "Node-B", "Node-C"], Snapshot.ActiveNodeIds);
        Assert.Equal(40, Snapshot.Keys.Count);
        AssertDataMatchesPlacement();
    }

    [Fact]
    public async Task Planned_changes_move_the_data_without_misses()
    {
        Assert.Equal("Node-D", await _cluster.AddNodeAsync());
        Assert.All(Snapshot.LastChange!.Diff.Ring.Moved, m => Assert.Equal("Node-D", m.To));
        AssertDataMatchesPlacement();
        await _cluster.RemoveNodeAsync("Node-A");
        AssertDataMatchesPlacement();
        await _cluster.SetVnodesAsync(40, continuing: false);
        AssertDataMatchesPlacement();
        await _cluster.SetModeAsync(RoutingMode.Modulo);
        AssertDataMatchesPlacement();

        await AssertEveryReadHits();
        Assert.Equal(0, _origin.Reads);
    }

    [Fact]
    public async Task A_crash_is_noticed_by_health_checks_not_by_the_command()
    {
        var key = KeyOwnedBy("Node-B");
        await _cluster.CrashNodeAsync("Node-B");
        Assert.Equal(NodeStatus.Up, StatusOf("Node-B"));
        Assert.Equal(Outcome.Unreachable, (await _cluster.GetAsync(key)).Outcome);

        await CheckHealth(1);
        Assert.Equal(NodeStatus.Suspect, StatusOf("Node-B"));
        Assert.Contains("Node-B", Snapshot.ActiveNodeIds);

        await CheckHealth(Cluster.FailureThreshold - 1);
        Assert.Equal(NodeStatus.Down, StatusOf("Node-B"));
        Assert.DoesNotContain("Node-B", Snapshot.ActiveNodeIds);
        Assert.Equal(ChangeKind.Crash, Snapshot.LastChange!.Kind);
        Assert.True(Snapshot.Keys.Single(k => k.Key == key).Cold);

        Assert.Equal(Outcome.MissRefilled, (await _cluster.GetAsync(key)).Outcome);
        Assert.Equal(Outcome.Hit, (await _cluster.GetAsync(key)).Outcome);
        Assert.False(Snapshot.Keys.Single(k => k.Key == key).Cold);
    }

    [Fact]
    public async Task A_recovered_node_rejoins_emptied_of_old_data()
    {
        await _cluster.CrashNodeAsync("Node-B");
        await CheckHealth(3);
        await _cluster.RecoverNodeAsync("Node-B");
        _nodes["Node-B"].Data["stale"] = new CacheEntry("old", 1);
        await CheckHealth(1);
        Assert.Equal(NodeStatus.Up, StatusOf("Node-B"));
        Assert.False(_nodes["Node-B"].Data.ContainsKey("stale"));
    }

    [Fact]
    public async Task Short_outages_do_not_move_any_keys()
    {
        var version = Snapshot.PlacementVersion;
        _nodes["Node-A"].IsRunning = false;
        await CheckHealth(Cluster.FailureThreshold - 1);
        _nodes["Node-A"].IsRunning = true;
        await CheckHealth(1);
        Assert.Equal(NodeStatus.Up, StatusOf("Node-A"));
        Assert.Equal(version, Snapshot.PlacementVersion);
    }

    [Fact]
    public async Task The_last_node_stays_on_the_ring_and_reads_fall_back_to_the_database()
    {
        foreach (var node in _nodes.Values) node.IsRunning = false;
        await CheckHealth(5);
        Assert.Single(Snapshot.ActiveNodeIds);
        Assert.Equal(Outcome.Unreachable, (await _cluster.GetAsync(Snapshot.Keys[0].Key)).Outcome);
    }

    [Fact]
    public async Task With_replicas_a_crash_loses_nothing()
    {
        await _cluster.SetReplicationAsync(new Replication(2, 1, 1));
        Assert.All(Snapshot.Keys, k => Assert.Equal(2, CopiesOf(k.Key)));

        await _cluster.CrashNodeAsync("Node-C");
        await AssertEveryReadHits();
        await CheckHealth(3);
        Assert.DoesNotContain(Snapshot.Keys, k => k.Cold);
        await AssertEveryReadHits();
        Assert.Equal(0, _origin.Reads);

        await _cluster.SetReplicationAsync(new Replication(1, 1, 1));
        AssertDataMatchesPlacement();
    }

    [Fact]
    public async Task Overlapping_quorums_return_the_newest_value_and_repair_the_stale_replica()
    {
        await _cluster.SetReplicationAsync(new Replication(3, 2, 2));
        var key = Snapshot.Keys[0].Key;
        var stale = _nodes["Node-A"];
        stale.IsRunning = false;
        var write = Assert.Single(await _cluster.PutAsync([key]));
        Assert.True(write.QuorumMet);
        Assert.Equal(2, write.AckedBy.Count);

        stale.IsRunning = true;
        Assert.Equal(1, stale.Data[key].Version);
        _nodes["Node-B"].IsRunning = false;
        Assert.Equal(Outcome.Hit, (await _cluster.GetAsync(key)).Outcome);
        Assert.Equal(2, stale.Data[key].Version);
    }

    [Fact]
    public async Task Without_a_read_quorum_the_database_answers()
    {
        await _cluster.SetReplicationAsync(new Replication(3, 2, 2));
        _nodes["Node-A"].IsRunning = _nodes["Node-B"].IsRunning = false;
        var key = Snapshot.Keys[0].Key;
        var read = await _cluster.GetAsync(key);
        Assert.False(read.QuorumMet);
        Assert.Equal(Outcome.Unreachable, read.Outcome);
        Assert.False(Assert.Single(await _cluster.PutAsync([key])).QuorumMet);
    }

    [Fact]
    public async Task Invalid_commands_are_rejected()
    {
        await Assert.ThrowsAsync<ClusterException>(() => _cluster.SetVnodesAsync(65, false));
        await Assert.ThrowsAsync<ClusterException>(() => _cluster.SetReplicationAsync(new Replication(2, 3, 1)));
        await Assert.ThrowsAsync<ClusterException>(() => _cluster.GetAsync("  "));
        await Assert.ThrowsAsync<ClusterException>(() => _cluster.PutAsync(Enumerable.Range(0, 500).Select(i => $"k{i}")));
        await Assert.ThrowsAsync<ClusterException>(() => _cluster.RemoveNodeAsync("Node-E"));
        await _cluster.RemoveNodeAsync("Node-A");
        await _cluster.RemoveNodeAsync("Node-B");
        await Assert.ThrowsAsync<ClusterException>(() => _cluster.CrashNodeAsync("Node-C"));
        Assert.Equal(Outcome.Absent, (await _cluster.GetAsync("nope")).Outcome);
    }

    [Fact]
    public async Task A_slider_drag_is_measured_from_where_it_began()
    {
        await _cluster.SetVnodesAsync(20, false);
        await _cluster.SetVnodesAsync(30, true);
        await _cluster.SetVnodesAsync(12, true);
        Assert.Equal("Vnodes 12 → 12", Snapshot.LastChange!.Label);
        Assert.Empty(Snapshot.LastChange.Diff.Ring.Moved);
    }

    [Fact]
    public async Task Reads_during_changes_never_lose_a_key()
    {
        using var stop = new CancellationTokenSource();
        var readers = Enumerable.Range(0, 4).Select(_ => Task.Run(async () =>
        {
            while (!stop.IsCancellationRequested)
            {
                foreach (var k in Snapshot.Keys)
                    Assert.NotEqual(Outcome.Absent, (await _cluster.GetAsync(k.Key)).Outcome);
            }
        })).ToList();
        for (var i = 0; i < 20; i++)
        {
            await _cluster.AddNodeAsync();
            await _cluster.SetVnodesAsync(13 + i, false);
            await _cluster.RemoveNodeAsync("Node-D");
        }
        stop.Cancel();
        await Task.WhenAll(readers);
    }
}
