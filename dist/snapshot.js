"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.adapterToRestoreDb = adapterToRestoreDb;
require("dotenv/config");
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const adapters_1 = require("@an5/adapters");
const cleanup_core_1 = require("./cleanup-core");
const data_snapshot_1 = require("./data-snapshot");
const config_1 = require("./generator/src/config");
const field_types_1 = require("./generator/src/field-types");
const sqlite_snapshot_1 = require("./sqlite-snapshot");
const rootDir = process.cwd();
async function checkpointSqliteWalIfOpenable(connectionString) {
    const adapter = new adapters_1.An5Adapter({ connectionString });
    try {
        await adapter.$connect();
        await adapter.$executeRawUnsafe('PRAGMA wal_checkpoint(TRUNCATE)').catch(() => undefined);
    }
    finally {
        await adapter.$disconnect().catch(() => undefined);
    }
}
function toParamRecord(values) {
    if (values.length === 0)
        return undefined;
    const params = {};
    values.forEach((value, index) => {
        params[`p_${index}`] = value;
    });
    return params;
}
function adapterToRestoreDb(adapter) {
    return {
        query: (sql, ...values) => adapter.$queryRawUnsafe(sql, ...values),
        execute: (sql, ...values) => adapter.$executeRawUnsafe(sql, ...values),
        withTransaction: (fn) => adapter.$transaction((tx) => fn({
            query: (sql, ...values) => tx.exec(sql, toParamRecord(values)),
            execute: (sql, ...values) => tx._executeRaw(sql, toParamRecord(values)),
        })),
        log: (msg) => console.log(msg),
    };
}
async function runLogicalSnapshotCommand(provider, connectionString, options) {
    const providerLabel = field_types_1.PROVIDER_LABELS[provider] ?? provider;
    if (options.action === 'list') {
        const snapshots = await (0, data_snapshot_1.listDataSnapshotsAsync)(rootDir, provider);
        if (snapshots.length === 0) {
            console.log(`ℹ️  No logical data snapshots found for ${providerLabel} in .an5/snapshots.`);
            return;
        }
        console.log(`💾 Logical data snapshots for ${providerLabel} (newest first):`);
        snapshots.forEach((entry, index) => {
            const marker = index === 0 ? ' (latest)' : '';
            const metaParts = [];
            if (entry.action)
                metaParts.push(entry.action);
            if (typeof entry.tableCount === 'number' && typeof entry.totalRows === 'number') {
                metaParts.push(`${entry.tableCount} table(s), ${entry.totalRows} row(s)`);
            }
            if (entry.truncatedTables && entry.truncatedTables.length > 0) {
                metaParts.push(`truncated: ${entry.truncatedTables.join(', ')}`);
            }
            if (entry.compressed)
                metaParts.push('gzip');
            metaParts.push(`${entry.sizeBytes} bytes`, entry.modifiedAt);
            console.log(`   - ${entry.fileName} (${metaParts.join(', ')})${marker}`);
        });
        return;
    }
    const adapter = new adapters_1.An5Adapter({ connectionString });
    try {
        await adapter.$connect();
        const restoreDb = adapterToRestoreDb(adapter);
        if (options.action === 'create') {
            let targetTables = options.tables;
            if (!targetTables || targetTables.length === 0) {
                const cleanupDb = {
                    query: (sql) => adapter.$queryRawUnsafe(sql),
                    execute: async (sql) => {
                        await adapter.$executeRawUnsafe(sql);
                    },
                    log: (msg) => console.log(msg),
                };
                const objects = await (0, cleanup_core_1.listDatabaseObjects)(provider, cleanupDb);
                targetTables = objects.tables;
            }
            if (targetTables.length === 0) {
                console.log(`ℹ️  No user tables found in ${providerLabel} database; nothing to snapshot.`);
                return;
            }
            const result = await (0, data_snapshot_1.snapshotDatabaseTables)({
                provider,
                action: 'dump',
                tables: targetTables,
                queryRows: (sql) => adapter.$queryRawUnsafe(sql),
                rootDir,
                pageSize: options.pageSize,
                maxRowsPerTable: options.maxRows ?? null,
                compress: options.compress,
            });
            const truncatedNote = result.truncatedTables.length > 0
                ? ` (truncated at --max-rows for: ${result.truncatedTables.join(', ')})`
                : '';
            console.log(`💾 Saved logical ${providerLabel} data snapshot (${result.tableCount} table(s), ${result.totalRows} row(s)): ${result.relativePath}${truncatedNote}`);
            return;
        }
        if (options.preview) {
            const preview = await (0, data_snapshot_1.restoreDataSnapshot)({
                provider,
                db: restoreDb,
                snapshotName: options.snapshotName,
                rootDir,
                dryRun: true,
                skipSnapshot: options.skipSnapshot,
            });
            console.log(`🔍 Preview: would restore ${preview.tablesToRestore.length} ${providerLabel} table(s) (${preview.totalRows} row(s)) from ${preview.snapshot.relativePath}.`);
            if (preview.tablesToRestore.length > 0) {
                console.log(`   Tables: ${preview.tablesToRestore.join(', ')}`);
            }
            if (preview.skippedTables.length > 0) {
                console.log(`   Skipped tables in snapshot (left untouched): ${preview.skippedTables.join(', ')}`);
            }
            if (preview.truncatedTables.length > 0) {
                console.log(`   ⚠️  Snapshot contains truncated tables: ${preview.truncatedTables.join(', ')}`);
            }
            if (!options.skipSnapshot && preview.tablesToRestore.length > 0) {
                console.log('   A pre-restore logical JSON backup would be saved before replacing table rows.');
            }
            console.log('✅ Dry-run preview complete (no rows modified).');
            return;
        }
        const result = await (0, data_snapshot_1.restoreDataSnapshot)({
            provider,
            db: restoreDb,
            snapshotName: options.snapshotName,
            rootDir,
            dryRun: false,
            skipSnapshot: options.skipSnapshot,
            yes: options.yes,
            pageSize: options.pageSize,
        });
        if (result.aborted) {
            throw new Error(`Aborted logical data restore on ${providerLabel}.`);
        }
        if (result.backupRelativePath) {
            console.log(`💾 Saved pre-restore logical ${providerLabel} backup: ${result.backupRelativePath}`);
        }
        console.log(`✅ Restored ${result.restoredRows} row(s) across ${result.tablesToRestore.length} ${providerLabel} table(s) from ${result.snapshot.relativePath}.`);
    }
    finally {
        await adapter.$disconnect().catch(() => undefined);
    }
}
async function run() {
    const options = (0, sqlite_snapshot_1.parseSnapshotOptions)(process.argv.slice(2));
    const { config } = (0, config_1.loadConfig)();
    const provider = (0, config_1.providerFromConfig)(config, process.env);
    if (provider === 'googlesheets') {
        throw new Error('db:snapshot does not support Google Sheets.');
    }
    const connStr = (0, config_1.resolveConnectionString)(config, process.env, 'db:snapshot');
    if (provider !== 'sqlite') {
        await runLogicalSnapshotCommand(provider, connStr, options);
        return;
    }
    if (options.tables || options.maxRows !== undefined || options.pageSize !== undefined || options.compress) {
        throw new Error('Options --tables, --page-size, --max-rows, and --compress apply only to logical JSON snapshots on non-SQLite databases.');
    }
    const dbPath = (0, sqlite_snapshot_1.resolveSqliteFilePath)(connStr, rootDir);
    if (!dbPath) {
        throw new Error('db:snapshot does not support in-memory SQLite databases (:memory:).');
    }
    const targetRel = path_1.default.relative(rootDir, dbPath) || path_1.default.basename(dbPath);
    if (options.action === 'list') {
        const snapshots = (0, sqlite_snapshot_1.listSqliteSnapshots)(connStr, rootDir);
        if (snapshots.length === 0) {
            console.log(`ℹ️  No SQLite snapshots found for ${targetRel} in .an5/snapshots.`);
            return;
        }
        console.log(`💾 SQLite snapshots for ${targetRel} (newest first):`);
        snapshots.forEach((entry, index) => {
            const marker = index === 0 ? ' (latest)' : '';
            console.log(`   - ${entry.fileName} (${entry.sizeBytes} bytes, ${entry.modifiedAt})${marker}`);
        });
        return;
    }
    if (options.action === 'create') {
        if (!fs_1.default.existsSync(dbPath) || !fs_1.default.statSync(dbPath).isFile()) {
            throw new Error(`SQLite database file not found at ${targetRel}.`);
        }
        await checkpointSqliteWalIfOpenable(connStr);
        const created = (0, sqlite_snapshot_1.snapshotSqliteIfNeeded)(connStr, { rootDir });
        if (!created) {
            throw new Error(`Could not create SQLite snapshot for ${targetRel}.`);
        }
        console.log(`💾 Saved SQLite snapshot: ${created}`);
        return;
    }
    if (!options.preview && fs_1.default.existsSync(dbPath) && fs_1.default.statSync(dbPath).isFile()) {
        await checkpointSqliteWalIfOpenable(connStr);
    }
    const result = (0, sqlite_snapshot_1.restoreSqliteSnapshot)(connStr, {
        dryRun: options.preview,
        skipSnapshot: options.skipSnapshot,
        snapshotName: options.snapshotName,
        rootDir,
    });
    if (result.dryRun) {
        console.log(`🔍 Preview: would restore ${result.targetRelativePath} from ${result.snapshot.relativePath} (${result.snapshot.sizeBytes} bytes).`);
        if (fs_1.default.existsSync(result.targetPath) && !options.skipSnapshot) {
            console.log('   A pre-restore safety snapshot would be saved before overwriting.');
        }
        if (result.removedSidecars.length > 0) {
            console.log(`   Would remove SQLite sidecars: ${result.removedSidecars.join(', ')}`);
        }
        console.log('✅ Dry-run preview complete (no files modified).');
        return;
    }
    if (result.backupRelativePath) {
        console.log(`💾 Saved pre-restore SQLite snapshot: ${result.backupRelativePath}`);
    }
    if (result.removedSidecars.length > 0) {
        console.log(`🧹 Removed stale SQLite sidecars: ${result.removedSidecars.join(', ')}`);
    }
    console.log(`✅ Restored SQLite database ${result.targetRelativePath} from ${result.snapshot.relativePath}.`);
}
if (require.main === module) {
    run()
        .then(() => {
        process.exit(0);
    })
        .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`❌ Snapshot command failed: ${msg}`);
        process.exit(1);
    });
}
