import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { An5Adapter } from '@an5/adapters';
import { listDatabaseObjects, type CleanupDatabase } from './cleanup-core';
import {
  listDataSnapshotsAsync,
  restoreDataSnapshot,
  snapshotDatabaseTables,
  type DataRestoreDatabase,
} from './data-snapshot';
import { loadConfig, providerFromConfig, resolveConnectionString } from './generator/src/config';
import { PROVIDER_LABELS, type Provider } from './generator/src/field-types';
import {
  listSqliteSnapshots,
  parseSnapshotOptions,
  resolveSqliteFilePath,
  restoreSqliteSnapshot,
  snapshotSqliteIfNeeded,
  type SnapshotOptions,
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

function toParamRecord(values: readonly unknown[]): Record<string, unknown> | undefined {
  if (values.length === 0) return undefined;
  const params: Record<string, unknown> = {};
  values.forEach((value, index) => {
    params[`p_${index}`] = value;
  });
  return params;
}

export function adapterToRestoreDb(adapter: Pick<An5Adapter, '$queryRawUnsafe' | '$executeRawUnsafe' | '$transaction'>): DataRestoreDatabase {
  return {
    query: <T = Record<string, unknown>>(sql: string, ...values: unknown[]) =>
      adapter.$queryRawUnsafe<T>(sql, ...values),
    execute: (sql: string, ...values: unknown[]) => adapter.$executeRawUnsafe(sql, ...values),
    withTransaction: (fn) =>
      adapter.$transaction((tx) =>
        fn({
          query: <T = Record<string, unknown>>(sql: string, ...values: unknown[]) =>
            tx.exec<T>(sql, toParamRecord(values)),
          execute: (sql: string, ...values: unknown[]) =>
            tx._executeRaw(sql, toParamRecord(values)),
        }),
      ),
    log: (msg: string) => console.log(msg),
  };
}

async function runLogicalSnapshotCommand(
  provider: Provider,
  connectionString: string,
  options: SnapshotOptions,
): Promise<void> {
  const providerLabel = PROVIDER_LABELS[provider] ?? provider;

  if (options.action === 'list') {
    const snapshots = await listDataSnapshotsAsync(rootDir, provider);
    if (snapshots.length === 0) {
      console.log(`ℹ️  No logical data snapshots found for ${providerLabel} in .an5/snapshots.`);
      return;
    }
    console.log(`💾 Logical data snapshots for ${providerLabel} (newest first):`);
    snapshots.forEach((entry, index) => {
      const marker = index === 0 ? ' (latest)' : '';
      const metaParts: string[] = [];
      if (entry.action) metaParts.push(entry.action);
      if (typeof entry.tableCount === 'number' && typeof entry.totalRows === 'number') {
        metaParts.push(`${entry.tableCount} table(s), ${entry.totalRows} row(s)`);
      }
      if (entry.truncatedTables && entry.truncatedTables.length > 0) {
        metaParts.push(`truncated: ${entry.truncatedTables.join(', ')}`);
      }
      if (entry.compressed) metaParts.push('gzip');
      metaParts.push(`${entry.sizeBytes} bytes`, entry.modifiedAt);
      console.log(`   - ${entry.fileName} (${metaParts.join(', ')})${marker}`);
    });
    return;
  }

  const adapter = new An5Adapter({ connectionString });
  try {
    await adapter.$connect();
    const restoreDb = adapterToRestoreDb(adapter);

    if (options.action === 'create') {
      let targetTables = options.tables;
      if (!targetTables || targetTables.length === 0) {
        const cleanupDb: CleanupDatabase = {
          query: <T = Record<string, unknown>>(sql: string) => adapter.$queryRawUnsafe<T>(sql),
          execute: async (sql: string) => {
            await adapter.$executeRawUnsafe(sql);
          },
          log: (msg: string) => console.log(msg),
        };
        const objects = await listDatabaseObjects(provider, cleanupDb);
        targetTables = objects.tables;
      }

      if (targetTables.length === 0) {
        console.log(`ℹ️  No user tables found in ${providerLabel} database; nothing to snapshot.`);
        return;
      }

      const result = await snapshotDatabaseTables({
        provider,
        action: 'dump',
        tables: targetTables,
        queryRows: (sql) => adapter.$queryRawUnsafe<Record<string, unknown>>(sql),
        rootDir,
        pageSize: options.pageSize,
        maxRowsPerTable: options.maxRows ?? null,
        compress: options.compress,
      });

      const truncatedNote = result.truncatedTables.length > 0
        ? ` (truncated at --max-rows for: ${result.truncatedTables.join(', ')})`
        : '';
      console.log(
        `💾 Saved logical ${providerLabel} data snapshot (${result.tableCount} table(s), ${result.totalRows} row(s)): ${result.relativePath}${truncatedNote}`,
      );
      return;
    }

    if (options.preview) {
      const preview = await restoreDataSnapshot({
        provider,
        db: restoreDb,
        snapshotName: options.snapshotName,
        rootDir,
        dryRun: true,
        skipSnapshot: options.skipSnapshot,
      });
      console.log(
        `🔍 Preview: would restore ${preview.tablesToRestore.length} ${providerLabel} table(s) (${preview.totalRows} row(s)) from ${preview.snapshot.relativePath}.`,
      );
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

    const result = await restoreDataSnapshot({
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
    console.log(
      `✅ Restored ${result.restoredRows} row(s) across ${result.tablesToRestore.length} ${providerLabel} table(s) from ${result.snapshot.relativePath}.`,
    );
  } finally {
    await adapter.$disconnect().catch(() => undefined);
  }
}

async function run(): Promise<void> {
  const options = parseSnapshotOptions(process.argv.slice(2));
  const { config } = loadConfig();
  const provider = providerFromConfig(config, process.env);
  if (provider === 'googlesheets') {
    throw new Error('db:snapshot does not support Google Sheets.');
  }
  const connStr = resolveConnectionString(config, process.env, 'db:snapshot');

  if (provider !== 'sqlite') {
    await runLogicalSnapshotCommand(provider, connStr, options);
    return;
  }

  if (options.tables || options.maxRows !== undefined || options.pageSize !== undefined || options.compress) {
    throw new Error(
      'Options --tables, --page-size, --max-rows, and --compress apply only to logical JSON snapshots on non-SQLite databases.',
    );
  }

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
