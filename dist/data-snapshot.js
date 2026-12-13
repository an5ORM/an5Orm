"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_MAX_ROWS_PER_TABLE = exports.DEFAULT_MAX_DATA_SNAPSHOTS = void 0;
exports.buildBoundedSelectSql = buildBoundedSelectSql;
exports.snapshotMigrationTables = snapshotMigrationTables;
exports.listDataSnapshots = listDataSnapshots;
exports.readDataSnapshot = readDataSnapshot;
exports.confirmDestructiveMigration = confirmDestructiveMigration;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const promises_1 = __importDefault(require("readline/promises"));
const dialect_1 = require("./generator/src/dialect");
const field_types_1 = require("./generator/src/field-types");
exports.DEFAULT_MAX_DATA_SNAPSHOTS = 5;
exports.DEFAULT_MAX_ROWS_PER_TABLE = 1000;
function quoteQualifiedTableName(tableName, provider) {
    const dialect = (0, dialect_1.dialectFor)(provider);
    const parts = tableName
        .split('.')
        .map(part => part.trim())
        .filter(Boolean);
    if (parts.length <= 1) {
        return dialect.quote(parts[0] ?? tableName);
    }
    return parts.map(part => dialect.quote(part)).join('.');
}
/**
 * Builds a dialect-specific bounded SELECT query (fetching maxRows + 1 rows so callers
 * can detect truncation without issuing an extra COUNT(*) query).
 */
function buildBoundedSelectSql(tableName, provider, maxRows = exports.DEFAULT_MAX_ROWS_PER_TABLE) {
    const limit = Number.isSafeInteger(maxRows) && maxRows > 0 ? maxRows + 1 : exports.DEFAULT_MAX_ROWS_PER_TABLE + 1;
    const quoted = quoteQualifiedTableName(tableName, provider);
    if (provider === 'mssql') {
        return `SELECT TOP (${limit}) * FROM ${quoted}`;
    }
    return `SELECT * FROM ${quoted} LIMIT ${limit}`;
}
function normalizeSnapshotValue(value) {
    if (typeof value === 'bigint') {
        return value.toString();
    }
    if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
        return {
            $type: 'bytes',
            base64: Buffer.from(value).toString('base64'),
        };
    }
    if (value instanceof Date) {
        return value.toISOString();
    }
    if (Array.isArray(value)) {
        return value.map(item => normalizeSnapshotValue(item));
    }
    if (value && typeof value === 'object') {
        const out = {};
        for (const [key, entry] of Object.entries(value)) {
            out[key] = normalizeSnapshotValue(entry);
        }
        return out;
    }
    return value;
}
function serializeDataSnapshot(snapshot) {
    const normalized = normalizeSnapshotValue(snapshot);
    return `${JSON.stringify(normalized, null, 2)}\n`;
}
/**
 * Exports a bounded JSON row-data backup for affected tables under `<rootDir>/.an5/snapshots/`
 * before running destructive migration statements on non-SQLite databases.
 */
