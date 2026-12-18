"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_DUMP_PAGE_SIZE = exports.DEFAULT_MAX_ROWS_PER_TABLE = exports.DEFAULT_MAX_DATA_SNAPSHOTS = void 0;
exports.isCompressedSnapshotFile = isCompressedSnapshotFile;
exports.isDataSnapshotFileName = isDataSnapshotFileName;
exports.buildBoundedSelectSql = buildBoundedSelectSql;
exports.buildPagedSelectSql = buildPagedSelectSql;
exports.decodeSnapshotValue = decodeSnapshotValue;
exports.snapshotMigrationTables = snapshotMigrationTables;
exports.snapshotDatabaseTables = snapshotDatabaseTables;
exports.listDataSnapshots = listDataSnapshots;
exports.readDataSnapshot = readDataSnapshot;
exports.resolveDataSnapshot = resolveDataSnapshot;
exports.restoreDataSnapshot = restoreDataSnapshot;
exports.confirmDestructiveMigration = confirmDestructiveMigration;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const promises_1 = __importDefault(require("readline/promises"));
const zlib_1 = __importDefault(require("zlib"));
const cleanup_core_1 = require("./cleanup-core");
const dialect_1 = require("./generator/src/dialect");
const field_types_1 = require("./generator/src/field-types");
exports.DEFAULT_MAX_DATA_SNAPSHOTS = 5;
exports.DEFAULT_MAX_ROWS_PER_TABLE = 1000;
exports.DEFAULT_DUMP_PAGE_SIZE = 500;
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
function sqlStringLiteral(value) {
    return `'${value.replace(/'/g, "''")}'`;
}
function isCompressedSnapshotFile(fileName) {
    return fileName.endsWith('.json.gz');
}
/**
 * Returns whether a filename follows an AN5 logical JSON/gzip snapshot naming convention.
 */
