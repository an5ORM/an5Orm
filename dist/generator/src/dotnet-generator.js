"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.DotnetGenerator = void 0;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const types_1 = require("./types");
const type_kinds_1 = require("./type-kinds");
class DotnetGenerator {
    constructor(outputDir) {
        this.outputDir = outputDir;
        if (!fs_1.default.existsSync(this.outputDir)) {
            fs_1.default.mkdirSync(this.outputDir, { recursive: true });
        }
    }
    generate(models) {
        this.provider = models[0]?.provider;
        // 1. Generate individual C# entity class files
        for (const model of models) {
            this.generateEntityClass(model);
        }
        // 2. Generate per-model ORM types (WhereInput, OrderByInput, FindManyArgs, etc.)
        this.generateOrmTypes(models);
        // 3. Generate DbContext / Client metadata file
        this.generateDbContext(models);
        // 4. Generate configuration helper class
        this.generateConfigClass();
    }
    getCsFilterType(field, isOptional) {
        // From the declared type: a DECIMAL column took the integer filter because it
        // arrived as `number`.
        switch ((0, type_kinds_1.fieldKind)(field, this.provider)) {
            case 'date': return 'DateTimeFilter';
            case 'bool': return 'BoolFilter';
            case 'int':
            case 'bigint': return 'IntFilter';
            case 'float': return 'NumberFilter';
            default: return 'StringFilter';
        }
    }
    generateOrmTypes(models) {
        let content = `// This file is auto-generated. Do not edit directly.
using System;
using System.Collections.Generic;

namespace An5Orm
{
    // ── Base Filter Types ──────────────────────────────────────────────────────

    /// <summary>Type-safe filter for string fields.</summary>
    public class StringFilter
    {
        public new string Equals { get; set; }
        public string Not { get; set; }
        public List<string> In { get; set; }
        public List<string> NotIn { get; set; }
        public string Contains { get; set; }
        public string StartsWith { get; set; }
        public string EndsWith { get; set; }
        public string Gt { get; set; }
        public string Gte { get; set; }
        public string Lt { get; set; }
        public string Lte { get; set; }
        public string Mode { get; set; } // "default" | "insensitive"
    }

    /// <summary>Type-safe filter for integer fields.</summary>
    public class IntFilter
    {
        public new int? Equals { get; set; }
        public int? Not { get; set; }
        public List<int> In { get; set; }
        public List<int> NotIn { get; set; }
        public int? Gt { get; set; }
        public int? Gte { get; set; }
        public int? Lt { get; set; }
        public int? Lte { get; set; }
    }

    /// <summary>Type-safe filter for numeric/float fields.</summary>
    public class NumberFilter
    {
        public new double? Equals { get; set; }
        public double? Not { get; set; }
        public List<double> In { get; set; }
        public List<double> NotIn { get; set; }
        public double? Gt { get; set; }
        public double? Gte { get; set; }
        public double? Lt { get; set; }
        public double? Lte { get; set; }
    }

    /// <summary>Type-safe filter for boolean fields.</summary>
    public class BoolFilter
    {
        public new bool? Equals { get; set; }
        public bool? Not { get; set; }
    }

    /// <summary>Type-safe filter for DateTime fields.</summary>
    public class DateTimeFilter
    {
        public new DateTime? Equals { get; set; }
        public DateTime? Not { get; set; }
        public List<DateTime> In { get; set; }
        public List<DateTime> NotIn { get; set; }
        public DateTime? Gt { get; set; }
        public DateTime? Gte { get; set; }
        public DateTime? Lt { get; set; }
        public DateTime? Lte { get; set; }
    }

    internal interface IAn5WhereInput { }

    internal interface IAn5HavingInput { }

    internal interface IAn5QueryArgs { }

    internal interface IAn5Include { }

    internal interface IAn5GroupByArgs { }

    internal interface IListRelationFilter
    {
        object SomeTarget { get; }
        object NoneTarget { get; }
        object EveryTarget { get; }
    }

    internal interface IRelationFilter
    {
        object IsTarget { get; }
        bool IsNull { get; }
        object IsNotTarget { get; }
        bool IsNotNull { get; }
    }

    /// <summary>Type-safe correlated filter for to-many relations.</summary>
    public class ListRelationFilter<T> : IListRelationFilter
    {
        public T Some { get; set; }
        public T None { get; set; }
        public T Every { get; set; }

        object IListRelationFilter.SomeTarget => Some;
        object IListRelationFilter.NoneTarget => None;
        object IListRelationFilter.EveryTarget => Every;
    }

    /// <summary>Type-safe correlated filter for to-one relations.</summary>
    public class RelationFilter<T> : IRelationFilter
    {
        public T Is { get; set; }
        public bool IsNull { get; set; }
        public T IsNot { get; set; }
        public bool IsNotNull { get; set; }

        object IRelationFilter.IsTarget => Is;
        bool IRelationFilter.IsNull => IsNull;
        object IRelationFilter.IsNotTarget => IsNot;
        bool IRelationFilter.IsNotNull => IsNotNull;
    }

`;
        for (const model of models) {
            const name = this.capitalize(model.name);
            const csType = (f) => this.mapType(f, f.isOptional);
            content += `    // ── ${name} ORM Types ──────────────────────────────────────────────────────\n\n`;
            // WhereInput
            content += `    /// <summary>Type-safe WHERE filter for ${name} queries.</summary>\n`;
            content += `    public class ${name}WhereInput : IAn5WhereInput\n    {\n`;
            content += `        public List<${name}WhereInput> AND { get; set; }\n`;
            content += `        public List<${name}WhereInput> OR { get; set; }\n`;
            content += `        public ${name}WhereInput NOT { get; set; }\n`;
            for (const f of model.fields) {
                const ft = this.getCsFilterType(f, f.isOptional);
                content += `        public ${ft} ${this.capitalize(f.name)} { get; set; }\n`;
            }
            for (const rel of model.relations) {
                const targetWhere = `${this.capitalize(rel.type)}WhereInput`;
                const relFilterType = rel.isArray
                    ? `ListRelationFilter<${targetWhere}>`
                    : `RelationFilter<${targetWhere}>`;
                content += `        public ${relFilterType} ${this.capitalize(rel.name)} { get; set; }\n`;
            }
            content += `    }\n\n`;
            // OrderByInput
            content += `    /// <summary>Type-safe ORDER BY for ${name} queries.</summary>\n`;
            content += `    public class ${name}OrderByInput\n    {\n`;
            for (const f of model.fields) {
                content += `        public string ${this.capitalize(f.name)} { get; set; } // "asc" or "desc"\n`;
            }
            content += `    }\n\n`;
            // Create / update / delete inputs describe writes; a view has none.
            if (!model.isView) {
                content += `    /// <summary>Typed data for creating a new ${name} record.</summary>\n`;
                content += `    public class ${name}CreateInput\n    {\n`;
                for (const f of model.fields) {
                    if (!f.isId) {
                        const ct = this.mapType(f, f.isOptional || f.hasDefault);
                        content += `        public ${ct} ${this.capitalize(f.name)} { get; set; }\n`;
                    }
                }
                content += `    }\n\n`;
                content += `    /// <summary>Typed data for updating an existing ${name} record.</summary>\n`;
                content += `    public class ${name}UpdateInput\n    {\n`;
                for (const f of model.fields) {
                    if (!f.isId) {
                        const ut = this.mapType(f, true); // always nullable for update
                        content += `        public ${ut} ${this.capitalize(f.name)} { get; set; }\n`;
                    }
                }
                content += `    }\n\n`;
            }
            // Include
            content += `    /// <summary>ORM-style eager relation include options for ${name}.</summary>\n`;
            content += `    public class ${name}Include : IAn5Include\n    {\n`;
            for (const rel of model.relations) {
                content += `        public object ${this.capitalize(rel.name)} { get; set; }\n`;
            }
            content += `        public object _count { get; set; }\n`;
            content += `    }\n\n`;
            // FindManyArgs
            content += `    /// <summary>ORM-style args for ${name}.FindMany().</summary>\n`;
            content += `    public class ${name}FindManyArgs : IAn5QueryArgs\n    {\n`;
            content += `        public ${name}WhereInput Where { get; set; }\n`;
            content += `        public ${name}OrderByInput OrderBy { get; set; }\n`;
            content += `        public int? Take { get; set; }\n`;
            content += `        public int? Skip { get; set; }\n`;
            content += `        public List<string> Select { get; set; }\n`;
            content += `        public object Include { get; set; }\n`;
            content += `    }\n\n`;
            // FindFirstArgs
            content += `    /// <summary>ORM-style args for ${name}.FindFirst().</summary>\n`;
            content += `    public class ${name}FindFirstArgs : IAn5QueryArgs\n    {\n`;
            content += `        public ${name}WhereInput Where { get; set; }\n`;
            content += `        public ${name}OrderByInput OrderBy { get; set; }\n`;
            content += `        public List<string> Select { get; set; }\n`;
            content += `        public object Include { get; set; }\n`;
            content += `    }\n\n`;
            // FindUniqueArgs
            content += `    /// <summary>ORM-style args for ${name}.FindUnique().</summary>\n`;
            content += `    public class ${name}FindUniqueArgs : IAn5QueryArgs\n    {\n`;
            content += `        public ${name}WhereInput Where { get; set; }\n`;
            content += `        public List<string> Select { get; set; }\n`;
            content += `        public object Include { get; set; }\n`;
            content += `    }\n\n`;
            // DeleteManyArgs
            if (!model.isView) {
                content += `    /// <summary>ORM-style args for ${name}.DeleteMany().</summary>\n`;
                content += `    public class ${name}DeleteManyArgs : IAn5QueryArgs\n    {\n`;
                content += `        public ${name}WhereInput Where { get; set; }\n`;
                content += `    }\n\n`;
            }
            // CountArgs
            content += `    /// <summary>ORM-style args for ${name}.Count().</summary>\n`;
            content += `    public class ${name}CountArgs : IAn5QueryArgs\n    {\n`;
            content += `        public ${name}WhereInput Where { get; set; }\n`;
            content += `    }\n\n`;
            // Aggregate & GroupBy HAVING inputs
            content += `    /// <summary>Count aggregate filters for ${name}.GroupBy() HAVING clauses.</summary>\n`;
            content += `    public class ${name}CountAggregateFilter\n    {\n`;
            content += `        public IntFilter _all { get; set; }\n`;
            for (const f of model.fields) {
                content += `        public IntFilter ${this.capitalize(f.name)} { get; set; }\n`;
            }
            content += `    }\n\n`;
            content += `    /// <summary>Numeric aggregate filters (sum/avg) for ${name}.GroupBy() HAVING clauses.</summary>\n`;
            content += `    public class ${name}NumericAggregateFilter\n    {\n`;
            for (const f of model.fields) {
                const kind = (0, type_kinds_1.fieldKind)(f, this.provider);
                if (kind === 'int' || kind === 'bigint' || kind === 'float') {
                    content += `        public NumberFilter ${this.capitalize(f.name)} { get; set; }\n`;
                }
            }
            content += `    }\n\n`;
            content += `    /// <summary>Scalar aggregate filters (min/max) for ${name}.GroupBy() HAVING clauses.</summary>\n`;
            content += `    public class ${name}ScalarAggregateFilter\n    {\n`;
            for (const f of model.fields) {
                const ft = this.getCsFilterType(f, f.isOptional);
                content += `        public ${ft} ${this.capitalize(f.name)} { get; set; }\n`;
            }
            content += `    }\n\n`;
            content += `    /// <summary>Type-safe HAVING filter for ${name}.GroupBy() queries.</summary>\n`;
            content += `    public class ${name}AggregateHavingInput : IAn5HavingInput\n    {\n`;
            content += `        public List<${name}AggregateHavingInput> AND { get; set; }\n`;
            content += `        public List<${name}AggregateHavingInput> OR { get; set; }\n`;
            content += `        public ${name}AggregateHavingInput NOT { get; set; }\n`;
            content += `        public ${name}CountAggregateFilter _count { get; set; }\n`;
            content += `        public ${name}NumericAggregateFilter _sum { get; set; }\n`;
            content += `        public ${name}NumericAggregateFilter _avg { get; set; }\n`;
            content += `        public ${name}ScalarAggregateFilter _min { get; set; }\n`;
            content += `        public ${name}ScalarAggregateFilter _max { get; set; }\n`;
            for (const f of model.fields) {
                const ft = this.getCsFilterType(f, f.isOptional);
                content += `        public ${ft} ${this.capitalize(f.name)} { get; set; }\n`;
            }
            content += `    }\n\n`;
            content += `    /// <summary>ORM-style args for ${name}.GroupBy().</summary>\n`;
            content += `    public class ${name}GroupByArgs : IAn5GroupByArgs\n    {\n`;
            content += `        public List<string> By { get; set; }\n`;
            content += `        public ${name}WhereInput Where { get; set; }\n`;
            content += `        public ${name}AggregateHavingInput Having { get; set; }\n`;
            content += `        public ${name}OrderByInput OrderBy { get; set; }\n`;
            content += `        public int? Skip { get; set; }\n`;
            content += `        public int? Take { get; set; }\n`;
            content += `        public object Count { get; set; }\n`;
            content += `        public List<string> Sum { get; set; }\n`;
            content += `        public List<string> Avg { get; set; }\n`;
            content += `        public List<string> Min { get; set; }\n`;
            content += `        public List<string> Max { get; set; }\n`;
            content += `    }\n\n`;
        }
        content += `}\n`;
        fs_1.default.writeFileSync(path_1.default.join(this.outputDir, 'An5OrmTypes.cs'), content);
    }
    generateConfigClass() {
        const content = `// This file is auto-generated. Do not edit directly.
using System;

namespace An5Orm
{
    public static class An5Config
    {
        public static string ConnectionString { get; set; } = Environment.GetEnvironmentVariable("DATABASE_URL") ?? "Server=localhost;Database=master;Trusted_Connection=True;TrustServerCertificate=True;";
    }
}
`;
        fs_1.default.writeFileSync(path_1.default.join(this.outputDir, 'An5Config.cs'), content);
    }
    /**
     * The C# type for a field.
     *
     * Driven by the declared type, so a `DECIMAL` column is a `decimal` and a `FLOAT`
     * one a `double`: both arrived as `number` and took the `int` branch.
     */
    mapType(field, isOptional) {
        let csType;
        switch ((0, type_kinds_1.fieldKind)(field, this.provider)) {
            case 'int':
                csType = 'int';
                break;
            case 'bigint':
                csType = 'long';
                break;
            case 'float': {
                // `DECIMAL`/`NUMERIC`/`MONEY` are exact and stay `decimal`; a floating
                // column is a `double`. Both used to arrive as `number` and became `int`.
                const base = (field.sqlType ?? field.type).replace(/\([^)]*\)/g, '').trim().toUpperCase();
                csType = ['DECIMAL', 'NUMERIC', 'MONEY', 'SMALLMONEY'].includes(base) ? 'decimal' : 'double';
                break;
            }
            case 'bool':
                csType = 'bool';
                break;
            case 'date': {
                const base = (field.sqlType ?? field.type).replace(/\([^)]*\)/g, '').trim().toUpperCase();
                csType = base === 'DATETIMEOFFSET' ? 'DateTimeOffset' : base === 'TIME' ? 'TimeSpan' : 'DateTime';
                break;
            }
            case 'bytes':
                csType = 'byte[]';
                break;
            case 'vector':
                csType = 'float[]';
                break;
            // JSON, XML, geometry and the rest stay strings: they are read as text and a
            // Guid column is covered by the string case below via its declared name.
            default: {
                const base = (field.sqlType ?? field.type).replace(/\([^)]*\)/g, '').trim().toUpperCase();
                csType = ['GUID', 'UUID', 'UNIQUEIDENTIFIER'].includes(base) ? 'Guid' : 'string';
                break;
            }
        }
        if (isOptional && csType !== 'string' && !csType.endsWith('[]')) {
            csType += '?';
        }
        return csType;
    }
    generateEntityClass(model) {
        let content = `// This file is auto-generated. Do not edit directly.
using System;
using System.Collections.Generic;

namespace An5Orm.Entities
{
    public class ${model.name}
    {
`;
        // Generate fields
        for (const field of model.fields) {
            const csType = this.mapType(field, field.isOptional);
            content += `        public ${csType} ${this.capitalize(field.name)} { get; set; }\n`;
        }
        // Generate relations
        if (model.relations.length > 0) {
            content += '\n        // ── Relations ────────────────────────────────────────────────────────\n';
            for (const rel of model.relations) {
                if (rel.isArray) {
                    content += `        public List<${rel.type}> ${this.capitalize(rel.name)} { get; set; } = new List<${rel.type}>();\n`;
                }
                else {
                    content += `        public ${rel.type} ${this.capitalize(rel.name)} { get; set; }\n`;
                }
            }
        }
        content += `\n        // ── Relation counts (populated via Include._count) ───────────────────\n`;
        content += `        public Dictionary<string, int> _count { get; set; }\n`;
        content += `    }
}
`;
        fs_1.default.writeFileSync(path_1.default.join(this.outputDir, `${model.name}.cs`), content);
    }
    generateDbContext(models) {
        let content = `// This file is auto-generated. Do not edit directly.
using System;
using System.Collections.Generic;
using System.Data;
using System.Data.Common;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Reflection;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using An5Orm.Entities;

namespace An5Orm
{
    /// <summary>SQL dialects this client can talk to.</summary>
    public enum An5Dialect
    {
        Mssql,
        Postgres,
        Mysql,
        Sqlite
    }

    /// <summary>
    /// Picks the ADO.NET provider and rewrites the connection string.
    ///
    /// Everything below works against DbConnection/DbCommand rather than the
    /// SQL Server types, because SqlClient, Npgsql and Sqlite each derive from
    /// those but share no other members. Only the SQL that differs per dialect
    /// is branched on.
    /// </summary>
    internal static class An5Provider
    {
        private static bool IsSqliteDataSource(string cs)
        {
            foreach (var rawPart in (cs ?? "").Split(';'))
            {
                var part = rawPart.Trim();
                var eq = part.IndexOf('=');
                if (eq <= 0) continue;
                var key = part.Substring(0, eq).Trim().ToLowerInvariant().Replace(" ", "");
                if (key == "datasource")
                {
                    var val = part.Substring(eq + 1).Trim().Trim('"', '\\'');
                    var qIdx = val.IndexOf('?');
                    var baseVal = qIdx >= 0 ? val.Substring(0, qIdx) : val;
                    if (val == ":memory:"
                        || baseVal.EndsWith(".db")
                        || baseVal.EndsWith(".sqlite")
                        || baseVal.EndsWith(".sqlite3"))
                        return true;
                }
            }
            return false;
        }

        public static string DetectVectorProvider(string connectionString)
        {
            var cs = (connectionString ?? "").Trim().ToLowerInvariant();
            foreach (var p in new[] { "nbase", "qdrant", "chroma", "pinecone", "weaviate", "milvus" })
            {
                if (cs.StartsWith(p + ":", StringComparison.Ordinal)
                    || cs.StartsWith(p + "+http:", StringComparison.Ordinal)
                    || cs.StartsWith(p + "+https:", StringComparison.Ordinal))
                    return p;
            }
            return null;
        }

        public static bool IsVectorConnectionString(string connectionString)
            => DetectVectorProvider(connectionString) != null;

        public static IVectorStoreProvider CreateVectorStore(string connectionString, HttpClient httpClient = null)
        {
            var provider = DetectVectorProvider(connectionString);
            if (provider == null)
                throw new ArgumentException($"Unsupported vector connection string: {connectionString}");
            if (provider == "nbase")
                return NBaseVectorClient.FromConnectionString(connectionString, httpClient);
            return HttpVectorStoreClient.FromConnectionString(connectionString, httpClient);
        }

        public static An5Dialect Detect(string connectionString)
        {
            var cs = (connectionString ?? "").Trim().ToLowerInvariant();
            if (cs.Length == 0) return An5Dialect.Mssql;
            if (cs.StartsWith("mysql://") || cs.StartsWith("mysql2://") || cs.StartsWith("mariadb://"))
                return An5Dialect.Mysql;
            if (cs.StartsWith("postgres://") || cs.StartsWith("postgresql://"))
                return An5Dialect.Postgres;
            if (cs.StartsWith("mssql://") || cs.StartsWith("sqlserver://"))
                return An5Dialect.Mssql;

            var qIdx = cs.IndexOf('?');
            var basePath = qIdx >= 0 ? cs.Substring(0, qIdx) : cs;
            if (cs.StartsWith("sqlite:") || cs.StartsWith("file:") || cs == ":memory:"
                || basePath.EndsWith(".db") || basePath.EndsWith(".sqlite") || basePath.EndsWith(".sqlite3")
                || IsSqliteDataSource(cs))
                return An5Dialect.Sqlite;
            if (cs.Contains("port=3306") || cs.Contains("allowpublickeyretrieval=") || cs.Contains("allowuservariables="))
                return An5Dialect.Mysql;
            if (cs.Contains("port=5432") || cs.Contains("host="))
                return An5Dialect.Postgres;
            return An5Dialect.Mssql;
        }

        /// <summary>
        /// Rewrites the accepted SQLite spellings into the one
        /// Microsoft.Data.Sqlite reads, which is Data Source=.
        /// </summary>
        public static string NormalizeSqlite(string connectionString)
        {
            var cs = (connectionString ?? "").Trim();
            if (cs.Length == 0) return "Data Source=:memory:";
            if (cs.IndexOf("Data Source", StringComparison.OrdinalIgnoreCase) >= 0
                || cs.IndexOf("DataSource", StringComparison.OrdinalIgnoreCase) >= 0
                || cs.IndexOf("Mode", StringComparison.OrdinalIgnoreCase) >= 0)
                return cs;
            if (cs == ":memory:") return "Data Source=:memory:";
            if (cs.StartsWith("sqlite://", StringComparison.OrdinalIgnoreCase))
                return "Data Source=" + cs.Substring("sqlite://".Length);
            if (cs.StartsWith("sqlite:", StringComparison.OrdinalIgnoreCase))
                return "Data Source=" + cs.Substring("sqlite:".Length);
            if (cs.StartsWith("file:", StringComparison.OrdinalIgnoreCase)) return cs;
            return "Data Source=" + cs;
        }

        private static string QuoteConnValue(string value)
        {
            if (value == null) return "";
            if (value.Contains(";") || value.Contains("'") || value.Contains("\\"") || value.StartsWith(" ") || value.EndsWith(" "))
                return "\\"" + value.Replace("\\"", "\\"\\"") + "\\"";
            return value;
        }

        /// <summary>
        /// Converts a <c>postgres://</c> or <c>postgresql://</c> URI into an Npgsql
        /// keyword/value connection string while passing ADO.NET strings through.
        /// </summary>
        public static string NormalizePostgres(string connectionString)
        {
            var cs = (connectionString ?? "").Trim();
            if (!(cs.StartsWith("postgres://", StringComparison.OrdinalIgnoreCase)
                || cs.StartsWith("postgresql://", StringComparison.OrdinalIgnoreCase)))
                return cs;

            var uri = new Uri(cs);
            var parts = new List<string>();
            if (!string.IsNullOrEmpty(uri.Host))
                parts.Add($"Host={QuoteConnValue(uri.Host)}");
            if (!uri.IsDefaultPort && uri.Port > 0)
                parts.Add($"Port={uri.Port}");

            var db = Uri.UnescapeDataString(uri.AbsolutePath.TrimStart('/'));
            if (!string.IsNullOrEmpty(db))
                parts.Add($"Database={QuoteConnValue(db)}");

            if (!string.IsNullOrEmpty(uri.UserInfo))
            {
                var colon = uri.UserInfo.IndexOf(':');
                if (colon >= 0)
                {
                    var user = Uri.UnescapeDataString(uri.UserInfo.Substring(0, colon));
                    var pass = Uri.UnescapeDataString(uri.UserInfo.Substring(colon + 1));
                    if (!string.IsNullOrEmpty(user)) parts.Add($"Username={QuoteConnValue(user)}");
                    parts.Add($"Password={QuoteConnValue(pass)}");
                }
                else
                {
                    var user = Uri.UnescapeDataString(uri.UserInfo);
                    if (!string.IsNullOrEmpty(user)) parts.Add($"Username={QuoteConnValue(user)}");
                }
            }

            if (!string.IsNullOrEmpty(uri.Query))
            {
                foreach (var pair in uri.Query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries))
                {
                    var eq = pair.IndexOf('=');
                    var rawKey = eq >= 0 ? pair.Substring(0, eq) : pair;
                    var rawVal = eq >= 0 ? pair.Substring(eq + 1) : "";
                    var key = Uri.UnescapeDataString(rawKey.Replace('+', ' ')).Trim().ToLowerInvariant();
                    var val = Uri.UnescapeDataString(rawVal.Replace('+', ' ')).Trim();
                    if (key == "sslmode" && val.Length > 0)
                        parts.Add($"SSL Mode={QuoteConnValue(val)}");
                    else if ((key == "schema" || key == "search_path") && val.Length > 0)
                        parts.Add($"Search Path={QuoteConnValue(val)}");
                    else if (key == "options")
                    {
                        var marker = "-c search_path=";
                        var idx = val.IndexOf(marker, StringComparison.OrdinalIgnoreCase);
                        if (idx >= 0)
                        {
                            var rest = val.Substring(idx + marker.Length).Trim();
                            var end = rest.IndexOf(' ');
                            var schema = end >= 0 ? rest.Substring(0, end) : rest;
                            if (schema.Length > 0) parts.Add($"Search Path={QuoteConnValue(schema)}");
                        }
                    }
                    else if ((key == "connect_timeout" || key == "timeout") && val.Length > 0)
                        parts.Add($"Timeout={QuoteConnValue(val)}");
                    else if (key == "application_name" && val.Length > 0)
                        parts.Add($"Application Name={QuoteConnValue(val)}");
                }
            }

            return string.Join(";", parts);
        }

        private static string MapMysqlSslMode(string val)
        {
            switch ((val ?? "").Trim().ToLowerInvariant())
            {
                case "disable":
                case "disabled":
                case "none":
                    return "None";
                case "prefer":
                case "preferred":
                    return "Preferred";
                case "require":
                case "required":
                    return "Required";
                case "verify-ca":
                case "verifyca":
                case "verify_ca":
                    return "VerifyCA";
                case "verify-full":
                case "verify_identity":
                case "verifyfull":
                    return "VerifyFull";
                default:
                    return val;
            }
        }

        /// <summary>
        /// Converts a <c>mysql://</c>, <c>mysql2://</c>, or <c>mariadb://</c> URI
        /// into a MySqlConnector keyword/value connection string while passing
        /// ADO.NET keyword strings through.
        /// </summary>
        public static string NormalizeMysql(string connectionString)
        {
            var cs = (connectionString ?? "").Trim();
            string normalizedUri = null;
            if (cs.StartsWith("mysql://", StringComparison.OrdinalIgnoreCase))
                normalizedUri = cs;
            else if (cs.StartsWith("mysql2://", StringComparison.OrdinalIgnoreCase))
                normalizedUri = "mysql://" + cs.Substring("mysql2://".Length);
            else if (cs.StartsWith("mariadb://", StringComparison.OrdinalIgnoreCase))
                normalizedUri = "mysql://" + cs.Substring("mariadb://".Length);
            if (normalizedUri == null)
                return cs;

            var uri = new Uri(normalizedUri);
            var parts = new List<string>();
            if (!string.IsNullOrEmpty(uri.Host))
                parts.Add($"Server={QuoteConnValue(uri.Host)}");
            if (uri.Port > 0)
                parts.Add($"Port={uri.Port}");

            var db = Uri.UnescapeDataString(uri.AbsolutePath.TrimStart('/'));
            if (!string.IsNullOrEmpty(db))
                parts.Add($"Database={QuoteConnValue(db)}");

            if (!string.IsNullOrEmpty(uri.UserInfo))
            {
                var colon = uri.UserInfo.IndexOf(':');
                if (colon >= 0)
                {
                    var user = Uri.UnescapeDataString(uri.UserInfo.Substring(0, colon));
                    var pass = Uri.UnescapeDataString(uri.UserInfo.Substring(colon + 1));
                    if (!string.IsNullOrEmpty(user)) parts.Add($"User Id={QuoteConnValue(user)}");
                    parts.Add($"Password={QuoteConnValue(pass)}");
                }
                else
                {
                    var user = Uri.UnescapeDataString(uri.UserInfo);
                    if (!string.IsNullOrEmpty(user)) parts.Add($"User Id={QuoteConnValue(user)}");
                }
            }

            bool hasAllowPublicKeyRetrieval = false;
            if (!string.IsNullOrEmpty(uri.Query))
            {
                foreach (var pair in uri.Query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries))
                {
                    var eq = pair.IndexOf('=');
                    var rawKey = eq >= 0 ? pair.Substring(0, eq) : pair;
                    var rawVal = eq >= 0 ? pair.Substring(eq + 1) : "";
                    var key = Uri.UnescapeDataString(rawKey.Replace('+', ' ')).Trim().ToLowerInvariant();
                    var val = Uri.UnescapeDataString(rawVal.Replace('+', ' ')).Trim();
                    if ((key == "sslmode" || key == "ssl-mode") && val.Length > 0)
                        parts.Add($"SslMode={QuoteConnValue(MapMysqlSslMode(val))}");
                    else if (key == "allowpublickeyretrieval" && val.Length > 0)
                    {
                        hasAllowPublicKeyRetrieval = true;
                        parts.Add($"AllowPublicKeyRetrieval={QuoteConnValue(val)}");
                    }
                    else if (key == "charset" && val.Length > 0)
                        parts.Add($"CharSet={QuoteConnValue(val)}");
                    else if ((key == "connect_timeout" || key == "connecttimeout" || key == "timeout") && val.Length > 0)
                        parts.Add($"ConnectionTimeout={QuoteConnValue(val)}");
                }
            }
            if (!hasAllowPublicKeyRetrieval)
                parts.Add("AllowPublicKeyRetrieval=True");

            return string.Join(";", parts);
        }

        private static string MapMssqlKey(string rawKey)
        {
            switch ((rawKey ?? "").Trim().ToLowerInvariant())
            {
                case "database":
                case "dbname":
                    return "Database";
                case "user":
                case "username":
                case "uid":
                    return "User Id";
                case "password":
                case "pwd":
                    return "Password";
                case "encrypt":
                    return "Encrypt";
                case "trustservercertificate":
                    return "TrustServerCertificate";
                case "connecttimeout":
                case "connectiontimeout":
                case "connect_timeout":
                    return "Connect Timeout";
                default:
                    return (rawKey ?? "").Trim();
            }
        }

        private static string FormatMssqlServer(string host, int? port)
        {
            if (string.IsNullOrWhiteSpace(host)) return "";
            if (port.HasValue && port.Value > 0) return $"{host},{port.Value}";
            var colon = host.LastIndexOf(':');
            if (colon > 0 && !host.EndsWith("]") && int.TryParse(host.Substring(colon + 1), out var parsedPort))
                return $"{host.Substring(0, colon)},{parsedPort}";
            return host;
        }

        /// <summary>
        /// Converts AN5 <c>sqlserver://</c> or <c>mssql://</c> connection URIs into an ADO.NET SqlClient string.
        /// </summary>
        public static string NormalizeMssql(string connectionString)
        {
            var cs = (connectionString ?? "").Trim();
            string rest;
            if (cs.StartsWith("sqlserver://", StringComparison.OrdinalIgnoreCase))
                rest = cs.Substring("sqlserver://".Length);
            else if (cs.StartsWith("mssql://", StringComparison.OrdinalIgnoreCase))
                rest = cs.Substring("mssql://".Length);
            else
                return cs;

            var parts = new List<string>();
            if (rest.Contains(";"))
            {
                var segments = rest.Split(';', StringSplitOptions.RemoveEmptyEntries);
                if (segments.Length > 0 && !segments[0].Contains("="))
                {
                    var server = FormatMssqlServer(segments[0].Trim(), null);
                    if (!string.IsNullOrEmpty(server)) parts.Add($"Server={QuoteConnValue(server)}");
                    for (int i = 1; i < segments.Length; i++)
                    {
                        var seg = segments[i];
                        var eq = seg.IndexOf('=');
                        if (eq <= 0) continue;
                        var key = MapMssqlKey(seg.Substring(0, eq));
                        var val = seg.Substring(eq + 1).Trim();
                        parts.Add($"{key}={QuoteConnValue(val)}");
                    }
                    return string.Join(";", parts);
                }
            }

            var uri = new Uri("http://" + rest);
            var uriServer = FormatMssqlServer(uri.Host, uri.Port > 0 && !uri.IsDefaultPort ? uri.Port : (int?)null);
            if (!string.IsNullOrEmpty(uriServer)) parts.Add($"Server={QuoteConnValue(uriServer)}");
            var uriDb = Uri.UnescapeDataString(uri.AbsolutePath.TrimStart('/'));
            if (!string.IsNullOrEmpty(uriDb)) parts.Add($"Database={QuoteConnValue(uriDb)}");
            if (!string.IsNullOrEmpty(uri.UserInfo))
            {
                var colon = uri.UserInfo.IndexOf(':');
                if (colon >= 0)
                {
                    var user = Uri.UnescapeDataString(uri.UserInfo.Substring(0, colon));
                    var pass = Uri.UnescapeDataString(uri.UserInfo.Substring(colon + 1));
                    if (!string.IsNullOrEmpty(user)) parts.Add($"User Id={QuoteConnValue(user)}");
                    parts.Add($"Password={QuoteConnValue(pass)}");
                }
                else
                {
                    var user = Uri.UnescapeDataString(uri.UserInfo);
                    if (!string.IsNullOrEmpty(user)) parts.Add($"User Id={QuoteConnValue(user)}");
                }
            }
            if (!string.IsNullOrEmpty(uri.Query))
            {
                foreach (var pair in uri.Query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries))
                {
                    var eq = pair.IndexOf('=');
                    if (eq <= 0) continue;
                    var rawKey = Uri.UnescapeDataString(pair.Substring(0, eq).Replace('+', ' '));
                    var rawVal = Uri.UnescapeDataString(pair.Substring(eq + 1).Replace('+', ' '));
                    parts.Add($"{MapMssqlKey(rawKey)}={QuoteConnValue(rawVal)}");
                }
            }
            return string.Join(";", parts);
        }

        public static DbConnection Open(string connectionString, An5Dialect dialect)
        {
            if (IsVectorConnectionString(connectionString))
                throw new InvalidOperationException("Relational operation requires a SQL database; this An5DbContext is configured in vector-only mode.");
            DbConnection conn = dialect switch
            {
                An5Dialect.Postgres => new Npgsql.NpgsqlConnection(NormalizePostgres(connectionString)),
                An5Dialect.Mysql => new MySqlConnector.MySqlConnection(NormalizeMysql(connectionString)),
                An5Dialect.Sqlite => new Microsoft.Data.Sqlite.SqliteConnection(NormalizeSqlite(connectionString)),
                _ => new Microsoft.Data.SqlClient.SqlConnection(NormalizeMssql(connectionString))
            };
            conn.Open();
            if (dialect == An5Dialect.Sqlite)
            {
                // WAL keeps readers off the writer's back, and SQLite leaves
                // foreign keys off even when the schema declares them.
                using var pragma = conn.CreateCommand();
                pragma.CommandText = "PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;";
                pragma.ExecuteNonQuery();
            }
            return conn;
        }

        /// <summary>
        /// Adds a parameter. The name is stored without the @ prefix: Npgsql and
        /// Sqlite treat a leading @ as part of the name, while SqlClient adds it
        /// back, so stripping it is the only spelling all three agree on.
        /// </summary>
        public static DbParameter Bind(DbCommand cmd, string name, object value)
        {
            var p = cmd.CreateParameter();
            p.ParameterName = (name ?? "").TrimStart('@');
            p.Value = Bindable(value) ?? DBNull.Value;
            cmd.Parameters.Add(p);
            return p;
        }

        /// <summary>
        /// Converts a value into something the provider can bind.
        /// </summary>
        /// <remarks>
        /// A <c>VECTOR(n)</c> column is transmitted as a JSON array over TDS, so a float or
        /// double array is written in that form. The array itself is not bindable: the
        /// provider has no mapping for it, and the failure names the array rather than the
        /// column it was meant for.
        /// </remarks>
        public static object Bindable(object value)
        {
            // \`float[]\` and \`double[]\` are listed separately rather than through a shared
            // \`IEnumerable<double>\`: an array of value type is not covariant, so
            // \`float[]\` does not convert to it.
            if (value is float[] floats) return FormatVector(floats.Select(v => (double)v));
            if (value is double[] doubles) return FormatVector(doubles);
            if (value is ReadOnlyMemory<float> rom) return FormatVector(rom.ToArray().Select(v => (double)v));
            if (value is Memory<float> mem) return FormatVector(mem.ToArray().Select(v => (double)v));
            if (value is ReadOnlyMemory<double> romD) return FormatVector(romD.ToArray());
            if (value is Memory<double> memD) return FormatVector(memD.ToArray());
            if (value != null && value.GetType().Name.StartsWith("SqlVector"))
            {
                var memProp = value.GetType().GetProperty("Memory");
                if (memProp != null)
                {
                    var memVal = memProp.GetValue(value);
                    if (memVal != null) return Bindable(memVal);
                }
            }
            return value;
        }

        /// <summary>Renders a vector as the JSON array SQL Server expects.</summary>
        public static string FormatVector(IEnumerable<double> vector)
        {
            var parts = new List<string>();
            foreach (var value in vector)
            {
                parts.Add(value.ToString("R", System.Globalization.CultureInfo.InvariantCulture));
            }
            return "[" + string.Join(", ", parts) + "]";
        }

        /// <summary>Quotes an identifier for the dialect.</summary>
        public static string Quote(string name, An5Dialect dialect)
        {
            var raw = StripSegmentWrapping(name);
            if (dialect == An5Dialect.Mssql)
                return "[" + raw.Replace("]", "]]") + "]";
            if (dialect == An5Dialect.Mysql)
            {
                var q = ((char)96).ToString();
                return q + raw.Replace(q, q + q) + q;
            }
            return "\\"" + raw.Replace("\\"", "\\"\\"") + "\\"";
        }

        private static string StripSegmentWrapping(string name)
        {
            var s = (name ?? "").Trim();
            if (s.Length >= 2 && ((s[0] == '[' && s[s.Length - 1] == ']') || (s[0] == '"' && s[s.Length - 1] == '"') || (s[0] == (char)96 && s[s.Length - 1] == (char)96)))
                return s.Substring(1, s.Length - 2);
            return s;
        }

        public static string QuoteTable(string tableName, An5Dialect dialect)
        {
            var rawParts = (tableName ?? "").Split('.');
            var cleaned = new List<string>(rawParts.Length);
            foreach (var part in rawParts)
            {
                var seg = StripSegmentWrapping(part);
                if (seg.Length > 0) cleaned.Add(seg);
            }
            if (cleaned.Count == 0) return Quote(tableName ?? "", dialect);
            if ((dialect == An5Dialect.Sqlite || dialect == An5Dialect.Mysql) && cleaned.Count == 2 && cleaned[0].Equals("dbo", StringComparison.OrdinalIgnoreCase))
                cleaned.RemoveAt(0);
            return string.Join(".", cleaned.ConvertAll(p => Quote(p, dialect)));
        }

        /// <summary>Schema-less engines have no dbo prefix on the generated table names.</summary>
        public static string TableName(string tableName, An5Dialect dialect)
        {
            if (dialect != An5Dialect.Sqlite && dialect != An5Dialect.Mysql) return tableName;
            if (tableName.StartsWith("dbo.", StringComparison.OrdinalIgnoreCase))
                return tableName.Substring(4);
            return tableName;
        }
    }

    /// <summary>Relation definition emitted from schema metadata.</summary>
    public class An5RelationDef
    {
        public string ModelName { get; set; }
        public string RelationType { get; set; }
        public string ForeignKey { get; set; }
        public string LocalKey { get; set; }
    }

    /// <summary>Generated model-to-table, field, and relation metadata.</summary>
    public static class An5ClientMetadata
    {
        public static readonly Dictionary<string, string> ModelToTable = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
${(() => {
            const seen = new Set();
            return models.flatMap(m => {
                const fullTable = (0, types_1.dottedTableName)(m);
                return this.getAllPropertyVariations(m.name)
                    .filter(prop => { const l = prop.toLowerCase(); if (seen.has(l))
                    return false; seen.add(l); return true; })
                    .map(prop => `            { "${prop}", "${fullTable}" },`);
            }).join('\n');
        })()}
        };

        public static readonly Dictionary<string, Dictionary<string, string>> ModelFields = new Dictionary<string, Dictionary<string, string>>(StringComparer.OrdinalIgnoreCase)
        {
${(() => {
            const seenModel = new Set();
            return models.flatMap(m => {
                const fieldPairs = [];
                const seen = new Set();
                for (const f of m.fields) {
                    for (const alias of [f.name, this.toSnakeCase(f.name), this.capitalize(f.name)]) {
                        const lower = alias.toLowerCase();
                        if (!seen.has(lower)) {
                            seen.add(lower);
                            fieldPairs.push(`{ "${alias}", "${f.name}" }`);
                        }
                    }
                }
                const dictBody = fieldPairs.join(', ');
                return this.getAllPropertyVariations(m.name)
                    .filter(prop => { const l = prop.toLowerCase(); if (seenModel.has(l))
                    return false; seenModel.add(l); return true; })
                    .map(prop => `            { "${prop}", new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) { ${dictBody} } },`);
            }).join('\n');
        })()}
        };

        public static readonly Dictionary<string, string> ModelPrimaryKeys = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
${(() => {
            const seenModel = new Set();
            return models.flatMap(m => {
                const idField = m.fields.find(f => f.isId) ?? m.fields[0];
                const pkCol = idField ? idField.name : 'id';
                return this.getAllPropertyVariations(m.name)
                    .filter(prop => { const l = prop.toLowerCase(); if (seenModel.has(l))
                    return false; seenModel.add(l); return true; })
                    .map(prop => `            { "${prop}", "${pkCol}" },`);
            }).join('\n');
        })()}
        };

        public static readonly Dictionary<string, bool> ModelPrimaryKeyIsString = new Dictionary<string, bool>(StringComparer.OrdinalIgnoreCase)
        {
${(() => {
            const seenModel = new Set();
            return models.flatMap(m => {
                const idField = m.fields.find(f => f.isId) ?? m.fields[0];
                const isStringPk = idField ? (0, type_kinds_1.fieldKind)(idField, this.provider) === 'string' : false;
                return this.getAllPropertyVariations(m.name)
                    .filter(prop => { const l = prop.toLowerCase(); if (seenModel.has(l))
                    return false; seenModel.add(l); return true; })
                    .map(prop => `            { "${prop}", ${isStringPk ? 'true' : 'false'} },`);
            }).join('\n');
        })()}
        };

        public static string ResolveIdField(string modelName)
        {
            if (!string.IsNullOrEmpty(modelName) && ModelPrimaryKeys.TryGetValue(modelName, out var pk) && !string.IsNullOrEmpty(pk))
                return pk;
            return "Id";
        }

        public static readonly Dictionary<string, Dictionary<string, An5RelationDef>> RelationMap = new Dictionary<string, Dictionary<string, An5RelationDef>>(StringComparer.OrdinalIgnoreCase)
        {
${(() => {
            const seenModel = new Set();
            return models.flatMap(m => {
                const relEntries = m.relations.map(rel => {
                    const target = this.capitalize(rel.type);
                    const relType = rel.isArray ? 'many' : 'one';
                    const fk = rel.foreignKey || 'id';
                    const lk = rel.localKey || 'id';
                    return `{ "${rel.name}", new An5RelationDef { ModelName = "${target}", RelationType = "${relType}", ForeignKey = "${fk}", LocalKey = "${lk}" } }`;
                }).join(', ');
                return this.getAllPropertyVariations(m.name)
                    .filter(prop => { const l = prop.toLowerCase(); if (seenModel.has(l))
                    return false; seenModel.add(l); return true; })
                    .map(prop => `            { "${prop}", new Dictionary<string, An5RelationDef>(StringComparer.OrdinalIgnoreCase) { ${relEntries} } },`);
            }).join('\n');
        })()}
        };

        public static string ToSnakeCase(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            var sb = new System.Text.StringBuilder(s.Length + 4);
            for (int i = 0; i < s.Length; i++)
            {
                var ch = s[i];
                if (ch >= 'A' && ch <= 'Z')
                {
                    if (i > 0)
                    {
                        var prev = s[i - 1];
                        var hasNextLower = i + 1 < s.Length && s[i + 1] >= 'a' && s[i + 1] <= 'z';
                        var prevIsUpper = prev >= 'A' && prev <= 'Z';
                        if (prev != '_' && (!prevIsUpper || hasNextLower))
                            sb.Append('_');
                    }
                    sb.Append(char.ToLowerInvariant(ch));
                }
                else
                {
                    sb.Append(ch);
                }
            }
            return sb.ToString();
        }

        public static string ResolveTable(string modelName)
        {
            if (string.IsNullOrEmpty(modelName)) return modelName ?? "";
            return ModelToTable.TryGetValue(modelName, out var tbl) ? tbl : modelName;
        }

        public static bool ModelHasFields(string modelName)
        {
            return !string.IsNullOrEmpty(modelName)
                && ModelFields.TryGetValue(modelName, out var map)
                && map.Count > 0;
        }

        public static bool ModelHasField(string modelName, string col)
        {
            return TryResolveColumn(modelName, col, out _);
        }

        public static bool TryResolveColumn(string modelName, string col, out string resolved)
        {
            resolved = col;
            if (string.IsNullOrEmpty(modelName) || string.IsNullOrEmpty(col)) return false;
            if (!ModelFields.TryGetValue(modelName, out var map) || map.Count == 0) return false;
            if (map.TryGetValue(col, out var direct))
            {
                resolved = direct;
                return true;
            }
            var snake = ToSnakeCase(col);
            if (map.TryGetValue(snake, out var bySnake))
            {
                resolved = bySnake;
                return true;
            }
            return false;
        }

        public static string ResolveColumn(string modelName, string col)
        {
            return TryResolveColumn(modelName, col, out var resolved) ? resolved : col;
        }

        public static bool ResolveRelationEntry(string modelName, string relKey, out string canonicalKey, out An5RelationDef relation)
        {
            canonicalKey = null;
            relation = null;
            if (string.IsNullOrEmpty(modelName) || string.IsNullOrEmpty(relKey)) return false;
            if (!RelationMap.TryGetValue(modelName, out var rels) || rels.Count == 0) return false;
            foreach (var kv in rels)
            {
                if (string.Equals(kv.Key, relKey, StringComparison.OrdinalIgnoreCase))
                {
                    canonicalKey = kv.Key;
                    relation = kv.Value;
                    return true;
                }
            }
            var snake = ToSnakeCase(relKey);
            foreach (var kv in rels)
            {
                if (string.Equals(ToSnakeCase(kv.Key), snake, StringComparison.OrdinalIgnoreCase))
                {
                    canonicalKey = kv.Key;
                    relation = kv.Value;
                    return true;
                }
            }
            return false;
        }

        public static bool ResolveRelation(string modelName, string relKey, out An5RelationDef relation)
        {
            return ResolveRelationEntry(modelName, relKey, out _, out relation);
        }

        public static (string ChildCol, string ParentCol) ResolveRelationKeys(string parentModel, An5RelationDef rel)
        {
            if (rel == null) return ("id", "id");
            var rawFK = string.IsNullOrEmpty(rel.ForeignKey) ? "id" : rel.ForeignKey;
            var rawLK = string.IsNullOrEmpty(rel.LocalKey) ? "id" : rel.LocalKey;
            if (rel.RelationType == "many")
                return (ResolveColumn(rel.ModelName, rawFK), ResolveColumn(parentModel, rawLK));
            if ((ModelHasField(rel.ModelName, rawFK) && !ModelHasField(rel.ModelName, rawLK))
                || (ModelHasField(parentModel, rawLK) && !ModelHasField(parentModel, rawFK)))
            {
                return (ResolveColumn(rel.ModelName, rawFK), ResolveColumn(parentModel, rawLK));
            }
            return (ResolveColumn(rel.ModelName, rawLK), ResolveColumn(parentModel, rawFK));
        }
    }

    internal sealed class An5IncludeEntry
    {
        public string CanonicalKey { get; set; }
        public An5RelationDef Relation { get; set; }
        public object SubWhere { get; set; }
        public object SubOrderBy { get; set; }
        public int? SubTake { get; set; }
        public int? SubSkip { get; set; }
        public List<string> SubSelect { get; set; }
        public An5IncludeSpec SubInclude { get; set; }
    }

    internal sealed class An5IncludeSpec
    {
        public Dictionary<string, An5IncludeEntry> Entries { get; } = new Dictionary<string, An5IncludeEntry>(StringComparer.OrdinalIgnoreCase);
        public bool IncludeCount { get; set; }
        public bool CountAll { get; set; }
        public Dictionary<string, object> CountRelations { get; } = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);

        public bool HasWork => IncludeCount || Entries.Count > 0;

        public HashSet<string> GetRequiredParentCols(string modelName)
        {
            var required = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var entry in Entries.Values)
            {
                var (_, parentCol) = An5ClientMetadata.ResolveRelationKeys(modelName, entry.Relation);
                if (!string.IsNullOrEmpty(parentCol)) required.Add(parentCol);
            }
            if (IncludeCount && An5ClientMetadata.RelationMap.TryGetValue(modelName, out var rels))
            {
                if (CountAll)
                {
                    foreach (var kv in rels)
                    {
                        if (kv.Value.RelationType != "many") continue;
                        var (_, parentCol) = An5ClientMetadata.ResolveRelationKeys(modelName, kv.Value);
                        if (!string.IsNullOrEmpty(parentCol)) required.Add(parentCol);
                    }
                }
                else
                {
                    foreach (var relName in CountRelations.Keys)
                    {
                        if (An5ClientMetadata.ResolveRelation(modelName, relName, out var rDef) && rDef != null)
                        {
                            var (_, parentCol) = An5ClientMetadata.ResolveRelationKeys(modelName, rDef);
                            if (!string.IsNullOrEmpty(parentCol)) required.Add(parentCol);
                        }
                    }
                }
            }
            return required;
        }
    }

    internal static class An5WhereBuilder
    {
        private static readonly HashSet<string> ScalarOperators = new HashSet<string>(StringComparer.Ordinal)
        { "equals", "in", "notIn", "contains", "startsWith", "endsWith", "not", "gte", "lte", "gt", "lt", "mode" };

        private static readonly HashSet<string> RelationOperators = new HashSet<string>(StringComparer.Ordinal)
        { "some", "none", "every", "is", "isNot", "is_not" };

        private static readonly Dictionary<string, string> AggregateHavingOps = new Dictionary<string, string>(StringComparer.Ordinal)
        {
            { "_count", "COUNT" },
            { "_sum", "SUM" },
            { "_avg", "AVG" },
            { "_min", "MIN" },
            { "_max", "MAX" },
        };

        internal static string SanitizeIdentifier(string s)
        {
            var sb = new System.Text.StringBuilder((s ?? "").Length);
            foreach (var ch in (s ?? ""))
                sb.Append(char.IsLetterOrDigit(ch) || ch == '_' ? ch : '_');
            var res = sb.ToString();
            return res.Length > 0 && char.IsLetter(res[0]) ? res : "col_" + res;
        }

        private static string SanitizeAlias(string s)
        {
            var sb = new System.Text.StringBuilder((s ?? "").Length);
            foreach (var ch in (s ?? ""))
                sb.Append(char.IsLetterOrDigit(ch) || ch == '_' ? ch : '_');
            var res = sb.ToString();
            return res.Length > 0 && char.IsLetter(res[0]) ? res : "rel_" + res;
        }

        private static bool IsNonScalarCollection(object value)
        {
            if (value == null || value is string || value is byte[]) return false;
            return value is System.Collections.IEnumerable;
        }

        public static string BuildWhere(
            object whereVal,
            string modelName,
            An5Dialect dialect,
            Dictionary<string, object> parameters,
            ref int paramIdx)
        {
            if (whereVal == null) return "";
            if (whereVal is IAn5WhereInput)
                return BuildWhereFromObject(whereVal, modelName, dialect, parameters, ref paramIdx, "", "", "");
            if (whereVal is IDictionary<string, object> wd)
                return BuildWhereFromDict(wd, modelName, dialect, parameters, ref paramIdx, "", "", "");
            throw new ArgumentException($"Unsupported Where payload type '{whereVal.GetType().Name}'.");
        }

        private static string FormatOrderExpr(string col, object rawSpec, An5Dialect dialect)
        {
            var dirRaw = rawSpec?.ToString() ?? string.Empty;
            string nulls = null;
            if (rawSpec is IDictionary<string, object> specObj)
            {
                dirRaw = specObj.TryGetValue("sort", out var s) && s != null ? s.ToString() : string.Empty;
                if (specObj.TryGetValue("nulls", out var rn) && rn is string ns)
                {
                    var up = ns.Trim().ToUpperInvariant();
                    if (up == "FIRST" || up == "LAST") nulls = up;
                }
            }
            else if (rawSpec is IDictionary<string, string> specStr)
            {
                dirRaw = specStr.TryGetValue("sort", out var s) && s != null ? s : string.Empty;
                if (specStr.TryGetValue("nulls", out var ns) && !string.IsNullOrEmpty(ns))
                {
                    var up = ns.Trim().ToUpperInvariant();
                    if (up == "FIRST" || up == "LAST") nulls = up;
                }
            }
            var dirStr = dirRaw?.Trim().ToUpperInvariant() == "DESC" ? "DESC" : "ASC";
            if (nulls == null) return $"{col} {dirStr}";
            if (dialect == An5Dialect.Postgres || dialect == An5Dialect.Sqlite)
                return $"{col} {dirStr} NULLS {nulls}";
            var nullRank = nulls == "FIRST" ? 0 : 1;
            var nonNullRank = nulls == "FIRST" ? 1 : 0;
            return $"CASE WHEN {col} IS NULL THEN {nullRank} ELSE {nonNullRank} END ASC, {col} {dirStr}";
        }

        public static string BuildOrderBy(object orderByVal, string modelName, An5Dialect dialect)
        {
            if (orderByVal == null) return "";
            var entries = orderByVal is System.Collections.IList list && !(orderByVal is IDictionary<string, object>) && !(orderByVal is IDictionary<string, string>)
                ? list
                : new object[] { orderByVal };
            var orderParts = new List<string>();
            foreach (var entry in entries)
            {
                if (entry == null) continue;
                if (entry is IDictionary<string, object> dict)
                {
                    foreach (var kv in dict)
                    {
                        if (kv.Value == null) continue;
                        var col = An5Provider.Quote(An5ClientMetadata.ResolveColumn(modelName, kv.Key), dialect);
                        orderParts.Add(FormatOrderExpr(col, kv.Value, dialect));
                    }
                    continue;
                }
                if (entry is IDictionary<string, string> sdict)
                {
                    foreach (var kv in sdict)
                    {
                        if (string.IsNullOrEmpty(kv.Value)) continue;
                        var col = An5Provider.Quote(An5ClientMetadata.ResolveColumn(modelName, kv.Key), dialect);
                        orderParts.Add(FormatOrderExpr(col, kv.Value, dialect));
                    }
                    continue;
                }
                foreach (var prop in entry.GetType().GetProperties(BindingFlags.Public | BindingFlags.Instance))
                {
                    var dirObj = prop.GetValue(entry);
                    if (dirObj == null) continue;
                    var col = An5Provider.Quote(An5ClientMetadata.ResolveColumn(modelName, prop.Name), dialect);
                    orderParts.Add(FormatOrderExpr(col, dirObj, dialect));
                }
            }
            return orderParts.Count > 0 ? "ORDER BY " + string.Join(", ", orderParts) : "";
        }

        public static string BuildHaving(
            object havingVal,
            string modelName,
            An5Dialect dialect,
            List<string> resolvedByCols,
            Dictionary<string, object> parameters,
            ref int paramIdx)
        {
            if (havingVal == null) return "";
            var bySet = new HashSet<string>(resolvedByCols ?? new List<string>(), StringComparer.OrdinalIgnoreCase);
            if (havingVal is IAn5HavingInput)
                return BuildHavingFromObject(havingVal, modelName, dialect, bySet, parameters, ref paramIdx);
            if (havingVal is IDictionary<string, object> hd)
                return BuildHavingFromDict(hd, modelName, dialect, bySet, parameters, ref paramIdx);
            throw new ArgumentException($"Unsupported Having payload type '{havingVal.GetType().Name}'.");
        }

        private static readonly HashSet<string> QueryEnvelopeKeys = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        { "where", "orderBy", "take", "skip", "select", "include" };

        private static bool IsPocoContainer(object val)
        {
            if (val == null || val is string || val is byte[] || val is ValueType) return false;
            if (val is System.Collections.IEnumerable) return false;
            if (val is IAn5QueryArgs || val is IAn5WhereInput || val is IAn5HavingInput || val is IAn5GroupByArgs) return false;
            return true;
        }

        private static List<KeyValuePair<string, object>> ReadKeyValueEntries(object container, string errContext, bool skipNulls)
        {
            var entries = new List<KeyValuePair<string, object>>();
            if (container is System.Collections.IDictionary dict)
            {
                foreach (System.Collections.DictionaryEntry de in dict)
                {
                    if (!(de.Key is string keyStr) || string.IsNullOrWhiteSpace(keyStr))
                        throw new ArgumentException($"{errContext}: dictionary keys must be non-empty strings.");
                    if (skipNulls && de.Value == null) continue;
                    entries.Add(new KeyValuePair<string, object>(keyStr, de.Value));
                }
                return entries;
            }
            foreach (var prop in container.GetType().GetProperties(BindingFlags.Public | BindingFlags.Instance))
            {
                if (prop.GetIndexParameters().Length > 0) continue;
                var v = prop.GetValue(container);
                if (skipNulls && v == null) continue;
                entries.Add(new KeyValuePair<string, object>(prop.Name, v));
            }
            return entries;
        }

        private static bool IsQueryEnvelopeDict(IDictionary<string, object> dict, string modelName)
        {
            if (dict == null || dict.Count == 0) return false;
            foreach (var k in dict.Keys)
            {
                if (string.IsNullOrEmpty(k) || !QueryEnvelopeKeys.Contains(k)) return false;
                if (!string.IsNullOrEmpty(modelName)
                    && (An5ClientMetadata.ModelHasField(modelName, k) || An5ClientMetadata.ResolveRelation(modelName, k, out _)))
                {
                    return false;
                }
            }
            return true;
        }

        public static List<string> ExtractSelectCols(string modelName, object selectVal)
        {
            if (selectVal == null) return null;
            if (selectVal is IEnumerable<string> selList)
            {
                var cols = new List<string>();
                foreach (var col in selList)
                    if (!string.IsNullOrEmpty(col))
                        cols.Add(An5ClientMetadata.ResolveColumn(modelName, col));
                return cols;
            }
            if (selectVal is System.Collections.IDictionary selDict)
            {
                var cols = new List<string>();
                foreach (System.Collections.DictionaryEntry de in selDict)
                {
                    if (!(de.Key is string colKey) || string.IsNullOrWhiteSpace(colKey))
                        throw new ArgumentException("Select dictionary keys must be non-empty strings.");
                    if (de.Value != null && Convert.ToBoolean(de.Value))
                        cols.Add(An5ClientMetadata.ResolveColumn(modelName, colKey));
                }
                return cols;
            }
            if (selectVal is System.Collections.IEnumerable selEnum && !(selectVal is string))
            {
                var cols = new List<string>();
                foreach (var item in selEnum)
                {
                    var s = item?.ToString();
                    if (!string.IsNullOrEmpty(s))
                        cols.Add(An5ClientMetadata.ResolveColumn(modelName, s));
                }
                return cols;
            }
            throw new ArgumentException($"Unsupported Select payload type '{selectVal.GetType().Name}'.");
        }

        private static void ParseCountPayload(string modelName, object countVal, An5IncludeSpec spec)
        {
            if (countVal == null) return;
            if (countVal is bool cb)
            {
                if (cb)
                {
                    spec.IncludeCount = true;
                    spec.CountAll = true;
                }
                return;
            }
            if (!(countVal is System.Collections.IDictionary) && !IsPocoContainer(countVal))
                throw new ArgumentException($"Unsupported _count payload type '{countVal.GetType().Name}' for model '{modelName}'.");

            var rawEntries = ReadKeyValueEntries(countVal, $"_count on '{modelName}'", false);
            List<KeyValuePair<string, object>> targetEntries = rawEntries;

            foreach (var kv in rawEntries)
            {
                if (string.Equals(kv.Key, "select", StringComparison.OrdinalIgnoreCase))
                {
                    if (rawEntries.Count > 1)
                        throw new ArgumentException($"Unknown option alongside 'select' in _count for model '{modelName}'.");
                    if (kv.Value == null || (!(kv.Value is System.Collections.IDictionary) && !IsPocoContainer(kv.Value)))
                        throw new ArgumentException($"_count.select for model '{modelName}' must be a map of relation names.");
                    targetEntries = ReadKeyValueEntries(kv.Value, $"_count.select on '{modelName}'", false);
                    break;
                }
            }

            spec.IncludeCount = true;
            spec.CountAll = false;

            foreach (var kv in targetEntries)
            {
                if (!An5ClientMetadata.ResolveRelationEntry(modelName, kv.Key, out var canonRel, out var rDef))
                    throw new ArgumentException($"Unknown relation '{kv.Key}' in _count for model '{modelName}'.");
                if (kv.Value == null) continue;
                if (kv.Value is bool rb)
                {
                    if (rb) spec.CountRelations[canonRel] = null;
                    continue;
                }
                if (!(kv.Value is System.Collections.IDictionary) && !IsPocoContainer(kv.Value))
                    throw new ArgumentException($"Unsupported _count option type '{kv.Value.GetType().Name}' for relation '{kv.Key}' on '{modelName}'.");

                object countWhere = null;
                foreach (var opt in ReadKeyValueEntries(kv.Value, $"_count.{kv.Key} on '{modelName}'", true))
                {
                    if (!string.Equals(opt.Key, "where", StringComparison.OrdinalIgnoreCase))
                        throw new ArgumentException($"Unknown _count option '{opt.Key}' for relation '{kv.Key}' on '{modelName}'.");
                    countWhere = opt.Value;
                }
                if (countWhere != null)
                {
                    int dummyIdx = 0;
                    BuildWhere(countWhere, rDef.ModelName, An5Dialect.Sqlite, new Dictionary<string, object>(), ref dummyIdx);
                }
                spec.CountRelations[canonRel] = countWhere;
            }
        }

        private static An5IncludeEntry ParseRelationIncludeOption(string parentModel, string canonKey, An5RelationDef rel, object val)
        {
            if (val is bool rb)
            {
                if (!rb) return null;
                return new An5IncludeEntry { CanonicalKey = canonKey, Relation = rel };
            }
            if (val is IAn5Include)
            {
                return new An5IncludeEntry
                {
                    CanonicalKey = canonKey,
                    Relation = rel,
                    SubInclude = ParseIncludeSpec(rel.ModelName, val),
                };
            }
            if (!(val is System.Collections.IDictionary) && !(val is IAn5QueryArgs) && !IsPocoContainer(val))
                throw new ArgumentException($"Unsupported Include option type '{val.GetType().Name}' for relation '{canonKey}' on '{parentModel}'.");

            object subWhere = null;
            object subOrderBy = null;
            int? subTake = null;
            int? subSkip = null;
            List<string> subSelect = null;
            object subIncludeRaw = null;

            bool isDict = val is System.Collections.IDictionary;
            var optEntries = ReadKeyValueEntries(val, $"Include.{canonKey} on '{parentModel}'", true);
            foreach (var opt in optEntries)
            {
                var k = opt.Key;
                var ov = opt.Value;
                if (string.Equals(k, "where", StringComparison.OrdinalIgnoreCase))
                {
                    subWhere = ov;
                }
                else if (string.Equals(k, "orderBy", StringComparison.OrdinalIgnoreCase))
                {
                    subOrderBy = ov;
                }
                else if (string.Equals(k, "take", StringComparison.OrdinalIgnoreCase))
                {
                    int t = Convert.ToInt32(ov);
                    if (t < 0) throw new ArgumentException($"Include.take for relation '{canonKey}' on '{parentModel}' cannot be negative.");
                    subTake = t;
                }
                else if (string.Equals(k, "skip", StringComparison.OrdinalIgnoreCase))
                {
                    int s = Convert.ToInt32(ov);
                    if (s < 0) throw new ArgumentException($"Include.skip for relation '{canonKey}' on '{parentModel}' cannot be negative.");
                    subSkip = s;
                }
                else if (string.Equals(k, "select", StringComparison.OrdinalIgnoreCase))
                {
                    subSelect = ExtractSelectCols(rel.ModelName, ov);
                }
                else if (string.Equals(k, "include", StringComparison.OrdinalIgnoreCase))
                {
                    subIncludeRaw = ov;
                }
                else if (isDict || !(val is IAn5QueryArgs))
                {
                    throw new ArgumentException($"Unknown Include option '{k}' for relation '{canonKey}' on '{parentModel}'.");
                }
            }

            if (subWhere != null)
            {
                int dummyIdx = 0;
                BuildWhere(subWhere, rel.ModelName, An5Dialect.Sqlite, new Dictionary<string, object>(), ref dummyIdx);
            }

            return new An5IncludeEntry
            {
                CanonicalKey = canonKey,
                Relation = rel,
                SubWhere = subWhere,
                SubOrderBy = subOrderBy,
                SubTake = subTake,
                SubSkip = subSkip,
                SubSelect = subSelect,
                SubInclude = ParseIncludeSpec(rel.ModelName, subIncludeRaw),
            };
        }

        internal static An5IncludeSpec ParseIncludeSpec(string modelName, object includeVal)
        {
            if (includeVal == null) return null;
            if (!(includeVal is IAn5Include) && !(includeVal is System.Collections.IDictionary) && !IsPocoContainer(includeVal))
                throw new ArgumentException($"Unsupported Include payload type '{includeVal.GetType().Name}' for model '{modelName}'.");

            var spec = new An5IncludeSpec();
            var skipNulls = !(includeVal is System.Collections.IDictionary);
            foreach (var kv in ReadKeyValueEntries(includeVal, $"Include on '{modelName}'", skipNulls))
            {
                if (string.Equals(kv.Key, "_count", StringComparison.OrdinalIgnoreCase))
                {
                    ParseCountPayload(modelName, kv.Value, spec);
                    continue;
                }
                if (!An5ClientMetadata.ResolveRelationEntry(modelName, kv.Key, out var canonKey, out var rel))
                    throw new ArgumentException($"Unknown relation '{kv.Key}' in Include for model '{modelName}'.");
                if (kv.Value == null) continue;
                var entry = ParseRelationIncludeOption(modelName, canonKey, rel, kv.Value);
                if (entry != null) spec.Entries[canonKey] = entry;
                else spec.Entries.Remove(canonKey);
            }
            return spec;
        }

        public static string BuildColumnInCondition(
            string modelName,
            string colName,
            List<object> values,
            An5Dialect dialect,
            Dictionary<string, object> parameters,
            ref int paramIdx)
        {
            if (values == null || values.Count == 0) return "1=0";
            var quotedCol = An5Provider.Quote(An5ClientMetadata.ResolveColumn(modelName, colName), dialect);
            var phs = new List<string>(values.Count);
            foreach (var v in values)
                phs.Add(AddParam(parameters, ref paramIdx, v));
            return $"{quotedCol} IN ({string.Join(", ", phs)})";
        }

        public static void ParseArgs(
            object args,
            string modelName,
            An5Dialect dialect,
            out string whereSql,
            out string orderBySql,
            out int? take,
            out int? skip,
            out List<string> selectCols,
            out Dictionary<string, object> parameters)
        {
            ParseArgs(args, modelName, dialect, out whereSql, out orderBySql, out take, out skip, out selectCols, out _, out parameters);
        }

        public static void ParseArgs(
            object args,
            string modelName,
            An5Dialect dialect,
            out string whereSql,
            out string orderBySql,
            out int? take,
            out int? skip,
            out List<string> selectCols,
            out object includeVal,
            out Dictionary<string, object> parameters)
        {
            whereSql = "";
            orderBySql = "";
            take = null;
            skip = null;
            selectCols = null;
            includeVal = null;
            parameters = new Dictionary<string, object>();
            if (args == null) return;

            int paramIdx = 0;
            if (args is IAn5WhereInput)
            {
                whereSql = BuildWhereFromObject(args, modelName, dialect, parameters, ref paramIdx, "", "", "");
                return;
            }
            if (args is IDictionary<string, object> rawDict)
            {
                if (IsQueryEnvelopeDict(rawDict, modelName))
                {
                    foreach (var kv in rawDict)
                    {
                        if (kv.Value == null) continue;
                        if (string.Equals(kv.Key, "where", StringComparison.OrdinalIgnoreCase))
                            whereSql = BuildWhere(kv.Value, modelName, dialect, parameters, ref paramIdx);
                        else if (string.Equals(kv.Key, "orderBy", StringComparison.OrdinalIgnoreCase))
                            orderBySql = BuildOrderBy(kv.Value, modelName, dialect);
                        else if (string.Equals(kv.Key, "take", StringComparison.OrdinalIgnoreCase))
                            take = Convert.ToInt32(kv.Value);
                        else if (string.Equals(kv.Key, "skip", StringComparison.OrdinalIgnoreCase))
                            skip = Convert.ToInt32(kv.Value);
                        else if (string.Equals(kv.Key, "select", StringComparison.OrdinalIgnoreCase))
                            selectCols = ExtractSelectCols(modelName, kv.Value);
                        else if (string.Equals(kv.Key, "include", StringComparison.OrdinalIgnoreCase))
                            includeVal = kv.Value;
                    }
                    return;
                }
                whereSql = BuildWhereFromDict(rawDict, modelName, dialect, parameters, ref paramIdx, "", "", "");
                return;
            }

            var argType = args.GetType();
            var hasWhereProp = argType.GetProperty("Where", BindingFlags.Public | BindingFlags.Instance) != null;
            var hasOrderProp = argType.GetProperty("OrderBy", BindingFlags.Public | BindingFlags.Instance) != null;
            var hasTakeProp = argType.GetProperty("Take", BindingFlags.Public | BindingFlags.Instance) != null;
            var hasSkipProp = argType.GetProperty("Skip", BindingFlags.Public | BindingFlags.Instance) != null;
            var hasSelectProp = argType.GetProperty("Select", BindingFlags.Public | BindingFlags.Instance) != null;
            var hasIncludeProp = argType.GetProperty("Include", BindingFlags.Public | BindingFlags.Instance) != null;
            if (!(args is IAn5QueryArgs) && !hasWhereProp && !hasOrderProp && !hasTakeProp && !hasSkipProp && !hasSelectProp && !hasIncludeProp)
                throw new ArgumentException($"Unsupported query args type '{argType.Name}'.");

            var whereVal = argType.GetProperty("Where", BindingFlags.Public | BindingFlags.Instance)?.GetValue(args);
            whereSql = BuildWhere(whereVal, modelName, dialect, parameters, ref paramIdx);

            var orderByVal = argType.GetProperty("OrderBy", BindingFlags.Public | BindingFlags.Instance)?.GetValue(args);
            orderBySql = BuildOrderBy(orderByVal, modelName, dialect);

            var takeVal = argType.GetProperty("Take", BindingFlags.Public | BindingFlags.Instance)?.GetValue(args);
            if (takeVal != null) take = Convert.ToInt32(takeVal);

            var skipVal = argType.GetProperty("Skip", BindingFlags.Public | BindingFlags.Instance)?.GetValue(args);
            if (skipVal != null) skip = Convert.ToInt32(skipVal);

            var selectVal = argType.GetProperty("Select", BindingFlags.Public | BindingFlags.Instance)?.GetValue(args);
            if (selectVal != null) selectCols = ExtractSelectCols(modelName, selectVal);

            includeVal = argType.GetProperty("Include", BindingFlags.Public | BindingFlags.Instance)?.GetValue(args);
        }

        private static string AddParam(Dictionary<string, object> parameters, ref int paramIdx, object value)
        {
            var name = "p_" + (paramIdx++);
            parameters[name] = value;
            return "@" + name;
        }

        private static string BuildWhereFromObject(
            object whereObj,
            string modelName,
            An5Dialect dialect,
            Dictionary<string, object> parameters,
            ref int paramIdx,
            string prefix,
            string selfRef,
            string colPrefix)
        {
            if (whereObj == null) return "";
            if (whereObj is IDictionary<string, object> dict)
                return BuildWhereFromDict(dict, modelName, dialect, parameters, ref paramIdx, prefix, selfRef, colPrefix);

            var parts = new List<string>();
            var props = whereObj.GetType().GetProperties(BindingFlags.Public | BindingFlags.Instance);
            foreach (var prop in props)
            {
                var val = prop.GetValue(whereObj);
                if (val == null) continue;
                var name = prop.Name;

                if (name == "AND" && val is System.Collections.IList andList)
                {
                    var subs = new List<string>();
                    int idx = 0;
                    foreach (var item in andList)
                    {
                        if (item == null) continue;
                        var sub = BuildWhereFromObject(item, modelName, dialect, parameters, ref paramIdx, $"{prefix}AND{idx++}_", selfRef, colPrefix);
                        if (!string.IsNullOrEmpty(sub)) subs.Add(sub);
                    }
                    if (subs.Count > 0) parts.Add("(" + string.Join(" AND ", subs) + ")");
                    continue;
                }
                if (name == "OR" && val is System.Collections.IList orList)
                {
                    var subs = new List<string>();
                    int idx = 0;
                    foreach (var item in orList)
                    {
                        if (item == null) continue;
                        var sub = BuildWhereFromObject(item, modelName, dialect, parameters, ref paramIdx, $"{prefix}OR{idx++}_", selfRef, colPrefix);
                        subs.Add(string.IsNullOrEmpty(sub) ? "1=1" : sub);
                    }
                    parts.Add(subs.Count > 0 ? "(" + string.Join(" OR ", subs) + ")" : "1=0");
                    continue;
                }
                if (name == "NOT")
                {
                    var sub = BuildWhereFromObject(val, modelName, dialect, parameters, ref paramIdx, $"{prefix}NOT_", selfRef, colPrefix);
                    parts.Add("NOT (" + (string.IsNullOrEmpty(sub) ? "1=1" : sub) + ")");
                    continue;
                }

                if (val is IListRelationFilter lrf)
                {
                    if (!An5ClientMetadata.ResolveRelation(modelName, name, out var rel))
                        throw new ArgumentException($"Relation metadata not found for '{name}' on '{modelName}'.");
                    if (rel.RelationType != "many")
                        throw new ArgumentException($"Relation '{name}' on '{modelName}' is to-one and cannot use ListRelationFilter.");

                    var childTable = An5Provider.QuoteTable(An5ClientMetadata.ResolveTable(rel.ModelName), dialect);
                    var (childKey, parentKey) = An5ClientMetadata.ResolveRelationKeys(modelName, rel);
                    var childCol = An5Provider.Quote(childKey, dialect);
                    var parentCol = An5Provider.Quote(parentKey, dialect);
                    var parentRef = !string.IsNullOrEmpty(selfRef)
                        ? $"{selfRef}."
                        : $"{An5Provider.QuoteTable(An5ClientMetadata.ResolveTable(modelName), dialect)}.";
                    var relSnake = An5ClientMetadata.ToSnakeCase(name);

                    foreach (var entry in new (string Op, object Target)[] { ("some", lrf.SomeTarget), ("none", lrf.NoneTarget), ("every", lrf.EveryTarget) })
                    {
                        if (entry.Target == null) continue;
                        var childAlias = "r_" + SanitizeAlias($"{prefix}{relSnake}_{entry.Op}");
                        var correlation = $"{childAlias}.{childCol} = {parentRef}{parentCol}";
                        var inner = BuildWhereFromObject(entry.Target, rel.ModelName, dialect, parameters, ref paramIdx, $"{prefix}{relSnake}_{entry.Op}_", childAlias, $"{childAlias}.");
                        if (entry.Op == "some")
                        {
                            var innerClause = string.IsNullOrEmpty(inner) ? "" : $" AND ({inner})";
                            parts.Add($"EXISTS (SELECT 1 FROM {childTable} AS {childAlias} WHERE {correlation}{innerClause})");
                        }
                        else if (entry.Op == "none")
                        {
                            var innerClause = string.IsNullOrEmpty(inner) ? "" : $" AND ({inner})";
                            parts.Add($"NOT EXISTS (SELECT 1 FROM {childTable} AS {childAlias} WHERE {correlation}{innerClause})");
                        }
                        else
                        {
                            var violated = string.IsNullOrEmpty(inner) ? " AND 1=0" : $" AND NOT ({inner})";
                            parts.Add($"NOT EXISTS (SELECT 1 FROM {childTable} AS {childAlias} WHERE {correlation}{violated})");
                        }
                    }
                    continue;
                }

                if (val is IRelationFilter rf)
                {
                    if (!An5ClientMetadata.ResolveRelation(modelName, name, out var rel))
                        throw new ArgumentException($"Relation metadata not found for '{name}' on '{modelName}'.");
                    if (rel.RelationType != "one")
                        throw new ArgumentException($"Relation '{name}' on '{modelName}' is to-many and cannot use RelationFilter.");
                    if (rf.IsTarget != null && rf.IsNull)
                        throw new ArgumentException($"Relation filter '{name}' cannot set both Is and IsNull.");
                    if (rf.IsNotTarget != null && rf.IsNotNull)
                        throw new ArgumentException($"Relation filter '{name}' cannot set both IsNot and IsNotNull.");

                    var childTable = An5Provider.QuoteTable(An5ClientMetadata.ResolveTable(rel.ModelName), dialect);
                    var (childKey, parentKey) = An5ClientMetadata.ResolveRelationKeys(modelName, rel);
                    var childCol = An5Provider.Quote(childKey, dialect);
                    var parentCol = An5Provider.Quote(parentKey, dialect);
                    var parentRef = !string.IsNullOrEmpty(selfRef)
                        ? $"{selfRef}."
                        : $"{An5Provider.QuoteTable(An5ClientMetadata.ResolveTable(modelName), dialect)}.";
                    var relSnake = An5ClientMetadata.ToSnakeCase(name);

                    if (rf.IsTarget != null)
                    {
                        var childAlias = "r_" + SanitizeAlias($"{prefix}{relSnake}_is");
                        var correlation = $"{childAlias}.{childCol} = {parentRef}{parentCol}";
                        var inner = BuildWhereFromObject(rf.IsTarget, rel.ModelName, dialect, parameters, ref paramIdx, $"{prefix}{relSnake}_is_", childAlias, $"{childAlias}.");
                        var innerClause = string.IsNullOrEmpty(inner) ? "" : $" AND ({inner})";
                        parts.Add($"EXISTS (SELECT 1 FROM {childTable} AS {childAlias} WHERE {correlation}{innerClause})");
                    }
                    else if (rf.IsNull)
                    {
                        var childAlias = "r_" + SanitizeAlias($"{prefix}{relSnake}_is");
                        var correlation = $"{childAlias}.{childCol} = {parentRef}{parentCol}";
                        parts.Add($"NOT EXISTS (SELECT 1 FROM {childTable} AS {childAlias} WHERE {correlation})");
                    }

                    if (rf.IsNotTarget != null)
                    {
                        var childAlias = "r_" + SanitizeAlias($"{prefix}{relSnake}_isNot");
                        var correlation = $"{childAlias}.{childCol} = {parentRef}{parentCol}";
                        var inner = BuildWhereFromObject(rf.IsNotTarget, rel.ModelName, dialect, parameters, ref paramIdx, $"{prefix}{relSnake}_isNot_", childAlias, $"{childAlias}.");
                        var innerClause = string.IsNullOrEmpty(inner) ? "" : $" AND ({inner})";
                        parts.Add($"NOT EXISTS (SELECT 1 FROM {childTable} AS {childAlias} WHERE {correlation}{innerClause})");
                    }
                    else if (rf.IsNotNull)
                    {
                        var childAlias = "r_" + SanitizeAlias($"{prefix}{relSnake}_isNot");
                        var correlation = $"{childAlias}.{childCol} = {parentRef}{parentCol}";
                        parts.Add($"EXISTS (SELECT 1 FROM {childTable} AS {childAlias} WHERE {correlation})");
                    }
                    continue;
                }

                var col = colPrefix + An5Provider.Quote(An5ClientMetadata.ResolveColumn(modelName, name), dialect);
                AppendTypedFilter(parts, col, name, val, parameters, ref paramIdx, dialect);
            }
            return string.Join(" AND ", parts);
        }

        private static string BuildHavingFromObject(
            object havingObj,
            string modelName,
            An5Dialect dialect,
            HashSet<string> bySet,
            Dictionary<string, object> parameters,
            ref int paramIdx)
        {
            if (havingObj == null) return "";
            if (havingObj is IDictionary<string, object> dict)
                return BuildHavingFromDict(dict, modelName, dialect, bySet, parameters, ref paramIdx);

            var parts = new List<string>();
            foreach (var prop in havingObj.GetType().GetProperties(BindingFlags.Public | BindingFlags.Instance))
            {
                var val = prop.GetValue(havingObj);
                if (val == null) continue;
                var name = prop.Name;

                if (name == "AND" && val is System.Collections.IList andList)
                {
                    var subs = new List<string>();
                    foreach (var item in andList)
                    {
                        if (item == null) continue;
                        var sub = BuildHavingFromObject(item, modelName, dialect, bySet, parameters, ref paramIdx);
                        if (!string.IsNullOrEmpty(sub)) subs.Add(sub);
                    }
                    if (subs.Count > 0) parts.Add("(" + string.Join(" AND ", subs) + ")");
                    continue;
                }
                if (name == "OR" && val is System.Collections.IList orList)
                {
                    var subs = new List<string>();
                    foreach (var item in orList)
                    {
                        if (item == null) continue;
                        var sub = BuildHavingFromObject(item, modelName, dialect, bySet, parameters, ref paramIdx);
                        subs.Add(string.IsNullOrEmpty(sub) ? "1=1" : sub);
                    }
                    parts.Add(subs.Count > 0 ? "(" + string.Join(" OR ", subs) + ")" : "1=0");
                    continue;
                }
                if (name == "NOT")
                {
                    if (val is System.Collections.IList notList)
                    {
                        var subs = new List<string>();
                        foreach (var item in notList)
                        {
                            if (item == null) continue;
                            var sub = BuildHavingFromObject(item, modelName, dialect, bySet, parameters, ref paramIdx);
                            subs.Add(string.IsNullOrEmpty(sub) ? "1=1" : sub);
                        }
                        if (subs.Count > 0) parts.Add("NOT (" + string.Join(" OR ", subs) + ")");
                    }
                    else
                    {
                        var sub = BuildHavingFromObject(val, modelName, dialect, bySet, parameters, ref paramIdx);
                        parts.Add("NOT (" + (string.IsNullOrEmpty(sub) ? "1=1" : sub) + ")");
                    }
                    continue;
                }

                if (AggregateHavingOps.TryGetValue(name, out var sqlFn))
                {
                    foreach (var aggProp in val.GetType().GetProperties(BindingFlags.Public | BindingFlags.Instance))
                    {
                        var aggVal = aggProp.GetValue(val);
                        if (aggVal == null) continue;
                        string expr;
                        if (aggProp.Name == "_all")
                        {
                            if (name != "_count")
                                throw new ArgumentException($"'_all' is only valid inside '_count' having filter, not '{name}'.");
                            expr = "COUNT(*)";
                        }
                        else
                        {
                            var resolvedCol = An5ClientMetadata.ResolveColumn(modelName, aggProp.Name);
                            expr = $"{sqlFn}({An5Provider.Quote(resolvedCol, dialect)})";
                        }
                        AppendTypedFilter(parts, expr, $"{name}.{aggProp.Name}", aggVal, parameters, ref paramIdx, dialect);
                    }
                    continue;
                }

                var scalarCol = An5ClientMetadata.ResolveColumn(modelName, name);
                if (!bySet.Contains(scalarCol))
                    throw new ArgumentException($"Field '{name}' in having clause must be included in 'by' fields or wrapped in an aggregate filter (_count, _sum, _avg, _min, _max).");
                AppendTypedFilter(parts, An5Provider.Quote(scalarCol, dialect), name, val, parameters, ref paramIdx, dialect);
            }
            return string.Join(" AND ", parts);
        }

        private static string BuildHavingFromDict(
            IDictionary<string, object> dict,
            string modelName,
            An5Dialect dialect,
            HashSet<string> bySet,
            Dictionary<string, object> parameters,
            ref int paramIdx)
        {
            if (dict == null || dict.Count == 0) return "";
            var keys = new List<string>(dict.Keys);
            keys.Sort(StringComparer.Ordinal);
            var parts = new List<string>();
            foreach (var key in keys)
            {
                var value = dict[key];
                if (key == "AND" || key == "OR" || key == "NOT")
                {
                    var p = parameters;
                    var bSet = bySet;
                    var nextIdx = paramIdx;
                    var logical = BuildDictLogicalCondition(key, value, subMap =>
                        BuildHavingFromDict(subMap, modelName, dialect, bSet, p, ref nextIdx));
                    paramIdx = nextIdx;
                    if (!string.IsNullOrEmpty(logical)) parts.Add(logical);
                    continue;
                }

                if (AggregateHavingOps.TryGetValue(key, out var sqlFn))
                {
                    if (!(value is IDictionary<string, object> aggDict))
                        throw new ArgumentException($"'{key}' having filter must be a dictionary.");
                    var aggKeys = new List<string>(aggDict.Keys);
                    aggKeys.Sort(StringComparer.Ordinal);
                    foreach (var field in aggKeys)
                    {
                        string expr;
                        if (field == "_all")
                        {
                            if (key != "_count")
                                throw new ArgumentException($"'_all' is only valid inside '_count' having filter, not '{key}'.");
                            expr = "COUNT(*)";
                        }
                        else
                        {
                            if (!string.IsNullOrEmpty(modelName) && An5ClientMetadata.ModelHasFields(modelName) && !An5ClientMetadata.ModelHasField(modelName, field))
                                throw new ArgumentException($"Unknown field '{field}' on model '{modelName}' in '{key}' having filter.");
                            var resolvedCol = An5ClientMetadata.ResolveColumn(modelName, field);
                            expr = $"{sqlFn}({An5Provider.Quote(resolvedCol, dialect)})";
                        }
                        parts.AddRange(BuildDictFieldConditions(expr, $"{key}.{field}", aggDict[field], parameters, ref paramIdx, false, dialect));
                    }
                    continue;
                }

                if (!string.IsNullOrEmpty(modelName) && An5ClientMetadata.ModelHasFields(modelName) && !An5ClientMetadata.ModelHasField(modelName, key))
                    throw new ArgumentException($"Unknown field '{key}' on model '{modelName}' in having clause.");
                var scalarCol = An5ClientMetadata.ResolveColumn(modelName, key);
                if (!bySet.Contains(scalarCol))
                    throw new ArgumentException($"Field '{key}' in having clause must be included in 'by' fields or wrapped in an aggregate filter (_count, _sum, _avg, _min, _max).");
                parts.AddRange(BuildDictFieldConditions(An5Provider.Quote(scalarCol, dialect), key, value, parameters, ref paramIdx, false, dialect));
            }
            return string.Join(" AND ", parts);
        }

        private static void AppendTypedFilter(List<string> parts, string col, string name, object val, Dictionary<string, object> parameters, ref int paramIdx, An5Dialect dialect = An5Dialect.Mssql)
        {
            switch (val)
            {
                case StringFilter sf:
                    AppendStringFilter(parts, col, name, sf, parameters, ref paramIdx, dialect);
                    break;
                case IntFilter inf:
                    AppendComparableFilter(parts, col, inf.Equals, inf.Not, inf.Gt, inf.Gte, inf.Lt, inf.Lte, inf.In, inf.NotIn, parameters, ref paramIdx);
                    break;
                case NumberFilter nf:
                    AppendComparableFilter(parts, col, nf.Equals, nf.Not, nf.Gt, nf.Gte, nf.Lt, nf.Lte, nf.In, nf.NotIn, parameters, ref paramIdx);
                    break;
                case BoolFilter bf:
                    if (bf.Equals.HasValue) parts.Add($"{col} = {AddParam(parameters, ref paramIdx, bf.Equals.Value)}");
                    if (bf.Not.HasValue) parts.Add($"{col} <> {AddParam(parameters, ref paramIdx, bf.Not.Value)}");
                    break;
                case DateTimeFilter df:
                    AppendComparableFilter(parts, col, df.Equals, df.Not, df.Gt, df.Gte, df.Lt, df.Lte, df.In, df.NotIn, parameters, ref paramIdx);
                    break;
                case string s:
                case bool _:
                case int _:
                case long _:
                case double _:
                case float _:
                case decimal _:
                case DateTime _:
                case Guid _:
                    parts.Add($"{col} = {AddParam(parameters, ref paramIdx, val)}");
                    break;
                default:
                    throw new ArgumentException($"Unsupported filter field type '{val.GetType().Name}' for '{name}'.");
            }
        }

        private static string BuildLikeCondition(string col, string raw, string prefix, string suffix, bool insensitive, Dictionary<string, object> parameters, ref int paramIdx, An5Dialect dialect)
        {
            var needsEscape = raw.IndexOf('%') >= 0
                || raw.IndexOf('_') >= 0
                || (dialect == An5Dialect.Mssql && raw.IndexOf('[') >= 0)
                || (dialect == An5Dialect.Mysql && raw.IndexOf('\\\\') >= 0);
            var escaped = raw;
            if (needsEscape)
            {
                escaped = escaped.Replace("!", "!!").Replace("%", "!%").Replace("_", "!_");
                if (dialect == An5Dialect.Mssql)
                    escaped = escaped.Replace("[", "![");
            }
            var p = AddParam(parameters, ref paramIdx, $"{prefix}{escaped}{suffix}");
            var escapeClause = needsEscape ? " ESCAPE '!'" : string.Empty;
            if (!insensitive) return $"{col} LIKE {p}{escapeClause}";
            if (dialect == An5Dialect.Postgres) return $"{col} ILIKE {p}{escapeClause}";
            return $"LOWER({col}) LIKE LOWER({p}){escapeClause}";
        }

        private static void AppendStringFilter(List<string> parts, string col, string fieldName, StringFilter f, Dictionary<string, object> parameters, ref int paramIdx, An5Dialect dialect = An5Dialect.Mssql)
        {
            if (f == null) return;
            var insensitive = false;
            if (!string.IsNullOrEmpty(f.Mode))
            {
                if (f.Mode != "default" && f.Mode != "insensitive")
                    throw new ArgumentException($"Invalid filter mode '{f.Mode}' for field '{fieldName}'.");
                insensitive = f.Mode == "insensitive";
            }

            if (f.Equals != null)
            {
                var p = AddParam(parameters, ref paramIdx, f.Equals);
                parts.Add(insensitive ? $"LOWER({col}) = LOWER({p})" : $"{col} = {p}");
            }
            if (f.Not != null)
            {
                var p = AddParam(parameters, ref paramIdx, f.Not);
                parts.Add(insensitive ? $"LOWER({col}) <> LOWER({p})" : $"{col} <> {p}");
            }
            if (f.Contains != null)
                parts.Add(BuildLikeCondition(col, f.Contains, "%", "%", insensitive, parameters, ref paramIdx, dialect));
            if (f.StartsWith != null)
                parts.Add(BuildLikeCondition(col, f.StartsWith, string.Empty, "%", insensitive, parameters, ref paramIdx, dialect));
            if (f.EndsWith != null)
                parts.Add(BuildLikeCondition(col, f.EndsWith, "%", string.Empty, insensitive, parameters, ref paramIdx, dialect));
            if (f.Gt != null) parts.Add($"{col} > {AddParam(parameters, ref paramIdx, f.Gt)}");
            if (f.Gte != null) parts.Add($"{col} >= {AddParam(parameters, ref paramIdx, f.Gte)}");
            if (f.Lt != null) parts.Add($"{col} < {AddParam(parameters, ref paramIdx, f.Lt)}");
            if (f.Lte != null) parts.Add($"{col} <= {AddParam(parameters, ref paramIdx, f.Lte)}");
            AppendInFilter(parts, col, "IN", "1=0", f.In, parameters, ref paramIdx, insensitive);
            AppendInFilter(parts, col, "NOT IN", "1=1", f.NotIn, parameters, ref paramIdx, insensitive);
        }

        private static void AppendComparableFilter<TVal>(
            List<string> parts,
            string col,
            TVal? eq,
            TVal? not,
            TVal? gt,
            TVal? gte,
            TVal? lt,
            TVal? lte,
            List<TVal> inList,
            List<TVal> notInList,
            Dictionary<string, object> parameters,
            ref int paramIdx) where TVal : struct
        {
            if (eq.HasValue) parts.Add($"{col} = {AddParam(parameters, ref paramIdx, eq.Value)}");
            if (not.HasValue) parts.Add($"{col} <> {AddParam(parameters, ref paramIdx, not.Value)}");
            if (gt.HasValue) parts.Add($"{col} > {AddParam(parameters, ref paramIdx, gt.Value)}");
            if (gte.HasValue) parts.Add($"{col} >= {AddParam(parameters, ref paramIdx, gte.Value)}");
            if (lt.HasValue) parts.Add($"{col} < {AddParam(parameters, ref paramIdx, lt.Value)}");
            if (lte.HasValue) parts.Add($"{col} <= {AddParam(parameters, ref paramIdx, lte.Value)}");
            AppendInFilter(parts, col, "IN", "1=0", inList, parameters, ref paramIdx);
            AppendInFilter(parts, col, "NOT IN", "1=1", notInList, parameters, ref paramIdx);
        }

        private static void AppendInFilter<TVal>(List<string> parts, string col, string opSql, string emptySql, List<TVal> items, Dictionary<string, object> parameters, ref int paramIdx, bool insensitive = false)
        {
            if (items == null) return;
            var nonNullItems = new List<TVal>(items.Count);
            var hasNull = false;
            foreach (var item in items)
            {
                if (item == null || ReferenceEquals(item, DBNull.Value))
                {
                    hasNull = true;
                    continue;
                }
                nonNullItems.Add(item);
            }
            if (nonNullItems.Count == 0)
            {
                if (hasNull)
                    parts.Add(opSql == "IN" ? $"{col} IS NULL" : $"{col} IS NOT NULL");
                else
                    parts.Add(emptySql);
                return;
            }
            var useLower = insensitive && typeof(TVal) == typeof(string);
            var phs = new List<string>(nonNullItems.Count);
            foreach (var item in nonNullItems)
            {
                var ph = AddParam(parameters, ref paramIdx, item);
                phs.Add(useLower ? $"LOWER({ph})" : ph);
            }
            var lhs = useLower ? $"LOWER({col})" : col;
            var listExpr = $"{lhs} {opSql} ({string.Join(", ", phs)})";
            if (hasNull)
                parts.Add(opSql == "IN" ? $"({listExpr} OR {col} IS NULL)" : $"({listExpr} AND {col} IS NOT NULL)");
            else
                parts.Add(listExpr);
        }

        private static string BuildDictLogicalCondition(
            string key,
            object value,
            Func<IDictionary<string, object>, string> recurse)
        {
            if (value == null) throw new ArgumentException($"'{key}' filter payload must not be null.");
            System.Collections.IList list;
            if (key == "OR")
            {
                if (!(value is System.Collections.IList orSeq))
                    throw new ArgumentException("'OR' filter must be a list of dictionaries.");
                list = orSeq;
            }
            else if (value is IDictionary<string, object> singleMap)
            {
                list = new object[] { singleMap };
            }
            else if (value is System.Collections.IList seq)
            {
                list = seq;
            }
            else
            {
                throw new ArgumentException($"'{key}' filter must be a dictionary or list of dictionaries.");
            }

            var subs = new List<string>();
            foreach (var item in list)
            {
                if (!(item is IDictionary<string, object> subMap))
                    throw new ArgumentException($"'{key}' filter entry must be a dictionary.");
                var s = recurse(subMap);
                subs.Add(string.IsNullOrEmpty(s) ? "1=1" : s);
            }
            if (subs.Count == 0)
                return key == "OR" ? "1=0" : "";
            var joiner = key == "AND" ? " AND " : " OR ";
            var negation = key == "NOT" ? "NOT " : "";
            return negation + "(" + string.Join(joiner, subs) + ")";
        }

        private static string BuildWhereFromDict(
            IDictionary<string, object> dict,
            string modelName,
            An5Dialect dialect,
            Dictionary<string, object> parameters,
            ref int paramIdx,
            string prefix,
            string selfRef,
            string colPrefix)
        {
            if (dict == null || dict.Count == 0) return "";
            var keys = new List<string>(dict.Keys);
            keys.Sort(StringComparer.Ordinal);
            var clean = new Dictionary<string, object>();
            foreach (var k in keys)
            {
                var v = dict[k];
                if (k == "AND" || k == "OR" || k == "NOT" || !k.Contains("_"))
                {
                    clean[k] = v;
                    continue;
                }
                if (!string.IsNullOrEmpty(modelName)
                    && (An5ClientMetadata.ResolveRelation(modelName, k, out _) || An5ClientMetadata.ModelHasField(modelName, k)))
                {
                    clean[k] = v;
                    continue;
                }
                if (v is IDictionary<string, object> inner && !HasAnyKey(inner, ScalarOperators) && !HasAnyKey(inner, RelationOperators))
                {
                    var innerKeys = new List<string>(inner.Keys);
                    innerKeys.Sort(StringComparer.Ordinal);
                    foreach (var ik in innerKeys) clean[ik] = inner[ik];
                }
                else
                {
                    clean[k] = v;
                }
            }

            var cleanKeys = new List<string>(clean.Keys);
            cleanKeys.Sort(StringComparer.Ordinal);
            var parts = new List<string>();
            foreach (var key in cleanKeys)
            {
                var value = clean[key];
                if (key == "AND" || key == "OR" || key == "NOT")
                {
                    int idx = 0;
                    var pfx = prefix;
                    var p = parameters;
                    var refSelf = selfRef;
                    var cPfx = colPrefix;
                    var nextIdx = paramIdx;
                    var logical = BuildDictLogicalCondition(key, value, subMap =>
                        BuildWhereFromDict(subMap, modelName, dialect, p, ref nextIdx, $"{pfx}{key}{idx++}_", refSelf, cPfx));
                    paramIdx = nextIdx;
                    if (!string.IsNullOrEmpty(logical)) parts.Add(logical);
                    continue;
                }

                if (!string.IsNullOrEmpty(modelName))
                {
                    if (An5ClientMetadata.ResolveRelation(modelName, key, out var rel))
                    {
                        if (!(value is IDictionary<string, object> relDict))
                            throw new ArgumentException($"Relation filter for '{key}' on '{modelName}' must be a dictionary.");
                        var isMany = rel.RelationType == "many";
                        var norm = new Dictionary<string, object>(StringComparer.Ordinal);
                        var relKeys = new List<string>(relDict.Keys);
                        relKeys.Sort(StringComparer.Ordinal);
                        foreach (var rk in relKeys)
                        {
                            var canonical = rk == "is_not" ? "isNot" : rk;
                            var allowed = isMany
                                ? (canonical == "some" || canonical == "none" || canonical == "every")
                                : (canonical == "is" || canonical == "isNot");
                            if (!allowed)
                                throw new ArgumentException($"Unsupported relation filter operator '{rk}' for relation '{key}'.");
                            norm[canonical] = relDict[rk];
                        }
                        if (norm.Count == 0) continue;

                        var childTable = An5Provider.QuoteTable(An5ClientMetadata.ResolveTable(rel.ModelName), dialect);
                        var (childKey, parentKey) = An5ClientMetadata.ResolveRelationKeys(modelName, rel);
                        var childCol = An5Provider.Quote(childKey, dialect);
                        var parentCol = An5Provider.Quote(parentKey, dialect);
                        var parentRef = !string.IsNullOrEmpty(selfRef)
                            ? $"{selfRef}."
                            : $"{An5Provider.QuoteTable(An5ClientMetadata.ResolveTable(modelName), dialect)}.";
                        var relSnake = An5ClientMetadata.ToSnakeCase(key);

                        if (isMany)
                        {
                            foreach (var op in new[] { "some", "none", "every" })
                            {
                                if (!norm.TryGetValue(op, out var opVal)) continue;
                                if (!(opVal is IDictionary<string, object> innerDict))
                                    throw new ArgumentException($"'{op}' filter on relation '{key}' must be a dictionary.");
                                var childAlias = "r_" + SanitizeAlias($"{prefix}{relSnake}_{op}");
                                var correlation = $"{childAlias}.{childCol} = {parentRef}{parentCol}";
                                var inner = BuildWhereFromDict(innerDict, rel.ModelName, dialect, parameters, ref paramIdx, $"{prefix}{relSnake}_{op}_", childAlias, $"{childAlias}.");
                                if (op == "some")
                                {
                                    var ic = string.IsNullOrEmpty(inner) ? "" : $" AND ({inner})";
                                    parts.Add($"EXISTS (SELECT 1 FROM {childTable} AS {childAlias} WHERE {correlation}{ic})");
                                }
                                else if (op == "none")
                                {
                                    var ic = string.IsNullOrEmpty(inner) ? "" : $" AND ({inner})";
                                    parts.Add($"NOT EXISTS (SELECT 1 FROM {childTable} AS {childAlias} WHERE {correlation}{ic})");
                                }
                                else
                                {
                                    var vw = string.IsNullOrEmpty(inner) ? " AND 1=0" : $" AND NOT ({inner})";
                                    parts.Add($"NOT EXISTS (SELECT 1 FROM {childTable} AS {childAlias} WHERE {correlation}{vw})");
                                }
                            }
                        }
                        else
                        {
                            foreach (var op in new[] { "is", "isNot" })
                            {
                                if (!norm.TryGetValue(op, out var opVal)) continue;
                                var childAlias = "r_" + SanitizeAlias($"{prefix}{relSnake}_{op}");
                                var correlation = $"{childAlias}.{childCol} = {parentRef}{parentCol}";
                                if (opVal == null)
                                {
                                    parts.Add(op == "is"
                                        ? $"NOT EXISTS (SELECT 1 FROM {childTable} AS {childAlias} WHERE {correlation})"
                                        : $"EXISTS (SELECT 1 FROM {childTable} AS {childAlias} WHERE {correlation})");
                                    continue;
                                }
                                if (!(opVal is IDictionary<string, object> innerDict))
                                    throw new ArgumentException($"'{op}' filter on relation '{key}' must be a dictionary or null.");
                                var inner = BuildWhereFromDict(innerDict, rel.ModelName, dialect, parameters, ref paramIdx, $"{prefix}{relSnake}_{op}_", childAlias, $"{childAlias}.");
                                var ic = string.IsNullOrEmpty(inner) ? "" : $" AND ({inner})";
                                parts.Add(op == "is"
                                    ? $"EXISTS (SELECT 1 FROM {childTable} AS {childAlias} WHERE {correlation}{ic})"
                                    : $"NOT EXISTS (SELECT 1 FROM {childTable} AS {childAlias} WHERE {correlation}{ic})");
                            }
                        }
                        continue;
                    }
                    if (An5ClientMetadata.ModelHasFields(modelName) && !An5ClientMetadata.ModelHasField(modelName, key))
                        throw new ArgumentException($"Unknown field '{key}' on model '{modelName}'.");
                }

                var col = colPrefix + An5Provider.Quote(An5ClientMetadata.ResolveColumn(modelName, key), dialect);
                parts.AddRange(BuildDictFieldConditions(col, key, value, parameters, ref paramIdx, false, dialect));
            }
            return string.Join(" AND ", parts);
        }

        private static bool HasAnyKey(IDictionary<string, object> dict, HashSet<string> targetSet)
        {
            foreach (var k in dict.Keys)
                if (targetSet.Contains(k)) return true;
            return false;
        }

        private static List<string> BuildDictFieldConditions(string col, string key, object value, Dictionary<string, object> parameters, ref int paramIdx, bool inheritedInsensitive = false, An5Dialect dialect = An5Dialect.Mssql)
        {
            if (value == null) return new List<string> { $"{col} IS NULL" };
            if (!(value is IDictionary<string, object> opMap))
            {
                if (IsNonScalarCollection(value))
                    throw new ArgumentException($"Filter value for '{key}' must be a scalar value, not a collection.");
                return new List<string> { $"{col} = {AddParam(parameters, ref paramIdx, value)}" };
            }

            var insensitive = inheritedInsensitive;
            if (opMap.TryGetValue("mode", out var modeVal))
            {
                if (!(modeVal is string ms) || (ms != "default" && ms != "insensitive"))
                    throw new ArgumentException($"Invalid filter mode '{modeVal}' for field '{key}'.");
                insensitive = ms == "insensitive";
            }

            var opKeys = new List<string>(opMap.Keys);
            opKeys.Sort(StringComparer.Ordinal);
            var outList = new List<string>();
            foreach (var op in opKeys)
            {
                if (!ScalarOperators.Contains(op))
                    throw new ArgumentException($"Unsupported filter operator '{op}' for field '{key}'.");
                if (op == "mode") continue;

                var val = opMap[op];
                switch (op)
                {
                    case "not":
                        if (val == null) outList.Add($"{col} IS NOT NULL");
                        else if (val is IDictionary<string, object> nested)
                        {
                            var nc = BuildDictFieldConditions(col, key, nested, parameters, ref paramIdx, insensitive, dialect);
                            if (nc.Count > 0) outList.Add("NOT (" + string.Join(" AND ", nc) + ")");
                        }
                        else if (IsNonScalarCollection(val))
                        {
                            throw new ArgumentException($"'not' on '{key}' requires a scalar value or operator dictionary.");
                        }
                        else
                        {
                            var p = AddParam(parameters, ref paramIdx, val);
                            outList.Add(insensitive && val is string ? $"LOWER({col}) <> LOWER({p})" : $"{col} <> {p}");
                        }
                        break;
                    case "equals":
                        if (val == null) outList.Add($"{col} IS NULL");
                        else if (val is System.Collections.IDictionary || IsNonScalarCollection(val))
                            throw new ArgumentException($"'equals' on '{key}' requires a scalar value.");
                        else
                        {
                            var p = AddParam(parameters, ref paramIdx, val);
                            outList.Add(insensitive && val is string ? $"LOWER({col}) = LOWER({p})" : $"{col} = {p}");
                        }
                        break;
                    case "contains":
                        if (!(val is string sc)) throw new ArgumentException($"'contains' on '{key}' requires a string.");
                        outList.Add(BuildLikeCondition(col, sc, "%", "%", insensitive, parameters, ref paramIdx, dialect));
                        break;
                    case "startsWith":
                        if (!(val is string ss)) throw new ArgumentException($"'startsWith' on '{key}' requires a string.");
                        outList.Add(BuildLikeCondition(col, ss, string.Empty, "%", insensitive, parameters, ref paramIdx, dialect));
                        break;
                    case "endsWith":
                        if (!(val is string se)) throw new ArgumentException($"'endsWith' on '{key}' requires a string.");
                        outList.Add(BuildLikeCondition(col, se, "%", string.Empty, insensitive, parameters, ref paramIdx, dialect));
                        break;
                    case "gt":
                    case "gte":
                    case "lt":
                    case "lte":
                    {
                        if (val == null || val is System.Collections.IDictionary || IsNonScalarCollection(val))
                            throw new ArgumentException($"'{op}' on '{key}' requires a scalar value.");
                        var cmp = op == "gt" ? ">" : op == "gte" ? ">=" : op == "lt" ? "<" : "<=";
                        outList.Add($"{col} {cmp} {AddParam(parameters, ref paramIdx, val)}");
                        break;
                    }
                    case "in":
                    case "notIn":
                    {
                        if (val == null || val is string || val is byte[] || val is System.Collections.IDictionary || !(val is System.Collections.IEnumerable seq))
                            throw new ArgumentException($"'{op}' on '{key}' requires a collection.");
                        var items = new List<object>();
                        var hasNull = false;
                        var allStrings = true;
                        foreach (var item in seq)
                        {
                            if (item == null || item == DBNull.Value)
                            {
                                hasNull = true;
                                continue;
                            }
                            if (!(item is string)) allStrings = false;
                            items.Add(item);
                        }
                        if (items.Count == 0)
                        {
                            if (hasNull)
                                outList.Add(op == "in" ? $"{col} IS NULL" : $"{col} IS NOT NULL");
                            else
                                outList.Add(op == "in" ? "1=0" : "1=1");
                            break;
                        }
                        var useLower = insensitive && allStrings;
                        var phs = new List<string>(items.Count);
                        foreach (var item in items)
                        {
                            var ph = AddParam(parameters, ref paramIdx, item);
                            phs.Add(useLower ? $"LOWER({ph})" : ph);
                        }
                        var lhs = useLower ? $"LOWER({col})" : col;
                        var listExpr = op == "in" ? $"{lhs} IN ({string.Join(", ", phs)})" : $"{lhs} NOT IN ({string.Join(", ", phs)})";
                        if (hasNull)
                            outList.Add(op == "in" ? $"({listExpr} OR {col} IS NULL)" : $"({listExpr} AND {col} IS NOT NULL)");
                        else
                            outList.Add(listExpr);
                        break;
                    }
                }
            }
            return outList;
        }
    }

    public class VectorRecord
    {
        public string Id { get; set; }
        public List<double> Vector { get; set; }
        public string Text { get; set; }
        public Dictionary<string, object> Metadata { get; set; }
    }

    public class VectorSearchHit
    {
        public string Id { get; set; }
        public double Distance { get; set; }
        public Dictionary<string, object> Metadata { get; set; }
        public List<double> Vector { get; set; }
    }

    public class VectorSearchRequest
    {
        public List<double> Vector { get; set; }
        public string Text { get; set; }
        public int K { get; set; } = 10;
        public string DistanceMetric { get; set; } = "cosine";
        public Dictionary<string, object> Filter { get; set; }
        public string Collection { get; set; }
        public string Namespace { get; set; }
        public bool? IncludeMetadata { get; set; } = true;
        public bool IncludeVectors { get; set; }
        public bool IncludeText { get; set; }
        public double? Alpha { get; set; }
        public int? RrfK { get; set; }
        public bool? Rerank { get; set; }
        public string RerankingMethod { get; set; }
    }

    public class VectorSearchArgs
    {
        public List<double> Vector { get; set; }
        public string Text { get; set; }
        public int Take { get; set; } = 10;
        public object Where { get; set; }
        public Dictionary<string, object> Parameters { get; set; }
        public string VectorField { get; set; } = "Embedding";
        public string DistanceMetric { get; set; } = "cosine";
        public string Collection { get; set; }
        public string Namespace { get; set; }
        public double? Alpha { get; set; }
        public int? RrfK { get; set; }
        public bool? Rerank { get; set; }
        public bool IncludeText { get; set; }
        public string RerankingMethod { get; set; }
    }

    public class IndexVectorsArgs
    {
        public string VectorField { get; set; } = "Embedding";
        public string TextField { get; set; }
        public object Where { get; set; }
        public int? Take { get; set; }
        public int BatchSize { get; set; } = 100;
        public string Collection { get; set; }
        public string Namespace { get; set; }
    }

    public interface IVectorStoreProvider
    {
        string Provider { get; }
        string Endpoint { get; }
        string IdField { get; }
        string ModelField { get; }
        Task<Dictionary<string, object>> HealthAsync(CancellationToken ct = default);
        Task<int> UpsertAsync(List<VectorRecord> records, string collection = null, string namespaceName = null, CancellationToken ct = default);
        Task<List<VectorSearchHit>> SearchAsync(VectorSearchRequest request, CancellationToken ct = default);
    }

    public interface IHybridVectorStoreProvider : IVectorStoreProvider
    {
        Task<List<VectorSearchHit>> SearchTextAsync(string query, VectorSearchRequest request, CancellationToken ct = default);
        Task<List<VectorSearchHit>> SearchHybridAsync(List<double> vector, string text, VectorSearchRequest request, CancellationToken ct = default);
    }

    public interface IVectorCollectionLister
    {
        Task<List<string>> ListVectorCollectionsAsync(CancellationToken ct = default);
    }

    internal static class NBaseIds
    {
        private const ulong OffsetBasis = 0xCBF29CE484222325UL;
        private const ulong Prime = 0x100000001B3UL;
        private const ulong Int63Max = 0x7FFFFFFFFFFFFFFFUL;

        public static string Hash(string value)
        {
            ulong h = OffsetBasis;
            foreach (byte b in Encoding.UTF8.GetBytes(value ?? ""))
            {
                h ^= b;
                h *= Prime;
            }
            return (h & Int63Max).ToString(CultureInfo.InvariantCulture);
        }

        public static string ToId(string id) =>
            ulong.TryParse(id, NumberStyles.None, CultureInfo.InvariantCulture, out var n)
                ? n.ToString(CultureInfo.InvariantCulture)
                : Hash(id);

        public static object UnwrapJson(object value)
        {
            if (!(value is JsonElement el)) return value;
            return el.ValueKind switch
            {
                JsonValueKind.String => el.GetString(),
                JsonValueKind.True => true,
                JsonValueKind.False => false,
                JsonValueKind.Null => null,
                JsonValueKind.Undefined => null,
                JsonValueKind.Number => el.TryGetInt64(out var l) ? (object)l : el.GetDouble(),
                _ => el.GetRawText(),
            };
        }

        public static string Resolve(string wireId, Dictionary<string, object> metadata, string idField = "an5Id", string modelField = "an5Model")
        {
            var raw = "";
            var model = "";
            if (metadata != null)
            {
                if (metadata.TryGetValue(idField, out var idObj) && idObj != null) raw = Convert.ToString(UnwrapJson(idObj), CultureInfo.InvariantCulture) ?? "";
                if (metadata.TryGetValue(modelField, out var modObj) && modObj != null) model = Convert.ToString(UnwrapJson(modObj), CultureInfo.InvariantCulture) ?? "";
            }
            if (raw.Length > 0) return model.Length > 0 ? model + ":" + raw : raw;
            if (ulong.TryParse(wireId, NumberStyles.None, CultureInfo.InvariantCulture, out _)) return "";
            var colon = wireId.IndexOf(':');
            return colon >= 0 ? wireId.Substring(colon + 1) : wireId;
        }
    }

    public sealed class NBaseVectorClient : IHybridVectorStoreProvider, IVectorCollectionLister
    {
        private readonly HttpClient _http;
        private readonly string _token;
        private readonly string _method;
        private readonly string _collection;

        public string Provider => "nbase";
        public string Endpoint { get; }
        public string IdField { get; }
        public string ModelField { get; }
        public string Collection => _collection;

        public NBaseVectorClient(
            string endpoint,
            string token = null,
            string collection = null,
            string method = null,
            string idField = "an5Id",
            string modelField = "an5Model",
            int timeoutMs = 30000,
            HttpClient httpClient = null)
        {
            Endpoint = (endpoint ?? "http://localhost:1307").TrimEnd('/');
            _token = token;
            _collection = string.IsNullOrWhiteSpace(collection) ? null : collection.Trim();
            _method = string.IsNullOrWhiteSpace(method) ? null : method.Trim();
            IdField = string.IsNullOrWhiteSpace(idField) ? "an5Id" : idField.Trim();
            ModelField = string.IsNullOrWhiteSpace(modelField) ? "an5Model" : modelField.Trim();
            _http = httpClient ?? new HttpClient { Timeout = TimeSpan.FromMilliseconds(timeoutMs > 0 ? timeoutMs : 30000) };
        }

        public static NBaseVectorClient FromConnectionString(string connStr, HttpClient httpClient = null)
        {
            var raw = (connStr ?? "").Trim();
            var lower = raw.ToLowerInvariant();
            string defaultScheme = "http";
            string rest;
            if (lower.StartsWith("nbase+https:", StringComparison.Ordinal))
            {
                defaultScheme = "https";
                rest = raw.Substring("nbase+https:".Length);
            }
            else if (lower.StartsWith("nbase+http:", StringComparison.Ordinal))
            {
                rest = raw.Substring("nbase+http:".Length);
            }
            else if (lower.StartsWith("nbase:", StringComparison.Ordinal))
            {
                rest = raw.Substring("nbase:".Length);
            }
            else
            {
                throw new ArgumentException($"Unsupported vector connection string: {connStr}");
            }

            if (rest.StartsWith("//", StringComparison.Ordinal)) rest = rest.Substring(2);
            var qIdx = rest.IndexOf('?');
            var pathPart = qIdx >= 0 ? rest.Substring(0, qIdx) : rest;
            var queryPart = qIdx >= 0 ? rest.Substring(qIdx + 1) : "";

            var query = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            if (!string.IsNullOrEmpty(queryPart))
            {
                foreach (var pair in queryPart.Split('&', StringSplitOptions.RemoveEmptyEntries))
                {
                    var eq = pair.IndexOf('=');
                    var k = eq >= 0 ? pair.Substring(0, eq) : pair;
                    var v = eq >= 0 ? pair.Substring(eq + 1) : "";
                    k = Uri.UnescapeDataString(k.Replace('+', ' ')).Trim();
                    v = Uri.UnescapeDataString(v.Replace('+', ' ')).Trim();
                    if (!string.IsNullOrEmpty(k) && !string.IsNullOrEmpty(v)) query[k] = v;
                }
            }

            if (query.TryGetValue("ssl", out var ssl) && string.Equals(ssl, "true", StringComparison.OrdinalIgnoreCase)
                || query.TryGetValue("tls", out var tls) && string.Equals(tls, "true", StringComparison.OrdinalIgnoreCase)
                || query.TryGetValue("scheme", out var sch) && string.Equals(sch, "https", StringComparison.OrdinalIgnoreCase))
            {
                defaultScheme = "https";
            }

            var trimmed = pathPart.Trim().TrimEnd('/');
            string tailCol = null;
            if (trimmed.Length > 0 && !trimmed.Contains("://", StringComparison.Ordinal))
            {
                var slash = trimmed.IndexOf('/');
                if (slash >= 0)
                {
                    tailCol = Uri.UnescapeDataString(trimmed.Substring(slash + 1));
                    trimmed = trimmed.Substring(0, slash);
                }
            }

            string endpoint = trimmed.Length == 0
                ? $"{defaultScheme}://localhost:1307"
                : (trimmed.Contains("://", StringComparison.Ordinal) ? trimmed : $"{defaultScheme}://{trimmed}");

            int timeoutMs = 30000;
            if (query.TryGetValue("timeoutMs", out var msStr) && int.TryParse(msStr, NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsedMs) && parsedMs > 0)
                timeoutMs = parsedMs;

            string token = query.TryGetValue("token", out var tok) ? tok : (query.TryGetValue("apiKey", out var ak) ? ak : null);
            string collection = query.TryGetValue("collection", out var colVal) ? colVal : (query.TryGetValue("namespace", out var nsVal) ? nsVal : tailCol);
            string method = query.TryGetValue("method", out var mVal) ? mVal : null;
            string idField = query.TryGetValue("idField", out var idF) ? idF : "an5Id";
            string modelField = query.TryGetValue("modelField", out var modF) ? modF : "an5Model";

            return new NBaseVectorClient(endpoint, token, collection, method, idField, modelField, timeoutMs, httpClient);
        }

        private string ScopedPath(string path, string collectionOverride = null)
        {
            var col = (collectionOverride ?? _collection)?.Trim();
            if (string.IsNullOrEmpty(col) || string.Equals(col, "default", StringComparison.OrdinalIgnoreCase))
                return path;
            if (col.Length > 64)
                throw new ArgumentException("NBase collection name must match [A-Za-z0-9_-]{1,64}.");
            foreach (var ch in col)
            {
                var ok = (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '_' || ch == '-';
                if (!ok) throw new ArgumentException("NBase collection name must match [A-Za-z0-9_-]{1,64}.");
            }
            if (path.StartsWith("/api/", StringComparison.Ordinal) && !path.StartsWith("/api/collections", StringComparison.Ordinal))
                return $"/api/collections/{Uri.EscapeDataString(col)}{path.Substring(4)}";
            return path;
        }

        private async Task<JsonDocument> SendJsonAsync(HttpMethod method, string path, object body, CancellationToken ct)
        {
            using var req = new HttpRequestMessage(method, Endpoint + path);
            if (!string.IsNullOrEmpty(_token))
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _token);
            if (body != null)
            {
                var json = JsonSerializer.Serialize(body);
                req.Content = new StringContent(json, Encoding.UTF8, "application/json");
            }
            using var resp = await _http.SendAsync(req, ct).ConfigureAwait(false);
            var text = await resp.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
            if (!resp.IsSuccessStatusCode)
                throw new HttpRequestException($"nbase: HTTP {(int)resp.StatusCode} on {path}: {text}", null, resp.StatusCode);
            if (string.IsNullOrWhiteSpace(text))
                return JsonDocument.Parse("{}");
            return JsonDocument.Parse(text);
        }

        public async Task<Dictionary<string, object>> HealthAsync(CancellationToken ct = default)
        {
            try
            {
                using var doc = await SendJsonAsync(HttpMethod.Get, "/health", null, ct).ConfigureAwait(false);
                var result = new Dictionary<string, object> { ["provider"] = "nbase", ["endpoint"] = Endpoint };
                bool ok = true;
                if (doc.RootElement.TryGetProperty("status", out var st) && st.ValueKind == JsonValueKind.String)
                {
                    var s = st.GetString();
                    result["status"] = s;
                    ok = string.Equals(s, "ok", StringComparison.OrdinalIgnoreCase);
                }
                result["ok"] = ok;
                return result;
            }
            catch (HttpRequestException ex) when (ex.StatusCode == HttpStatusCode.ServiceUnavailable)
            {
                return new Dictionary<string, object> { ["ok"] = false, ["provider"] = "nbase", ["status"] = "error", ["error"] = ex.Message };
            }
        }

        public async Task<List<string>> ListVectorCollectionsAsync(CancellationToken ct = default)
        {
            var names = new List<string>();
            using var doc = await SendJsonAsync(HttpMethod.Get, "/api/collections", null, ct).ConfigureAwait(false);
            if (!doc.RootElement.TryGetProperty("collections", out var arr) || arr.ValueKind != JsonValueKind.Array)
                return names;
            foreach (var el in arr.EnumerateArray())
            {
                string raw = el.ValueKind == JsonValueKind.String
                    ? el.GetString()
                    : (el.ValueKind == JsonValueKind.Object && el.TryGetProperty("name", out var nEl) && nEl.ValueKind == JsonValueKind.String ? nEl.GetString() : null);
                var trimmed = raw?.Trim();
                if (!string.IsNullOrEmpty(trimmed)) names.Add(trimmed);
            }
            return names;
        }

        public List<string> ListVectorCollections()
            => ListVectorCollectionsAsync().GetAwaiter().GetResult();

        public async Task<int> UpsertAsync(List<VectorRecord> records, string collection = null, string namespaceName = null, CancellationToken ct = default)
        {
            if (records == null || records.Count == 0) return 0;
            var col = !string.IsNullOrWhiteSpace(collection) ? collection : namespaceName;
            var payload = records.Select(v =>
            {
                var entry = new Dictionary<string, object>
                {
                    ["id"] = NBaseIds.ToId(v.Id),
                    ["vector"] = v.Vector,
                };
                if (v.Metadata != null) entry["metadata"] = v.Metadata;
                if (!string.IsNullOrEmpty(v.Text)) entry["text"] = v.Text;
                return entry;
            }).ToList();

            using var doc = await SendJsonAsync(HttpMethod.Post, ScopedPath("/api/vectors", col), new { vectors = payload }, ct).ConfigureAwait(false);
            if (doc.RootElement.TryGetProperty("added", out var added) && added.TryGetInt32(out var n)) return n;
            if (doc.RootElement.TryGetProperty("count", out var cnt) && cnt.TryGetInt32(out var c)) return c;
            return records.Count;
        }

        private Dictionary<string, object> BuildSearchBody(VectorSearchRequest request)
        {
            var body = new Dictionary<string, object>
            {
                ["k"] = request.K > 0 ? request.K : 10,
                ["metric"] = string.IsNullOrWhiteSpace(request.DistanceMetric) ? "cosine" : request.DistanceMetric,
                ["includeMetadata"] = request.IncludeMetadata ?? true,
                ["includeVectors"] = request.IncludeVectors,
            };
            if (!string.IsNullOrEmpty(_method))
                body["mode"] = _method == "clustered" ? "auto" : _method;
            if (request.Filter != null) body["filters"] = request.Filter;
            if (request.IncludeText) body["includeText"] = true;
            if (request.Alpha.HasValue) body["alpha"] = request.Alpha.Value;
            if (request.RrfK.HasValue) body["rrfK"] = request.RrfK.Value;
            if (request.Rerank.HasValue) body["rerank"] = request.Rerank.Value;
            if (!string.IsNullOrEmpty(request.RerankingMethod)) body["rerankingMethod"] = request.RerankingMethod;
            return body;
        }

        private List<VectorSearchHit> ParseHits(JsonDocument doc)
        {
            var hits = new List<VectorSearchHit>();
            if (!doc.RootElement.TryGetProperty("results", out var arr) || arr.ValueKind != JsonValueKind.Array)
                return hits;
            foreach (var el in arr.EnumerateArray())
            {
                var wireId = el.TryGetProperty("id", out var idEl)
                    ? (idEl.ValueKind == JsonValueKind.String ? idEl.GetString() : idEl.GetRawText())
                    : "";
                Dictionary<string, object> meta = null;
                if (el.TryGetProperty("metadata", out var metaEl) && metaEl.ValueKind == JsonValueKind.Object)
                {
                    meta = new Dictionary<string, object>();
                    foreach (var p in metaEl.EnumerateObject()) meta[p.Name] = p.Value.Clone();
                }
                List<double> vec = null;
                if (el.TryGetProperty("vector", out var vecEl) && vecEl.ValueKind == JsonValueKind.Array)
                {
                    vec = new List<double>();
                    foreach (var item in vecEl.EnumerateArray())
                        if (item.TryGetDouble(out var dv)) vec.Add(dv);
                }
                var resolved = NBaseIds.Resolve(wireId ?? "", meta, IdField, ModelField);
                var dist = el.TryGetProperty("distance", out var dEl) && dEl.TryGetDouble(out var dVal) ? dVal : 0.0;
                hits.Add(new VectorSearchHit
                {
                    Id = resolved.Length > 0 ? resolved : (wireId ?? ""),
                    Distance = dist,
                    Metadata = meta,
                    Vector = vec,
                });
            }
            return hits;
        }

        public async Task<List<VectorSearchHit>> SearchAsync(VectorSearchRequest request, CancellationToken ct = default)
        {
            request ??= new VectorSearchRequest();
            if ((request.Vector == null || request.Vector.Count == 0) && !string.IsNullOrWhiteSpace(request.Text))
                return await SearchTextAsync(request.Text, request, ct).ConfigureAwait(false);
            if (request.Vector != null && request.Vector.Count > 0 && !string.IsNullOrWhiteSpace(request.Text))
                return await SearchHybridAsync(request.Vector, request.Text, request, ct).ConfigureAwait(false);

            var col = !string.IsNullOrWhiteSpace(request.Collection) ? request.Collection : request.Namespace;
            var body = BuildSearchBody(request);
            body["query"] = request.Vector ?? new List<double>();
            using var doc = await SendJsonAsync(HttpMethod.Post, ScopedPath("/api/search", col), body, ct).ConfigureAwait(false);
            return ParseHits(doc);
        }

        public async Task<List<VectorSearchHit>> SearchTextAsync(string query, VectorSearchRequest request, CancellationToken ct = default)
        {
            request ??= new VectorSearchRequest();
            var col = !string.IsNullOrWhiteSpace(request.Collection) ? request.Collection : request.Namespace;
            var body = BuildSearchBody(request);
            body["query"] = query ?? "";
            using var doc = await SendJsonAsync(HttpMethod.Post, ScopedPath("/api/search/text", col), body, ct).ConfigureAwait(false);
            return ParseHits(doc);
        }

        public async Task<List<VectorSearchHit>> SearchHybridAsync(List<double> vector, string text, VectorSearchRequest request, CancellationToken ct = default)
        {
            request ??= new VectorSearchRequest();
            var col = !string.IsNullOrWhiteSpace(request.Collection) ? request.Collection : request.Namespace;
            var body = BuildSearchBody(request);
            body["vector"] = vector ?? new List<double>();
            body["text"] = text ?? "";
            using var doc = await SendJsonAsync(HttpMethod.Post, ScopedPath("/api/search/hybrid", col), body, ct).ConfigureAwait(false);
            return ParseHits(doc);
        }
    }

    /// <summary>
    /// Built-in REST client for Qdrant, Chroma, Pinecone, Weaviate, and Milvus external vector stores.
    /// </summary>
    public sealed class HttpVectorStoreClient : IVectorStoreProvider, IVectorCollectionLister
    {
        private readonly HttpClient _http;
        private readonly string _token;
        private readonly Dictionary<string, string> _chromaIds = new Dictionary<string, string>(StringComparer.Ordinal);

        public string Provider { get; }
        public string Endpoint { get; }
        public string Collection { get; }
        public string Namespace { get; }
        public string Tenant { get; }
        public string Database { get; }
        public string DbName { get; }
        public string IdField { get; }
        public string ModelField { get; }

        public HttpVectorStoreClient(
            string provider,
            string endpoint,
            string collection = "an5",
            string namespaceName = null,
            string tenant = "default_tenant",
            string database = "default_database",
            string dbName = null,
            string token = null,
            string idField = "an5Id",
            string modelField = "an5Model",
            int timeoutMs = 30000,
            HttpClient httpClient = null)
        {
            Provider = (provider ?? "").Trim().ToLowerInvariant();
            Endpoint = (endpoint ?? "http://localhost").TrimEnd('/');
            Collection = string.IsNullOrWhiteSpace(collection)
                ? (Provider == "weaviate" ? "An5Vector" : "an5")
                : collection.Trim();
            Namespace = string.IsNullOrWhiteSpace(namespaceName) ? null : namespaceName.Trim();
            Tenant = string.IsNullOrWhiteSpace(tenant) ? "default_tenant" : tenant.Trim();
            Database = string.IsNullOrWhiteSpace(database) ? "default_database" : database.Trim();
            DbName = string.IsNullOrWhiteSpace(dbName) ? null : dbName.Trim();
            IdField = string.IsNullOrWhiteSpace(idField) ? "an5Id" : idField.Trim();
            ModelField = string.IsNullOrWhiteSpace(modelField) ? "an5Model" : modelField.Trim();
            _token = token;
            _http = httpClient ?? new HttpClient { Timeout = TimeSpan.FromMilliseconds(timeoutMs > 0 ? timeoutMs : 30000) };
        }

        public static HttpVectorStoreClient FromConnectionString(string connStr, HttpClient httpClient = null)
        {
            var provider = An5Provider.DetectVectorProvider(connStr);
            if (string.IsNullOrEmpty(provider) || provider == "nbase")
                throw new ArgumentException($"Unsupported external vector connection string: {connStr}");

            var raw = (connStr ?? "").Trim();
            var colon = raw.IndexOf(':');
            var schemePart = colon > 0 ? raw.Substring(0, colon).ToLowerInvariant() : provider;
            var defaultScheme = provider == "pinecone" ? "https" : "http";
            if (schemePart.EndsWith("+https", StringComparison.Ordinal)) defaultScheme = "https";
            else if (schemePart.EndsWith("+http", StringComparison.Ordinal)) defaultScheme = "http";

            var rest = colon >= 0 ? raw.Substring(colon + 1) : raw;
            if (rest.StartsWith("//", StringComparison.Ordinal)) rest = rest.Substring(2);
            var qIdx = rest.IndexOf('?');
            var pathPart = qIdx >= 0 ? rest.Substring(0, qIdx) : rest;
            var queryPart = qIdx >= 0 ? rest.Substring(qIdx + 1) : "";

            var query = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            if (!string.IsNullOrEmpty(queryPart))
            {
                foreach (var pair in queryPart.Split('&', StringSplitOptions.RemoveEmptyEntries))
                {
                    var eq = pair.IndexOf('=');
                    var k = eq >= 0 ? pair.Substring(0, eq) : pair;
                    var v = eq >= 0 ? pair.Substring(eq + 1) : "";
                    k = Uri.UnescapeDataString(k.Replace('+', ' ')).Trim();
                    v = Uri.UnescapeDataString(v.Replace('+', ' ')).Trim();
                    if (!string.IsNullOrEmpty(k) && !string.IsNullOrEmpty(v)) query[k] = v;
                }
            }

            if (query.TryGetValue("ssl", out var ssl) && string.Equals(ssl, "true", StringComparison.OrdinalIgnoreCase)
                || query.TryGetValue("tls", out var tls) && string.Equals(tls, "true", StringComparison.OrdinalIgnoreCase)
                || query.TryGetValue("scheme", out var sch) && string.Equals(sch, "https", StringComparison.OrdinalIgnoreCase))
            {
                defaultScheme = "https";
            }

            var trimmed = pathPart.Trim().TrimEnd('/');
            string tailParam = null;
            if (trimmed.Length > 0 && !trimmed.Contains("://", StringComparison.Ordinal))
            {
                var slash = trimmed.IndexOf('/');
                if (slash >= 0)
                {
                    var decodedTail = Uri.UnescapeDataString(trimmed.Substring(slash + 1));
                    tailParam = string.IsNullOrWhiteSpace(decodedTail) ? null : decodedTail.Trim();
                    trimmed = trimmed.Substring(0, slash);
                }
            }

            var fallbackHost = provider switch
            {
                "qdrant" => "localhost:6333",
                "chroma" => "localhost:8000",
                "pinecone" => "localhost",
                "weaviate" => "localhost:8080",
                "milvus" => "localhost:19530",
                _ => "localhost",
            };
            var endpoint = trimmed.Length == 0
                ? $"{defaultScheme}://{fallbackHost}"
                : (trimmed.Contains("://", StringComparison.Ordinal) ? trimmed : $"{defaultScheme}://{trimmed}");

            int timeoutMs = 30000;
            if (query.TryGetValue("timeoutMs", out var msStr) && int.TryParse(msStr, NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsedMs) && parsedMs > 0)
                timeoutMs = parsedMs;

            var col = query.TryGetValue("collection", out var colVal) ? colVal
                : (query.TryGetValue("className", out var clsVal) ? clsVal
                : (tailParam ?? (provider == "weaviate" ? "An5Vector" : "an5")));
            var ns = query.TryGetValue("namespace", out var nsVal) ? nsVal : (provider == "pinecone" ? tailParam : null);
            var token = query.TryGetValue("apiKey", out var ak) ? ak : (query.TryGetValue("token", out var tok) ? tok : null);
            var tenant = query.TryGetValue("tenant", out var ten) ? ten : "default_tenant";
            var database = query.TryGetValue("database", out var dbv) ? dbv : "default_database";
            var dbName = query.TryGetValue("dbName", out var dbn) ? dbn : null;
            var idField = query.TryGetValue("idField", out var idF) ? idF : "an5Id";
            var modelField = query.TryGetValue("modelField", out var modF) ? modF : "an5Model";

            return new HttpVectorStoreClient(provider, endpoint, col, ns, tenant, database, dbName, token, idField, modelField, timeoutMs, httpClient);
        }

        private async Task<JsonDocument> SendJsonAsync(HttpMethod method, string path, object body, CancellationToken ct)
        {
            using var req = new HttpRequestMessage(method, Endpoint + path);
            if (!string.IsNullOrEmpty(_token))
            {
                if (Provider == "qdrant" || Provider == "pinecone")
                    req.Headers.TryAddWithoutValidation("api-key", _token);
                else
                    req.Headers.TryAddWithoutValidation("Authorization", $"Bearer {_token}");
            }
            if (body != null)
            {
                req.Content = new StringContent(JsonSerializer.Serialize(body), Encoding.UTF8, "application/json");
            }
            using var resp = await _http.SendAsync(req, ct).ConfigureAwait(false);
            var text = await resp.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
            if (!resp.IsSuccessStatusCode)
                throw new HttpRequestException($"{Provider}: HTTP {(int)resp.StatusCode} on {path}: {text}", null, resp.StatusCode);
            return string.IsNullOrWhiteSpace(text) ? JsonDocument.Parse("{}") : JsonDocument.Parse(text);
        }

        private static Dictionary<string, object> DeserializeObj(JsonElement obj)
        {
            var dict = new Dictionary<string, object>(StringComparer.Ordinal);
            foreach (var p in obj.EnumerateObject()) dict[p.Name] = p.Value.Clone();
            return dict;
        }

        private static string ReadJsonId(JsonElement el, string prop = "id")
        {
            if (!el.TryGetProperty(prop, out var idEl)) return "";
            return idEl.ValueKind == JsonValueKind.String ? (idEl.GetString() ?? "") : idEl.GetRawText();
        }

        private static double SimilarityToDistance(double score, string distanceMetric)
            => distanceMetric == "euclidean" ? score : (distanceMetric == "dot" ? -score : 1.0 - score);

        private string ChromaBase()
            => $"/api/v2/tenants/{Uri.EscapeDataString(Tenant)}/databases/{Uri.EscapeDataString(Database)}/collections";

        private async Task<string> ResolveChromaIdAsync(string name, CancellationToken ct)
        {
            lock (_chromaIds)
            {
                if (_chromaIds.TryGetValue(name, out var cached)) return cached;
            }
            try
            {
                using var doc = await SendJsonAsync(HttpMethod.Get, $"{ChromaBase()}/{Uri.EscapeDataString(name)}", null, ct).ConfigureAwait(false);
                if (doc.RootElement.TryGetProperty("id", out var idEl))
                {
                    var id = idEl.GetString() ?? name;
                    lock (_chromaIds) { _chromaIds[name] = id; }
                    return id;
                }
            }
            catch { }
            using var created = await SendJsonAsync(HttpMethod.Post, ChromaBase(), new { name, get_or_create = true }, ct).ConfigureAwait(false);
            var cid = created.RootElement.TryGetProperty("id", out var cidEl) ? (cidEl.GetString() ?? name) : name;
            lock (_chromaIds) { _chromaIds[name] = cid; }
            return cid;
        }

        private static void EnsureMilvusOk(JsonDocument doc, string path)
        {
            if (doc.RootElement.TryGetProperty("code", out var codeEl) && codeEl.TryGetInt32(out var code) && code != 0 && code != 200)
            {
                var msg = doc.RootElement.TryGetProperty("message", out var msgEl) ? msgEl.GetString() : null;
                throw new InvalidOperationException($"Milvus {path} failed (code {code}): {msg ?? "unknown error"}");
            }
        }

        private static bool IsSafeGraphQLIdent(string s)
        {
            if (string.IsNullOrEmpty(s)) return false;
            for (int i = 0; i < s.Length; i++)
            {
                char ch = s[i];
                bool ok = (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch == '_' || (i > 0 && ch >= '0' && ch <= '9');
                if (!ok) return false;
            }
            return true;
        }

        public async Task<Dictionary<string, object>> HealthAsync(CancellationToken ct = default)
        {
            try
            {
                switch (Provider)
                {
                    case "qdrant":
                        await SendJsonAsync(HttpMethod.Get, "/healthz", null, ct).ConfigureAwait(false);
                        break;
                    case "chroma":
                        await SendJsonAsync(HttpMethod.Get, "/api/v2/heartbeat", null, ct).ConfigureAwait(false);
                        break;
                    case "pinecone":
                        await SendJsonAsync(HttpMethod.Post, "/describe_index_stats", new { }, ct).ConfigureAwait(false);
                        break;
                    case "weaviate":
                        await SendJsonAsync(HttpMethod.Get, "/v1/.well-known/ready", null, ct).ConfigureAwait(false);
                        break;
                    case "milvus":
                    {
                        object body = DbName == null ? (object)new { } : new { dbName = DbName };
                        using var doc = await SendJsonAsync(HttpMethod.Post, "/v2/vectordb/collections/list", body, ct).ConfigureAwait(false);
                        EnsureMilvusOk(doc, "/v2/vectordb/collections/list");
                        break;
                    }
                    default:
                        throw new InvalidOperationException($"Unsupported vector provider: {Provider}");
                }
                return new Dictionary<string, object> { ["ok"] = true, ["provider"] = Provider, ["endpoint"] = Endpoint, ["status"] = "ok" };
            }
            catch (Exception ex)
            {
                return new Dictionary<string, object> { ["ok"] = false, ["provider"] = Provider, ["endpoint"] = Endpoint, ["status"] = "error", ["error"] = ex.Message };
            }
        }

        public async Task<List<string>> ListVectorCollectionsAsync(CancellationToken ct = default)
        {
            var names = new List<string>();
            switch (Provider)
            {
                case "qdrant":
                {
                    using var doc = await SendJsonAsync(HttpMethod.Get, "/collections", null, ct).ConfigureAwait(false);
                    if (doc.RootElement.TryGetProperty("result", out var res) && res.TryGetProperty("collections", out var arr) && arr.ValueKind == JsonValueKind.Array)
                    {
                        foreach (var el in arr.EnumerateArray())
                            if (el.TryGetProperty("name", out var nEl) && nEl.ValueKind == JsonValueKind.String)
                            {
                                var name = nEl.GetString()?.Trim();
                                if (!string.IsNullOrEmpty(name)) names.Add(name);
                            }
                    }
                    break;
                }
                case "chroma":
                {
                    using var doc = await SendJsonAsync(HttpMethod.Get, ChromaBase(), null, ct).ConfigureAwait(false);
                    var arr = doc.RootElement.ValueKind == JsonValueKind.Array
                        ? doc.RootElement
                        : (doc.RootElement.TryGetProperty("collections", out var colEl) && colEl.ValueKind == JsonValueKind.Array ? colEl : default);
                    if (arr.ValueKind == JsonValueKind.Array)
                    {
                        foreach (var el in arr.EnumerateArray())
                        {
                            string raw = el.ValueKind == JsonValueKind.String ? el.GetString()
                                : (el.ValueKind == JsonValueKind.Object && el.TryGetProperty("name", out var nEl) && nEl.ValueKind == JsonValueKind.String ? nEl.GetString() : null);
                            var trimmed = raw?.Trim();
                            if (!string.IsNullOrEmpty(trimmed)) names.Add(trimmed);
                        }
                    }
                    break;
                }
                case "pinecone":
                {
                    using var doc = await SendJsonAsync(HttpMethod.Post, "/describe_index_stats", new { }, ct).ConfigureAwait(false);
                    if (doc.RootElement.TryGetProperty("namespaces", out var nsEl) && nsEl.ValueKind == JsonValueKind.Object)
                    {
                        foreach (var prop in nsEl.EnumerateObject())
                        {
                            var trimmed = prop.Name?.Trim();
                            if (!string.IsNullOrEmpty(trimmed)) names.Add(trimmed);
                        }
                    }
                    break;
                }
                case "weaviate":
                {
                    using var doc = await SendJsonAsync(HttpMethod.Get, "/v1/schema", null, ct).ConfigureAwait(false);
                    if (doc.RootElement.TryGetProperty("classes", out var classes) && classes.ValueKind == JsonValueKind.Array)
                    {
                        foreach (var el in classes.EnumerateArray())
                        {
                            string raw = el.TryGetProperty("class", out var cEl) && cEl.ValueKind == JsonValueKind.String ? cEl.GetString()
                                : (el.TryGetProperty("name", out var nEl) && nEl.ValueKind == JsonValueKind.String ? nEl.GetString() : null);
                            var trimmed = raw?.Trim();
                            if (!string.IsNullOrEmpty(trimmed)) names.Add(trimmed);
                        }
                    }
                    break;
                }
                case "milvus":
                {
                    object body = DbName == null ? (object)new { } : new { dbName = DbName };
                    using var doc = await SendJsonAsync(HttpMethod.Post, "/v2/vectordb/collections/list", body, ct).ConfigureAwait(false);
                    EnsureMilvusOk(doc, "/v2/vectordb/collections/list");
                    if (doc.RootElement.TryGetProperty("data", out var data))
                    {
                        var arr = data.ValueKind == JsonValueKind.Array ? data
                            : (data.ValueKind == JsonValueKind.Object && data.TryGetProperty("collections", out var cEl) && cEl.ValueKind == JsonValueKind.Array ? cEl : default);
                        if (arr.ValueKind == JsonValueKind.Array)
                        {
                            foreach (var el in arr.EnumerateArray())
                            {
                                string raw = el.ValueKind == JsonValueKind.String ? el.GetString()
                                    : (el.ValueKind == JsonValueKind.Object
                                        ? (el.TryGetProperty("collectionName", out var cn) && cn.ValueKind == JsonValueKind.String ? cn.GetString()
                                            : (el.TryGetProperty("name", out var nEl) && nEl.ValueKind == JsonValueKind.String ? nEl.GetString() : null))
                                        : null);
                                var trimmed = raw?.Trim();
                                if (!string.IsNullOrEmpty(trimmed)) names.Add(trimmed);
                            }
                        }
                    }
                    break;
                }
            }
            return names;
        }

        public List<string> ListVectorCollections()
            => ListVectorCollectionsAsync().GetAwaiter().GetResult();

        public async Task<int> UpsertAsync(List<VectorRecord> records, string collection = null, string namespaceName = null, CancellationToken ct = default)
        {
            if (records == null || records.Count == 0) return 0;
            var col = !string.IsNullOrWhiteSpace(collection) ? collection.Trim()
                : (!string.IsNullOrWhiteSpace(namespaceName) ? namespaceName.Trim() : Collection);
            switch (Provider)
            {
                case "qdrant":
                {
                    await SendJsonAsync(HttpMethod.Put, $"/collections/{Uri.EscapeDataString(col)}/points?wait=true",
                        new { points = records.Select(v => new { id = v.Id, vector = v.Vector, payload = v.Metadata }) }, ct).ConfigureAwait(false);
                    return records.Count;
                }
                case "chroma":
                {
                    var cid = await ResolveChromaIdAsync(col, ct).ConfigureAwait(false);
                    await SendJsonAsync(HttpMethod.Post, $"{ChromaBase()}/{Uri.EscapeDataString(cid)}/upsert",
                        new { ids = records.Select(v => v.Id), embeddings = records.Select(v => v.Vector), metadatas = records.Select(v => v.Metadata ?? new Dictionary<string, object>()) }, ct).ConfigureAwait(false);
                    return records.Count;
                }
                case "pinecone":
                {
                    var ns = !string.IsNullOrWhiteSpace(namespaceName) ? namespaceName.Trim()
                        : (!string.IsNullOrWhiteSpace(collection) ? collection.Trim() : Namespace);
                    var vectors = records.Select(v => new { id = v.Id, values = v.Vector, metadata = v.Metadata });
                    object body = string.IsNullOrEmpty(ns) ? (object)new { vectors } : new { vectors, @namespace = ns };
                    await SendJsonAsync(HttpMethod.Post, "/vectors/upsert", body, ct).ConfigureAwait(false);
                    return records.Count;
                }
                case "weaviate":
                {
                    await SendJsonAsync(HttpMethod.Post, "/v1/batch/objects",
                        new { objects = records.Select(v => new { @class = col, id = v.Id, vector = v.Vector, properties = v.Metadata ?? new Dictionary<string, object>() }) }, ct).ConfigureAwait(false);
                    return records.Count;
                }
                case "milvus":
                {
                    var rows = records.Select(v =>
                    {
                        var row = new Dictionary<string, object>();
                        if (v.Metadata != null) foreach (var kv in v.Metadata) row[kv.Key] = kv.Value;
                        row["id"] = v.Id;
                        row["vector"] = v.Vector;
                        return row;
                    });
                    object body = DbName == null ? (object)new { collectionName = col, data = rows } : new { collectionName = col, dbName = DbName, data = rows };
                    using var doc = await SendJsonAsync(HttpMethod.Post, "/v2/vectordb/entities/upsert", body, ct).ConfigureAwait(false);
                    EnsureMilvusOk(doc, "/v2/vectordb/entities/upsert");
                    return records.Count;
                }
                default:
                    throw new InvalidOperationException($"Unsupported vector provider: {Provider}");
            }
        }

        public async Task<List<VectorSearchHit>> SearchAsync(VectorSearchRequest request, CancellationToken ct = default)
        {
            request ??= new VectorSearchRequest();
            var vec = request.Vector ?? new List<double>();
            var k = request.K > 0 ? request.K : 10;
            var metric = string.IsNullOrWhiteSpace(request.DistanceMetric) ? "cosine" : request.DistanceMetric;
            var col = !string.IsNullOrWhiteSpace(request.Collection) ? request.Collection.Trim()
                : (!string.IsNullOrWhiteSpace(request.Namespace) ? request.Namespace.Trim() : Collection);
            var hits = new List<VectorSearchHit>();

            switch (Provider)
            {
                case "qdrant":
                {
                    var body = new Dictionary<string, object>
                    {
                        ["vector"] = vec,
                        ["limit"] = k,
                        ["with_payload"] = request.IncludeMetadata ?? true,
                        ["with_vector"] = request.IncludeVectors,
                    };
                    if (request.Filter != null) body["filter"] = request.Filter;
                    using var doc = await SendJsonAsync(HttpMethod.Post, $"/collections/{Uri.EscapeDataString(col)}/points/search", body, ct).ConfigureAwait(false);
                    if (doc.RootElement.TryGetProperty("result", out var arr) && arr.ValueKind == JsonValueKind.Array)
                    {
                        foreach (var el in arr.EnumerateArray())
                        {
                            var score = el.TryGetProperty("score", out var s) ? s.GetDouble() : 0.0;
                            hits.Add(new VectorSearchHit
                            {
                                Id = ReadJsonId(el),
                                Distance = SimilarityToDistance(score, metric),
                                Metadata = el.TryGetProperty("payload", out var m) && m.ValueKind == JsonValueKind.Object ? DeserializeObj(m) : null,
                            });
                        }
                    }
                    break;
                }
                case "chroma":
                {
                    var cid = await ResolveChromaIdAsync(col, ct).ConfigureAwait(false);
                    using var doc = await SendJsonAsync(HttpMethod.Post, $"{ChromaBase()}/{Uri.EscapeDataString(cid)}/query",
                        new { query_embeddings = new[] { vec }, n_results = k, include = new[] { "distances", "metadatas" } }, ct).ConfigureAwait(false);
                    if (!doc.RootElement.TryGetProperty("ids", out var ids) || ids.ValueKind != JsonValueKind.Array || ids.GetArrayLength() == 0) return hits;
                    var idRow = ids[0];
                    var distRow = doc.RootElement.TryGetProperty("distances", out var dEl) && dEl.ValueKind == JsonValueKind.Array && dEl.GetArrayLength() > 0 ? dEl[0] : default;
                    var metaRow = doc.RootElement.TryGetProperty("metadatas", out var mEl) && mEl.ValueKind == JsonValueKind.Array && mEl.GetArrayLength() > 0 ? mEl[0] : default;
                    for (int i = 0; i < idRow.GetArrayLength(); i++)
                    {
                        Dictionary<string, object> meta = null;
                        if (metaRow.ValueKind == JsonValueKind.Array && i < metaRow.GetArrayLength() && metaRow[i].ValueKind == JsonValueKind.Object)
                            meta = DeserializeObj(metaRow[i]);
                        hits.Add(new VectorSearchHit
                        {
                            Id = idRow[i].ValueKind == JsonValueKind.String ? (idRow[i].GetString() ?? "") : idRow[i].GetRawText(),
                            Distance = distRow.ValueKind == JsonValueKind.Array && i < distRow.GetArrayLength() ? distRow[i].GetDouble() : 0.0,
                            Metadata = meta,
                        });
                    }
                    break;
                }
                case "pinecone":
                {
                    var ns = !string.IsNullOrWhiteSpace(request.Namespace) ? request.Namespace.Trim()
                        : (!string.IsNullOrWhiteSpace(request.Collection) ? request.Collection.Trim() : Namespace);
                    var body = new Dictionary<string, object> { ["vector"] = vec, ["topK"] = k, ["includeMetadata"] = request.IncludeMetadata ?? true };
                    if (!string.IsNullOrEmpty(ns)) body["namespace"] = ns;
                    if (request.Filter != null) body["filter"] = request.Filter;
                    using var doc = await SendJsonAsync(HttpMethod.Post, "/query", body, ct).ConfigureAwait(false);
                    if (doc.RootElement.TryGetProperty("matches", out var arr) && arr.ValueKind == JsonValueKind.Array)
                    {
                        foreach (var el in arr.EnumerateArray())
                        {
                            var score = el.TryGetProperty("score", out var s) ? s.GetDouble() : 0.0;
                            hits.Add(new VectorSearchHit
                            {
                                Id = ReadJsonId(el),
                                Distance = SimilarityToDistance(score, metric),
                                Metadata = el.TryGetProperty("metadata", out var m) && m.ValueKind == JsonValueKind.Object ? DeserializeObj(m) : null,
                            });
                        }
                    }
                    break;
                }
                case "weaviate":
                {
                    if (!IsSafeGraphQLIdent(col) || !IsSafeGraphQLIdent(IdField) || !IsSafeGraphQLIdent(ModelField))
                        throw new ArgumentException("Weaviate className, idField, and modelField must be valid GraphQL identifiers.");
                    var vecJson = JsonSerializer.Serialize(vec);
                    var gql = $"{{ Get {{ {col}(nearVector: {{ vector: {vecJson} }}, limit: {k}) {{ {IdField} {ModelField} _additional {{ id distance }} }} }} }}";
                    using var doc = await SendJsonAsync(HttpMethod.Post, "/v1/graphql", new { query = gql }, ct).ConfigureAwait(false);
                    if (doc.RootElement.TryGetProperty("data", out var data)
                        && data.TryGetProperty("Get", out var get)
                        && get.TryGetProperty(col, out var arr)
                        && arr.ValueKind == JsonValueKind.Array)
                    {
                        foreach (var el in arr.EnumerateArray())
                        {
                            var add = el.TryGetProperty("_additional", out var addEl) && addEl.ValueKind == JsonValueKind.Object ? addEl : default;
                            var id = add.ValueKind == JsonValueKind.Object && add.TryGetProperty("id", out var idEl)
                                ? (idEl.ValueKind == JsonValueKind.String ? (idEl.GetString() ?? "") : idEl.GetRawText())
                                : "";
                            var dist = add.ValueKind == JsonValueKind.Object && add.TryGetProperty("distance", out var d) ? d.GetDouble() : 0.0;
                            var meta = DeserializeObj(el);
                            meta.Remove("_additional");
                            hits.Add(new VectorSearchHit { Id = id, Distance = dist, Metadata = meta });
                        }
                    }
                    break;
                }
                case "milvus":
                {
                    object body = DbName == null
                        ? (object)new { collectionName = col, data = new[] { vec }, limit = k, outputFields = new[] { "*" } }
                        : new { collectionName = col, data = new[] { vec }, limit = k, outputFields = new[] { "*" }, dbName = DbName };
                    using var doc = await SendJsonAsync(HttpMethod.Post, "/v2/vectordb/entities/search", body, ct).ConfigureAwait(false);
                    EnsureMilvusOk(doc, "/v2/vectordb/entities/search");
                    if (doc.RootElement.TryGetProperty("data", out var arr) && arr.ValueKind == JsonValueKind.Array)
                    {
                        foreach (var el in arr.EnumerateArray())
                        {
                            var id = ReadJsonId(el);
                            var dist = el.TryGetProperty("distance", out var d) ? d.GetDouble() : 0.0;
                            var meta = DeserializeObj(el);
                            meta.Remove("id");
                            meta.Remove("distance");
                            meta.Remove("vector");
                            hits.Add(new VectorSearchHit { Id = id, Distance = dist, Metadata = meta });
                        }
                    }
                    break;
                }
                default:
                    throw new InvalidOperationException($"Unsupported vector provider: {Provider}");
            }
            return hits;
        }
    }

    public class An5DbContext
    {
        public string ConnectionString { get; }
        public An5Dialect Dialect { get; }
        public IVectorStoreProvider VectorStore { get; private set; }
        public bool VectorStoreOnly { get; }
        public bool HasRelationalEngine => !VectorStoreOnly;

        [ThreadStatic]
        private static DbConnection _txConn;
        [ThreadStatic]
        private static DbTransaction _tx;

        public An5DbContext(string connectionString = null)
        {
            ConnectionString = connectionString ?? An5Config.ConnectionString;
            if (An5Provider.IsVectorConnectionString(ConnectionString))
            {
                VectorStore = An5Provider.CreateVectorStore(ConnectionString);
                VectorStoreOnly = true;
                Dialect = An5Dialect.Mssql;
            }
            else
            {
                Dialect = An5Provider.Detect(ConnectionString);
                VectorStoreOnly = false;
            }
        }

        public An5DbContext(string connectionString, IVectorStoreProvider vectorStore)
        {
            ConnectionString = connectionString ?? "";
            VectorStore = vectorStore;
            if (An5Provider.IsVectorConnectionString(ConnectionString) || string.IsNullOrWhiteSpace(ConnectionString))
            {
                VectorStoreOnly = true;
                Dialect = An5Dialect.Mssql;
            }
            else
            {
                Dialect = An5Provider.Detect(ConnectionString);
                VectorStoreOnly = false;
            }
        }

        public An5DbContext(IVectorStoreProvider vectorStore)
            : this("", vectorStore)
        {
        }

        public An5DbContext(string connectionString, HttpClient httpClient)
        {
            ConnectionString = connectionString ?? "";
            if (An5Provider.IsVectorConnectionString(ConnectionString))
            {
                VectorStore = An5Provider.CreateVectorStore(ConnectionString, httpClient);
                VectorStoreOnly = true;
                Dialect = An5Dialect.Mssql;
            }
            else
            {
                Dialect = An5Provider.Detect(ConnectionString);
                VectorStoreOnly = false;
            }
        }

        public void SetVectorStore(IVectorStoreProvider store) => VectorStore = store;

        public An5DbContext WithVectorStore(IVectorStoreProvider store)
        {
            VectorStore = store;
            return this;
        }

        public Task<Dictionary<string, object>> VectorHealthAsync(CancellationToken ct = default)
        {
            if (VectorStore == null)
                throw new InvalidOperationException("No vector store configured on this client.");
            return VectorStore.HealthAsync(ct);
        }

        public Dictionary<string, object> VectorHealth()
            => VectorHealthAsync().GetAwaiter().GetResult();

        public async Task<List<string>> ListVectorCollectionsAsync(CancellationToken ct = default)
        {
            if (VectorStore == null) return new List<string>();
            if (VectorStore is IVectorCollectionLister lister)
            {
                var names = await lister.ListVectorCollectionsAsync(ct).ConfigureAwait(false);
                if (names != null && names.Count > 0) return names;
            }
            if (VectorStore is NBaseVectorClient nbaseClient && !string.IsNullOrWhiteSpace(nbaseClient.Collection))
                return new List<string> { nbaseClient.Collection.Trim() };
            if (VectorStore is HttpVectorStoreClient httpStore)
            {
                var fallback = httpStore.Provider == "pinecone" ? httpStore.Namespace : httpStore.Collection;
                if (!string.IsNullOrWhiteSpace(fallback)) return new List<string> { fallback.Trim() };
            }
            return new List<string>();
        }

        public List<string> ListVectorCollections()
            => ListVectorCollectionsAsync().GetAwaiter().GetResult();

        public An5Transaction BeginTransaction()
        {
            if (VectorStoreOnly)
                throw new InvalidOperationException("Transactions require a SQL database; this An5DbContext is configured in vector-only mode.");
            var conn = An5Provider.Open(ConnectionString, Dialect);
            var tx = conn.BeginTransaction();
            _txConn = conn;
            _tx = tx;
            return new An5Transaction(conn, tx, () => {
                _txConn = null;
                _tx = null;
            });
        }

        public static DbConnection GetActiveConnection(string connectionString, out bool isTx)
        {
            if (_txConn != null)
            {
                isTx = true;
                return _txConn;
            }
            isTx = false;
            return An5Provider.Open(connectionString, An5Provider.Detect(connectionString));
        }

        public static DbTransaction GetActiveTransaction() => _tx;

        // ── Tables / Repositories ──────────────────────────────────────────────
`;
        for (const model of models) {
            const name = this.capitalize(model.name);
            const client = model.isView ? 'ViewClient' : 'TableClient';
            content += `        public ${client}<${model.name}> ${name}s => new ${client}<${model.name}>(ConnectionString, "${(0, types_1.dottedTableName)(model)}", this);\n`;
            content += `        public ${client}<${model.name}> ${name} => ${name}s;\n`;
        }
        content += `    }

    public class An5Transaction : IDisposable
    {
        private readonly DbConnection _conn;
        private readonly DbTransaction _tx;
        private readonly Action _cleanup;
        private bool _completed;

        public An5Transaction(DbConnection conn, DbTransaction tx, Action cleanup)
        {
            _conn = conn;
            _tx = tx;
            _cleanup = cleanup;
        }

        public void Commit()
        {
            _tx.Commit();
            _completed = true;
        }

        public void Rollback()
        {
            _tx.Rollback();
            _completed = true;
        }

        public void Dispose()
        {
            if (!_completed)
            {
                try { _tx.Rollback(); } catch { }
            }
            _tx.Dispose();
            _conn.Dispose();
            _cleanup();
        }
    }

    internal interface IAn5RelationTableClient
    {
        System.Collections.IList FetchForInclude(
            string childJoinCol,
            List<object> joinValues,
            object subWhere,
            object subOrderBy,
            List<string> subSelectCols,
            An5IncludeSpec subInclude,
            out PropertyInfo childJoinProp,
            out HashSet<string> tempClearedCols);

        void HydrateIncludes(System.Collections.IList rows, An5IncludeSpec spec);

        void ClearTempColumns(System.Collections.IList rows, HashSet<string> cols);
    }

    public class TableClient<T> : IAn5RelationTableClient where T : new()
    {
        private readonly An5DbContext _context;
        private IVectorStoreProvider _localVectorStore;
        public string ConnectionString { get; }
        public string TableName { get; }
        public string ModelName => typeof(T).Name;
        public An5Dialect Dialect { get; }
        public IVectorStoreProvider VectorStore => _localVectorStore ?? _context?.VectorStore;
        public bool VectorStoreOnly => _context?.VectorStoreOnly ?? An5Provider.IsVectorConnectionString(ConnectionString);

        public TableClient(string connectionString, string tableName)
            : this(connectionString, tableName, null)
        {
        }

        public TableClient(string connectionString, string tableName, An5DbContext context)
        {
            _context = context;
            ConnectionString = connectionString ?? "";
            if (An5Provider.IsVectorConnectionString(ConnectionString))
            {
                if (_context == null)
                    _localVectorStore = An5Provider.CreateVectorStore(ConnectionString);
                Dialect = An5Dialect.Mssql;
                TableName = An5Provider.TableName(tableName, Dialect);
            }
            else
            {
                Dialect = An5Provider.Detect(ConnectionString);
                // SQLite has no schemas, so the generated dbo. prefix would be part
                // of the table name and match nothing.
                TableName = An5Provider.TableName(tableName, Dialect);
            }
        }

        public void SetVectorStore(IVectorStoreProvider store) => _localVectorStore = store;

        public TableClient<T> WithVectorStore(IVectorStoreProvider store)
        {
            _localVectorStore = store;
            return this;
        }

        private void RequireRelationalEngine()
        {
            if (VectorStoreOnly || string.IsNullOrWhiteSpace(ConnectionString))
                throw new InvalidOperationException("Relational operation requires a SQL database; this client is configured in vector-only mode.");
        }

        private DbCommand CreateCommand(DbConnection conn, string query)
        {
            var cmd = conn.CreateCommand();
            cmd.CommandText = query;
            var activeTx = An5DbContext.GetActiveTransaction();
            if (activeTx != null)
            {
                cmd.Transaction = activeTx;
            }
            return cmd;
        }

        public List<T> QueryRaw(string query, Dictionary<string, object> parameters = null)
        {
            var list = new List<T>();
            var conn = An5DbContext.GetActiveConnection(ConnectionString, out bool isTx);
            try
            {
                using (var cmd = CreateCommand(conn, query))
                {
                    if (parameters != null)
                    {
                        foreach (var kvp in parameters)
                        {
                            An5Provider.Bind(cmd, kvp.Key, kvp.Value);
                        }
                    }

                    using (var reader = cmd.ExecuteReader())
                    {
                        var properties = typeof(T).GetProperties(BindingFlags.Public | BindingFlags.Instance);
                        while (reader.Read())
                        {
                            var item = new T();
                            foreach (var prop in properties)
                            {
                                if (TryGetReaderColumnName(reader, prop.Name, out var readerCol))
                                {
                                    var val = reader[readerCol];
                                    if (val != DBNull.Value)
                                    {
                                        SetValue(prop, item, val);
                                    }
                                }
                            }
                            list.Add(item);
                        }
                    }
                }
            }
            finally
            {
                if (!isTx) conn.Dispose();
            }
            return list;
        }

        public List<T> FindMany(string whereClause = null, Dictionary<string, object> parameters = null)
        {
            var list = new List<T>();
            var quotedTable = An5Provider.QuoteTable(TableName, Dialect);
            string query = $"SELECT * FROM {quotedTable}";
            if (!string.IsNullOrEmpty(whereClause))
            {
                query += $" WHERE {whereClause}";
            }

            var conn = An5DbContext.GetActiveConnection(ConnectionString, out bool isTx);
            try
            {
                using (var cmd = CreateCommand(conn, query))
                {
                    if (parameters != null)
                    {
                        foreach (var kvp in parameters)
                        {
                            An5Provider.Bind(cmd, kvp.Key, kvp.Value);
                        }
                    }

                    using (var reader = cmd.ExecuteReader())
                    {
                        var properties = typeof(T).GetProperties(BindingFlags.Public | BindingFlags.Instance);
                        while (reader.Read())
                        {
                            var item = new T();
                            foreach (var prop in properties)
                            {
                                if (TryGetReaderColumnName(reader, prop.Name, out var readerCol))
                                {
                                    var val = reader[readerCol];
                                    if (val != DBNull.Value)
                                    {
                                        SetValue(prop, item, val);
                                    }
                                }
                            }
                            list.Add(item);
                        }
                    }
                }
            }
            finally
            {
                if (!isTx) conn.Dispose();
            }
            return list;
        }

        private string BuildFindSql(string whereSql, string orderBySql, int? take, int? skip, List<string> selectCols)
        {
            var cols = selectCols != null && selectCols.Count > 0
                ? string.Join(", ", selectCols.ConvertAll(c => An5Provider.Quote(c, Dialect)))
                : "*";
            var quotedTable = An5Provider.QuoteTable(TableName, Dialect);
            string query;
            if (Dialect == An5Dialect.Postgres || Dialect == An5Dialect.Sqlite || Dialect == An5Dialect.Mysql)
            {
                query = $"SELECT {cols} FROM {quotedTable}";
                if (!string.IsNullOrEmpty(whereSql)) query += $" WHERE {whereSql}";
                if (!string.IsNullOrEmpty(orderBySql)) query += $" {orderBySql}";
                if (take.HasValue) query += $" LIMIT {take.Value}";
                else if (skip.HasValue) query += Dialect == An5Dialect.Sqlite ? " LIMIT -1" : (Dialect == An5Dialect.Mysql ? " LIMIT 18446744073709551615" : " LIMIT ALL");
                if (skip.HasValue) query += $" OFFSET {skip.Value}";
            }
            else if (skip.HasValue)
            {
                query = $"SELECT {cols} FROM {quotedTable}";
                if (!string.IsNullOrEmpty(whereSql)) query += $" WHERE {whereSql}";
                query += !string.IsNullOrEmpty(orderBySql) ? $" {orderBySql}" : " ORDER BY (SELECT NULL)";
                query += $" OFFSET {skip.Value} ROWS";
                if (take.HasValue) query += $" FETCH NEXT {take.Value} ROWS ONLY";
            }
            else if (take.HasValue)
            {
                query = $"SELECT TOP ({take.Value}) {cols} FROM {quotedTable}";
                if (!string.IsNullOrEmpty(whereSql)) query += $" WHERE {whereSql}";
                if (!string.IsNullOrEmpty(orderBySql)) query += $" {orderBySql}";
            }
            else
            {
                query = $"SELECT {cols} FROM {quotedTable}";
                if (!string.IsNullOrEmpty(whereSql)) query += $" WHERE {whereSql}";
                if (!string.IsNullOrEmpty(orderBySql)) query += $" {orderBySql}";
            }
            return query;
        }

        private List<T> ExecuteFindQuery(object args, int? defaultTake)
        {
            An5WhereBuilder.ParseArgs(args, ModelName, Dialect, out var whereSql, out var orderBySql, out var take, out var skip, out var selectCols, out var includeVal, out var parameters);
            var includeSpec = An5WhereBuilder.ParseIncludeSpec(ModelName, includeVal);

            List<string> effectiveSelectCols = selectCols != null ? new List<string>(selectCols) : null;
            HashSet<string> tempAddedCols = null;
            if (effectiveSelectCols != null && effectiveSelectCols.Count > 0 && includeSpec != null && includeSpec.HasWork)
            {
                EnsureJoinColumns(effectiveSelectCols, includeSpec.GetRequiredParentCols(ModelName), out tempAddedCols);
            }

            var effectiveTake = defaultTake.HasValue ? (take ?? defaultTake.Value) : take;
            var query = BuildFindSql(whereSql, orderBySql, effectiveTake, skip, effectiveSelectCols);
            var rows = QueryRaw(query, parameters);

            if (includeSpec != null && includeSpec.HasWork && rows.Count > 0)
            {
                ResolveIncludes(rows, includeSpec);
            }
            if (tempAddedCols != null && tempAddedCols.Count > 0 && rows.Count > 0)
            {
                ClearColumnsOnRows(rows, tempAddedCols);
            }
            return rows;
        }

        public List<T> FindMany(object args)
        {
            if (args == null) return FindMany(null, null);
            if (args is string sqlWhere) return FindMany(sqlWhere, null);
            return ExecuteFindQuery(args, null);
        }

        public T FindFirst(string whereClause = null, Dictionary<string, object> parameters = null)
        {
            // TOP goes before the table, LIMIT after the WHERE — appending LIMIT
            // to the SELECT would put it ahead of the predicate.
            var quotedTable = An5Provider.QuoteTable(TableName, Dialect);
            string query = Dialect == An5Dialect.Mssql
                ? $"SELECT TOP 1 * FROM {quotedTable}"
                : $"SELECT * FROM {quotedTable}";
            if (!string.IsNullOrEmpty(whereClause))
            {
                query += $" WHERE {whereClause}";
            }
            if (Dialect != An5Dialect.Mssql)
            {
                query += " LIMIT 1";
            }

            var conn = An5DbContext.GetActiveConnection(ConnectionString, out bool isTx);
            try
            {
                using (var cmd = CreateCommand(conn, query))
                {
                    if (parameters != null)
                    {
                        foreach (var kvp in parameters)
                        {
                            An5Provider.Bind(cmd, kvp.Key, kvp.Value);
                        }
                    }

                    using (var reader = cmd.ExecuteReader())
                    {
                        if (reader.Read())
                        {
                            var item = new T();
                            var properties = typeof(T).GetProperties(BindingFlags.Public | BindingFlags.Instance);
                            foreach (var prop in properties)
                            {
                                if (TryGetReaderColumnName(reader, prop.Name, out var readerCol))
                                {
                                    var val = reader[readerCol];
                                    if (val != DBNull.Value)
                                    {
                                        SetValue(prop, item, val);
                                    }
                                }
                            }
                            return item;
                        }
                    }
                }
            }
            finally
            {
                if (!isTx) conn.Dispose();
            }
            return default;
        }

        public T FindFirst(object args)
        {
            if (args == null) return FindFirst(null, null);
            if (args is string sqlWhere) return FindFirst(sqlWhere, null);
            var rows = ExecuteFindQuery(args, 1);
            return rows.Count > 0 ? rows[0] : default;
        }

        private static PropertyInfo FindEntityProp(Type entityType, string fieldOrColName)
        {
            if (entityType == null || string.IsNullOrEmpty(fieldOrColName)) return null;
            var props = entityType.GetProperties(BindingFlags.Public | BindingFlags.Instance);
            foreach (var p in props)
            {
                if (string.Equals(p.Name, fieldOrColName, StringComparison.OrdinalIgnoreCase))
                    return p;
            }
            var targetSnake = An5ClientMetadata.ToSnakeCase(fieldOrColName);
            foreach (var p in props)
            {
                if (string.Equals(An5ClientMetadata.ToSnakeCase(p.Name), targetSnake, StringComparison.OrdinalIgnoreCase))
                    return p;
            }
            return null;
        }

        private static object NormalizeJoinKey(object value, Type expectedType = null)
        {
            if (value == null || value == DBNull.Value) return null;
            var underlying = expectedType != null ? (Nullable.GetUnderlyingType(expectedType) ?? expectedType) : null;
            if (underlying == typeof(Guid) && value is string gs && Guid.TryParse(gs, out var parsedGuid))
                return parsedGuid;
            switch (value)
            {
                case sbyte _:
                case byte _:
                case short _:
                case ushort _:
                case int _:
                case uint _:
                case long _:
                    return Convert.ToInt64(value);
                default:
                    return value;
            }
        }

        private void EnsureJoinColumns(List<string> selectCols, IEnumerable<string> requiredCols, out HashSet<string> tempAddedCols)
        {
            tempAddedCols = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var req in requiredCols)
            {
                var resolved = An5ClientMetadata.ResolveColumn(ModelName, req);
                var targetSnake = An5ClientMetadata.ToSnakeCase(resolved);
                bool exists = selectCols.Exists(c =>
                    string.Equals(c, resolved, StringComparison.OrdinalIgnoreCase)
                    || string.Equals(An5ClientMetadata.ToSnakeCase(c), targetSnake, StringComparison.OrdinalIgnoreCase));
                if (!exists)
                {
                    selectCols.Add(resolved);
                    tempAddedCols.Add(resolved);
                }
            }
        }

        private static void ClearColumnsOnRows(System.Collections.IEnumerable rows, HashSet<string> cols)
        {
            if (rows == null || cols == null || cols.Count == 0) return;
            var propsToClear = new List<PropertyInfo>();
            foreach (var col in cols)
            {
                var prop = FindEntityProp(typeof(T), col);
                if (prop != null && prop.CanWrite) propsToClear.Add(prop);
            }
            if (propsToClear.Count == 0) return;
            foreach (var row in rows)
            {
                if (row == null) continue;
                foreach (var prop in propsToClear)
                {
                    var defVal = prop.PropertyType.IsValueType ? Activator.CreateInstance(prop.PropertyType) : null;
                    prop.SetValue(row, defVal);
                }
            }
        }

        private static Dictionary<string, int> GetOrInitCountDict(T row)
        {
            var countProp = typeof(T).GetProperty("_count", BindingFlags.Public | BindingFlags.Instance);
            if (countProp == null || !countProp.CanWrite) return null;
            var existing = countProp.GetValue(row) as Dictionary<string, int>;
            if (existing == null)
            {
                existing = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
                countProp.SetValue(row, existing);
            }
            return existing;
        }

        private void ResolveCountIncludes(List<T> rows, An5IncludeSpec spec)
        {
            var targets = new List<(string CanonKey, An5RelationDef Relation, object CountWhere)>();
            if (spec.CountAll)
            {
                if (An5ClientMetadata.RelationMap.TryGetValue(ModelName, out var rels))
                {
                    foreach (var kv in rels)
                    {
                        if (kv.Value.RelationType == "many")
                            targets.Add((kv.Key, kv.Value, null));
                    }
                }
            }
            else
            {
                foreach (var kv in spec.CountRelations)
                {
                    if (An5ClientMetadata.ResolveRelationEntry(ModelName, kv.Key, out var canonKey, out var rDef) && rDef != null)
                        targets.Add((canonKey, rDef, kv.Value));
                }
            }

            foreach (var row in rows)
            {
                var dict = GetOrInitCountDict(row);
                if (dict != null)
                {
                    foreach (var t in targets)
                        dict[t.CanonKey] = 0;
                }
            }

            foreach (var t in targets)
            {
                var (childCol, parentCol) = An5ClientMetadata.ResolveRelationKeys(ModelName, t.Relation);
                var parentProp = FindEntityProp(typeof(T), parentCol);
                if (parentProp == null) continue;

                var uniqueRawByNorm = new Dictionary<object, object>();
                foreach (var row in rows)
                {
                    var rawVal = parentProp.GetValue(row);
                    var norm = NormalizeJoinKey(rawVal, parentProp.PropertyType);
                    if (norm != null && !uniqueRawByNorm.ContainsKey(norm))
                        uniqueRawByNorm[norm] = rawVal;
                }
                if (uniqueRawByNorm.Count == 0) continue;

                var parameters = new Dictionary<string, object>();
                int paramIdx = 0;
                var quotedChildCol = An5Provider.Quote(An5ClientMetadata.ResolveColumn(t.Relation.ModelName, childCol), Dialect);
                var childTable = An5Provider.QuoteTable(An5ClientMetadata.ResolveTable(t.Relation.ModelName), Dialect);
                var inSql = An5WhereBuilder.BuildColumnInCondition(t.Relation.ModelName, childCol, new List<object>(uniqueRawByNorm.Values), Dialect, parameters, ref paramIdx);
                var whereSql = inSql;
                if (t.CountWhere != null)
                {
                    var subWhereSql = An5WhereBuilder.BuildWhere(t.CountWhere, t.Relation.ModelName, Dialect, parameters, ref paramIdx);
                    if (!string.IsNullOrEmpty(subWhereSql))
                        whereSql = $"({inSql}) AND ({subWhereSql})";
                }

                var countQuery = $"SELECT {quotedChildCol}, COUNT(*) FROM {childTable} WHERE {whereSql} GROUP BY {quotedChildCol}";
                var countsByKey = new Dictionary<object, int>();

                var conn = An5DbContext.GetActiveConnection(ConnectionString, out bool isTx);
                try
                {
                    using var cmd = CreateCommand(conn, countQuery);
                    foreach (var kvp in parameters) An5Provider.Bind(cmd, kvp.Key, kvp.Value);
                    using var reader = cmd.ExecuteReader();
                    while (reader.Read())
                    {
                        var normKey = NormalizeJoinKey(reader.IsDBNull(0) ? null : reader.GetValue(0), parentProp.PropertyType);
                        if (normKey != null)
                            countsByKey[normKey] = reader.IsDBNull(1) ? 0 : Convert.ToInt32(reader.GetValue(1));
                    }
                }
                finally
                {
                    if (!isTx) conn.Dispose();
                }

                foreach (var row in rows)
                {
                    var norm = NormalizeJoinKey(parentProp.GetValue(row), parentProp.PropertyType);
                    var count = norm != null && countsByKey.TryGetValue(norm, out var c) ? c : 0;
                    var dict = GetOrInitCountDict(row);
                    if (dict != null) dict[t.CanonKey] = count;
                }
            }
        }

        private void ResolveIncludes(List<T> rows, An5IncludeSpec spec)
        {
            if (rows == null || rows.Count == 0 || spec == null || !spec.HasWork) return;

            if (spec.IncludeCount)
                ResolveCountIncludes(rows, spec);

            foreach (var entry in spec.Entries.Values)
            {
                var relProp = FindEntityProp(typeof(T), entry.CanonicalKey);
                if (relProp == null || !relProp.CanWrite) continue;

                var isMany = entry.Relation.RelationType == "many";
                Type childClrType = null;
                if (relProp.PropertyType.IsGenericType && typeof(System.Collections.IList).IsAssignableFrom(relProp.PropertyType))
                    childClrType = relProp.PropertyType.GetGenericArguments()[0];
                else
                    childClrType = relProp.PropertyType;
                if (childClrType == null) continue;

                var (childCol, parentCol) = An5ClientMetadata.ResolveRelationKeys(ModelName, entry.Relation);
                var parentProp = FindEntityProp(typeof(T), parentCol);

                var uniqueRawByNorm = new Dictionary<object, object>();
                if (parentProp != null)
                {
                    foreach (var row in rows)
                    {
                        var rawVal = parentProp.GetValue(row);
                        var norm = NormalizeJoinKey(rawVal, parentProp.PropertyType);
                        if (norm != null && !uniqueRawByNorm.ContainsKey(norm))
                            uniqueRawByNorm[norm] = rawVal;
                    }
                }

                if (uniqueRawByNorm.Count == 0 || parentProp == null)
                {
                    foreach (var row in rows)
                    {
                        relProp.SetValue(row, isMany ? Activator.CreateInstance(relProp.PropertyType) : null);
                    }
                    continue;
                }

                var childTable = An5ClientMetadata.ResolveTable(entry.Relation.ModelName);
                var childClientObj = Activator.CreateInstance(typeof(TableClient<>).MakeGenericType(childClrType), ConnectionString, childTable);
                var childClient = childClientObj as IAn5RelationTableClient;
                if (childClient == null) continue;

                var children = childClient.FetchForInclude(
                    childCol,
                    new List<object>(uniqueRawByNorm.Values),
                    entry.SubWhere,
                    entry.SubOrderBy,
                    entry.SubSelect,
                    entry.SubInclude,
                    out var childJoinProp,
                    out var childTempCols);

                var grouped = new Dictionary<object, List<object>>();
                if (childJoinProp != null)
                {
                    foreach (var child in children)
                    {
                        var gk = NormalizeJoinKey(childJoinProp.GetValue(child), parentProp.PropertyType);
                        if (gk == null) continue;
                        if (!grouped.TryGetValue(gk, out var bucket))
                        {
                            bucket = new List<object>();
                            grouped[gk] = bucket;
                        }
                        bucket.Add(child);
                    }
                }

                var slicedByKey = new Dictionary<object, List<object>>();
                var survivingType = typeof(List<>).MakeGenericType(childClrType);
                var survivingChildren = Activator.CreateInstance(survivingType) as System.Collections.IList;
                foreach (var kv in grouped)
                {
                    var items = kv.Value;
                    int skipCount = entry.SubSkip ?? 0;
                    var sliced = new List<object>();
                    for (int i = skipCount; i < items.Count; i++)
                    {
                        if (entry.SubTake.HasValue && sliced.Count >= entry.SubTake.Value) break;
                        sliced.Add(items[i]);
                        survivingChildren.Add(items[i]);
                    }
                    slicedByKey[kv.Key] = sliced;
                }

                if (entry.SubInclude != null && entry.SubInclude.HasWork && survivingChildren.Count > 0)
                {
                    childClient.HydrateIncludes(survivingChildren, entry.SubInclude);
                }
                if (childTempCols != null && childTempCols.Count > 0 && survivingChildren.Count > 0)
                {
                    childClient.ClearTempColumns(survivingChildren, childTempCols);
                }

                foreach (var row in rows)
                {
                    var pk = NormalizeJoinKey(parentProp.GetValue(row), parentProp.PropertyType);
                    List<object> matched = null;
                    if (pk != null) slicedByKey.TryGetValue(pk, out matched);
                    if (isMany)
                    {
                        var typedList = Activator.CreateInstance(relProp.PropertyType) as System.Collections.IList;
                        if (matched != null)
                        {
                            foreach (var m in matched) typedList.Add(m);
                        }
                        relProp.SetValue(row, typedList);
                    }
                    else
                    {
                        relProp.SetValue(row, matched != null && matched.Count > 0 ? matched[0] : null);
                    }
                }
            }
        }

        System.Collections.IList IAn5RelationTableClient.FetchForInclude(
            string childJoinCol,
            List<object> joinValues,
            object subWhere,
            object subOrderBy,
            List<string> subSelectCols,
            An5IncludeSpec subInclude,
            out PropertyInfo childJoinProp,
            out HashSet<string> tempClearedCols)
        {
            childJoinProp = FindEntityProp(typeof(T), childJoinCol);
            tempClearedCols = null;
            if (joinValues == null || joinValues.Count == 0) return new List<T>();

            var parameters = new Dictionary<string, object>();
            int paramIdx = 0;
            var inSql = An5WhereBuilder.BuildColumnInCondition(ModelName, childJoinCol, joinValues, Dialect, parameters, ref paramIdx);
            var subWhereSql = An5WhereBuilder.BuildWhere(subWhere, ModelName, Dialect, parameters, ref paramIdx);
            var whereSql = string.IsNullOrEmpty(subWhereSql) ? inSql : $"({inSql}) AND ({subWhereSql})";
            var orderBySql = An5WhereBuilder.BuildOrderBy(subOrderBy, ModelName, Dialect);

            List<string> effectiveSelectCols = subSelectCols != null && subSelectCols.Count > 0 ? new List<string>(subSelectCols) : null;
            if (effectiveSelectCols != null)
            {
                var reqCols = subInclude != null && subInclude.HasWork
                    ? subInclude.GetRequiredParentCols(ModelName)
                    : new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                var resolvedJoinCol = An5ClientMetadata.ResolveColumn(ModelName, childJoinCol);
                if (!string.IsNullOrEmpty(resolvedJoinCol)) reqCols.Add(resolvedJoinCol);
                EnsureJoinColumns(effectiveSelectCols, reqCols, out tempClearedCols);
            }

            var query = BuildFindSql(whereSql, orderBySql, null, null, effectiveSelectCols);
            return QueryRaw(query, parameters);
        }

        void IAn5RelationTableClient.HydrateIncludes(System.Collections.IList rows, An5IncludeSpec spec)
        {
            if (rows == null || rows.Count == 0 || spec == null || !spec.HasWork) return;
            var typed = rows as List<T>;
            if (typed == null)
            {
                typed = new List<T>(rows.Count);
                foreach (var r in rows) if (r is T tr) typed.Add(tr);
            }
            ResolveIncludes(typed, spec);
        }

        void IAn5RelationTableClient.ClearTempColumns(System.Collections.IList rows, HashSet<string> cols)
        {
            ClearColumnsOnRows(rows, cols);
        }

        public T FindUnique(object id)
        {
            if (id is IAn5QueryArgs || id is IAn5WhereInput || id is IDictionary<string, object>)
                return FindFirst(id);
            var idCol = ResolvePrimaryKeyInfo(null).ColumnName;
            return FindFirst($"{An5Provider.Quote(idCol, Dialect)} = @id", new Dictionary<string, object> { { "id", id } });
        }

        private static bool IsScalarColumn(PropertyInfo prop)
        {
            var t = Nullable.GetUnderlyingType(prop.PropertyType) ?? prop.PropertyType;
            if (t.IsPrimitive || t.IsEnum || t.IsValueType) return true;
            if (t == typeof(string) || t == typeof(byte[]) || t == typeof(float[]) || t == typeof(double[])) return true;
            return false;
        }

        private static bool HasKeyAttribute(PropertyInfo prop)
        {
            foreach (var attr in prop.GetCustomAttributes(true))
            {
                if (attr != null && attr.GetType().Name.Equals("KeyAttribute", StringComparison.OrdinalIgnoreCase))
                    return true;
            }
            return false;
        }

        private static bool IsUnsetNonStringId(object val)
        {
            if (val == null || val == DBNull.Value) return true;
            if (val is Guid g) return g == Guid.Empty;
            if (val is sbyte sb) return sb == 0;
            if (val is byte b) return b == 0;
            if (val is short sh) return sh == 0;
            if (val is ushort ush) return ush == 0;
            if (val is int iv) return iv == 0;
            if (val is uint uiv) return uiv == 0u;
            if (val is long lv) return lv == 0L;
            if (val is ulong ulv) return ulv == 0UL;
            return false;
        }

        private (PropertyInfo Prop, string ColumnName, bool IsString) ResolvePrimaryKeyInfo(string overrideName)
        {
            var properties = typeof(T).GetProperties(BindingFlags.Public | BindingFlags.Instance);
            var metaIdCol = An5ClientMetadata.ResolveIdField(ModelName);
            var targetName = !string.IsNullOrEmpty(overrideName) ? overrideName : metaIdCol;

            PropertyInfo idProp = null;
            if (!string.IsNullOrEmpty(overrideName))
            {
                idProp = FindEntityProp(typeof(T), overrideName);
            }
            if (idProp == null)
            {
                foreach (var prop in properties)
                {
                    if (IsScalarColumn(prop) && HasKeyAttribute(prop))
                    {
                        idProp = prop;
                        break;
                    }
                }
            }
            if (idProp == null && !string.IsNullOrEmpty(targetName))
            {
                idProp = FindEntityProp(typeof(T), targetName);
            }
            if (idProp == null)
            {
                idProp = FindEntityProp(typeof(T), "Id");
            }

            string colName = idProp != null
                ? An5ClientMetadata.ResolveColumn(ModelName, idProp.Name)
                : An5ClientMetadata.ResolveColumn(ModelName, targetName);

            bool isString = false;
            if (idProp != null)
            {
                var clrType = Nullable.GetUnderlyingType(idProp.PropertyType) ?? idProp.PropertyType;
                if (An5ClientMetadata.ModelPrimaryKeyIsString.TryGetValue(ModelName ?? "", out var metaIsString))
                    isString = metaIsString && clrType == typeof(string);
                else
                    isString = clrType == typeof(string);
            }
            return (idProp, colName, isString);
        }

        private int ExecuteStatement(string query, Dictionary<string, object> parameters)
        {
            var conn = An5DbContext.GetActiveConnection(ConnectionString, out bool isTx);
            try
            {
                using (var cmd = CreateCommand(conn, query))
                {
                    if (parameters != null)
                    {
                        foreach (var kvp in parameters) An5Provider.Bind(cmd, kvp.Key, kvp.Value);
                    }
                    return cmd.ExecuteNonQuery();
                }
            }
            finally
            {
                if (!isTx) conn.Dispose();
            }
        }

        private long? ExecuteInsert(string query, Dictionary<string, object> parameters)
        {
            var conn = An5DbContext.GetActiveConnection(ConnectionString, out bool isTx);
            try
            {
                using (var cmd = CreateCommand(conn, query))
                {
                    if (parameters != null)
                    {
                        foreach (var kvp in parameters) An5Provider.Bind(cmd, kvp.Key, kvp.Value);
                    }
                    cmd.ExecuteNonQuery();
                    var lastIdProp = cmd.GetType().GetProperty("LastInsertedId", BindingFlags.Public | BindingFlags.Instance);
                    if (lastIdProp != null)
                    {
                        var raw = lastIdProp.GetValue(cmd);
                        if (raw != null && raw != DBNull.Value)
                        {
                            long parsed = Convert.ToInt64(raw);
                            if (parsed != 0) return parsed;
                        }
                    }
                    return null;
                }
            }
            finally
            {
                if (!isTx) conn.Dispose();
            }
        }

        private static void CopyScalarProperties(T source, T target)
        {
            if (source == null || target == null || ReferenceEquals(source, target)) return;
            foreach (var prop in typeof(T).GetProperties(BindingFlags.Public | BindingFlags.Instance))
            {
                if (!prop.CanRead || !prop.CanWrite || !IsScalarColumn(prop)) continue;
                prop.SetValue(target, prop.GetValue(source));
            }
        }

        private T HydrateResult(List<T> rows, T target)
        {
            if (rows == null || rows.Count == 0) return target;
            CopyScalarProperties(rows[0], target);
            return rows[0];
        }

        public T Create(T entity)
        {
            if (entity == null) throw new ArgumentNullException(nameof(entity));
            var properties = typeof(T).GetProperties(BindingFlags.Public | BindingFlags.Instance);
            var (idProp, idColName, isStringPk) = ResolvePrimaryKeyInfo(null);

            object explicitOrGeneratedId = null;
            bool hasExplicitOrGeneratedId = false;
            if (idProp != null && idProp.CanRead)
            {
                var curId = idProp.GetValue(entity);
                if (isStringPk)
                {
                    if (curId == null || (curId is string s && s.Length == 0))
                    {
                        var generated = Guid.NewGuid().ToString();
                        if (idProp.CanWrite) idProp.SetValue(entity, generated);
                        explicitOrGeneratedId = generated;
                        hasExplicitOrGeneratedId = true;
                    }
                    else
                    {
                        explicitOrGeneratedId = curId;
                        hasExplicitOrGeneratedId = true;
                    }
                }
                else if (!IsUnsetNonStringId(curId))
                {
                    explicitOrGeneratedId = curId;
                    hasExplicitOrGeneratedId = true;
                }
            }

            var columns = new List<string>();
            var values = new List<string>();
            // Collected before the command exists; the provider creates the
            // concrete parameter type, so binding has to wait for the command.
            var sqlParams = new Dictionary<string, object>();
            var fallbackWhereParts = new List<string>();
            var fallbackParams = new Dictionary<string, object>();

            foreach (var prop in properties)
            {
                if (!IsScalarColumn(prop) || !prop.CanRead) continue;
                if (idProp != null && prop.Name.Equals(idProp.Name, StringComparison.OrdinalIgnoreCase) && !hasExplicitOrGeneratedId)
                    continue;
                var val = prop.GetValue(entity);
                if (val == null) continue;
                var col = An5ClientMetadata.ResolveColumn(ModelName, prop.Name);
                var quotedCol = An5Provider.Quote(col, Dialect);
                columns.Add(quotedCol);
                values.Add("@" + prop.Name);
                sqlParams[prop.Name] = val;

                var clrType = Nullable.GetUnderlyingType(prop.PropertyType) ?? prop.PropertyType;
                if (clrType != typeof(byte[]) && clrType != typeof(float[]) && clrType != typeof(double[]))
                {
                    fallbackWhereParts.Add($"{quotedCol} = @{prop.Name}");
                    fallbackParams[prop.Name] = val;
                }
            }

            var quotedTable = An5Provider.QuoteTable(TableName, Dialect);
            string baseInsertSql = columns.Count > 0
                ? $"INSERT INTO {quotedTable} ({string.Join(", ", columns)}) VALUES ({string.Join(", ", values)})"
                : (Dialect == An5Dialect.Mysql
                    ? $"INSERT INTO {quotedTable} () VALUES ()"
                    : $"INSERT INTO {quotedTable} DEFAULT VALUES");

            if (hasExplicitOrGeneratedId && !string.IsNullOrEmpty(idColName))
            {
                ExecuteStatement(baseInsertSql, sqlParams);
                var findSql = BuildFindSql($"{An5Provider.Quote(idColName, Dialect)} = @an5_pk_id", null, 1, null, null);
                var rows = QueryRaw(findSql, new Dictionary<string, object> { { "an5_pk_id", explicitOrGeneratedId } });
                return HydrateResult(rows, entity);
            }

            if (Dialect == An5Dialect.Postgres || Dialect == An5Dialect.Sqlite)
            {
                var rows = QueryRaw($"{baseInsertSql} RETURNING *", sqlParams);
                if (rows.Count > 0) return HydrateResult(rows, entity);
            }
            else if (Dialect == An5Dialect.Mssql)
            {
                string mssqlInsert = columns.Count > 0
                    ? $"INSERT INTO {quotedTable} ({string.Join(", ", columns)}) OUTPUT INSERTED.* VALUES ({string.Join(", ", values)})"
                    : $"INSERT INTO {quotedTable} OUTPUT INSERTED.* DEFAULT VALUES";
                try
                {
                    var rows = QueryRaw(mssqlInsert, sqlParams);
                    if (rows.Count > 0) return HydrateResult(rows, entity);
                }
                catch (Exception err) when (err.Message != null && err.Message.IndexOf("OUTPUT clause without an INTO clause", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    ExecuteStatement(baseInsertSql, sqlParams);
                }
            }
            else if (Dialect == An5Dialect.Mysql)
            {
                var generatedId = ExecuteInsert(baseInsertSql, sqlParams);
                if (generatedId.HasValue && generatedId.Value != 0 && !string.IsNullOrEmpty(idColName))
                {
                    var findSql = BuildFindSql($"{An5Provider.Quote(idColName, Dialect)} = @an5_pk_id", null, 1, null, null);
                    var rows = QueryRaw(findSql, new Dictionary<string, object> { { "an5_pk_id", generatedId.Value } });
                    if (rows.Count > 0) return HydrateResult(rows, entity);
                }
            }
            else
            {
                ExecuteStatement(baseInsertSql, sqlParams);
            }

            var fallbackWhere = fallbackWhereParts.Count > 0 ? string.Join(" AND ", fallbackWhereParts) : null;
            var orderBy = !string.IsNullOrEmpty(idColName)
                ? $"ORDER BY {An5Provider.Quote(idColName, Dialect)} DESC"
                : null;
            var fallbackSql = BuildFindSql(fallbackWhere, orderBy, 1, null, null);
            var fallbackRows = QueryRaw(fallbackSql, fallbackParams);
            return HydrateResult(fallbackRows, entity);
        }

        public T Update(T entity)
        {
            var properties = typeof(T).GetProperties(BindingFlags.Public | BindingFlags.Instance);
            var (idProp, idColName, _) = ResolvePrimaryKeyInfo(null);
            var sets = new List<string>();
            // Collected before the command exists; the provider creates the
            // concrete parameter type, so binding has to wait for the command.
            var sqlParams = new List<(string Name, object Value)>();
            object idVal = null;

            foreach (var prop in properties)
            {
                if (!IsScalarColumn(prop)) continue;
                var val = prop.GetValue(entity);
                if (idProp != null && prop.Name.Equals(idProp.Name, StringComparison.OrdinalIgnoreCase))
                {
                    idVal = val;
                }
                else if (val != null)
                {
                    var col = An5ClientMetadata.ResolveColumn(ModelName, prop.Name);
                    sets.Add($"{An5Provider.Quote(col, Dialect)} = @{prop.Name}");
                    sqlParams.Add((prop.Name, val));
                }
            }

            if (idVal == null)
            {
                throw new InvalidOperationException("Cannot update entity without Id");
            }

            sqlParams.Add(("id", idVal));
            var quotedTable = An5Provider.QuoteTable(TableName, Dialect);
            var quotedIdCol = An5Provider.Quote(idColName, Dialect);
            string query = $"UPDATE {quotedTable} SET {string.Join(", ", sets)} WHERE {quotedIdCol} = @id";
            var conn = An5DbContext.GetActiveConnection(ConnectionString, out bool isTx);
            try
            {
                using (var cmd = CreateCommand(conn, query))
                {
                    foreach (var (name, value) in sqlParams) An5Provider.Bind(cmd, name, value);
                    cmd.ExecuteNonQuery();
                }
            }
            finally
            {
                if (!isTx) conn.Dispose();
            }
            return entity;
        }

        public bool Delete(object id)
        {
            var quotedTable = An5Provider.QuoteTable(TableName, Dialect);
            var quotedIdCol = An5Provider.Quote(ResolvePrimaryKeyInfo(null).ColumnName, Dialect);
            string query = $"DELETE FROM {quotedTable} WHERE {quotedIdCol} = @id";
            var conn = An5DbContext.GetActiveConnection(ConnectionString, out bool isTx);
            try
            {
                using (var cmd = CreateCommand(conn, query))
                {
                    An5Provider.Bind(cmd, "id", id);
                    int affected = cmd.ExecuteNonQuery();
                    return affected > 0;
                }
            }
            finally
            {
                if (!isTx) conn.Dispose();
            }
        }

        public int Count(string whereClause = null, Dictionary<string, object> parameters = null)
        {
            var quotedTable = An5Provider.QuoteTable(TableName, Dialect);
            string query = $"SELECT COUNT(*) FROM {quotedTable}";
            if (!string.IsNullOrEmpty(whereClause)) query += $" WHERE {whereClause}";
            var conn = An5DbContext.GetActiveConnection(ConnectionString, out bool isTx);
            try
            {
                using (var cmd = CreateCommand(conn, query))
                {
                    if (parameters != null)
                    {
                        foreach (var kvp in parameters)
                            An5Provider.Bind(cmd, kvp.Key, kvp.Value);
                    }
                    var res = cmd.ExecuteScalar();
                    return res != null && res != DBNull.Value ? Convert.ToInt32(res) : 0;
                }
            }
            finally { if (!isTx) conn.Dispose(); }
        }

        public int Count(object args)
        {
            if (args == null) return Count(null, null);
            if (args is string sqlWhere) return Count(sqlWhere, null);
            An5WhereBuilder.ParseArgs(args, ModelName, Dialect, out var whereSql, out _, out _, out _, out _, out var parameters);
            return Count(whereSql, parameters);
        }

        public int CreateMany(IEnumerable<T> entities)
        {
            int count = 0;
            foreach (var entity in entities)
            {
                Create(entity);
                count++;
            }
            return count;
        }

        public int UpdateMany(string whereClause, Dictionary<string, object> updateData)
            => UpdateMany(whereClause, updateData, null);

        public int UpdateMany(string whereClause, Dictionary<string, object> updateData, Dictionary<string, object> parameters)
        {
            if (updateData == null || updateData.Count == 0) return 0;
            var sets = new List<string>();
            // Bound after the command exists, so the provider can create the
            // right parameter type; a value tuple carries (name, value) until then.
            var sqlParams = new List<(string Name, object Value)>();
            int pIndex = 0;
            foreach (var kvp in updateData)
            {
                string paramName = "@u_" + pIndex++;
                var resolvedCol = An5ClientMetadata.ResolveColumn(ModelName, kvp.Key);
                sets.Add($"{An5Provider.Quote(resolvedCol, Dialect)} = {paramName}");
                sqlParams.Add((paramName, kvp.Value));
            }
            var quotedTable = An5Provider.QuoteTable(TableName, Dialect);
            string query = $"UPDATE {quotedTable} SET {string.Join(", ", sets)}";
            if (!string.IsNullOrEmpty(whereClause)) query += $" WHERE {whereClause}";
            var conn = An5DbContext.GetActiveConnection(ConnectionString, out bool isTx);
            try
            {
                using (var cmd = CreateCommand(conn, query))
                {
                    foreach (var (name, value) in sqlParams) An5Provider.Bind(cmd, name, value);
                    if (parameters != null)
                    {
                        foreach (var kvp in parameters)
                            An5Provider.Bind(cmd, kvp.Key, kvp.Value);
                    }
                    return cmd.ExecuteNonQuery();
                }
            }
            finally { if (!isTx) conn.Dispose(); }
        }

        public int UpdateMany(object whereArgs, Dictionary<string, object> updateData)
        {
            if (whereArgs is string sqlWhere) return UpdateMany(sqlWhere, updateData, null);
            An5WhereBuilder.ParseArgs(whereArgs, ModelName, Dialect, out var whereSql, out _, out _, out _, out _, out var parameters);
            return UpdateMany(whereSql, updateData, parameters);
        }

        public int DeleteMany(string whereClause = null, Dictionary<string, object> parameters = null)
        {
            var quotedTable = An5Provider.QuoteTable(TableName, Dialect);
            string query = $"DELETE FROM {quotedTable}";
            if (!string.IsNullOrEmpty(whereClause)) query += $" WHERE {whereClause}";
            var conn = An5DbContext.GetActiveConnection(ConnectionString, out bool isTx);
            try
            {
                using (var cmd = CreateCommand(conn, query))
                {
                    if (parameters != null)
                    {
                        foreach (var kvp in parameters)
                            An5Provider.Bind(cmd, kvp.Key, kvp.Value);
                    }
                    return cmd.ExecuteNonQuery();
                }
            }
            finally { if (!isTx) conn.Dispose(); }
        }

        public int DeleteMany(object args)
        {
            if (args == null) return DeleteMany(null, null);
            if (args is string sqlWhere) return DeleteMany(sqlWhere, null);
            An5WhereBuilder.ParseArgs(args, ModelName, Dialect, out var whereSql, out _, out _, out _, out _, out var parameters);
            return DeleteMany(whereSql, parameters);
        }

        public T Upsert(T entity, string idColumnName = null)
        {
            if (entity == null) throw new ArgumentNullException(nameof(entity));
            var (prop, idCol, isStringPk) = ResolvePrimaryKeyInfo(idColumnName);
            if (prop == null) throw new InvalidOperationException($"Primary key property '{idColumnName ?? An5ClientMetadata.ResolveIdField(ModelName)}' not found on entity.");
            var idVal = prop.GetValue(entity);
            bool hasId = idVal != null && (isStringPk ? !(idVal is string s && s.Length == 0) : !IsUnsetNonStringId(idVal));
            if (hasId)
            {
                var findSql = BuildFindSql($"{An5Provider.Quote(idCol, Dialect)} = @an5_pk_id", null, 1, null, null);
                var existing = QueryRaw(findSql, new Dictionary<string, object> { { "an5_pk_id", idVal } });
                if (existing.Count > 0) return Update(entity);
            }
            return Create(entity);
        }

        public async Task<int> IndexVectorsAsync(IndexVectorsArgs args = null, CancellationToken ct = default)
        {
            var store = VectorStore ?? throw new InvalidOperationException("No vector store configured on this client.");
            RequireRelationalEngine();
            args ??= new IndexVectorsArgs();
            var vectorField = string.IsNullOrWhiteSpace(args.VectorField) ? "Embedding" : args.VectorField.Trim();
            var batchSize = args.BatchSize > 0 ? args.BatchSize : 100;
            var textField = string.IsNullOrWhiteSpace(args.TextField) ? null : args.TextField.Trim();

            List<T> rows;
            if (args.Where is IAn5WhereInput || args.Where is IAn5QueryArgs || args.Where is IDictionary<string, object>)
            {
                var qDict = new Dictionary<string, object>();
                if (args.Where != null) qDict["Where"] = args.Where;
                if (args.Take.HasValue) qDict["Take"] = args.Take.Value;
                rows = FindMany((object)qDict);
            }
            else
            {
                rows = FindMany((string)null, null);
                if (args.Take.HasValue && args.Take.Value < rows.Count)
                    rows = rows.GetRange(0, Math.Max(0, args.Take.Value));
            }

            var pkInfo = ResolvePrimaryKeyInfo(null);
            var idField = string.IsNullOrWhiteSpace(store.IdField) ? "an5Id" : store.IdField;
            var modelField = string.IsNullOrWhiteSpace(store.ModelField) ? "an5Model" : store.ModelField;
            var vecProp = FindEntityProp(typeof(T), vectorField);
            var textProp = textField != null ? FindEntityProp(typeof(T), textField) : null;

            int indexed = 0;
            for (int i = 0; i < rows.Count; i += batchSize)
            {
                var batch = new List<VectorRecord>();
                int limit = Math.Min(batchSize, rows.Count - i);
                for (int j = 0; j < limit; j++)
                {
                    var row = rows[i + j];
                    if (vecProp == null) continue;
                    var vec = ExtractDoubleVector(vecProp.GetValue(row));
                    if (vec == null || vec.Count == 0) continue;
                    var rawId = pkInfo.Prop != null ? pkInfo.Prop.GetValue(row) : null;
                    if (rawId == null) continue;
                    var rid = Convert.ToString(rawId, CultureInfo.InvariantCulture);
                    if (string.IsNullOrEmpty(rid)) continue;

                    string textVal = null;
                    if (textProp != null)
                    {
                        var rawText = textProp.GetValue(row);
                        if (rawText != null) textVal = Convert.ToString(rawText, CultureInfo.InvariantCulture);
                    }

                    batch.Add(new VectorRecord
                    {
                        Id = $"{ModelName}:{rid}",
                        Vector = vec,
                        Text = string.IsNullOrEmpty(textVal) ? null : textVal,
                        Metadata = new Dictionary<string, object>
                        {
                            [idField] = rid,
                            [modelField] = ModelName,
                        },
                    });
                }
                if (batch.Count > 0)
                {
                    indexed += await store.UpsertAsync(batch, args.Collection, args.Namespace, ct).ConfigureAwait(false);
                }
            }
            return indexed;
        }

        public int IndexVectors(IndexVectorsArgs args = null)
            => IndexVectorsAsync(args).GetAwaiter().GetResult();

        public int IndexVectors(
            string vectorField,
            string textField = null,
            object where = null,
            int? take = null,
            int batchSize = 100,
            string collection = null,
            string namespaceName = null)
            => IndexVectors(new IndexVectorsArgs
            {
                VectorField = vectorField,
                TextField = textField,
                Where = where,
                Take = take,
                BatchSize = batchSize,
                Collection = collection,
                Namespace = namespaceName,
            });

        private static List<double> ExtractDoubleVector(object rawVal)
        {
            if (rawVal == null) return null;
            if (rawVal is List<double> dblList) return dblList;
            if (rawVal is double[] dblArr) return new List<double>(dblArr);
            var decoded = DecodeVectorColumn(rawVal);
            if (decoded != null)
            {
                var list = new List<double>(decoded.Length);
                for (int i = 0; i < decoded.Length; i++) list.Add(decoded[i]);
                return list;
            }
            if (rawVal is string jsonStr) return ParseDoubleArray(jsonStr);
            return null;
        }

        private static Task<List<VectorSearchHit>> RunStoreSearchAsync(
            IVectorStoreProvider store,
            VectorSearchRequest req,
            CancellationToken ct = default)
        {
            if (store is IHybridVectorStoreProvider hybrid && !string.IsNullOrWhiteSpace(req.Text))
            {
                if (req.Vector == null || req.Vector.Count == 0)
                    return hybrid.SearchTextAsync(req.Text, req, ct);
                return hybrid.SearchHybridAsync(req.Vector, req.Text, req, ct);
            }
            return store.SearchAsync(req, ct);
        }

        private List<T> MaterializeVectorHits(IVectorStoreProvider store, List<VectorSearchHit> hits, int take, string vectorField)
        {
            var results = new List<T>();
            if (hits == null || hits.Count == 0) return results;
            var pkInfo = ResolvePrimaryKeyInfo(null);
            var idField = string.IsNullOrWhiteSpace(store?.IdField) ? "an5Id" : store.IdField;
            var modelField = string.IsNullOrWhiteSpace(store?.ModelField) ? "an5Model" : store.ModelField;
            var distanceProp = typeof(T).GetProperty("Distance", BindingFlags.Public | BindingFlags.Instance | BindingFlags.IgnoreCase);
            var vecProp = !string.IsNullOrWhiteSpace(vectorField) ? FindEntityProp(typeof(T), vectorField) : null;

            foreach (var hit in hits)
            {
                var item = new T();
                string rid = null;
                if (hit.Metadata != null)
                {
                    foreach (var kv in hit.Metadata)
                    {
                        if (string.Equals(kv.Key, modelField, StringComparison.OrdinalIgnoreCase)
                            || string.Equals(kv.Key, "an5Model", StringComparison.OrdinalIgnoreCase))
                            continue;
                        if (string.Equals(kv.Key, idField, StringComparison.OrdinalIgnoreCase)
                            || string.Equals(kv.Key, "an5Id", StringComparison.OrdinalIgnoreCase))
                        {
                            rid = Convert.ToString(NBaseIds.UnwrapJson(kv.Value), CultureInfo.InvariantCulture);
                            continue;
                        }
                        var prop = FindEntityProp(typeof(T), kv.Key);
                        if (prop != null)
                        {
                            var unwrapped = NBaseIds.UnwrapJson(kv.Value);
                            if (unwrapped != null) SetValue(prop, item, unwrapped);
                        }
                    }
                }
                if (string.IsNullOrEmpty(rid) && !string.IsNullOrEmpty(hit.Id))
                {
                    var colon = hit.Id.IndexOf(':');
                    rid = colon >= 0 ? hit.Id.Substring(colon + 1) : hit.Id;
                }
                if (!string.IsNullOrEmpty(rid) && pkInfo.Prop != null)
                {
                    var current = pkInfo.Prop.GetValue(item);
                    if (current == null || (current is string s && s.Length == 0) || IsUnsetNonStringId(current))
                        SetValue(pkInfo.Prop, item, rid);
                }
                if (vecProp != null && hit.Vector != null && hit.Vector.Count > 0)
                {
                    if (vecProp.PropertyType == typeof(float[]))
                        vecProp.SetValue(item, hit.Vector.Select(v => (float)v).ToArray());
                    else if (vecProp.PropertyType == typeof(double[]))
                        vecProp.SetValue(item, hit.Vector.ToArray());
                    else if (vecProp.PropertyType == typeof(List<double>))
                        vecProp.SetValue(item, new List<double>(hit.Vector));
                }
                if (distanceProp != null && distanceProp.PropertyType == typeof(double))
                    distanceProp.SetValue(item, hit.Distance);
                results.Add(item);
                if (take > 0 && results.Count >= take) break;
            }
            return results;
        }

        private List<T> HydrateVectorHitsFromDb(IVectorStoreProvider store, List<VectorSearchHit> hits, int take)
        {
            var ids = new List<string>();
            var distances = new Dictionary<string, double>(StringComparer.Ordinal);
            var idField = string.IsNullOrWhiteSpace(store?.IdField) ? "an5Id" : store.IdField;

            foreach (var hit in hits)
            {
                string rid = null;
                if (hit.Metadata != null)
                {
                    foreach (var kv in hit.Metadata)
                    {
                        if (string.Equals(kv.Key, idField, StringComparison.OrdinalIgnoreCase) && kv.Value != null)
                        {
                            rid = Convert.ToString(NBaseIds.UnwrapJson(kv.Value), CultureInfo.InvariantCulture);
                            break;
                        }
                    }
                }
                if (string.IsNullOrEmpty(rid) && !string.IsNullOrEmpty(hit.Id))
                {
                    var colon = hit.Id.IndexOf(':');
                    rid = colon >= 0 ? hit.Id.Substring(colon + 1) : hit.Id;
                }
                if (!string.IsNullOrEmpty(rid) && !distances.ContainsKey(rid))
                {
                    ids.Add(rid);
                    distances[rid] = hit.Distance;
                }
            }
            if (ids.Count == 0) return new List<T>();

            var pkInfo = ResolvePrimaryKeyInfo(null);
            var phs = new List<string>(ids.Count);
            var parameters = new Dictionary<string, object>();
            for (int i = 0; i < ids.Count; i++)
            {
                var pKey = $"p_{i}";
                phs.Add($"@{pKey}");
                if (!pkInfo.IsString && long.TryParse(ids[i], NumberStyles.Integer, CultureInfo.InvariantCulture, out var numVal))
                    parameters[pKey] = numVal;
                else
                    parameters[pKey] = ids[i];
            }
            var sql = $"SELECT * FROM {An5Provider.QuoteTable(TableName, Dialect)} WHERE {An5Provider.Quote(pkInfo.ColumnName, Dialect)} IN ({string.Join(", ", phs)})";
            var rows = QueryRaw(sql, parameters);
            var byKey = new Dictionary<string, T>(StringComparer.Ordinal);
            foreach (var row in rows)
            {
                var rawPk = pkInfo.Prop != null ? pkInfo.Prop.GetValue(row) : null;
                if (rawPk != null)
                {
                    var key = Convert.ToString(rawPk, CultureInfo.InvariantCulture);
                    if (!string.IsNullOrEmpty(key)) byKey[key] = row;
                }
            }

            var distanceProp = typeof(T).GetProperty("Distance", BindingFlags.Public | BindingFlags.Instance | BindingFlags.IgnoreCase);
            var output = new List<T>(ids.Count);
            foreach (var rid in ids)
            {
                if (!byKey.TryGetValue(rid, out var row)) continue;
                if (distanceProp != null && distanceProp.PropertyType == typeof(double))
                    distanceProp.SetValue(row, distances[rid]);
                output.Add(row);
                if (take > 0 && output.Count >= take) break;
            }
            return output;
        }

        public List<T> VectorSearch(VectorSearchArgs args)
        {
            args ??= new VectorSearchArgs();
            string whereClause = null;
            Dictionary<string, object> parameters = args.Parameters;
            if (args.Where is string ws)
            {
                whereClause = ws;
            }
            else if (args.Where != null)
            {
                parameters = new Dictionary<string, object>();
                int pIdx = 0;
                whereClause = An5WhereBuilder.BuildWhere(args.Where, ModelName, Dialect, parameters, ref pIdx);
            }
            return VectorSearch(
                args.Vector,
                args.Take > 0 ? args.Take : 10,
                whereClause,
                parameters,
                string.IsNullOrWhiteSpace(args.VectorField) ? "Embedding" : args.VectorField,
                string.IsNullOrWhiteSpace(args.DistanceMetric) ? "cosine" : args.DistanceMetric,
                args.Collection,
                args.Namespace,
                args.Text,
                args.Alpha,
                args.RrfK,
                args.Rerank,
                args.IncludeText);
        }

        public List<T> VectorSearch(
            List<double> vector,
            int take = 10,
            string whereClause = null,
            Dictionary<string, object> parameters = null,
            string vectorField = "Embedding",
            string distanceMetric = "cosine",
            string collection = null,
            string namespaceName = null,
            string text = null,
            double? alpha = null,
            int? rrfK = null,
            bool? rerank = null,
            bool includeText = false)
        {
            bool hasVec = vector != null && vector.Count > 0;
            bool hasText = !string.IsNullOrWhiteSpace(text);
            if (!hasVec && !hasText)
                throw new ArgumentException("VectorSearch requires a query vector or non-empty text.");
            if (take <= 0) take = 10;
            if (string.IsNullOrWhiteSpace(vectorField)) vectorField = "Embedding";
            if (string.IsNullOrWhiteSpace(distanceMetric)) distanceMetric = "cosine";

            var store = VectorStore;
            if (store != null)
            {
                var req = new VectorSearchRequest
                {
                    Vector = vector,
                    Text = text,
                    K = take,
                    DistanceMetric = distanceMetric,
                    Collection = collection,
                    Namespace = namespaceName,
                    IncludeMetadata = true,
                    IncludeText = includeText,
                    Alpha = alpha,
                    RrfK = rrfK,
                    Rerank = rerank,
                };
                if (VectorStoreOnly)
                {
                    var hits = RunStoreSearchAsync(store, req).GetAwaiter().GetResult();
                    return MaterializeVectorHits(store, hits, take, vectorField);
                }
                try
                {
                    var hits = RunStoreSearchAsync(store, req).GetAwaiter().GetResult();
                    return HydrateVectorHitsFromDb(store, hits, take);
                }
                catch (Exception ex) when (hasVec && (ex is HttpRequestException || ex is TaskCanceledException || ex is IOException || ex is InvalidOperationException))
                {
                    // Fall through to SQL / in-memory vector search when external vector store is unreachable.
                }
            }
            else if (hasText)
            {
                throw new InvalidOperationException("Text or hybrid VectorSearch requires an attached VectorStore.");
            }

            RequireRelationalEngine();
            if (!hasVec)
                throw new ArgumentException("VectorSearch requires a query vector when no VectorStore is available.");

            // 1. Primary path: native vector query. SQL Server has VECTOR_DISTANCE
            //    and Postgres has pgvector; SQLite has no vector operator, so it is
            //    skipped outright rather than issuing SQL that can only fail and
            //    cost a round trip before falling through.
            if (Dialect == An5Dialect.Postgres || Dialect == An5Dialect.Mssql)
            try
            {
                var dim = vector.Count;
                var vecJson = JsonSerializer.Serialize(vector);
                var field = An5Provider.Quote(vectorField, Dialect);
                var quotedTable = An5Provider.QuoteTable(TableName, Dialect);
                string sql;
                if (Dialect == An5Dialect.Postgres)
                {
                    var op = distanceMetric.Equals("cosine", StringComparison.OrdinalIgnoreCase) ? "<=>"
                           : (distanceMetric.Equals("euclidean", StringComparison.OrdinalIgnoreCase) ? "<->" : "<#>");
                    sql = $"SELECT *, ({field} {op} @query_vector::vector) AS distance FROM {quotedTable}";
                }
                else
                {
                    sql = $"SELECT TOP ({take}) *, VECTOR_DISTANCE('{distanceMetric}', CAST({field} AS VECTOR({dim}, float32)), CAST(@query_vector AS VECTOR({dim}, float32))) AS distance FROM {quotedTable} WITH (NOLOCK)";
                }

                var p = parameters != null ? new Dictionary<string, object>(parameters) : new Dictionary<string, object>();
                p["query_vector"] = vecJson;

                if (!string.IsNullOrWhiteSpace(whereClause))
                    sql += $" WHERE {field} IS NOT NULL AND ({whereClause})";
                else
                    sql += $" WHERE {field} IS NOT NULL";
                sql += " ORDER BY distance ASC";
                if (Dialect == An5Dialect.Postgres) sql += $" LIMIT {take}";

                var nativeRows = QueryRaw(sql, p);
                if (nativeRows != null) return nativeRows;
            }
            catch
            {
                // Fallback to in-memory similarity computation if the database has no native vector support
            }

            // 2. Secondary fallback: In-memory similarity computation
            var rows = FindMany(whereClause, parameters);
            var results = new List<Tuple<T, double>>();

            var propInfo = typeof(T).GetProperty(vectorField, BindingFlags.Public | BindingFlags.Instance);
            if (propInfo == null)
            {
                propInfo = typeof(T).GetProperty(vectorField, BindingFlags.Public | BindingFlags.Instance | BindingFlags.IgnoreCase);
            }
            if (propInfo == null) return rows;

            foreach (var row in rows)
            {
                List<double> rowVector = null;
                var rawVal = propInfo.GetValue(row);
                if (rawVal != null)
                {
                    try
                    {
                        if (rawVal is List<double> dblList)
                        {
                            rowVector = dblList;
                        }
                        else
                        {
                            var decoded = DecodeVectorColumn(rawVal);
                            if (decoded != null)
                            {
                                rowVector = new List<double>(decoded.Length);
                                for (int i = 0; i < decoded.Length; i++) rowVector.Add(decoded[i]);
                            }
                            else if (rawVal is string jsonStr)
                            {
                                rowVector = ParseDoubleArray(jsonStr);
                            }
                        }
                    }
                    catch { }
                }

                if (rowVector != null && rowVector.Count == vector.Count)
                {
                    double distance;
                    if (distanceMetric.Equals("euclidean", StringComparison.OrdinalIgnoreCase) || distanceMetric.Equals("l2", StringComparison.OrdinalIgnoreCase))
                    {
                        double sum = 0.0;
                        for (int i = 0; i < vector.Count; i++)
                        {
                            double diff = vector[i] - rowVector[i];
                            sum += diff * diff;
                        }
                        distance = Math.Sqrt(sum);
                    }
                    else if (distanceMetric.Equals("dot", StringComparison.OrdinalIgnoreCase) || distanceMetric.Equals("inner_product", StringComparison.OrdinalIgnoreCase) || distanceMetric.Equals("ip", StringComparison.OrdinalIgnoreCase))
                    {
                        double dot = 0.0;
                        for (int i = 0; i < vector.Count; i++)
                        {
                            dot += vector[i] * rowVector[i];
                        }
                        distance = -dot;
                    }
                    else
                    {
                        double sim = CosineSimilarity(vector, rowVector);
                        distance = 1.0 - sim;
                    }
                    results.Add(Tuple.Create(row, distance));
                }
            }

            results.Sort((a, b) => a.Item2.CompareTo(b.Item2));

            var output = new List<T>();
            int limit = Math.Min(take, results.Count);
            for (int i = 0; i < limit; i++)
            {
                var distanceProp = typeof(T).GetProperty("Distance", BindingFlags.Public | BindingFlags.Instance | BindingFlags.IgnoreCase);
                if (distanceProp != null && distanceProp.PropertyType == typeof(double))
                {
                    distanceProp.SetValue(results[i].Item1, results[i].Item2);
                }
                output.Add(results[i].Item1);
            }
            return output;
        }

        public Dictionary<string, object> Aggregate(
            string whereClause = null,
            Dictionary<string, object> parameters = null,
            bool count = false,
            List<string> sum = null,
            List<string> avg = null,
            List<string> min = null,
            List<string> max = null)
        {
            var selectParts = new List<string>();
            if (count) selectParts.Add("COUNT(*) AS _count");
            if (sum != null) foreach (var col in sum) selectParts.Add($"SUM({An5Provider.Quote(col, Dialect)}) AS _sum_{col}");
            if (avg != null) foreach (var col in avg) selectParts.Add($"AVG({An5Provider.Quote(col, Dialect)}) AS _avg_{col}");
            if (min != null) foreach (var col in min) selectParts.Add($"MIN({An5Provider.Quote(col, Dialect)}) AS _min_{col}");
            if (max != null) foreach (var col in max) selectParts.Add($"MAX({An5Provider.Quote(col, Dialect)}) AS _max_{col}");
            if (selectParts.Count == 0) selectParts.Add("COUNT(*) AS _count");

            var quotedTable = An5Provider.QuoteTable(TableName, Dialect);
            var query = $"SELECT {string.Join(", ", selectParts)} FROM {quotedTable}";
            if (!string.IsNullOrEmpty(whereClause)) query += $" WHERE {whereClause}";

            var conn = An5DbContext.GetActiveConnection(ConnectionString, out bool isTx);
            try
            {
                using var cmd = CreateCommand(conn, query);
                if (parameters != null)
                {
                    foreach (var kvp in parameters) An5Provider.Bind(cmd, kvp.Key, kvp.Value);
                }
                using var reader = cmd.ExecuteReader();
                var result = new Dictionary<string, object>();
                if (reader.Read())
                {
                    for (int i = 0; i < reader.FieldCount; i++)
                    {
                        var name = reader.GetName(i);
                        var val = reader[i];
                        result[name] = val != DBNull.Value ? val : null;
                    }
                }
                return result;
            }
            finally { if (!isTx) conn.Dispose(); }
        }

        public List<Dictionary<string, object>> GroupBy(
            List<string> by,
            string whereClause = null,
            Dictionary<string, object> parameters = null,
            List<string> sum = null,
            List<string> avg = null,
            List<string> min = null,
            List<string> max = null,
            string havingClause = null,
            string orderByClause = null,
            int? skip = null,
            int? take = null,
            object count = null)
        {
            if (by == null || by.Count == 0) throw new ArgumentException("GroupBy requires at least one column in 'by'");
            var byCols = by.Select(c => An5Provider.Quote(c, Dialect)).ToList();
            var selectParts = new List<string>(byCols);
            if (!(count is bool bCount && !bCount))
            {
                selectParts.Add("COUNT(*) AS _count");
                if (count != null && !(count is bool))
                {
                    foreach (var cf in ExtractAggFields(count, "_count", false))
                        if (cf != "_all") selectParts.Add($"COUNT({An5Provider.Quote(cf, Dialect)}) AS _count_{An5WhereBuilder.SanitizeIdentifier(cf)}");
                }
            }
            if (sum != null) foreach (var col in sum) selectParts.Add($"SUM({An5Provider.Quote(col, Dialect)}) AS _sum_{col}");
            if (avg != null) foreach (var col in avg) selectParts.Add($"AVG({An5Provider.Quote(col, Dialect)}) AS _avg_{col}");
            if (min != null) foreach (var col in min) selectParts.Add($"MIN({An5Provider.Quote(col, Dialect)}) AS _min_{col}");
            if (max != null) foreach (var col in max) selectParts.Add($"MAX({An5Provider.Quote(col, Dialect)}) AS _max_{col}");

            var quotedTable = An5Provider.QuoteTable(TableName, Dialect);
            var query = $"SELECT {string.Join(", ", selectParts)} FROM {quotedTable}";
            if (!string.IsNullOrEmpty(whereClause)) query += $" WHERE {whereClause}";
            query += $" GROUP BY {string.Join(", ", byCols)}";
            if (!string.IsNullOrEmpty(havingClause)) query += $" HAVING {havingClause}";
            if (!string.IsNullOrEmpty(orderByClause)) query += $" {orderByClause}";
            else if (skip.HasValue || take.HasValue) query += $" ORDER BY {string.Join(", ", byCols)}";
            if (skip.HasValue || take.HasValue)
            {
                if (Dialect == An5Dialect.Postgres || Dialect == An5Dialect.Sqlite || Dialect == An5Dialect.Mysql)
                {
                    if (take.HasValue) query += $" LIMIT {take.Value}";
                    else if (skip.HasValue) query += Dialect == An5Dialect.Sqlite ? " LIMIT -1" : (Dialect == An5Dialect.Mysql ? " LIMIT 18446744073709551615" : " LIMIT ALL");
                    if (skip.HasValue) query += $" OFFSET {skip.Value}";
                }
                else
                {
                    query += $" OFFSET {skip ?? 0} ROWS";
                    if (take.HasValue) query += $" FETCH NEXT {take.Value} ROWS ONLY";
                }
            }

            var conn = An5DbContext.GetActiveConnection(ConnectionString, out bool isTx);
            try
            {
                using var cmd = CreateCommand(conn, query);
                if (parameters != null)
                {
                    foreach (var kvp in parameters) An5Provider.Bind(cmd, kvp.Key, kvp.Value);
                }
                using var reader = cmd.ExecuteReader();
                var rows = new List<Dictionary<string, object>>();
                while (reader.Read())
                {
                    var row = new Dictionary<string, object>();
                    for (int i = 0; i < reader.FieldCount; i++)
                    {
                        var name = reader.GetName(i);
                        var val = reader[i];
                        row[name] = val != DBNull.Value ? val : null;
                    }
                    rows.Add(row);
                }
                return rows;
            }
            finally { if (!isTx) conn.Dispose(); }
        }

        public List<Dictionary<string, object>> GroupBy(object args)
        {
            if (args == null) throw new ArgumentException("GroupBy requires 'by' fields.");
            if (args is List<string> legacyBy) return GroupBy(legacyBy, null, null, null, null, null, null);

            object byVal = null;
            object whereVal = null;
            object havingVal = null;
            object orderByVal = null;
            int? skip = null;
            int? take = null;
            object countVal = null;
            object sumVal = null;
            object avgVal = null;
            object minVal = null;
            object maxVal = null;

            if (args is IDictionary<string, object> argDict)
            {
                argDict.TryGetValue("by", out byVal);
                argDict.TryGetValue("where", out whereVal);
                argDict.TryGetValue("having", out havingVal);
                argDict.TryGetValue("orderBy", out orderByVal);
                if (argDict.TryGetValue("skip", out var sv) && sv != null) skip = Convert.ToInt32(sv);
                if (argDict.TryGetValue("take", out var tv) && tv != null) take = Convert.ToInt32(tv);
                if (!argDict.TryGetValue("_count", out countVal)) argDict.TryGetValue("count", out countVal);
                if (!argDict.TryGetValue("_sum", out sumVal)) argDict.TryGetValue("sum", out sumVal);
                if (!argDict.TryGetValue("_avg", out avgVal)) argDict.TryGetValue("avg", out avgVal);
                if (!argDict.TryGetValue("_min", out minVal)) argDict.TryGetValue("min", out minVal);
                if (!argDict.TryGetValue("_max", out maxVal)) argDict.TryGetValue("max", out maxVal);
            }
            else
            {
                var t = args.GetType();
                var byProp = t.GetProperty("By", BindingFlags.Public | BindingFlags.Instance);
                if (!(args is IAn5GroupByArgs) && byProp == null)
                    throw new ArgumentException($"Unsupported GroupBy args type '{t.Name}'.");
                byVal = byProp?.GetValue(args);
                whereVal = t.GetProperty("Where", BindingFlags.Public | BindingFlags.Instance)?.GetValue(args);
                havingVal = t.GetProperty("Having", BindingFlags.Public | BindingFlags.Instance)?.GetValue(args);
                orderByVal = t.GetProperty("OrderBy", BindingFlags.Public | BindingFlags.Instance)?.GetValue(args);
                var sv = t.GetProperty("Skip", BindingFlags.Public | BindingFlags.Instance)?.GetValue(args);
                if (sv != null) skip = Convert.ToInt32(sv);
                var tv = t.GetProperty("Take", BindingFlags.Public | BindingFlags.Instance)?.GetValue(args);
                if (tv != null) take = Convert.ToInt32(tv);
                countVal = t.GetProperty("Count", BindingFlags.Public | BindingFlags.Instance)?.GetValue(args);
                sumVal = t.GetProperty("Sum", BindingFlags.Public | BindingFlags.Instance)?.GetValue(args);
                avgVal = t.GetProperty("Avg", BindingFlags.Public | BindingFlags.Instance)?.GetValue(args);
                minVal = t.GetProperty("Min", BindingFlags.Public | BindingFlags.Instance)?.GetValue(args);
                maxVal = t.GetProperty("Max", BindingFlags.Public | BindingFlags.Instance)?.GetValue(args);
            }

            var byFields = new List<string>();
            if (byVal is string singleBy && !string.IsNullOrEmpty(singleBy))
            {
                byFields.Add(singleBy);
            }
            else if (byVal != null && !(byVal is System.Collections.IDictionary) && byVal is System.Collections.IEnumerable bySeq)
            {
                foreach (var item in bySeq)
                    if (item is string s && !string.IsNullOrEmpty(s)) byFields.Add(s);
            }
            if (byFields.Count == 0) throw new ArgumentException("GroupBy requires at least one field in 'by'.");

            var resolvedByCols = new List<string>(byFields.Count);
            foreach (var f in byFields)
            {
                if (An5ClientMetadata.ModelHasFields(ModelName) && !An5ClientMetadata.ModelHasField(ModelName, f))
                    throw new ArgumentException($"Unknown field '{f}' on model '{ModelName}' in groupBy 'by'.");
                resolvedByCols.Add(An5ClientMetadata.ResolveColumn(ModelName, f));
            }

            var countFields = ExtractAggFields(countVal, "_count", true);
            var sumFields = ExtractAggFields(sumVal, "_sum", true);
            var avgFields = ExtractAggFields(avgVal, "_avg", true);
            var minFields = ExtractAggFields(minVal, "_min", true);
            var maxFields = ExtractAggFields(maxVal, "_max", true);

            var parameters = new Dictionary<string, object>();
            int paramIdx = 0;
            var whereSql = An5WhereBuilder.BuildWhere(whereVal, ModelName, Dialect, parameters, ref paramIdx);
            var havingSql = An5WhereBuilder.BuildHaving(havingVal, ModelName, Dialect, resolvedByCols, parameters, ref paramIdx);
            var orderBySql = An5WhereBuilder.BuildOrderBy(orderByVal, ModelName, Dialect);

            var byCols = resolvedByCols.ConvertAll(c => An5Provider.Quote(c, Dialect));
            var selectParts = new List<string>(byCols);
            var includeCount = !(countVal is bool cbFalse && !cbFalse);
            var perFieldCount = countFields.Count > 0;
            if (includeCount) selectParts.Add("COUNT(*) AS _count");
            foreach (var cf in countFields)
            {
                if (cf == "_all") continue;
                var rc = An5ClientMetadata.ResolveColumn(ModelName, cf);
                selectParts.Add($"COUNT({An5Provider.Quote(rc, Dialect)}) AS _count_{An5WhereBuilder.SanitizeIdentifier(cf)}");
            }
            foreach (var sf in sumFields)
            {
                var rc = An5ClientMetadata.ResolveColumn(ModelName, sf);
                selectParts.Add($"SUM({An5Provider.Quote(rc, Dialect)}) AS _sum_{An5WhereBuilder.SanitizeIdentifier(sf)}");
            }
            foreach (var af in avgFields)
            {
                var rc = An5ClientMetadata.ResolveColumn(ModelName, af);
                selectParts.Add($"AVG({An5Provider.Quote(rc, Dialect)}) AS _avg_{An5WhereBuilder.SanitizeIdentifier(af)}");
            }
            foreach (var nf in minFields)
            {
                var rc = An5ClientMetadata.ResolveColumn(ModelName, nf);
                selectParts.Add($"MIN({An5Provider.Quote(rc, Dialect)}) AS _min_{An5WhereBuilder.SanitizeIdentifier(nf)}");
            }
            foreach (var xf in maxFields)
            {
                var rc = An5ClientMetadata.ResolveColumn(ModelName, xf);
                selectParts.Add($"MAX({An5Provider.Quote(rc, Dialect)}) AS _max_{An5WhereBuilder.SanitizeIdentifier(xf)}");
            }

            var quotedTable = An5Provider.QuoteTable(TableName, Dialect);
            var query = $"SELECT {string.Join(", ", selectParts)} FROM {quotedTable}";
            if (!string.IsNullOrEmpty(whereSql)) query += $" WHERE {whereSql}";
            query += $" GROUP BY {string.Join(", ", byCols)}";
            if (!string.IsNullOrEmpty(havingSql)) query += $" HAVING {havingSql}";
            if (!string.IsNullOrEmpty(orderBySql)) query += $" {orderBySql}";
            else if (skip.HasValue || take.HasValue) query += $" ORDER BY {string.Join(", ", byCols)}";
            if (skip.HasValue || take.HasValue)
            {
                if (Dialect == An5Dialect.Postgres || Dialect == An5Dialect.Sqlite || Dialect == An5Dialect.Mysql)
                {
                    if (take.HasValue) query += $" LIMIT {take.Value}";
                    else if (skip.HasValue) query += Dialect == An5Dialect.Sqlite ? " LIMIT -1" : (Dialect == An5Dialect.Mysql ? " LIMIT 18446744073709551615" : " LIMIT ALL");
                    if (skip.HasValue) query += $" OFFSET {skip.Value}";
                }
                else
                {
                    query += $" OFFSET {skip ?? 0} ROWS";
                    if (take.HasValue) query += $" FETCH NEXT {take.Value} ROWS ONLY";
                }
            }

            var rawRows = new List<Dictionary<string, object>>();
            var conn = An5DbContext.GetActiveConnection(ConnectionString, out bool isTx);
            try
            {
                using var cmd = CreateCommand(conn, query);
                foreach (var kvp in parameters) An5Provider.Bind(cmd, kvp.Key, kvp.Value);
                using var reader = cmd.ExecuteReader();
                while (reader.Read())
                {
                    var row = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
                    for (int i = 0; i < reader.FieldCount; i++)
                    {
                        var val = reader[i];
                        row[reader.GetName(i)] = val != DBNull.Value ? val : null;
                    }
                    rawRows.Add(row);
                }
            }
            finally { if (!isTx) conn.Dispose(); }

            var reshaped = new List<Dictionary<string, object>>(rawRows.Count);
            foreach (var raw in rawRows)
            {
                var item = new Dictionary<string, object>();
                for (int i = 0; i < byFields.Count; i++)
                    item[byFields[i]] = raw.TryGetValue(resolvedByCols[i], out var bv) ? bv : null;
                if (perFieldCount)
                {
                    var cmap = new Dictionary<string, object>();
                    cmap["_all"] = raw.TryGetValue("_count", out var ac) && ac != null ? Convert.ToInt64(ac) : 0L;
                    foreach (var cf in countFields)
                    {
                        if (cf == "_all") continue;
                        cmap[cf] = raw.TryGetValue("_count_" + An5WhereBuilder.SanitizeIdentifier(cf), out var fc) && fc != null ? Convert.ToInt64(fc) : 0L;
                    }
                    item["_count"] = cmap;
                }
                else if (includeCount)
                {
                    item["_count"] = raw.TryGetValue("_count", out var ac) && ac != null ? Convert.ToInt64(ac) : 0L;
                }
                AddAggSectionResult(item, raw, "sum", sumFields);
                AddAggSectionResult(item, raw, "avg", avgFields);
                AddAggSectionResult(item, raw, "min", minFields);
                AddAggSectionResult(item, raw, "max", maxFields);
                reshaped.Add(item);
            }
            return reshaped;
        }

        private static void AddAggSectionResult(Dictionary<string, object> item, Dictionary<string, object> raw, string opKey, List<string> fields)
        {
            if (fields == null || fields.Count == 0) return;
            var sub = new Dictionary<string, object>();
            foreach (var f in fields)
            {
                var key = "_" + opKey + "_" + An5WhereBuilder.SanitizeIdentifier(f);
                sub[f] = raw.TryGetValue(key, out var val) ? val : null;
            }
            item["_" + opKey] = sub;
        }

        private List<string> ExtractAggFields(object spec, string section, bool validateModel)
        {
            var result = new List<string>();
            if (spec == null || spec is bool) return result;

            var candidates = new List<string>();
            if (spec is string single && !string.IsNullOrEmpty(single))
            {
                candidates.Add(single);
            }
            else if (spec is IDictionary<string, bool> bdict)
            {
                foreach (var kv in bdict) if (kv.Value) candidates.Add(kv.Key);
            }
            else if (spec is IDictionary<string, object> odict)
            {
                foreach (var kv in odict) if (kv.Value is bool b && b) candidates.Add(kv.Key);
            }
            else if (spec is System.Collections.IEnumerable seq)
            {
                foreach (var item in seq) if (item is string s && !string.IsNullOrEmpty(s)) candidates.Add(s);
            }
            else
            {
                var props = spec.GetType().GetProperties(BindingFlags.Public | BindingFlags.Instance);
                if (props.Length == 0)
                    throw new ArgumentException($"Unsupported '{section}' specification type '{spec.GetType().Name}'.");
                foreach (var p in props)
                    if (p.GetValue(spec) is bool pb && pb) candidates.Add(p.Name);
            }

            foreach (var f in candidates)
            {
                if (f == "_all")
                {
                    if (section != "_count")
                        throw new ArgumentException($"'_all' is only valid inside '_count' aggregate, not '{section}'.");
                    result.Add(f);
                    continue;
                }
                if (validateModel && An5ClientMetadata.ModelHasFields(ModelName) && !An5ClientMetadata.ModelHasField(ModelName, f))
                    throw new ArgumentException($"Unknown field '{f}' on model '{ModelName}' in '{section}'.");
                result.Add(f);
            }
            return result;
        }

        private static List<double> ParseDoubleArray(string json)
        {
            var clean = json.Trim('[', ']');
            if (string.IsNullOrWhiteSpace(clean)) return new List<double>();
            
            var parts = clean.Split(',');
            var list = new List<double>();
            foreach (var p in parts)
            {
                if (double.TryParse(p.Trim(), out double d))
                    list.Add(d);
            }
            return list;
        }

        private static double CosineSimilarity(List<double> v1, List<double> v2)
        {
            double dot = 0.0, m1 = 0.0, m2 = 0.0;
            for (int i = 0; i < v1.Count; i++)
            {
                dot += v1[i] * v2[i];
                m1 += v1[i] * v1[i];
                m2 += v2[i] * v2[i];
            }
            if (m1 == 0 || m2 == 0) return 0.0;
            return dot / (Math.Sqrt(m1) * Math.Sqrt(m2));
        }

        /// <summary>
        /// Assigns a column to a property, converting when the provider's CLR
        /// type does not match the property.
        ///
        /// Required across dialects, not just for SQLite: SQLite hands back
        /// dates as TEXT and every integer as Int64, so a DateTime or int
        /// property would otherwise fail to set. A value that cannot be
        /// converted is skipped rather than aborting the whole read.
        /// </summary>
        /// <summary>
        /// Reads a stored vector into the \`float[]\` an entity declares.
        /// </summary>
        /// <remarks>
        /// A \`VECTOR(n)\` column arrives as a JSON array over TDS, so the JSON form is
        /// what is parsed. A float32 BLOB is also accepted because that is what the SQLite
        /// provider stores in the same column. Returns <c>null</c> for anything else, which
        /// leaves the property at its default rather than aborting the whole read.
        /// </remarks>
        private static float[] DecodeVectorColumn(object value)
        {
            if (value is float[] already) return already;
            if (value is double[] asDouble)
            {
                var fromDouble = new float[asDouble.Length];
                for (int i = 0; i < asDouble.Length; i++) fromDouble[i] = (float)asDouble[i];
                return fromDouble;
            }
            if (value is ReadOnlyMemory<float> rom) return rom.ToArray();
            if (value is Memory<float> mem) return mem.ToArray();
            if (value is ReadOnlyMemory<double> romD)
            {
                var arr = romD.ToArray();
                var fromDouble = new float[arr.Length];
                for (int i = 0; i < arr.Length; i++) fromDouble[i] = (float)arr[i];
                return fromDouble;
            }
            if (value is Memory<double> memD)
            {
                var arr = memD.ToArray();
                var fromDouble = new float[arr.Length];
                for (int i = 0; i < arr.Length; i++) fromDouble[i] = (float)arr[i];
                return fromDouble;
            }
            if (value != null && value.GetType().Name.StartsWith("SqlVector"))
            {
                var memProp = value.GetType().GetProperty("Memory");
                if (memProp != null)
                {
                    var memVal = memProp.GetValue(value);
                    if (memVal != null) return DecodeVectorColumn(memVal);
                }
            }

            string text = value as string;
            byte[] bytes = value as byte[];
            if (bytes != null && bytes.Length > 0 && bytes[0] != (byte)'[' && bytes.Length % 4 == 0)
            {
                var fromBlob = new float[bytes.Length / 4];
                for (int i = 0; i < fromBlob.Length; i++)
                {
                    int offset = i * 4;
                    uint bits = (uint)(bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24));
                    fromBlob[i] = BitConverter.ToSingle(BitConverter.GetBytes(bits), 0);
                }
                return fromBlob;
            }
            if (text == null && bytes != null)
            {
                text = System.Text.Encoding.UTF8.GetString(bytes);
            }
            if (text == null) return null;

            var open = text.IndexOf('[');
            var close = text.LastIndexOf(']');
            if (open < 0 || close <= open) return null;
            var body = text.Substring(open + 1, close - open - 1).Trim();
            if (body.Length == 0) return null;

            var parts = body.Split(',');
            var parsed = new float[parts.Length];
            for (int i = 0; i < parts.Length; i++)
            {
                if (!float.TryParse(parts[i].Trim(), System.Globalization.NumberStyles.Float,
                    System.Globalization.CultureInfo.InvariantCulture, out parsed[i])) return null;
            }
            return parsed;
        }

        private static void SetValue(System.Reflection.PropertyInfo prop, object target, object value)
        {
            var wanted = prop.PropertyType;
            if (wanted.IsInstanceOfType(value))
            {
                prop.SetValue(target, value);
                return;
            }
            try
            {
                var underlying = Nullable.GetUnderlyingType(wanted);
                if (underlying != null && value == null) { prop.SetValue(target, null); return; }
                if (underlying != null)
                {
                    prop.SetValue(target, Convert.ChangeType(value, underlying));
                    return;
                }
                // A \`VECTOR(n)\` column is transmitted as a JSON array over TDS, which no
                // converter bridges to the \`float[]\` the entity declares.
                if (wanted == typeof(float[]))
                {
                    var vector = DecodeVectorColumn(value);
                    if (vector != null)
                    {
                        prop.SetValue(target, vector);
                        return;
                    }
                }
                if (value is string text && wanted == typeof(Guid)) { prop.SetValue(target, Guid.Parse(text)); return; }
                if (value is string when && wanted == typeof(DateTime)) { prop.SetValue(target, DateTime.Parse(when, System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.RoundtripKind)); return; }
                prop.SetValue(target, Convert.ChangeType(value, wanted));
            }
            catch { }
        }

        private bool HasColumn(DbDataReader reader, string columnName)
        {
            for (int i = 0; i < reader.FieldCount; i++)
            {
                if (reader.GetName(i).Equals(columnName, StringComparison.OrdinalIgnoreCase))
                    return true;
            }
            return false;
        }

        private bool TryGetReaderColumnName(DbDataReader reader, string propName, out string matchedCol)
        {
            if (HasColumn(reader, propName))
            {
                matchedCol = propName;
                return true;
            }
            var resolved = An5ClientMetadata.ResolveColumn(ModelName, propName);
            if (!string.IsNullOrEmpty(resolved) && HasColumn(reader, resolved))
            {
                matchedCol = resolved;
                return true;
            }
            matchedCol = null;
            return false;
        }
    }

    /// <summary>
    /// Read-only client for a database view.
    ///
    /// It exposes the same read methods as <see cref="TableClient{T}"/> and no
    /// write methods, so attempting to write a view fails at compile time rather
    /// than in the database. The view's rows still map onto the generated entity
    /// class, which is why the queries delegate instead of being duplicated.
    /// </summary>
    public class ViewClient<T> where T : new()
    {
        private readonly TableClient<T> _table;

        public ViewClient(string connectionString, string viewName)
            : this(connectionString, viewName, null)
        {
        }

        public ViewClient(string connectionString, string viewName, An5DbContext context)
        {
            _table = new TableClient<T>(connectionString, viewName, context);
        }

        public string ConnectionString => _table.ConnectionString;
        public string ViewName => _table.TableName;
        public An5Dialect Dialect => _table.Dialect;
        public IVectorStoreProvider VectorStore => _table.VectorStore;
        public bool VectorStoreOnly => _table.VectorStoreOnly;

        public void SetVectorStore(IVectorStoreProvider store) => _table.SetVectorStore(store);

        public ViewClient<T> WithVectorStore(IVectorStoreProvider store)
        {
            _table.SetVectorStore(store);
            return this;
        }

        public List<T> QueryRaw(string query, Dictionary<string, object> parameters = null)
            => _table.QueryRaw(query, parameters);

        public List<T> FindMany(string whereClause = null, Dictionary<string, object> parameters = null)
            => _table.FindMany(whereClause, parameters);

        public List<T> FindMany(object args)
            => _table.FindMany(args);

        public T FindFirst(string whereClause = null, Dictionary<string, object> parameters = null)
            => _table.FindFirst(whereClause, parameters);

        public T FindFirst(object args)
            => _table.FindFirst(args);

        public T FindUnique(object id)
            => _table.FindUnique(id);

        public int Count(string whereClause = null, Dictionary<string, object> parameters = null)
            => _table.Count(whereClause, parameters);

        public int Count(object args)
            => _table.Count(args);

        public List<T> VectorSearch(VectorSearchArgs args)
            => _table.VectorSearch(args);

        public List<T> VectorSearch(List<double> vector, int take = 10, string whereClause = null, Dictionary<string, object> parameters = null, string vectorField = "Embedding", string distanceMetric = "cosine")
            => _table.VectorSearch(vector, take, whereClause, parameters, vectorField, distanceMetric);

        public List<T> VectorSearch(
            List<double> vector,
            int take,
            string whereClause,
            Dictionary<string, object> parameters,
            string vectorField,
            string distanceMetric,
            string collection,
            string namespaceName = null,
            string text = null,
            double? alpha = null,
            int? rrfK = null,
            bool? rerank = null,
            bool includeText = false)
            => _table.VectorSearch(vector, take, whereClause, parameters, vectorField, distanceMetric, collection, namespaceName, text, alpha, rrfK, rerank, includeText);

        public Dictionary<string, object> Aggregate(
            string whereClause = null,
            Dictionary<string, object> parameters = null,
            bool count = false,
            List<string> sum = null,
            List<string> avg = null,
            List<string> min = null,
            List<string> max = null)
            => _table.Aggregate(whereClause, parameters, count, sum, avg, min, max);

        public List<Dictionary<string, object>> GroupBy(
            List<string> by,
            string whereClause = null,
            Dictionary<string, object> parameters = null,
            List<string> sum = null,
            List<string> avg = null,
            List<string> min = null,
            List<string> max = null,
            string havingClause = null,
            string orderByClause = null,
            int? skip = null,
            int? take = null,
            object count = null)
            => _table.GroupBy(by, whereClause, parameters, sum, avg, min, max, havingClause, orderByClause, skip, take, count);

        public List<Dictionary<string, object>> GroupBy(object args)
            => _table.GroupBy(args);
    }
}
`;
        fs_1.default.writeFileSync(path_1.default.join(this.outputDir, 'An5DbContext.cs'), content);
    }
    getAllPropertyVariations(modelName) {
        const variations = new Set();
        variations.add(modelName);
        variations.add(this.toCamelCase(modelName));
        variations.add(modelName + 's');
        variations.add(this.toCamelCase(modelName) + 's');
        const acronyms = ['LLM', 'AI', 'MCP', 'IT', 'QC', 'HR', 'MR', 'WH', 'SSIS', 'API', 'URL', 'ID', 'JSON'];
        for (const acronym of acronyms) {
            if (modelName.startsWith(acronym)) {
                variations.add(acronym.toLowerCase() + modelName.slice(acronym.length));
                variations.add(acronym[0].toLowerCase() + acronym.slice(1) + modelName.slice(acronym.length));
                variations.add(acronym.toLowerCase() + modelName.slice(acronym.length) + 's');
            }
        }
        return Array.from(variations);
    }
    capitalize(str) {
        if (!str)
            return '';
        return str[0].toUpperCase() + str.slice(1);
    }
    toCamelCase(str) {
        if (!str)
            return '';
        return str[0].toLowerCase() + str.slice(1);
    }
    toSnakeCase(str) {
        if (!str)
            return '';
        return str
            .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
            .replace(/([a-z\d])([A-Z])/g, '$1_$2')
            .toLowerCase();
    }
}
exports.DotnetGenerator = DotnetGenerator;
