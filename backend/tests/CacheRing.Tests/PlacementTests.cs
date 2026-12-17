using System.Text.Json;
using CacheRing.Core;

namespace CacheRing.Tests;

public class PlacementTests
{
    private sealed record Fixture(string[] Nodes, int VnodesPerNode, Case[] Cases);
    private sealed record Case(string Key, uint Hash, string Vnode, string[] RingReplicas, string[] ModuloReplicas);

    /// <summary>The fixture is generated and checked by the web app's tests, so this proves both sides agree.</summary>
    [Fact]
    public void Matches_the_web_app_for_every_fixture_key()
    {
        var fixture = JsonSerializer.Deserialize<Fixture>(
            File.ReadAllText("placement.json"), JsonSerializerOptions.Web)!;
        var ring = new Placement(RoutingMode.Ring, fixture.Nodes, fixture.VnodesPerNode);
        var modulo = new Placement(RoutingMode.Modulo, fixture.Nodes, fixture.VnodesPerNode);

        Assert.NotEmpty(fixture.Cases);
        Assert.All(fixture.Cases, c =>
        {
            Assert.Equal(c.Hash, Murmur3.Hash(c.Key));
            var point = ring.Ring[ring.FindVnode(c.Hash)];
            Assert.Equal(c.Vnode, $"{point.NodeId}#{point.VnodeIndex}");
            Assert.Equal(c.RingReplicas, ring.Replicas(c.Hash, 3));
            Assert.Equal(c.ModuloReplicas, modulo.Replicas(c.Hash, 3));
        });
    }

    [Fact]
    public void Replicas_are_capped_at_the_number_of_nodes()
    {
        Assert.Equal(2, new Placement(RoutingMode.Ring, ["A", "B"], 8).Replicas(1, 5).Count);
        Assert.Empty(new Placement(RoutingMode.Ring, [], 8).Replicas(1, 3));
    }
}
