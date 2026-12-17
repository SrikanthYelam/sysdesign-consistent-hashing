using System.Text.Json;
using System.Text.Json.Serialization;
using CacheRing.Api;
using CacheRing.Core;
using Microsoft.AspNetCore.Diagnostics;
using Npgsql;

var builder = WebApplication.CreateBuilder(args);
builder.Logging.AddFilter("Microsoft.AspNetCore", LogLevel.Warning);

// "Node-A=node-a,Node-B=node-b": every cache server that can join the cluster.
var nodes = builder.Configuration["CACHE_NODES"] ?? throw new InvalidOperationException("CACHE_NODES is not set.");
var database = builder.Configuration["DATABASE"] ?? throw new InvalidOperationException("DATABASE is not set.");

await using var dataSource = NpgsqlDataSource.Create(database);
var origin = new PostgresOrigin(dataSource);
await origin.InitializeAsync();
var pool = await Task.WhenAll(nodes.Split(',').Select(n => n.Split('=')).Select(n => RedisCacheNode.ConnectAsync(n[0], n[1])));
var cluster = new Cluster(pool, origin);

builder.Services.AddSingleton(cluster);
builder.Services.AddSingleton<ClusterFeed>();
builder.Services.AddHostedService<HealthMonitor>();
builder.Services.AddHostedService<TelemetrySampler>();
builder.Services.AddProblemDetails();
builder.Services.ConfigureHttpJsonOptions(o =>
    o.SerializerOptions.Converters.Add(new JsonStringEnumConverter(JsonNamingPolicy.KebabCaseLower)));

var app = builder.Build();

app.UseExceptionHandler(new ExceptionHandlerOptions
{
    SuppressDiagnosticsCallback = context => context.Exception is ClusterException, // a rejected command, not a fault
    ExceptionHandler = async context =>
    {
        var error = context.Features.Get<IExceptionHandlerFeature>()?.Error;
        var result = error is ClusterException
            ? Results.Problem(error.Message, statusCode: StatusCodes.Status409Conflict)
            : Results.Problem("The cluster service hit an unexpected error.");
        await result.ExecuteAsync(context);
    },
});

// The API has no login, so don't let other websites drive it through the user's browser.
app.Use((context, next) =>
{
    var crossSite = context.Request.Headers["Sec-Fetch-Site"] == "cross-site";
    if (!crossSite || HttpMethods.IsGet(context.Request.Method)) return next(context);
    context.Response.StatusCode = StatusCodes.Status403Forbidden;
    return Task.CompletedTask;
});

app.MapGet("/healthz", () => "ok");

var api = app.MapGroup("/api/cluster");

api.MapGet("/", () => cluster.Snapshot);

api.MapGet("/events", (ClusterFeed feed, IHostApplicationLifetime lifetime, CancellationToken aborted) =>
{
    var stop = CancellationTokenSource.CreateLinkedTokenSource(aborted, lifetime.ApplicationStopping);
    return TypedResults.ServerSentEvents(feed.SubscribeAsync(stop.Token));
});

// Commands answer with the snapshot revision that includes their effect, so a
// client can wait until its event stream has caught up.
api.MapPut("/mode", (ModeRequest r) => Run(() => cluster.SetModeAsync(r.Mode)));
api.MapPut("/vnodes", (VnodesRequest r) => Run(() => cluster.SetVnodesAsync(r.Count, r.Continuing)));
api.MapPut("/replication", (Replication r) => Run(() => cluster.SetReplicationAsync(r)));
api.MapPost("/nodes", async () => new { NodeId = await cluster.AddNodeAsync(), cluster.Snapshot.Revision });
api.MapDelete("/nodes/{id}", (string id) => Run(() => cluster.RemoveNodeAsync(id)));
api.MapPost("/nodes/{id}/crash", (string id) => Run(() => cluster.CrashNodeAsync(id)));
api.MapPost("/nodes/{id}/recover", (string id) => Run(() => cluster.RecoverNodeAsync(id)));
api.MapPost("/reset", () => Run(cluster.ResetAsync));

api.MapGet("/cache", async (string key) => new { Result = await cluster.GetAsync(key), cluster.Snapshot.Revision });
api.MapPut("/cache", async (PutRequest r) => new { Results = await cluster.PutAsync(r.Keys), cluster.Snapshot.Revision });

await cluster.ResetAsync();
await app.RunAsync();
foreach (var node in pool) await node.DisposeAsync();

async Task<object> Run(Func<Task> command)
{
    await command();
    return new { cluster.Snapshot.Revision };
}

internal sealed record ModeRequest(RoutingMode Mode);
internal sealed record VnodesRequest(int Count, bool Continuing);
internal sealed record PutRequest(string[] Keys);
