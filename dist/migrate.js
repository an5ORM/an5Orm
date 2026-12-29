"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.writeNewMigrationFile = writeNewMigrationFile;
/**
 * an5Orm Migration Tool
 * Compares schema files with database and generates migration SQL.
 *
 * Usage:
 *   npx tsx migrate.ts diff       # Show differences
 *   npx tsx migrate.ts generate   # Generate migration file
 *   npx tsx migrate.ts apply      # Apply pending migrations
 *   npx tsx migrate.ts rollback [steps|--to file] # Roll back applied migrations
 *   npx tsx migrate.ts status     # Show migration status
 */
require("dotenv/config");
const crypto_1 = __importDefault(require("crypto"));
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const adapters_1 = require("@an5/adapters");
const config_1 = require("./generator/src/config");
const field_types_1 = require("./generator/src/field-types");
const dialect_1 = require("./generator/src/dialect");
const provider_support_1 = require("./provider-support");
const sqlite_snapshot_1 = require("./sqlite-snapshot");
const data_snapshot_1 = require("./data-snapshot");
const migration_core_1 = require("./migration-core");
const rootDir = process.cwd();
const { config, outputs } = (0, config_1.loadConfig)();
const migrationProvider = (0, config_1.providerFromConfig)(config, process.env);
const migrationDialect = (0, dialect_1.dialectFor)(migrationProvider);
const schemaDir = outputs.schemaDir;
const migrationsDir = path_1.default.resolve(rootDir, 'migrations');
const migrationTableName = migrationProvider === 'mssql'
    ? '[dbo].[_an5_migrations]'
    : migrationDialect.quoteTable('_an5_migrations');
