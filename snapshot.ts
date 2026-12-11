import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { An5Adapter } from '@an5/adapters';
import { loadConfig, providerFromConfig, resolveConnectionString } from './generator/src/config';
import { PROVIDER_LABELS } from './generator/src/field-types';
import {
  listSqliteSnapshots,
  parseSnapshotOptions,
  resolveSqliteFilePath,
  restoreSqliteSnapshot,
  snapshotSqliteIfNeeded,
} from './sqlite-snapshot';

const rootDir = process.cwd();

async function checkpointSqliteWalIfOpenable(connectionString: string): Promise<void> {
  const adapter = new An5Adapter({ connectionString });
  try {
    await adapter.$connect();
    await adapter.$executeRawUnsafe('PRAGMA wal_checkpoint(TRUNCATE)').catch(() => undefined);
  } finally {
    await adapter.$disconnect().catch(() => undefined);
  }
}

async function run(): Promise<void> {
  const options = parseSnapshotOptions(process.argv.slice(2));
  const { config } = loadConfig();
  const provider = providerFromConfig(config, process.env);
  if (provider !== 'sqlite') {
    throw new Error(
      `db:snapshot only supports file-backed SQLite databases (current provider: ${PROVIDER_LABELS[provider]}).`,
    );
  }

  const connStr = resolveConnectionString(config, process.env, 'db:snapshot');
  const dbPath = resolveSqliteFilePath(connStr, rootDir);
  if (!dbPath) {
    throw new Error('db:snapshot does not support in-memory SQLite databases (:memory:).');
  }

  const targetRel = path.relative(rootDir, dbPath) || path.basename(dbPath);

  if (options.action === 'list') {
    const snapshots = listSqliteSnapshots(connStr, rootDir);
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
    if (!fs.existsSync(dbPath) || !fs.statSync(dbPath).isFile()) {
      throw new Error(`SQLite database file not found at ${targetRel}.`);
    }
    await checkpointSqliteWalIfOpenable(connStr);
    const created = snapshotSqliteIfNeeded(connStr, { rootDir });
    if (!created) {
      throw new Error(`Could not create SQLite snapshot for ${targetRel}.`);
    }
    console.log(`💾 Saved SQLite snapshot: ${created}`);
    return;
  }

  if (!options.preview && fs.existsSync(dbPath) && fs.statSync(dbPath).isFile()) {
    await checkpointSqliteWalIfOpenable(connStr);
  }

  const result = restoreSqliteSnapshot(connStr, {
    dryRun: options.preview,
    skipSnapshot: options.skipSnapshot,
    snapshotName: options.snapshotName,
    rootDir,
  });

  if (result.dryRun) {
    console.log(
      `🔍 Preview: would restore ${result.targetRelativePath} from ${result.snapshot.relativePath} (${result.snapshot.sizeBytes} bytes).`,
    );
    if (fs.existsSync(result.targetPath) && !options.skipSnapshot) {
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
