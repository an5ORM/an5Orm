import "dotenv/config";
import fs from "fs";
import path from "path";
import { An5Adapter } from "@an5/adapters";
import { executeCleanup, parseCleanupOptions } from "./cleanup-core";
import { loadConfig, providerFromConfig, resolveConnectionString } from "./generator/src/config";
import { PROVIDER_LABELS, Provider } from "./generator/src/field-types";
import { cleanupProviderError } from "./provider-support";
import { snapshotSqliteIfNeeded } from "./sqlite-snapshot";

const rootDir = process.cwd();
const { config, outputs } = loadConfig();
const schemaDir = outputs.schemaDir;

let _adapter: An5Adapter | null = null;
async function getDb(): Promise<An5Adapter> {
  if (!_adapter) {
    _adapter = new An5Adapter({ connectionString: resolveConnectionString(config, process.env, "db:cleanup") });
    await _adapter.$connect();
  }
  return _adapter;
}

function refuseUnsupportedCleanupProvider(provider: Provider, command: string): void {
  const message = cleanupProviderError(provider, command);
  if (message === null) return;
  console.error(message);
  process.exit(1);
}

function loadSchemaText(): string {
  if (fs.existsSync(schemaDir)) {
    const files = fs.readdirSync(schemaDir).filter((f) => f.endsWith(".an5")).sort();
    if (files.length === 0) {
      throw new Error(`No .an5 schema files found in ${schemaDir}.`);
    }
    return files.map((file) => fs.readFileSync(path.join(schemaDir, file), "utf8")).join("\n");
  }

  const schemaPath = path.join(__dirname, "schema.an5");
  if (fs.existsSync(schemaPath)) {
    return fs.readFileSync(schemaPath, "utf8");
  }

  throw new Error(`No schema found in ${schemaDir} or schema.an5.`);
}

async function cleanup() {
  const options = parseCleanupOptions(process.argv.slice(2));
  const provider = providerFromConfig(config, process.env);
  refuseUnsupportedCleanupProvider(provider, "db:cleanup");

  const schemaText = loadSchemaText();

  console.log(
    options.preview
      ? `🔍 Previewing database cleanup (${PROVIDER_LABELS[provider]})...`
      : `🧹 Starting database cleanup (${PROVIDER_LABELS[provider]})...`,
  );

  const connStr = resolveConnectionString(config, process.env, "db:cleanup");
  const db = await getDb();
  const result = await executeCleanup(
    schemaText,
    provider,
    {
      query: async <T = Record<string, unknown>>(sql: string) => db.$queryRawUnsafe<T>(sql),
      execute: async (sql: string) => {
        await db.$executeRawUnsafe(sql);
      },
      log: (message) => console.log(message),
    },
    {
      ...options,
      beforeMutate: async () => {
        if (options.skipSnapshot) return;
        if (provider === "sqlite") {
          await db.$executeRawUnsafe("PRAGMA wal_checkpoint(TRUNCATE)").catch(() => undefined);
        }
        const snapshotRel = snapshotSqliteIfNeeded(connStr, {
          dryRun: options.preview,
          skipSnapshot: options.skipSnapshot,
          rootDir,
        });
        if (snapshotRel) {
          console.log(`💾 Saved SQLite snapshot: ${snapshotRel}`);
        }
      },
    },
  );

  console.log("Valid tables from schema:", result.validTables);
  console.log("Valid views from schema:", result.validViews);

  if (result.viewsToDrop.length === 0 && result.tablesToDrop.length === 0) {
    console.log("✅ No extra tables or views found. Database is clean.");
    return;
  }

  if (options.preview) {
    console.log(
      `✅ Preview complete (${result.viewsToDrop.length} view(s), ${result.foreignKeysToDrop.length} foreign key(s), ${result.tablesToDrop.length} table(s) would be dropped).`,
    );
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
