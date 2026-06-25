using System.Text;
using AugmentMetrics.Api.Models;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Options;

namespace AugmentMetrics.Api.Storage;

public sealed class SqliteMetricsStore : IMetricsStore
{
    private readonly string _connectionString;
    private readonly ILogger<SqliteMetricsStore> _logger;

    public SqliteMetricsStore(IOptions<StorageOptions> options, ILogger<SqliteMetricsStore> logger)
    {
        _logger = logger;
        var dbPath = options.Value.DbPath;
        var fullPath = Path.IsPathRooted(dbPath)
            ? dbPath
            : Path.GetFullPath(dbPath, AppContext.BaseDirectory);
        var dir = Path.GetDirectoryName(fullPath);
        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
        _connectionString = new SqliteConnectionStringBuilder
        {
            DataSource = fullPath,
            Mode = SqliteOpenMode.ReadWriteCreate,
            Cache = SqliteCacheMode.Shared,
        }.ToString();
        _logger.LogInformation("SQLite store path: {Path}", fullPath);
    }

    public async Task InitializeAsync(CancellationToken ct)
    {
        await using var conn = await OpenAsync(ct);
        await using var cmd = conn.CreateCommand();
        cmd.CommandText = """
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;

            CREATE TABLE IF NOT EXISTS collected_days (
                day TEXT PRIMARY KEY
            );

            CREATE TABLE IF NOT EXISTS metrics (
                id                  INTEGER PRIMARY KEY AUTOINCREMENT,
                user                TEXT    NOT NULL,
                is_service_account  INTEGER NOT NULL,
                date                TEXT    NOT NULL,
                model               TEXT    NOT NULL,
                credits             REAL    NOT NULL
            );

            CREATE INDEX IF NOT EXISTS ix_metrics_date  ON metrics(date);
            CREATE INDEX IF NOT EXISTS ix_metrics_user  ON metrics(user);
            CREATE INDEX IF NOT EXISTS ix_metrics_model ON metrics(model);
            """;
        await cmd.ExecuteNonQueryAsync(ct);
    }

    public async Task<IReadOnlyList<string>> GetCollectedDaysAsync(CancellationToken ct)
    {
        await using var conn = await OpenAsync(ct);
        await using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT day FROM collected_days ORDER BY day";
        return await ReadStringColumnAsync(cmd, ct);
    }

    public async Task<IReadOnlyList<string>> GetCollectedDaysInRangeAsync(string fromInclusive, string toInclusive, CancellationToken ct)
    {
        await using var conn = await OpenAsync(ct);
        await using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT day FROM collected_days WHERE day >= $from AND day <= $to ORDER BY day";
        cmd.Parameters.AddWithValue("$from", fromInclusive);
        cmd.Parameters.AddWithValue("$to", toInclusive);
        return await ReadStringColumnAsync(cmd, ct);
    }

    public async Task<IReadOnlyList<MetricRecord>> QueryAsync(
        string fromInclusive,
        string toInclusive,
        IReadOnlyCollection<string>? users,
        IReadOnlyCollection<string>? models,
        CancellationToken ct)
    {
        await using var conn = await OpenAsync(ct);
        await using var cmd = conn.CreateCommand();
        var sql = new StringBuilder("SELECT user, is_service_account, date, model, credits FROM metrics WHERE date >= $from AND date <= $to");
        cmd.Parameters.AddWithValue("$from", fromInclusive);
        cmd.Parameters.AddWithValue("$to", toInclusive);
        AppendInClause(sql, cmd, "user", users);
        AppendInClause(sql, cmd, "model", models);
        sql.Append(" ORDER BY date, user, model");
        cmd.CommandText = sql.ToString();

        var results = new List<MetricRecord>();
        await using var reader = await cmd.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct))
        {
            results.Add(new MetricRecord(
                User: reader.GetString(0),
                IsServiceAccount: reader.GetInt64(1) != 0,
                Date: reader.GetString(2),
                Model: reader.GetString(3),
                Credits: reader.GetDouble(4)));
        }
        return results;
    }

    public async Task<IReadOnlyList<string>> GetDistinctUsersAsync(CancellationToken ct)
    {
        await using var conn = await OpenAsync(ct);
        await using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT DISTINCT user FROM metrics ORDER BY user";
        return await ReadStringColumnAsync(cmd, ct);
    }

    public async Task<IReadOnlyList<string>> GetDistinctModelsAsync(CancellationToken ct)
    {
        await using var conn = await OpenAsync(ct);
        await using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT DISTINCT model FROM metrics ORDER BY model";
        return await ReadStringColumnAsync(cmd, ct);
    }

    public async Task InsertBatchAsync(
        IReadOnlyCollection<string> daysCovered,
        IReadOnlyCollection<MetricRecord> records,
        CancellationToken ct)
    {
        await using var conn = await OpenAsync(ct);
        await using var tx = (SqliteTransaction)await conn.BeginTransactionAsync(ct);
        try
        {
            await using (var insertRecord = conn.CreateCommand())
            {
                insertRecord.Transaction = tx;
                insertRecord.CommandText = "INSERT INTO metrics (user, is_service_account, date, model, credits) VALUES ($u, $sa, $d, $m, $c)";
                var pUser = insertRecord.Parameters.Add("$u", SqliteType.Text);
                var pSa = insertRecord.Parameters.Add("$sa", SqliteType.Integer);
                var pDate = insertRecord.Parameters.Add("$d", SqliteType.Text);
                var pModel = insertRecord.Parameters.Add("$m", SqliteType.Text);
                var pCredits = insertRecord.Parameters.Add("$c", SqliteType.Real);
                foreach (var r in records)
                {
                    pUser.Value = r.User;
                    pSa.Value = r.IsServiceAccount ? 1 : 0;
                    pDate.Value = r.Date;
                    pModel.Value = r.Model;
                    pCredits.Value = r.Credits;
                    await insertRecord.ExecuteNonQueryAsync(ct);
                }
            }

            await using (var insertDay = conn.CreateCommand())
            {
                insertDay.Transaction = tx;
                insertDay.CommandText = "INSERT OR IGNORE INTO collected_days (day) VALUES ($d)";
                var pDay = insertDay.Parameters.Add("$d", SqliteType.Text);
                foreach (var d in daysCovered)
                {
                    pDay.Value = d;
                    await insertDay.ExecuteNonQueryAsync(ct);
                }
            }

            await tx.CommitAsync(ct);
        }
        catch
        {
            await tx.RollbackAsync(CancellationToken.None);
            throw;
        }
    }

    private async Task<SqliteConnection> OpenAsync(CancellationToken ct)
    {
        var conn = new SqliteConnection(_connectionString);
        await conn.OpenAsync(ct);
        return conn;
    }

    private static async Task<List<string>> ReadStringColumnAsync(SqliteCommand cmd, CancellationToken ct)
    {
        var list = new List<string>();
        await using var reader = await cmd.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct)) list.Add(reader.GetString(0));
        return list;
    }

    private static void AppendInClause(StringBuilder sql, SqliteCommand cmd, string column, IReadOnlyCollection<string>? values)
    {
        if (values is null || values.Count == 0) return;
        sql.Append(" AND ").Append(column).Append(" IN (");
        var i = 0;
        foreach (var v in values)
        {
            if (i > 0) sql.Append(',');
            var name = $"${column}{i}";
            sql.Append(name);
            cmd.Parameters.AddWithValue(name, v);
            i++;
        }
        sql.Append(')');
    }
}

public sealed class StorageOptions
{
    public string DbPath { get; set; } = "data/metrics.db";
}