async function snapshotMigrationTables(options) {
    const uniqueTables = [];
    const seen = new Set();
    for (const table of options.tables) {
        const trimmed = table.trim();
        if (!trimmed)
            continue;
        const key = trimmed.toLowerCase();
        if (seen.has(key))
            continue;
        seen.add(key);
        uniqueTables.push(trimmed);
    }
    if (uniqueTables.length === 0)
        return undefined;
    const rootDir = options.rootDir ?? process.cwd();
    const maxRowsPerTable = options.maxRowsPerTable && Number.isSafeInteger(options.maxRowsPerTable) && options.maxRowsPerTable > 0
        ? options.maxRowsPerTable
        : exports.DEFAULT_MAX_ROWS_PER_TABLE;
    const maxSnapshots = options.maxSnapshots && options.maxSnapshots > 0
        ? options.maxSnapshots
        : exports.DEFAULT_MAX_DATA_SNAPSHOTS;
    const tables = {};
    const truncatedTables = [];
    let totalRows = 0;
    for (const table of uniqueTables) {
        const sql = buildBoundedSelectSql(table, options.provider, maxRowsPerTable);
        try {
            const fetched = await options.queryRows(sql);
            const truncated = fetched.length > maxRowsPerTable;
            const rows = truncated ? fetched.slice(0, maxRowsPerTable) : fetched;
            if (truncated)
                truncatedTables.push(table);
            totalRows += rows.length;
            tables[table] = {
                table,
                rowCount: rows.length,
                truncated,
                rows,
            };
        }
        catch (err) {
            tables[table] = {
                table,
                rowCount: 0,
                truncated: false,
                rows: [],
                skipped: true,
                error: err instanceof Error ? err.message : String(err),
            };
        }
    }
    const snapDir = path_1.default.join(rootDir, '.an5', 'snapshots');
    fs_1.default.mkdirSync(snapDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const prefix = `pre-migrate-${options.action}-${options.provider}.`;
    let snapPath = path_1.default.join(snapDir, `${prefix}${stamp}.json`);
    let seq = 1;
    while (fs_1.default.existsSync(snapPath)) {
        snapPath = path_1.default.join(snapDir, `${prefix}${stamp}-${String(seq).padStart(2, '0')}.json`);
        seq += 1;
    }
    const snapshot = {
        version: 1,
        provider: options.provider,
        action: options.action,
        createdAt: new Date().toISOString(),
        migrations: [...options.migrations],
        maxRowsPerTable,
        tables,
    };
    fs_1.default.writeFileSync(snapPath, serializeDataSnapshot(snapshot), 'utf8');
    const existing = fs_1.default
        .readdirSync(snapDir)
        .filter(file => file.startsWith('pre-migrate-') && file.endsWith('.json'))
        .sort((a, b) => b.slice(0, -5).localeCompare(a.slice(0, -5)));
    for (const old of existing.slice(maxSnapshots)) {
        try {
            fs_1.default.unlinkSync(path_1.default.join(snapDir, old));
        }
        catch {
            // Ignore cleanup errors for stale pre-migration backups.
        }
    }
    return {
        relativePath: path_1.default.relative(rootDir, snapPath),
        fullPath: snapPath,
        tableCount: uniqueTables.length,
        totalRows,
        truncatedTables,
    };
}
/**
 * Lists saved `pre-migrate-*.json` backup files inside `<rootDir>/.an5/snapshots/`, newest first.
 */
function listDataSnapshots(rootDir = process.cwd()) {
    const snapDir = path_1.default.join(rootDir, '.an5', 'snapshots');
    if (!fs_1.default.existsSync(snapDir) || !fs_1.default.statSync(snapDir).isDirectory()) {
        return [];
    }
    const names = fs_1.default
        .readdirSync(snapDir)
        .filter(file => file.startsWith('pre-migrate-') && file.endsWith('.json'))
        .sort((a, b) => b.slice(0, -5).localeCompare(a.slice(0, -5)));
    const entries = [];
    for (const fileName of names) {
        const fullPath = path_1.default.join(snapDir, fileName);
        const stat = fs_1.default.statSync(fullPath);
        if (!stat.isFile())
            continue;
        entries.push({
            fileName,
            relativePath: path_1.default.relative(rootDir, fullPath),
            fullPath,
            sizeBytes: stat.size,
            modifiedAt: stat.mtime.toISOString(),
        });
    }
    return entries;
}
/**
 * Safely reads and validates a `pre-migrate-*.json` backup file by filename only (rejecting path traversal).
 */
function readDataSnapshot(fileName, rootDir = process.cwd()) {
    const trimmed = fileName.trim();
    if (!trimmed ||
        trimmed.startsWith('-') ||
        trimmed.includes('/') ||
        trimmed.includes('\\') ||
        trimmed.includes('..') ||
        !trimmed.endsWith('.json')) {
        throw new Error('Data snapshot name must be a .json filename inside .an5/snapshots without path separators.');
    }
    const snapDir = path_1.default.join(rootDir, '.an5', 'snapshots');
    const fullPath = path_1.default.join(snapDir, trimmed);
    if (!fs_1.default.existsSync(fullPath) || !fs_1.default.statSync(fullPath).isFile()) {
        throw new Error(`Data snapshot not found in .an5/snapshots: ${trimmed}`);
    }
    return JSON.parse(fs_1.default.readFileSync(fullPath, 'utf8'));
}
async function defaultTerminalPrompt(question) {
    const rl = promises_1.default.createInterface({
        input: process.stdin,
        output: process.stdout,
    });
    try {
        return await rl.question(question);
    }
    finally {
        rl.close();
    }
}
/**
 * Warns and interactively confirms destructive `db:migrate` operations (`apply` / `rollback`)
 * before mutating the database, while allowing `--yes`/`-y` or non-interactive scripts to proceed.
 */
async function confirmDestructiveMigration(options) {
    const activeGroups = options.groups.filter(group => group.findings.length > 0);
    if (activeGroups.length === 0)
        return true;
    const log = options.log ?? ((msg) => console.log(msg));
    const providerLabel = field_types_1.PROVIDER_LABELS[options.provider] ?? options.provider;
    const totalCount = activeGroups.reduce((sum, group) => sum + group.findings.length, 0);
    log(`⚠️  Detected ${totalCount} destructive SQL operation(s) before db:migrate:${options.action} on ${providerLabel}:`);
    for (const group of activeGroups) {
        for (const finding of group.findings) {
            log(`   - [${group.file}] ${finding.summary}`);
        }
    }
    if (options.provider !== 'sqlite') {
        log('💡 Note: File-based .an5/snapshots/*.bak backups apply only to SQLite; verify database backups (or inspect bounded JSON backups in .an5/snapshots/) before continuing.');
    }
    if (options.yes) {
        log(`✅ Proceeding with destructive migration ${options.action} (--yes).`);
        return true;
    }
    const interactive = options.isInteractive ?? Boolean(process.stdin?.isTTY && process.stdout?.isTTY);
    if (!interactive) {
        log(`ℹ️ Non-interactive session detected; proceeding after destructive-operation warning (pass --yes / -y to acknowledge explicitly).`);
        return true;
    }
    const ask = options.prompt ?? defaultTerminalPrompt;
    try {
        const answer = await ask(`Proceed with destructive migration ${options.action} on ${providerLabel}? Type "yes" or "y" to continue: `);
        const normalized = answer.trim().toLowerCase();
        return normalized === 'y' || normalized === 'yes';
    }
    catch {
        return false;
    }
}
