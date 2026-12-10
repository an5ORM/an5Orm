"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
require("dotenv/config");
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const adapters_1 = require("@an5/adapters");
const cleanup_core_1 = require("./cleanup-core");
const config_1 = require("./generator/src/config");
const field_types_1 = require("./generator/src/field-types");
const provider_support_1 = require("./provider-support");
const sqlite_snapshot_1 = require("./sqlite-snapshot");
const rootDir = process.cwd();
const { config, outputs } = (0, config_1.loadConfig)();
const schemaDir = outputs.schemaDir;
let _adapter = null;
async function getDb() {
    if (!_adapter) {
        _adapter = new adapters_1.An5Adapter({ connectionString: (0, config_1.resolveConnectionString)(config, process.env, "db:cleanup") });
        await _adapter.$connect();
    }
    return _adapter;
}
function refuseUnsupportedCleanupProvider(provider, command) {
    const message = (0, provider_support_1.cleanupProviderError)(provider, command);
    if (message === null)
        return;
    console.error(message);
    process.exit(1);
}
function loadSchemaText() {
    if (fs_1.default.existsSync(schemaDir)) {
        const files = fs_1.default.readdirSync(schemaDir).filter((f) => f.endsWith(".an5")).sort();
        if (files.length === 0) {
            throw new Error(`No .an5 schema files found in ${schemaDir}.`);
        }
        return files.map((file) => fs_1.default.readFileSync(path_1.default.join(schemaDir, file), "utf8")).join("\n");
    }
    const schemaPath = path_1.default.join(__dirname, "schema.an5");
    if (fs_1.default.existsSync(schemaPath)) {
        return fs_1.default.readFileSync(schemaPath, "utf8");
    }
    throw new Error(`No schema found in ${schemaDir} or schema.an5.`);
}
async function cleanup() {
    const options = (0, cleanup_core_1.parseCleanupOptions)(process.argv.slice(2));
    const provider = (0, config_1.providerFromConfig)(config, process.env);
    refuseUnsupportedCleanupProvider(provider, "db:cleanup");
    const schemaText = loadSchemaText();
    console.log(options.preview
        ? `🔍 Previewing database cleanup (${field_types_1.PROVIDER_LABELS[provider]})...`
        : `🧹 Starting database cleanup (${field_types_1.PROVIDER_LABELS[provider]})...`);
    const connStr = (0, config_1.resolveConnectionString)(config, process.env, "db:cleanup");
    const db = await getDb();
    const result = await (0, cleanup_core_1.executeCleanup)(schemaText, provider, {
        query: async (sql) => db.$queryRawUnsafe(sql),
        execute: async (sql) => {
            await db.$executeRawUnsafe(sql);
        },
        log: (message) => console.log(message),
    }, {
        ...options,
        beforeMutate: async () => {
            if (options.skipSnapshot)
                return;
            if (provider === "sqlite") {
                await db.$executeRawUnsafe("PRAGMA wal_checkpoint(TRUNCATE)").catch(() => undefined);
            }
            const snapshotRel = (0, sqlite_snapshot_1.snapshotSqliteIfNeeded)(connStr, {
                dryRun: options.preview,
                skipSnapshot: options.skipSnapshot,
                rootDir,
            });
            if (snapshotRel) {
                console.log(`💾 Saved SQLite snapshot: ${snapshotRel}`);
            }
        },
    });
    console.log("Valid tables from schema:", result.validTables);
    console.log("Valid views from schema:", result.validViews);
    if (result.viewsToDrop.length === 0 && result.tablesToDrop.length === 0) {
        console.log("✅ No extra tables or views found. Database is clean.");
        return;
    }
    if (options.preview) {
        console.log(`✅ Preview complete (${result.viewsToDrop.length} view(s), ${result.foreignKeysToDrop.length} foreign key(s), ${result.tablesToDrop.length} table(s) would be dropped).`);
        return;
    }
    if (result.failedDrops.length > 0) {
        throw new Error(`Failed to drop ${result.failedDrops.length} database object(s).`);
    }
    console.log("✅ Cleanup completed.");
}
cleanup()
    .finally(async () => {
    if (_adapter) {
        await _adapter.$disconnect().catch(() => undefined);
    }
})
    .then(() => {
    process.exit(0);
})
    .catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`❌ Cleanup failed: ${msg}`);
    process.exit(1);
});