function isDataSnapshotFileName(fileName) {
    return ((fileName.endsWith('.json') || fileName.endsWith('.json.gz')) &&
        (fileName.startsWith('pre-migrate-') ||
            fileName.startsWith('data-dump-') ||
            fileName.startsWith('pre-restore-')));
}
function snapshotGroupPrefix(fileName) {
    if (fileName.startsWith('pre-migrate-'))
        return 'pre-migrate-';
    if (fileName.startsWith('pre-restore-'))
        return 'pre-restore-';
    if (fileName.startsWith('data-dump-'))
        return 'data-dump-';
    return '';
}
function stripSnapshotExtension(fileName) {
    if (fileName.endsWith('.json.gz'))
        return fileName.slice(0, -8);
    if (fileName.endsWith('.json'))
        return fileName.slice(0, -5);
    return fileName;
}
function extractSnapshotSortKey(fileName) {
    const match = fileName.match(/(\d{4}-\d{2}-\d{2}T[\d-]+Z(?:-\d+)?)\.json(?:\.gz)?$/);
    if (match) {
        return `${match[1]}:${stripSnapshotExtension(fileName)}`;
    }
    return stripSnapshotExtension(fileName);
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
/**
 * Builds a dialect-specific paginated SELECT query for streaming/chunked logical table exports.
 */
function buildPagedSelectSql(tableName, provider, offset, limit = exports.DEFAULT_DUMP_PAGE_SIZE) {
    if (!Number.isSafeInteger(offset) || offset < 0) {
        throw new Error(`Invalid pagination offset (${offset}); expected a non-negative integer.`);
    }
    if (!Number.isSafeInteger(limit) || limit <= 0) {
        throw new Error(`Invalid pagination limit (${limit}); expected a positive integer.`);
    }
    const quoted = quoteQualifiedTableName(tableName, provider);
    if (provider === 'mssql') {
        return `SELECT * FROM ${quoted} ORDER BY (SELECT NULL) OFFSET ${offset} ROWS FETCH NEXT ${limit} ROWS ONLY`;
    }
    return `SELECT * FROM ${quoted} LIMIT ${limit} OFFSET ${offset}`;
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
/**
 * Decodes normalized JSON snapshot column values back into driver-ready SQL parameters.
 */
function decodeSnapshotValue(value) {
    if (value === undefined || value === null) {
        return null;
    }
    if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
        return Buffer.from(value);
    }
    if (value instanceof Date) {
        return value;
    }
    if (Array.isArray(value)) {
        return JSON.stringify(value);
    }
    if (typeof value === 'object') {
        const record = value;
        if (record.$type === 'bytes' && typeof record.base64 === 'string') {
            return Buffer.from(record.base64, 'base64');
        }
        return JSON.stringify(value);
    }
    return value;
}
function serializeDataSnapshot(snapshot) {
    const normalized = normalizeSnapshotValue(snapshot);
    return `${JSON.stringify(normalized, null, 2)}\n`;
}
function dedupeTables(tables) {
    const uniqueTables = [];
    const seen = new Set();
    for (const table of tables) {
        const trimmed = table.trim();
        if (!trimmed)
            continue;
        const key = trimmed.toLowerCase();
        if (seen.has(key))
            continue;
        seen.add(key);
        uniqueTables.push(trimmed);
    }
    return uniqueTables;
}
function allocateSnapshotPath(prefix, ext, rootDir) {
    const snapDir = path_1.default.join(rootDir, '.an5', 'snapshots');
    fs_1.default.mkdirSync(snapDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    let snapPath = path_1.default.join(snapDir, `${prefix}${stamp}${ext}`);
    let seq = 1;
    while (fs_1.default.existsSync(snapPath) || fs_1.default.existsSync(`${snapPath}.tmp`)) {
        snapPath = path_1.default.join(snapDir, `${prefix}${stamp}-${String(seq).padStart(2, '0')}${ext}`);
        seq += 1;
    }
    return { snapDir, snapPath };
}
function pruneOldSnapshots(snapDir, fileName, maxSnapshots) {
    const groupPrefix = snapshotGroupPrefix(fileName);
    const existing = fs_1.default
        .readdirSync(snapDir)
        .filter(file => (groupPrefix ? file.startsWith(groupPrefix) : isDataSnapshotFileName(file)) && isDataSnapshotFileName(file))
        .sort((a, b) => extractSnapshotSortKey(b).localeCompare(extractSnapshotSortKey(a)));
    for (const old of existing.slice(maxSnapshots)) {
        try {
            fs_1.default.unlinkSync(path_1.default.join(snapDir, old));
        }
        catch {
            // Ignore cleanup errors for stale logical snapshot files.
        }
    }
}
function writeSnapshotFileWithRetention(snapshot, prefix, rootDir, maxSnapshots) {
    const { snapDir, snapPath } = allocateSnapshotPath(prefix, '.json', rootDir);
    fs_1.default.writeFileSync(snapPath, serializeDataSnapshot(snapshot), 'utf8');
    pruneOldSnapshots(snapDir, path_1.default.basename(snapPath), maxSnapshots);
    return {
        relativePath: path_1.default.relative(rootDir, snapPath),
        fullPath: snapPath,
    };
}
async function writeChunk(stream, chunk) {
    if (stream.write(chunk, 'utf8'))
        return;
    await new Promise((resolve, reject) => {
        const onDrain = () => {
            cleanup();
            resolve();
        };
        const onError = (err) => {
            cleanup();
            reject(err);
        };
        const cleanup = () => {
            stream.off('drain', onDrain);
            stream.off('error', onError);
        };
        stream.once('drain', onDrain);
        stream.once('error', onError);
    });
}
function openSnapshotStream(targetPath, compress) {
    const fileStream = fs_1.default.createWriteStream(targetPath, { encoding: 'utf8' });
    const gzipStream = compress ? zlib_1.default.createGzip({ level: zlib_1.default.constants.Z_DEFAULT_COMPRESSION }) : null;
    if (gzipStream) {
        gzipStream.pipe(fileStream);
    }
    const sink = gzipStream ?? fileStream;
    const finalize = async () => {
        await new Promise((resolve, reject) => {
            let settled = false;
            const done = (err) => {
                if (settled)
                    return;
                settled = true;
                fileStream.off('error', onError);
                gzipStream?.off('error', onError);
                fileStream.off('close', onClose);
                if (err)
                    reject(err);
                else
                    resolve();
            };
            const onError = (err) => done(err);
            const onClose = () => done();
            fileStream.once('error', onError);
            gzipStream?.once('error', onError);
            fileStream.once('close', onClose);
            sink.end();
        });
    };
    const destroy = () => {
        gzipStream?.destroy();
        fileStream.destroy();
    };
    return { sink, finalize, destroy };
}
/**
 * Exports a bounded JSON row-data backup for affected tables under `<rootDir>/.an5/snapshots/`
 * before running destructive migration statements on non-SQLite databases.
 */
async function snapshotMigrationTables(options) {
    const uniqueTables = dedupeTables(options.tables);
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
    const snapshot = {
        version: 1,
        provider: options.provider,
        action: options.action,
        createdAt: new Date().toISOString(),
        migrations: [...options.migrations],
        maxRowsPerTable,
        tables,
    };
    const written = writeSnapshotFileWithRetention(snapshot, `pre-migrate-${options.action}-${options.provider}.`, rootDir, maxSnapshots);
    return {
        relativePath: written.relativePath,
        fullPath: written.fullPath,
        tableCount: uniqueTables.length,
        totalRows,
        truncatedTables,
    };
}
/**
 * Streams full (or caller-bounded) paginated logical JSON row dumps for database tables
 * under `<rootDir>/.an5/snapshots/` (optionally gzip-compressed as `.json.gz` when
 * `compress` is set). Pages are written incrementally without buffering every table in memory.
 */
async function snapshotDatabaseTables(options) {
    const uniqueTables = dedupeTables(options.tables);
    const rootDir = options.rootDir ?? process.cwd();
    const action = options.action ?? 'dump';
    const compress = Boolean(options.compress);
    const pageSize = options.pageSize && Number.isSafeInteger(options.pageSize) && options.pageSize > 0
        ? options.pageSize
        : exports.DEFAULT_DUMP_PAGE_SIZE;
    const maxRowsPerTable = options.maxRowsPerTable && Number.isSafeInteger(options.maxRowsPerTable) && options.maxRowsPerTable > 0
        ? options.maxRowsPerTable
        : null;
    const maxSnapshots = options.maxSnapshots && options.maxSnapshots > 0
        ? options.maxSnapshots
        : exports.DEFAULT_MAX_DATA_SNAPSHOTS;
    const prefix = action === 'restore'
        ? `pre-restore-${options.provider}.`
        : `data-dump-${options.provider}.`;
    const { snapDir, snapPath } = allocateSnapshotPath(prefix, compress ? '.json.gz' : '.json', rootDir);
    const tmpPath = `${snapPath}.tmp`;
    const { sink, finalize, destroy } = openSnapshotStream(tmpPath, compress);
    const truncatedTables = [];
    let totalRows = 0;
    try {
        const header = [
            '{',
            `  "version": 1,`,
            `  "provider": ${JSON.stringify(options.provider)},`,
            `  "action": ${JSON.stringify(action)},`,
            `  "createdAt": ${JSON.stringify(new Date().toISOString())},`,
            `  "migrations": [],`,
            `  "maxRowsPerTable": ${JSON.stringify(maxRowsPerTable)},`,
            `  "tables": {`,
        ].join('\n');
        await writeChunk(sink, `${header}\n`);
        for (let tableIdx = 0; tableIdx < uniqueTables.length; tableIdx += 1) {
            const table = uniqueTables[tableIdx];
            let offset = 0;
            let rowCount = 0;
            let truncated = false;
            let tableError;
            await writeChunk(sink, `    ${JSON.stringify(table)}: {\n      "table": ${JSON.stringify(table)},\n      "rows": [`);
            try {
                while (true) {
                    const remaining = maxRowsPerTable !== null ? maxRowsPerTable - rowCount : undefined;
                    const requestLimit = remaining !== undefined
                        ? Math.min(pageSize, remaining + 1)
                        : pageSize;
                    const sql = buildPagedSelectSql(table, options.provider, offset, requestLimit);
                    const page = await options.queryRows(sql);
                    let rowsToEmit = page;
                    let done = false;
                    if (remaining !== undefined && page.length > remaining) {
                        rowsToEmit = page.slice(0, remaining);
                        truncated = true;
                        truncatedTables.push(table);
                        done = true;
                    }
                    for (const row of rowsToEmit) {
                        const normalizedRow = normalizeSnapshotValue(row);
                        const prefixSep = rowCount === 0 ? '\n' : ',\n';
                        await writeChunk(sink, `${prefixSep}        ${JSON.stringify(normalizedRow)}`);
                        rowCount += 1;
                    }
                    if (done || page.length < requestLimit) {
                        break;
                    }
                    if (maxRowsPerTable !== null && rowCount >= maxRowsPerTable) {
                        // Verify whether an extra row exists beyond the exact page boundary.
                        const probe = await options.queryRows(buildPagedSelectSql(table, options.provider, offset + page.length, 1));
                        if (probe.length > 0) {
                            truncated = true;
                            truncatedTables.push(table);
                        }
                        break;
                    }
                    offset += page.length;
                }
            }
            catch (err) {
                tableError = err instanceof Error ? err.message : String(err);
            }
            if (tableError === undefined) {
                totalRows += rowCount;
            }
            const closingRows = rowCount === 0 ? '],' : '\n      ],';
            await writeChunk(sink, rowCount === 0 ? `${closingRows}\n` : `\n      ${closingRows}\n`);
            await writeChunk(sink, `      "rowCount": ${rowCount},\n`);
            await writeChunk(sink, `      "truncated": ${truncated}`);
            if (tableError !== undefined) {
                await writeChunk(sink, `,\n      "skipped": true,\n      "error": ${JSON.stringify(tableError)}`);
            }
            const trailingComma = tableIdx < uniqueTables.length - 1 ? ',' : '';
            await writeChunk(sink, `\n    }${trailingComma}\n`);
        }
        await writeChunk(sink, '  }\n}\n');
        await finalize();
        fs_1.default.renameSync(tmpPath, snapPath);
        pruneOldSnapshots(snapDir, path_1.default.basename(snapPath), maxSnapshots);
    }
    catch (err) {
        destroy();
        try {
            if (fs_1.default.existsSync(tmpPath))
                fs_1.default.unlinkSync(tmpPath);
        }
        catch {
            // Ignore temporary file cleanup errors.
        }
        throw err;
    }
    return {
        relativePath: path_1.default.relative(rootDir, snapPath),
        fullPath: snapPath,
        tableCount: uniqueTables.length,
        totalRows,
        truncatedTables,
        ...(compress ? { compressed: true } : {}),
    };
}
function readSnapshotJsonText(fullPath) {
    if (isCompressedSnapshotFile(fullPath)) {
        return zlib_1.default.gunzipSync(fs_1.default.readFileSync(fullPath)).toString('utf8');
    }
    return fs_1.default.readFileSync(fullPath, 'utf8');
}
function summarizeSnapshotFile(fullPath) {
    try {
        const parsed = JSON.parse(readSnapshotJsonText(fullPath));
        if (!parsed || parsed.version !== 1 || typeof parsed.provider !== 'string' || !parsed.tables || typeof parsed.tables !== 'object') {
            return undefined;
        }
        const entries = Object.values(parsed.tables);
        const totalRows = entries.reduce((sum, table) => sum + (typeof table?.rowCount === 'number' ? table.rowCount : 0), 0);
        const truncatedTables = entries.filter(table => table?.truncated).map(table => table.table);
        return {
            provider: parsed.provider,
            action: (parsed.action ?? 'dump'),
            tableCount: entries.length,
            totalRows,
            truncatedTables,
        };
    }
    catch {
        return undefined;
    }
}
/**
 * Lists saved logical JSON / gzip snapshot files inside `<rootDir>/.an5/snapshots/`, newest first.
 * When `provider` is passed, only snapshots belonging to that provider are returned.
 */
function listDataSnapshots(rootDir = process.cwd(), provider) {
    const snapDir = path_1.default.join(rootDir, '.an5', 'snapshots');
    if (!fs_1.default.existsSync(snapDir) || !fs_1.default.statSync(snapDir).isDirectory()) {
        return [];
    }
    const names = fs_1.default
        .readdirSync(snapDir)
        .filter(isDataSnapshotFileName)
        .sort((a, b) => extractSnapshotSortKey(b).localeCompare(extractSnapshotSortKey(a)));
    const entries = [];
    for (const fileName of names) {
        const fullPath = path_1.default.join(snapDir, fileName);
        const stat = fs_1.default.statSync(fullPath);
        if (!stat.isFile())
            continue;
        const summary = summarizeSnapshotFile(fullPath);
        if (provider && summary?.provider !== provider)
            continue;
        entries.push({
            fileName,
            relativePath: path_1.default.relative(rootDir, fullPath),
            fullPath,
            sizeBytes: stat.size,
            modifiedAt: stat.mtime.toISOString(),
            ...(isCompressedSnapshotFile(fileName) ? { compressed: true } : {}),
            ...(summary ? summary : {}),
        });
    }
    return entries;
}
/**
 * Safely reads and validates a logical JSON or `.json.gz` snapshot file by filename only (rejecting path traversal).
 */
function readDataSnapshot(fileName, rootDir = process.cwd()) {
    const trimmed = fileName.trim();
    if (!trimmed ||
        trimmed.startsWith('-') ||
        trimmed.includes('/') ||
        trimmed.includes('\\') ||
        trimmed.includes('..') ||
        (!trimmed.endsWith('.json') && !trimmed.endsWith('.json.gz'))) {
        throw new Error('Data snapshot name must be a .json or .json.gz filename inside .an5/snapshots without path separators.');
    }
    const snapDir = path_1.default.join(rootDir, '.an5', 'snapshots');
    const fullPath = path_1.default.join(snapDir, trimmed);
    if (!fs_1.default.existsSync(fullPath) || !fs_1.default.statSync(fullPath).isFile()) {
        throw new Error(`Data snapshot not found in .an5/snapshots: ${trimmed}`);
    }
    const parsed = JSON.parse(readSnapshotJsonText(fullPath));
    if (!parsed || parsed.version !== 1 || typeof parsed.provider !== 'string' || !parsed.tables || typeof parsed.tables !== 'object') {
        throw new Error(`Invalid AN5 logical data snapshot file: ${trimmed}`);
    }
    return parsed;
}
/**
 * Resolves either a named `.json` snapshot inside `.an5/snapshots/` or the newest
 * logical snapshot belonging to `provider`.
 */
function resolveDataSnapshot(provider, snapshotName, rootDir = process.cwd()) {
    const providerLabel = field_types_1.PROVIDER_LABELS[provider] ?? provider;
    const entries = listDataSnapshots(rootDir, provider);
    if (snapshotName === undefined) {
        const latest = entries[0];
        if (!latest) {
            throw new Error(`No logical data snapshots found for ${providerLabel} in .an5/snapshots.`);
        }
        return {
            entry: latest,
            snapshot: readDataSnapshot(latest.fileName, rootDir),
        };
    }
    const parsed = readDataSnapshot(snapshotName, rootDir);
    if (parsed.provider !== provider) {
        const snapshotLabel = field_types_1.PROVIDER_LABELS[parsed.provider] ?? parsed.provider;
        throw new Error(`Snapshot "${snapshotName.trim()}" targets ${snapshotLabel}, not ${providerLabel}.`);
    }
    const matched = entries.find(entry => entry.fileName === snapshotName.trim());
    const fullPath = path_1.default.join(rootDir, '.an5', 'snapshots', snapshotName.trim());
    const stat = fs_1.default.statSync(fullPath);
    const entry = matched ?? {
        fileName: snapshotName.trim(),
        relativePath: path_1.default.relative(rootDir, fullPath),
        fullPath,
        sizeBytes: stat.size,
        modifiedAt: stat.mtime.toISOString(),
        ...(isCompressedSnapshotFile(snapshotName.trim()) ? { compressed: true } : {}),
        provider: parsed.provider,
        action: parsed.action,
        tableCount: Object.keys(parsed.tables).length,
        totalRows: Object.values(parsed.tables).reduce((sum, table) => sum + table.rowCount, 0),
        truncatedTables: Object.values(parsed.tables).filter(t => t.truncated).map(t => t.table),
    };
    return { entry, snapshot: parsed };
}
async function confirmLogicalRestore(options) {
    const log = options.log ?? ((msg) => console.log(msg));
    const providerLabel = field_types_1.PROVIDER_LABELS[options.provider] ?? options.provider;
    log(`⚠️  Restoring ${options.snapshotName} on ${providerLabel} will replace all existing rows in ${options.tableCount} table(s).`);
    if (options.truncatedTables.length > 0) {
        log(`⚠️  Warning: snapshot tables marked truncated (${options.truncatedTables.join(', ')}) contain only a bounded subset of rows.`);
    }
    if (options.yes) {
        log('✅ Proceeding with logical data restore (--yes).');
        return true;
    }
    const interactive = options.isInteractive ?? Boolean(process.stdin?.isTTY && process.stdout?.isTTY);
    if (!interactive) {
        log('ℹ️ Non-interactive session detected; proceeding with logical restore (pass --yes / -y to acknowledge explicitly).');
        return true;
    }
    const ask = options.prompt ?? defaultTerminalPrompt;
    try {
        const answer = await ask(`Replace rows in ${options.tableCount} ${providerLabel} table(s) from ${options.snapshotName}? Type "yes" or "y" to continue: `);
        const normalized = answer.trim().toLowerCase();
        return normalized === 'y' || normalized === 'yes';
    }
    catch {
        return false;
    }
}
async function tableHasIdentityColumnMssql(db, tableName) {
    const rows = await db.query(`SELECT COUNT(*) AS count FROM sys.identity_columns WHERE object_id = OBJECT_ID(${sqlStringLiteral(tableName)})`);
    return Number(rows[0]?.count ?? 0) > 0;
}
/**
 * Restores rows from a logical JSON snapshot back into the target database, ordering
 * deletes child-first and inserts parent-first to satisfy foreign-key constraints, saving a
 * pre-restore backup unless `skipSnapshot` is set, and executing inside a transaction when available.
 */
async function restoreDataSnapshot(options) {
    const rootDir = options.rootDir ?? process.cwd();
    const log = options.log ?? options.db.log ?? (() => undefined);
    const { entry, snapshot } = resolveDataSnapshot(options.provider, options.snapshotName, rootDir);
    const tableEntries = Object.values(snapshot.tables);
    const skippedTables = tableEntries.filter(t => t.skipped).map(t => t.table);
    const activeTables = tableEntries.filter(t => !t.skipped);
    const activeNames = activeTables.map(t => t.table);
    const truncatedTables = activeTables.filter(t => t.truncated).map(t => t.table);
    const totalRows = activeTables.reduce((sum, table) => sum + table.rows.length, 0);
    if (options.dryRun) {
        return {
            dryRun: true,
            provider: options.provider,
            snapshot: entry,
            tablesToRestore: activeNames,
            skippedTables,
            truncatedTables,
            totalRows,
            restoredRows: 0,
        };
    }
    if (activeNames.length === 0) {
        return {
            dryRun: false,
            provider: options.provider,
            snapshot: entry,
            tablesToRestore: [],
            skippedTables,
            truncatedTables: [],
            totalRows: 0,
            restoredRows: 0,
        };
    }
    const confirmed = await confirmLogicalRestore({
        provider: options.provider,
        snapshotName: entry.fileName,
        tableCount: activeNames.length,
        truncatedTables,
        yes: options.yes,
        isInteractive: options.isInteractive,
        prompt: options.prompt,
        log,
    });
    if (!confirmed) {
        return {
            dryRun: false,
            aborted: true,
            provider: options.provider,
            snapshot: entry,
            tablesToRestore: activeNames,
            skippedTables,
            truncatedTables,
            totalRows,
            restoredRows: 0,
        };
    }
    const cleanupDb = {
        query: (sql) => options.db.query(sql),
        execute: async (sql) => {
            await options.db.execute(sql);
        },
        log,
    };
    const defaultSchema = await (0, cleanup_core_1.resolveDefaultSchema)(options.provider, cleanupDb);
    const fkEdges = await (0, cleanup_core_1.listForeignKeyEdges)(options.provider, cleanupDb, activeNames);
    const deleteOrder = (0, cleanup_core_1.orderTablesForDrop)(activeNames, fkEdges, defaultSchema);
    const insertOrder = [...deleteOrder].reverse();
    let backupRelativePath;
    if (!options.skipSnapshot) {
        const backup = await snapshotDatabaseTables({
            provider: options.provider,
            action: 'restore',
            tables: activeNames,
            queryRows: (sql) => options.db.query(sql),
            rootDir,
            pageSize: options.pageSize,
            maxRowsPerTable: null,
            maxSnapshots: options.maxSnapshots,
            compress: options.compress ?? entry.compressed,
        });
        backupRelativePath = backup.relativePath;
    }
    const dialect = (0, dialect_1.dialectFor)(options.provider);
    const tableMap = new Map(activeTables.map(item => [item.table, item]));
    const runRestoreWork = async (txDb) => {
        for (const tableName of deleteOrder) {
            const quotedTable = quoteQualifiedTableName(tableName, options.provider);
            await txDb.execute(`DELETE FROM ${quotedTable}`);
        }
        let restoredRows = 0;
        for (const tableName of insertOrder) {
            const tableSnap = tableMap.get(tableName);
            if (!tableSnap || tableSnap.rows.length === 0)
                continue;
            const quotedTable = quoteQualifiedTableName(tableName, options.provider);
            const useIdentityInsert = options.provider === 'mssql' && (await tableHasIdentityColumnMssql(txDb, tableName));
            if (useIdentityInsert) {
                await txDb.execute(`SET IDENTITY_INSERT ${quotedTable} ON`);
            }
            try {
                for (const row of tableSnap.rows) {
                    const cols = Object.keys(row);
                    if (cols.length === 0)
                        continue;
                    const quotedCols = cols.map(col => dialect.quote(col)).join(', ');
                    const placeholders = cols.map((_, idx) => `@p_${idx}`).join(', ');
                    const params = cols.map(col => decodeSnapshotValue(row[col]));
                    await txDb.execute(`INSERT INTO ${quotedTable} (${quotedCols}) VALUES (${placeholders})`, ...params);
                    restoredRows += 1;
                }
            }
            finally {
                if (useIdentityInsert) {
                    await txDb.execute(`SET IDENTITY_INSERT ${quotedTable} OFF`);
                }
            }
        }
        return restoredRows;
    };
    const restoredRows = options.db.withTransaction
        ? await options.db.withTransaction(runRestoreWork)
        : await runRestoreWork(options.db);
    return {
        dryRun: false,
        provider: options.provider,
        snapshot: entry,
        tablesToRestore: insertOrder,
        skippedTables,
        truncatedTables,
        totalRows,
        restoredRows,
        backupRelativePath,
    };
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
        log('💡 Note: File-based .an5/snapshots/*.bak backups apply only to SQLite; use db:snapshot create / db:restore for full logical JSON backups.');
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