let postgresDefaultSchema;
let mysqlDefaultDatabase;
let mssqlHasVectorCatalog = null;
function currentDefaultSchema() {
    if (migrationProvider === 'postgres')
        return postgresDefaultSchema;
    if (migrationProvider === 'mysql')
        return mysqlDefaultDatabase;
    return undefined;
}
let _adapter = null;
async function getDb() {
    if (!_adapter) {
        _adapter = new adapters_1.An5Adapter({
            connectionString: (0, config_1.resolveConnectionString)(config, process.env, 'db:migrate'),
        });
        await _adapter.$connect();
    }
    return _adapter;
}
async function migrationQuery(executor, query, ...values) {
    if ('$queryRawUnsafe' in executor) {
        return executor.$queryRawUnsafe(query, ...values);
    }
    const params = Object.fromEntries(values.map((value, index) => [`p_${index}`, value]));
    return executor.exec(query, params);
}
async function migrationExecute(executor, query) {
    if ('$executeRawUnsafe' in executor) {
        return executor.$executeRawUnsafe(query);
    }
    return executor._executeRaw(query);
}
async function withMigrationLock(db, operation) {
    return db.$transaction(async (tx) => {
        if (migrationProvider === 'mssql') {
            const rows = await tx.exec(`
        DECLARE @lockResult INT;
        EXEC @lockResult = sys.sp_getapplock
          @Resource = N'an5Orm:db:migrations',
          @LockMode = 'Exclusive',
          @LockOwner = 'Transaction',
          @LockTimeout = 60000;
        SELECT @lockResult AS lockResult;
      `);
            const lockResult = rows[0]?.lockResult;
            if (typeof lockResult !== 'number' || lockResult < 0) {
                throw new Error(`Could not acquire the SQL Server migration lock (result: ${String(lockResult)}).`);
            }
        }
        else if (migrationProvider === 'postgres') {
            await tx.exec(`SELECT pg_advisory_xact_lock(hashtext('an5Orm:db:migrations')::bigint)`);
        }
        else if (migrationProvider === 'mysql') {
            const dbName = await getMysqlDefaultDatabase(tx);
            const lockName = `an5Orm:db:migrations:${dbName}`;
            const rows = await tx.exec('SELECT GET_LOCK(@p_0, 60) AS lockResult', { p_0: lockName });
            const lockResult = rows[0]?.lockResult;
            if (Number(lockResult) !== 1) {
                throw new Error(`Could not acquire the MySQL migration lock (result: ${String(lockResult)}).`);
            }
            try {
                return await operation(tx);
            }
            finally {
                await tx.exec('SELECT RELEASE_LOCK(@p_0)', { p_0: lockName }).catch(() => undefined);
            }
        }
        return operation(tx);
    });
}
async function withSqliteForeignKeysSuspended(db, operation) {
    if (migrationProvider !== 'sqlite') {
        return operation(false);
    }
    const rows = await db.$queryRawUnsafe('PRAGMA foreign_keys');
    const wasEnabled = Number(rows[0]?.foreign_keys ?? 0) === 1;
    if (!wasEnabled) {
        return operation(false);
    }
    await db.$executeRawUnsafe('PRAGMA foreign_keys = OFF');
    try {
        return await operation(true);
    }
    finally {
        await db.$executeRawUnsafe('PRAGMA foreign_keys = ON').catch(() => undefined);
    }
}
async function verifySqliteForeignKeys(tx, wasForeignKeysEnabled, contextLabel) {
    if (migrationProvider !== 'sqlite' || !wasForeignKeysEnabled)
        return;
    const violations = await tx.exec('PRAGMA foreign_key_check');
    if (violations.length > 0) {
        throw new Error(`SQLite foreign key check failed after ${contextLabel}: ${JSON.stringify(violations[0])}`);
    }
}
function qualifiedTableParts(tableName) {
    const parts = (0, dialect_1.splitQualifiedParts)(tableName);
    if (parts.length > 1) {
        return { schema: parts.slice(0, -1).join('.'), name: parts[parts.length - 1] ?? tableName };
    }
    return { name: parts[0] ?? tableName };
}
async function getPostgresDefaultSchema() {
    if (postgresDefaultSchema)
        return postgresDefaultSchema;
    const rows = await (await getDb()).$queryRawUnsafe('SELECT current_schema() AS name');
    const schema = rows[0]?.name;
    if (!schema)
        throw new Error('PostgreSQL has no current schema in the active search_path.');
    postgresDefaultSchema = schema;
    return schema;
}
async function getMysqlDefaultDatabase(executor) {
    if (mysqlDefaultDatabase)
        return mysqlDefaultDatabase;
    const rows = executor
        ? await migrationQuery(executor, 'SELECT DATABASE() AS `name`')
        : await (await getDb()).$queryRawUnsafe('SELECT DATABASE() AS `name`');
    const dbName = rows[0]?.name;
    if (!dbName)
        throw new Error('MySQL connection string must select a default database.');
    mysqlDefaultDatabase = dbName;
    return dbName;
}
async function hasMssqlVectorCatalog() {
    if (mssqlHasVectorCatalog !== null)
        return mssqlHasVectorCatalog;
    try {
        const rows = await (await getDb()).$queryRawUnsafe(`SELECT COL_LENGTH('sys.columns', 'vector_dimensions') AS hasVec`);
        mssqlHasVectorCatalog = Boolean(rows[0]?.hasVec);
    }
    catch {
        mssqlHasVectorCatalog = false;
    }
    return mssqlHasVectorCatalog;
}
// ─── Schema Parser ───────────────────────────────────────────────────────────
function parseSchema() {
    if (!fs_1.default.existsSync(schemaDir))
        return [];
    const files = fs_1.default.readdirSync(schemaDir).filter(f => f.endsWith('.an5'));
    let text = '';
    for (const file of files) {
        text += fs_1.default.readFileSync(path_1.default.join(schemaDir, file), 'utf8') + '\n';
    }
    return (0, migration_core_1.parseSchemaText)(text, (0, config_1.providerFromConfig)(config, process.env));
}
// ─── Database Introspection ──────────────────────────────────────────────────
async function introspectTable(tableName) {
    if (migrationProvider === 'sqlite') {
        const bareName = qualifiedTableParts(tableName).name;
        const db = await getDb();
        const tableMeta = await db.$queryRawUnsafe(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = @p_0`, bareName);
        const tableSql = tableMeta[0]?.sql ?? '';
        const rows = await db.$queryRawUnsafe(`PRAGMA table_info(${migrationDialect.quoteTable(bareName)})`);
        return rows.map((row) => {
            const trimmedType = (row.type ?? '').trim();
            return {
                columnName: row.name,
                dataType: trimmedType || 'TEXT',
                isNullable: row.notnull === 0 && row.pk === 0,
                isPrimaryKey: row.pk > 0,
                isIdentity: row.pk > 0 && /^INTEGER$/i.test(trimmedType) && /\bAUTOINCREMENT\b/i.test(tableSql),
                defaultValue: row.dflt_value ?? undefined,
                provider: 'sqlite',
            };
        });
    }
    if (migrationProvider === 'postgres') {
        const { schema, name } = qualifiedTableParts(tableName);
        const schemaPredicate = schema ? 'c.table_schema = @p_1' : 'c.table_schema = current_schema()';
        return (await getDb()).$queryRawUnsafe(`
      SELECT
        c.column_name AS "columnName",
        c.data_type AS "dataType",
        c.udt_name AS "udtName",
        pg_catalog.format_type(a.atttypid, a.atttypmod) AS "formattedType",
        c.character_maximum_length AS "maxLength",
        c.numeric_precision AS "precision",
        c.numeric_scale AS "scale",
        c.datetime_precision AS "datetimePrecision",
        (c.is_nullable = 'YES') AS "isNullable",
        EXISTS (
          SELECT 1
          FROM pg_index pi
          WHERE pi.indrelid = t.oid
            AND pi.indisprimary
            AND a.attnum = ANY(pi.indkey)
        ) AS "isPrimaryKey",
        (a.attidentity <> '') AS "isIdentity",
        pg_get_expr(d.adbin, d.adrelid) AS "defaultValue"
      FROM information_schema.columns c
      JOIN pg_namespace n ON n.nspname = c.table_schema
      JOIN pg_class t ON t.relnamespace = n.oid AND t.relname = c.table_name
      JOIN pg_attribute a ON a.attrelid = t.oid AND a.attname = c.column_name AND a.attnum > 0 AND NOT a.attisdropped
      LEFT JOIN pg_attrdef d ON d.adrelid = t.oid AND d.adnum = a.attnum
      WHERE ${schemaPredicate} AND c.table_name = @p_0
      ORDER BY c.ordinal_position
    `, name, ...(schema ? [schema] : []));
    }
    if (migrationProvider === 'mysql') {
        const { schema, name } = qualifiedTableParts(tableName);
        const schemaPredicate = schema ? 'c.table_schema = @p_1' : 'c.table_schema = DATABASE()';
        const rows = await (await getDb()).$queryRawUnsafe(`
      SELECT
        c.COLUMN_NAME AS \`columnName\`,
        c.DATA_TYPE AS \`dataType\`,
        c.COLUMN_TYPE AS \`columnType\`,
        c.CHARACTER_MAXIMUM_LENGTH AS \`maxLength\`,
        c.NUMERIC_PRECISION AS \`precision\`,
        c.NUMERIC_SCALE AS \`scale\`,
        c.DATETIME_PRECISION AS \`datetimePrecision\`,
        (c.IS_NULLABLE = 'YES') AS \`isNullable\`,
        (c.COLUMN_KEY = 'PRI') AS \`isPrimaryKey\`,
        (LOWER(c.EXTRA) LIKE '%auto_increment%') AS \`isIdentity\`,
        c.COLUMN_DEFAULT AS \`defaultValue\`
      FROM information_schema.columns c
      WHERE ${schemaPredicate} AND c.table_name = @p_0
      ORDER BY c.ORDINAL_POSITION
    `, name, ...(schema ? [schema] : []));
        return rows.map((row) => ({
            ...row,
            ...(row.maxLength !== null && row.maxLength !== undefined ? { maxLength: Number(row.maxLength) } : {}),
            ...(row.precision !== null && row.precision !== undefined ? { precision: Number(row.precision) } : {}),
            ...(row.scale !== null && row.scale !== undefined ? { scale: Number(row.scale) } : {}),
            ...(row.datetimePrecision !== null && row.datetimePrecision !== undefined ? { datetimePrecision: Number(row.datetimePrecision) } : {}),
            isNullable: Boolean(row.isNullable),
            isPrimaryKey: Boolean(row.isPrimaryKey),
            isIdentity: Boolean(row.isIdentity),
            provider: 'mysql',
        }));
    }
    const vectorSelect = (await hasMssqlVectorCatalog())
        ? `,\n      c.vector_dimensions AS vectorDimensions,\n      c.vector_base_type_desc AS vectorBaseType`
        : '';
    return (await getDb()).$queryRawUnsafe(`
    SELECT
      c.name AS columnName,
      ty.name AS dataType,
      c.max_length AS maxLength,
      c.precision AS precision,
      c.scale AS scale,
      c.is_nullable AS isNullable,
      pk.is_primary_key AS isPrimaryKey,
      c.is_identity AS isIdentity,
      d.definition AS defaultValue${vectorSelect}
    FROM sys.columns c
    JOIN sys.types ty ON c.user_type_id = ty.user_type_id
    LEFT JOIN (
      SELECT ic.object_id, ic.column_id, i.is_primary_key
      FROM sys.index_columns ic
      JOIN sys.indexes i ON ic.object_id = i.object_id AND ic.index_id = i.index_id
      WHERE i.is_primary_key = 1
    ) pk ON c.object_id = pk.object_id AND c.column_id = pk.column_id
    LEFT JOIN sys.default_constraints d ON c.default_object_id = d.object_id
    WHERE c.object_id = OBJECT_ID(@p_0)
    ORDER BY c.column_id
  `, tableName);
}
async function getExistingTables() {
    if (migrationProvider === 'sqlite') {
        const rows = await (await getDb()).$queryRawUnsafe(`
      SELECT name
      FROM sqlite_master
      WHERE type = 'table'
        AND name NOT LIKE 'sqlite_%'
        AND name <> '_an5_migrations'
      ORDER BY name
    `);
        return rows.map(row => row.name);
    }
    if (migrationProvider === 'postgres') {
        await getPostgresDefaultSchema();
        const rows = await (await getDb()).$queryRawUnsafe(`
      SELECT quote_ident(schemaname) || '.' || quote_ident(tablename) AS name
      FROM pg_tables
      WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
        AND schemaname NOT LIKE 'pg_toast%'
        AND schemaname NOT LIKE 'pg_temp_%'
        AND tablename <> '_an5_migrations'
      ORDER BY schemaname, tablename
    `);
        return rows.map(row => row.name);
    }
    if (migrationProvider === 'mysql') {
        await getMysqlDefaultDatabase();
        const rows = await (await getDb()).$queryRawUnsafe(`
      SELECT table_name AS \`name\`
      FROM information_schema.tables
      WHERE table_schema = DATABASE()
        AND table_type = 'BASE TABLE'
        AND table_name <> '_an5_migrations'
      ORDER BY table_name
    `);
        return rows.map(row => row.name);
    }
    const rows = await (await getDb()).$queryRawUnsafe(`
    SELECT
      CASE
        WHEN SCHEMA_NAME(schema_id) = 'dbo' THEN name
        ELSE SCHEMA_NAME(schema_id) + '.' + name
      END AS name
    FROM sys.tables
    WHERE is_ms_shipped = 0
      AND name <> '_an5_migrations'
    ORDER BY SCHEMA_NAME(schema_id), name
  `);
    return rows.map(r => r.name);
}
async function getExistingViews() {
    if (migrationProvider === 'sqlite') {
        const rows = await (await getDb()).$queryRawUnsafe(`
      SELECT name
      FROM sqlite_master
      WHERE type = 'view'
      ORDER BY name
    `);
        return rows.map(row => row.name);
    }
    if (migrationProvider === 'postgres') {
        await getPostgresDefaultSchema();
        const rows = await (await getDb()).$queryRawUnsafe(`
      SELECT quote_ident(schemaname) || '.' || quote_ident(viewname) AS name
      FROM pg_views
      WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
        AND schemaname NOT LIKE 'pg_toast%'
        AND schemaname NOT LIKE 'pg_temp_%'
      ORDER BY schemaname, viewname
    `);
        return rows.map(row => row.name);
    }
    if (migrationProvider === 'mysql') {
        await getMysqlDefaultDatabase();
        const rows = await (await getDb()).$queryRawUnsafe(`
      SELECT table_name AS \`name\`
      FROM information_schema.views
      WHERE table_schema = DATABASE()
      ORDER BY table_name
    `);
        return rows.map(row => row.name);
    }
    const rows = await (await getDb()).$queryRawUnsafe(`
    SELECT
      CASE
        WHEN SCHEMA_NAME(schema_id) = 'dbo' THEN name
        ELSE SCHEMA_NAME(schema_id) + '.' + name
      END AS name
    FROM sys.views
    WHERE is_ms_shipped = 0
    ORDER BY SCHEMA_NAME(schema_id), name
  `);
    return rows.map(r => r.name);
}
async function introspectViewDefinition(viewName) {
    if (migrationProvider === 'sqlite') {
        const bareName = qualifiedTableParts(viewName).name;
        const rows = await (await getDb()).$queryRawUnsafe(`SELECT sql AS definition FROM sqlite_master WHERE type = 'view' AND name = @p_0`, bareName);
        return rows[0]?.definition ?? null;
    }
    if (migrationProvider === 'postgres') {
        const { schema, name } = qualifiedTableParts(viewName);
        const schemaPredicate = schema ? 'schemaname = @p_1' : 'schemaname = current_schema()';
        const rows = await (await getDb()).$queryRawUnsafe(`
      SELECT definition
      FROM pg_views
      WHERE ${schemaPredicate} AND viewname = @p_0
    `, name, ...(schema ? [schema] : []));
        return rows[0]?.definition ?? null;
    }
    if (migrationProvider === 'mysql') {
        const { schema, name } = qualifiedTableParts(viewName);
        const schemaPredicate = schema ? 'table_schema = @p_1' : 'table_schema = DATABASE()';
        const rows = await (await getDb()).$queryRawUnsafe(`
      SELECT view_definition AS \`definition\`
      FROM information_schema.views
      WHERE ${schemaPredicate} AND table_name = @p_0
    `, name, ...(schema ? [schema] : []));
        return rows[0]?.definition ?? null;
    }
    const rows = await (await getDb()).$queryRawUnsafe(`SELECT OBJECT_DEFINITION(OBJECT_ID(@p_0)) AS definition`, viewName);
    return rows[0]?.definition ?? null;
}
function listMigrationFiles() {
    if (!fs_1.default.existsSync(migrationsDir))
        return [];
    const seen = new Set();
    return fs_1.default.readdirSync(migrationsDir).filter((file) => {
        if (!file.endsWith('.sql'))
            return false;
        if (!(0, migration_core_1.isValidMigrationId)(file)) {
            throw new Error(`Invalid migration filename: ${JSON.stringify(file)}.`);
        }
        const normalized = file.toLowerCase();
        if (seen.has(normalized)) {
            throw new Error(`Migration filenames differ only by case: ${JSON.stringify(file)}.`);
        }
        seen.add(normalized);
        const entry = fs_1.default.lstatSync(path_1.default.join(migrationsDir, file));
        if (!entry.isFile() || entry.isSymbolicLink()) {
            throw new Error(`Migration entry is not a regular file: ${JSON.stringify(file)}.`);
        }
        return true;
    }).sort();
}
function writeNewMigrationFile(directory, timestamp, content) {
    fs_1.default.mkdirSync(directory, { recursive: true });
    for (let attempt = 0; attempt < 1000; attempt++) {
        const filename = (0, migration_core_1.migrationFileName)(timestamp, attempt);
        const candidate = path_1.default.join(directory, filename);
        try {
            fs_1.default.writeFileSync(candidate, content, { flag: 'wx' });
            return candidate;
        }
        catch (error) {
            if (error.code !== 'EEXIST')
                throw error;
        }
    }
    throw new Error('Could not allocate a unique migration filename after 1000 attempts.');
}
function migrationFilePath(id) {
    if (!(0, migration_core_1.isValidMigrationId)(id)) {
        throw new Error(`Invalid migration id in history: ${JSON.stringify(id)}.`);
    }
    return path_1.default.join(migrationsDir, id);
}
function checksum(content) {
    return crypto_1.default.createHash('sha256').update(content).digest('hex');
}
async function ensureMigrationTable(executor) {
    if (migrationProvider === 'sqlite') {
        await migrationExecute(executor, `
      CREATE TABLE IF NOT EXISTS ${migrationTableName} (
        ${migrationDialect.quote('id')} TEXT PRIMARY KEY,
        ${migrationDialect.quote('checksum')} TEXT NOT NULL,
        ${migrationDialect.quote('appliedAt')} TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      )
    `);
        return;
    }
    if (migrationProvider === 'postgres') {
        await migrationExecute(executor, `
      CREATE TABLE IF NOT EXISTS ${migrationTableName} (
        ${migrationDialect.quote('id')} VARCHAR(255) PRIMARY KEY,
        ${migrationDialect.quote('checksum')} VARCHAR(64) NOT NULL,
        ${migrationDialect.quote('appliedAt')} TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);
        return;
    }
    if (migrationProvider === 'mysql') {
        await migrationExecute(executor, `
      CREATE TABLE IF NOT EXISTS ${migrationTableName} (
        ${migrationDialect.quote('id')} VARCHAR(255) PRIMARY KEY,
        ${migrationDialect.quote('checksum')} VARCHAR(64) NOT NULL,
        ${migrationDialect.quote('appliedAt')} DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
      )
    `);
        return;
    }
    await migrationExecute(executor, `
    IF OBJECT_ID('dbo._an5_migrations', 'U') IS NULL
    CREATE TABLE ${migrationTableName} (
      [id] NVARCHAR(255) NOT NULL PRIMARY KEY,
      [checksum] NVARCHAR(64) NOT NULL,
      [appliedAt] DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME()
    )
  `);
}
async function migrationTableExists(executor) {
    if (migrationProvider === 'sqlite') {
        const rows = await migrationQuery(executor, `SELECT name FROM sqlite_master WHERE type = 'table' AND name = '_an5_migrations'`);
        return rows.length > 0;
    }
    if (migrationProvider === 'postgres') {
        const rows = await migrationQuery(executor, `SELECT to_regclass('_an5_migrations') IS NOT NULL AS "exists"`);
        return rows[0]?.exists === true;
    }
    if (migrationProvider === 'mysql') {
        const rows = await migrationQuery(executor, `SELECT table_name AS \`name\` FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = '_an5_migrations'`);
        return rows.length > 0;
    }
    const rows = await migrationQuery(executor, `SELECT name FROM sys.tables WHERE object_id = OBJECT_ID('dbo._an5_migrations')`);
    return rows.length > 0;
}
async function getAppliedMigrations(executor, options = {}) {
    if (options.ensure) {
        await ensureMigrationTable(executor);
    }
    else if (!(await migrationTableExists(executor))) {
        return [];
    }
    return migrationQuery(executor, `SELECT ${migrationDialect.quote('id')}, ${migrationDialect.quote('checksum')}, ${migrationDialect.quote('appliedAt')} ` +
        `FROM ${migrationTableName} ORDER BY ${migrationDialect.quote('id')} ASC`);
}
async function executeBatches(executor, sql) {
    const units = migrationProvider === 'sqlite' || migrationProvider === 'mysql' ? (0, migration_core_1.splitSqlStatements)(sql) : (0, migration_core_1.splitSqlBatches)(sql);
    for (const batch of units) {
        try {
            if (executor._executeRaw) {
                await executor._executeRaw(batch);
            }
            else if (executor.$executeRawUnsafe) {
                await executor.$executeRawUnsafe(batch);
            }
            else {
                throw new Error('Migration executor does not support raw execution.');
            }
        }
        catch (err) {
            const preflightMatch = batch.match(/\/\*\s*(an5 migration preflight failed:[\s\S]*?)\*\//);
            if (preflightMatch) {
                const detail = err instanceof Error ? err.message : String(err);
                throw new Error(`${preflightMatch[1].trim()} (${detail})`);
            }
            throw err;
        }
    }
}
function printBatches(title, sql) {
    const batches = (0, migration_core_1.splitSqlBatches)(sql);
    console.log(title);
    for (let i = 0; i < batches.length; i++) {
        console.log(`-- batch ${i + 1}`);
        console.log(batches[i]);
    }
}
async function introspectTableArtifacts(tableName) {
    if (migrationProvider === 'sqlite') {
        const bareName = qualifiedTableParts(tableName).name;
        const db = await getDb();
        const indexRows = await db.$queryRawUnsafe(`
      SELECT name, sql
      FROM sqlite_master
      WHERE type = 'index'
        AND tbl_name = @p_0
        AND name NOT LIKE 'sqlite_autoindex_%'
    `, bareName);
        const indexes = [];
        const uniqueConstraints = [];
        const indexDefinitions = [];
        for (const row of indexRows) {
            if (row.sql)
                indexDefinitions.push({ name: row.name, sql: row.sql });
            if (row.sql && /^\s*CREATE\s+UNIQUE\s+INDEX\b/i.test(row.sql)) {
                uniqueConstraints.push(row.name);
            }
            else {
                indexes.push(row.name);
            }
        }
        const uniqueColumnSets = [];
        const inlineUniqueColumnSets = [];
        const pragmaIndexes = await db.$queryRawUnsafe(`PRAGMA index_list(${migrationDialect.quoteTable(bareName)})`);
        for (const idx of pragmaIndexes) {
            if (!idx.unique)
                continue;
            const cols = await db.$queryRawUnsafe(`PRAGMA index_info(${migrationDialect.quote(idx.name)})`);
            const ordered = cols
                .filter((col) => typeof col.name === 'string')
                .sort((a, b) => a.seqno - b.seqno)
                .map(col => col.name);
            if (ordered.length > 0) {
                uniqueColumnSets.push(ordered);
                if (idx.origin === 'u' || (!idx.origin && idx.name.startsWith('sqlite_autoindex_'))) {
                    inlineUniqueColumnSets.push(ordered);
                }
            }
        }
        return { indexes, uniqueConstraints, uniqueColumnSets, inlineUniqueColumnSets, indexDefinitions };
    }
    if (migrationProvider === 'postgres') {
        const { schema, name } = qualifiedTableParts(tableName);
        const schemaPredicate = schema ? 'n.nspname = @p_1' : 'n.nspname = current_schema()';
        const indexes = await (await getDb()).$queryRawUnsafe(`
      SELECT idx.relname AS name
      FROM pg_class tbl
      JOIN pg_namespace n ON n.oid = tbl.relnamespace
      JOIN pg_index pi ON pi.indrelid = tbl.oid
      JOIN pg_class idx ON idx.oid = pi.indexrelid
      WHERE ${schemaPredicate}
        AND tbl.relname = @p_0
        AND pi.indisvalid
        AND NOT pi.indisprimary
        AND NOT EXISTS (
          SELECT 1 FROM pg_constraint con
          WHERE con.conindid = idx.oid AND con.contype = 'u'
        )
    `, name, ...(schema ? [schema] : []));
        const uniqueConstraints = await (await getDb()).$queryRawUnsafe(`
      SELECT con.conname AS name
      FROM pg_constraint con
      JOIN pg_class tbl ON tbl.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = tbl.relnamespace
      WHERE ${schemaPredicate}
        AND tbl.relname = @p_0
        AND con.contype = 'u'
    `, name, ...(schema ? [schema] : []));
        return {
            indexes: indexes.map(row => row.name),
            uniqueConstraints: uniqueConstraints.map(row => row.name),
        };
    }
    if (migrationProvider === 'mysql') {
        const { schema, name } = qualifiedTableParts(tableName);
        const schemaPredicate = schema ? 'table_schema = @p_1' : 'table_schema = DATABASE()';
        const rows = await (await getDb()).$queryRawUnsafe(`
      SELECT DISTINCT
        index_name AS \`name\`,
        non_unique AS \`nonUnique\`
      FROM information_schema.statistics
      WHERE ${schemaPredicate}
        AND table_name = @p_0
        AND index_name <> 'PRIMARY'
      ORDER BY index_name
    `, name, ...(schema ? [schema] : []));
        const indexes = [];
        const uniqueConstraints = [];
        for (const row of rows) {
            if (Number(row.nonUnique) === 0)
                uniqueConstraints.push(row.name);
            else
                indexes.push(row.name);
        }
        return { indexes, uniqueConstraints };
    }
    const indexes = await (await getDb()).$queryRawUnsafe(`
    SELECT name
    FROM sys.indexes
    WHERE object_id = OBJECT_ID(@p_0)
      AND is_primary_key = 0
      AND is_unique_constraint = 0
      AND name IS NOT NULL
  `, tableName);
    const uniqueConstraints = await (await getDb()).$queryRawUnsafe(`
    SELECT name
    FROM sys.objects
    WHERE type = 'UQ'
      AND parent_object_id = OBJECT_ID(@p_0)
  `, tableName);
    return {
        indexes: indexes.map(row => row.name),
        uniqueConstraints: uniqueConstraints.map(row => row.name),
    };
}
// ─── Diff Engine ─────────────────────────────────────────────────────────────
// ─── Commands ────────────────────────────────────────────────────────────────
const DESTRUCTIVE_OP_TYPES = new Set([
    'DROP_COLUMN',
    'DROP_TABLE',
    'DROP_VIEW',
    'DROP_INDEX',
    'DROP_UNIQUE',
]);
async function getExistingExtensions(schemaModels) {
    if (migrationProvider !== 'postgres')
        return [];
    const hasVector = schemaModels.some(model => !model.isView && model.fields.some(field => /^VECTOR\s*(\(|$)/i.test(field.sqlType.trim())));
    if (!hasVector)
        return [];
    try {
        const rows = await (await getDb()).$queryRawUnsafe('SELECT extname FROM pg_extension');
        return rows.map(row => (row.extname ?? '').trim().toLowerCase()).filter(Boolean);
    }
    catch {
        return [];
    }
}
async function cmdDiff(args = []) {
    const { allowDestructive } = (0, migration_core_1.parseDiffCommandOptions)(args);
    console.log('\n🔍 Comparing schema with database...\n');
    const schemaModels = parseSchema();
    const dbTables = await getExistingTables();
    const dbViews = await getExistingViews();
    const existingExtensions = await getExistingExtensions(schemaModels);
    const modelCount = schemaModels.filter(model => !model.isView).length;
    const viewCount = schemaModels.length - modelCount;
    console.log(`Schema: ${modelCount} models, ${viewCount} views`);
    console.log(`Database: ${dbTables.length} tables, ${dbViews.length} views\n`);
    const ops = await (0, migration_core_1.generateDiff)(schemaModels, dbTables, introspectTable, introspectTableArtifacts, dbViews, introspectViewDefinition, migrationProvider, currentDefaultSchema(), { allowDestructive, existingExtensions });
    if (ops.length === 0) {
        console.log('✅ Schema is in sync with database.');
        return;
    }
    console.log(`Found ${ops.length} difference(s):\n`);
    for (const op of ops) {
        console.log(`  ${op.type}: ${op.table}${op.column ? `.${op.column}` : ''}`);
        if (op.details)
            console.log(`    ${op.details}`);
        for (const warning of op.riskWarnings || []) {
            console.log(`    WARNING: ${warning}`);
        }
        if (op.sql)
            console.log(`    SQL: ${op.sql}`);
    }
    const hasCommentedDrops = !allowDestructive && ops.some(op => DESTRUCTIVE_OP_TYPES.has(op.type));
    if (hasCommentedDrops) {
        console.log('\n💡 Destructive drop statements are commented out by default. Re-run with --allow-destructive to emit executable DROP SQL.');
    }
}
async function cmdGenerate(args = []) {
    const { allowDestructive } = (0, migration_core_1.parseDiffCommandOptions)(args);
    console.log('\n📝 Generating migration file...\n');
    const schemaModels = parseSchema();
    const dbTables = await getExistingTables();
    const dbViews = await getExistingViews();
    const existingExtensions = await getExistingExtensions(schemaModels);
    const ops = await (0, migration_core_1.generateDiff)(schemaModels, dbTables, introspectTable, introspectTableArtifacts, dbViews, introspectViewDefinition, migrationProvider, currentDefaultSchema(), { allowDestructive, existingExtensions });
    if (ops.length === 0) {
        console.log('No migrations needed.');
        return;
    }
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').replace(/Z$/, '');
    const content = (0, migration_core_1.buildMigrationFile)(timestamp, ops, migrationProvider);
    const filepath = writeNewMigrationFile(migrationsDir, timestamp, content);
    console.log(`✅ Migration written to: ${filepath}`);
    const destructiveOps = ops.filter(op => DESTRUCTIVE_OP_TYPES.has(op.type));
    if (allowDestructive && destructiveOps.length > 0) {
        console.log(`⚠️  Included ${destructiveOps.length} executable destructive operation(s); review carefully before running db:migrate:apply.`);
    }
    else if (!allowDestructive && destructiveOps.length > 0) {
        console.log('💡 Destructive drop statements were written as comments. Review the file or re-run with --allow-destructive to emit executable DROP SQL.');
    }
}
function verifyMigrationHistory(appliedRows) {
    const files = new Set(listMigrationFiles());
    const drift = (0, migration_core_1.verifyAppliedMigrations)(appliedRows, (id) => {
        if (!files.has(id))
            return null;
        const filepath = migrationFilePath(id);
        return fs_1.default.readFileSync(filepath, 'utf8');
    }, checksum);
    if (drift.changed.length > 0 || drift.missing.length > 0) {
        const details = [
            ...drift.changed.map(id => `  changed: ${id}`),
            ...drift.missing.map(id => `  missing: ${id}`),
        ].join('\n');
        throw new Error(`Applied migration history does not match the files on disk:\n${details}\n` +
            'Restore the files, or mark the affected migrations as unapplied deliberately before continuing.');
    }
}
async function snapshotBeforeSqliteMutation(db, skipSnapshot) {
    if (skipSnapshot || migrationProvider !== 'sqlite')
        return;
    await db.$executeRawUnsafe('PRAGMA wal_checkpoint(TRUNCATE)').catch(() => undefined);
    const connStr = (0, config_1.resolveConnectionString)(config, process.env, 'db:migrate');
    const snapshotRel = (0, sqlite_snapshot_1.snapshotSqliteIfNeeded)(connStr, {
        skipSnapshot,
        rootDir,
    });
    if (snapshotRel) {
        console.log(`💾 Saved SQLite snapshot: ${snapshotRel}`);
    }
}
async function snapshotBeforeNonSqliteDestructiveMutation(db, action, migrations, tables, skipSnapshot) {
    if (skipSnapshot || migrationProvider === 'sqlite' || tables.length === 0)
        return;
    const result = await (0, data_snapshot_1.snapshotMigrationTables)({
        provider: migrationProvider,
        action,
        migrations,
        tables,
        queryRows: (sql) => db.$queryRawUnsafe(sql),
        rootDir,
    });
    if (result) {
        const truncatedNote = result.truncatedTables.length > 0
            ? ` (truncated at row cap for: ${result.truncatedTables.join(', ')})`
            : '';
        console.log(`💾 Saved pre-mutation data backup (${result.tableCount} table(s), ${result.totalRows} row(s)): ${result.relativePath}${truncatedNote}`);
    }
}
async function cmdApply(args = []) {
    const options = (0, migration_core_1.parseMigrationCommandOptions)(args);
    if (options.rest.length > 0)
        throw new Error('Apply accepts only --preview, --no-snapshot, and --yes options.');
    console.log(options.preview ? '\n👀 Previewing pending migrations...\n' : '\n🚀 Applying migrations...\n');
    if (listMigrationFiles().length === 0) {
        console.log('✅ No pending migrations.');
        return;
    }
    const db = await getDb();
    if (options.preview) {
        await withMigrationLock(db, async (tx) => {
            const appliedRows = await getAppliedMigrations(tx);
            verifyMigrationHistory(appliedRows);
            const applied = new Set(appliedRows.map(row => row.id));
            const pending = listMigrationFiles().filter(file => !applied.has(file));
            if (pending.length === 0) {
                console.log('✅ No pending migrations.');
                return;
            }
            for (const file of pending) {
                const content = fs_1.default.readFileSync(migrationFilePath(file), 'utf8');
                const sections = (0, migration_core_1.parseMigrationSections)(content);
                if ((0, migration_core_1.splitSqlBatches)(sections.up).length === 0) {
                    throw new Error(`Migration ${file} has no up SQL to apply.`);
                }
                if ((0, migration_core_1.splitSqlBatches)(sections.preflight).length > 0) {
                    printBatches(`-- ${file} preflight`, sections.preflight);
                }
                printBatches(`-- ${file} up`, sections.up);
            }
        });
        return;
    }
    const appliedBefore = await getAppliedMigrations(db);
    verifyMigrationHistory(appliedBefore);
    const appliedSet = new Set(appliedBefore.map(row => row.id));
    const pendingFiles = listMigrationFiles().filter(file => !appliedSet.has(file));
    if (pendingFiles.length > 0) {
        const destructiveGroups = pendingFiles
            .map(file => {
            const sections = (0, migration_core_1.parseMigrationSections)(fs_1.default.readFileSync(migrationFilePath(file), 'utf8'));
            const sql = [sections.preflight, sections.up].filter(Boolean).join('\n');
            return {
                file,
                findings: (0, migration_core_1.detectDestructiveSqlStatements)(sql, migrationProvider),
            };
        })
            .filter(group => group.findings.length > 0);
        if (destructiveGroups.length > 0) {
            const confirmed = await (0, data_snapshot_1.confirmDestructiveMigration)({
                provider: migrationProvider,
                action: 'apply',
                groups: destructiveGroups,
                yes: options.yes,
            });
            if (!confirmed) {
                throw new Error('Aborted destructive migration apply.');
            }
            if (migrationProvider !== 'sqlite') {
                const backupTables = (0, migration_core_1.extractDestructiveBackupTables)(destructiveGroups.flatMap(group => group.findings));
                await snapshotBeforeNonSqliteDestructiveMutation(db, 'apply', destructiveGroups.map(group => group.file), backupTables, options.skipSnapshot);
            }
        }
        if (!options.skipSnapshot && migrationProvider === 'sqlite') {
            await snapshotBeforeSqliteMutation(db, options.skipSnapshot);
        }
    }
    let appliedCount = 0;
    await withSqliteForeignKeysSuspended(db, async (wasForeignKeysEnabled) => {
        while (true) {
            const next = await withMigrationLock(db, async (tx) => {
                const files = listMigrationFiles();
                if (files.length === 0)
                    return null;
                await ensureMigrationTable(tx);
                const appliedRows = await getAppliedMigrations(tx);
                verifyMigrationHistory(appliedRows);
                const applied = new Set(appliedRows.map(row => row.id));
                const file = files.find(candidate => !applied.has(candidate));
                if (!file)
                    return null;
                const content = fs_1.default.readFileSync(migrationFilePath(file), 'utf8');
                const sections = (0, migration_core_1.parseMigrationSections)(content);
                const digest = checksum(content);
                if ((0, migration_core_1.splitSqlBatches)(sections.up).length === 0) {
                    throw new Error(`Migration ${file} has no up SQL to apply.`);
                }
                if ((0, migration_core_1.splitSqlBatches)(sections.preflight).length > 0) {
                    await executeBatches(tx, sections.preflight);
                }
                await executeBatches(tx, sections.up);
                await verifySqliteForeignKeys(tx, wasForeignKeysEnabled, `applying ${file}`);
                await tx._executeRaw(`INSERT INTO ${migrationTableName} (${migrationDialect.quote('id')}, ${migrationDialect.quote('checksum')}) VALUES (@id, @checksum)`, { id: file, checksum: digest });
                return file;
            });
            if (!next)
                break;
            appliedCount++;
            console.log(`✅ Applied ${next}`);
        }
    });
    if (appliedCount === 0) {
        console.log('✅ No pending migrations.');
    }
}
async function rollbackOne(tx, migration) {
    const filepath = migrationFilePath(migration.id);
    if (!fs_1.default.existsSync(filepath)) {
        throw new Error(`Applied migration file is missing: ${migration.id}`);
    }
    const content = fs_1.default.readFileSync(filepath, 'utf8');
    if (checksum(content) !== migration.checksum) {
        throw new Error(`Applied migration checksum changed: ${migration.id}`);
    }
    const sections = (0, migration_core_1.parseMigrationSections)(content);
    if (!sections.hasDown || (0, migration_core_1.splitSqlBatches)(sections.down).length === 0) {
        throw new Error(`Migration ${migration.id} does not contain rollback SQL after -- migrate:down.`);
    }
    await executeBatches(tx, sections.down);
    await tx._executeRaw(`DELETE FROM ${migrationTableName} WHERE ${migrationDialect.quote('id')} = @id`, { id: migration.id });
}
function readRollbackSql(migration) {
    const filepath = migrationFilePath(migration.id);
    if (!fs_1.default.existsSync(filepath)) {
        throw new Error(`Applied migration file is missing: ${migration.id}`);
    }
    const content = fs_1.default.readFileSync(filepath, 'utf8');
    if (checksum(content) !== migration.checksum) {
        throw new Error(`Applied migration checksum changed: ${migration.id}`);
    }
    const sections = (0, migration_core_1.parseMigrationSections)(content);
    if (!sections.hasDown || (0, migration_core_1.splitSqlBatches)(sections.down).length === 0) {
        throw new Error(`Migration ${migration.id} does not contain rollback SQL after -- migrate:down.`);
    }
    return sections.down;
}
async function cmdRollback(args = []) {
    const options = (0, migration_core_1.parseMigrationCommandOptions)(args);
    const db = await getDb();
    const targets = await withMigrationLock(db, async (tx) => {
        const applied = await getAppliedMigrations(tx);
        verifyMigrationHistory(applied);
        if (applied.length === 0)
            return [];
        const selection = (0, migration_core_1.parseRollbackSelection)(options.rest, applied);
        const selected = applied.slice(Math.max(0, applied.length - selection.count)).reverse();
        console.log(options.preview
            ? `\n👀 Previewing rollback ${selection.label}...\n`
            : `\n↩️ Rolling back ${selection.label}...\n`);
        for (const migration of selected) {
            if (options.preview)
                printBatches(`-- ${migration.id} down`, readRollbackSql(migration));
        }
        return selected;
    });
    if (targets.length === 0) {
        console.log('✅ No applied migrations to roll back.');
        return;
    }
    if (options.preview)
        return;
    const destructiveGroups = targets
        .map(migration => {
        try {
            const downSql = readRollbackSql(migration);
            return {
                file: migration.id,
                findings: (0, migration_core_1.detectDestructiveSqlStatements)(downSql, migrationProvider),
            };
        }
        catch {
            return { file: migration.id, findings: [] };
        }
    })
        .filter(group => group.findings.length > 0);
    if (destructiveGroups.length > 0) {
        const confirmed = await (0, data_snapshot_1.confirmDestructiveMigration)({
            provider: migrationProvider,
            action: 'rollback',
            groups: destructiveGroups,
            yes: options.yes,
        });
        if (!confirmed) {
            throw new Error('Aborted destructive migration rollback.');
        }
        if (migrationProvider !== 'sqlite') {
            const backupTables = (0, migration_core_1.extractDestructiveBackupTables)(destructiveGroups.flatMap(group => group.findings));
            await snapshotBeforeNonSqliteDestructiveMutation(db, 'rollback', destructiveGroups.map(group => group.file), backupTables, options.skipSnapshot);
        }
    }
    await snapshotBeforeSqliteMutation(db, options.skipSnapshot);
    await withSqliteForeignKeysSuspended(db, async (wasForeignKeysEnabled) => {
        for (const migration of targets) {
            await withMigrationLock(db, async (tx) => {
                const applied = await getAppliedMigrations(tx);
                verifyMigrationHistory(applied);
                const latest = applied[applied.length - 1];
                if (!latest || latest.id !== migration.id || latest.checksum !== migration.checksum) {
                    throw new Error(`Migration history changed after rollback selection; expected ${migration.id} to be the latest applied migration. ` +
                        'Inspect status and retry the rollback.');
                }
                await rollbackOne(tx, migration);
                await verifySqliteForeignKeys(tx, wasForeignKeysEnabled, `rolling back ${migration.id}`);
            });
            console.log(`✅ Rolled back ${migration.id}`);
        }
    });
}
async function cmdStatus() {
    console.log('\n📊 Migration Status\n');
    const schemaModels = parseSchema();
    const dbTables = await getExistingTables();
    const dbViews = await getExistingViews();
    const tableModels = schemaModels.filter(model => !model.isView);
    const viewModels = schemaModels.filter(model => model.isView);
    const defaultSchema = currentDefaultSchema();
    console.log('Schema Models:');
    const dbTableIdentities = new Set(dbTables.map(name => (0, migration_core_1.tableIdentityName)(name, defaultSchema)));
    for (const model of tableModels) {
        const exists = dbTableIdentities.has((0, migration_core_1.tableIdentityName)(model.tableName, defaultSchema));
        const icon = exists ? '✅' : '⚠️';
        console.log(`  ${icon} ${model.name} → ${model.tableName} (${model.fields.length} fields)`);
    }
    const dbViewIdentities = new Set(dbViews.map(name => (0, migration_core_1.tableIdentityName)(name, defaultSchema)));
    if (viewModels.length > 0 || dbViews.length > 0) {
        console.log('\nSchema Views:');
        for (const view of viewModels) {
            const exists = dbViewIdentities.has((0, migration_core_1.tableIdentityName)(view.tableName, defaultSchema));
            const icon = exists ? '✅' : '⚠️';
            console.log(`  ${icon} ${view.name} → ${view.tableName} (${view.fields.length} fields)`);
        }
    }
    console.log('\nDatabase Tables:');
    const schemaTableIdentities = new Set(tableModels.map(model => (0, migration_core_1.tableIdentityName)(model.tableName, defaultSchema)));
    for (const table of dbTables) {
        const inSchema = schemaTableIdentities.has((0, migration_core_1.tableIdentityName)(table, defaultSchema));
        const icon = inSchema ? '✅' : '⚠️';
        console.log(`  ${icon} ${table}`);
    }
    if (dbViews.length > 0) {
        console.log('\nDatabase Views:');
        const schemaViewIdentities = new Set(viewModels.map(view => (0, migration_core_1.tableIdentityName)(view.tableName, defaultSchema)));
        for (const view of dbViews) {
            const inSchema = schemaViewIdentities.has((0, migration_core_1.tableIdentityName)(view, defaultSchema));
            const icon = inSchema ? '✅' : '⚠️';
            console.log(`  ${icon} ${view}`);
        }
    }
    const migrations = listMigrationFiles();
    const applied = await getAppliedMigrations(await getDb());
    const appliedIds = new Set(applied.map(row => row.id));
    console.log(`\nMigration files: ${migrations.length}`);
    console.log(`Applied migrations: ${applied.length}`);
    console.log(`Pending migrations: ${migrations.filter(file => !appliedIds.has(file)).length}`);
}
// ─── Main ────────────────────────────────────────────────────────────────────
/**
 * Prints why a command cannot run against this provider and exits.
 *
 * The decision and the wording live in `./provider-support`, which stays free of Node
 * globals so it can be imported and tested anywhere; only the command files, which
 * are Node programs, do the exiting.
 */
function refuseUnsupportedMigrationProvider(provider, command) {
    const message = (0, provider_support_1.migrationProviderError)(provider, command);
    if (message === null)
        return;
    throw new Error(message);
}
const MIGRATION_COMMANDS = ['diff', 'generate', 'apply', 'rollback', 'status'];
async function main() {
    const command = process.argv[2] || 'diff';
    const args = process.argv.slice(3);
    // Checked after the subcommand is known, so a typo gets the usage line instead of
    // a warning about the wrong database.
    if (!MIGRATION_COMMANDS.includes(command)) {
        console.log('Usage: npx tsx migrate.ts [diff [--allow-destructive]|generate [--allow-destructive]|apply [--preview] [--no-snapshot] [--yes|-y]|rollback [--preview] [--no-snapshot] [--yes|-y] [steps|--to file]|status]');
        process.exitCode = 1;
        return;
    }
    if (command === 'status' && args.length > 0) {
        throw new Error(`${command} does not accept additional arguments.`);
    }
    // Every subcommand needs a supported relational migration dialect.
    refuseUnsupportedMigrationProvider(migrationProvider, process.argv[2] ? `db:migrate:${command}` : 'db:migrate');
    switch (command) {
        case 'diff':
            await cmdDiff(args);
            break;
        case 'generate':
            await cmdGenerate(args);
            break;
        case 'apply':
            await cmdApply(args);
            break;
        case 'rollback':
            await cmdRollback(args);
            break;
        case 'status':
            await cmdStatus();
            break;
    }
}
if (require.main === module) {
    main()
        .catch((err) => {
        // A field type error carries one line per offending field; the message alone
        // would name the provider without saying which fields to fix.
        if (err instanceof field_types_1.FieldTypeError) {
            console.error(`❌ ${err.message}:`);
            console.error((0, config_1.formatIssues)(err.issues));
        }
        else {
            console.error(`❌ Migration failed: ${err instanceof Error ? err.message : err}`);
        }
        process.exitCode = 1;
    })
        .finally(async () => {
        if (!_adapter)
            return;
        try {
            await _adapter.$disconnect();
            _adapter = null;
        }
        catch (error) {
            console.error(`❌ Failed to disconnect migration adapter: ${error instanceof Error ? error.message : error}`);
            process.exitCode = 1;
        }
    });
}
