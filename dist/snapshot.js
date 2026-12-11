"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
require("dotenv/config");
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const adapters_1 = require("@an5/adapters");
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
async function run() {
    const options = (0, sqlite_snapshot_1.parseSnapshotOptions)(process.argv.slice(2));
    const { config } = (0, config_1.loadConfig)();
    const provider = (0, config_1.providerFromConfig)(config, process.env);
    if (provider !== 'sqlite') {
        throw new Error(`db:snapshot only supports file-backed SQLite databases (current provider: ${field_types_1.PROVIDER_LABELS[provider]}).`);
    }
    const connStr = (0, config_1.resolveConnectionString)(config, process.env, 'db:snapshot');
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
run()
    .then(() => {
    process.exit(0);
})
    .catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`❌ Snapshot command failed: ${msg}`);
    process.exit(1);
});
