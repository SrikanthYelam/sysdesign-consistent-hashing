using CacheRing.Core;
using Npgsql;

namespace CacheRing.Api;

/// <summary>The source of truth. Also holds the load-test rows, named loadtest:1 and up.</summary>
public sealed class PostgresOrigin(NpgsqlDataSource db) : IOriginStore
{
    public const int LoadTestRows = 20_000;

    public async Task InitializeAsync()
    {
        await using var create = db.CreateCommand(
            """
            CREATE TABLE IF NOT EXISTS origin (key text PRIMARY KEY, value text NOT NULL, version bigint NOT NULL);
            """);
        await create.ExecuteNonQueryAsync();
        await using var seed = db.CreateCommand(
            """
            INSERT INTO origin SELECT 'loadtest:' || i, repeat('x', 200), 1 FROM generate_series(1, $1) AS i
            ON CONFLICT DO NOTHING
            """);
        seed.Parameters.Add(new() { Value = LoadTestRows });
        await seed.ExecuteNonQueryAsync();
    }

    public async Task<CacheEntry?> GetAsync(string key)
    {
        await using var command = db.CreateCommand("SELECT value, version FROM origin WHERE key = $1");
        command.Parameters.Add(new() { Value = key });
        await using var reader = await command.ExecuteReaderAsync();
        return await reader.ReadAsync() ? new CacheEntry(reader.GetString(0), reader.GetInt64(1)) : null;
    }

    public async Task<CacheEntry> PutAsync(string key, string value)
    {
        await using var command = db.CreateCommand(
            """
            INSERT INTO origin VALUES ($1, $2, 1)
            ON CONFLICT (key) DO UPDATE SET value = excluded.value, version = origin.version + 1
            RETURNING version
            """);
        command.Parameters.Add(new() { Value = key });
        command.Parameters.Add(new() { Value = value });
        return new CacheEntry(value, (long)(await command.ExecuteScalarAsync())!);
    }

    public async Task ResetAsync()
    {
        await using var command = db.CreateCommand("DELETE FROM origin WHERE key NOT LIKE 'loadtest:%'");
        await command.ExecuteNonQueryAsync();
    }
}
