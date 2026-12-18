import fs from 'fs';
import path from 'path';
import readline from 'readline/promises';
import type { Writable } from 'stream';
import zlib from 'zlib';
import {
  listForeignKeyEdges,
  orderTablesForDrop,
  resolveDefaultSchema,
  type CleanupDatabase,
} from './cleanup-core';
import { dialectFor } from './generator/src/dialect';
import { PROVIDER_LABELS, Provider } from './generator/src/field-types';
import { MigrationDestructiveGroup } from './migration-core';

export const DEFAULT_MAX_DATA_SNAPSHOTS = 5;
export const DEFAULT_MAX_ROWS_PER_TABLE = 1000;
export const DEFAULT_DUMP_PAGE_SIZE = 500;

export type DataSnapshotAction = 'apply' | 'rollback' | 'dump' | 'restore';

export interface MigrationDataSnapshotTable {
  table: string;
  rowCount: number;
  truncated: boolean;
  rows: Record<string, unknown>[];
  skipped?: boolean | undefined;
  error?: string | undefined;
}

export interface MigrationDataSnapshot {
  version: 1;
  provider: Provider;
  action: DataSnapshotAction;
  createdAt: string;
  migrations: string[];
  maxRowsPerTable: number | null;
  tables: Record<string, MigrationDataSnapshotTable>;
}

export interface DataSnapshotEntry {
  fileName: string;
  relativePath: string;
  fullPath: string;
  sizeBytes: number;
  modifiedAt: string;
  compressed?: boolean | undefined;
  provider?: Provider | undefined;
  action?: DataSnapshotAction | undefined;
  tableCount?: number | undefined;
  totalRows?: number | undefined;
  truncatedTables?: string[] | undefined;
}

export interface SnapshotMigrationTablesOptions {
  provider: Provider;
  action: 'apply' | 'rollback';
  migrations: readonly string[];
  tables: readonly string[];
  queryRows: (sql: string) => Promise<Record<string, unknown>[]>;
  rootDir?: string | undefined;
  maxRowsPerTable?: number | undefined;
  maxSnapshots?: number | undefined;
}

export interface SnapshotMigrationTablesResult {
  relativePath: string;
  fullPath: string;
  tableCount: number;
  totalRows: number;
  truncatedTables: string[];
  compressed?: boolean | undefined;
}

export interface SnapshotDatabaseTablesOptions {
  provider: Provider;
  action?: 'dump' | 'restore' | undefined;
  tables: readonly string[];
  queryRows: (sql: string) => Promise<Record<string, unknown>[]>;
  rootDir?: string | undefined;
  pageSize?: number | undefined;
  maxRowsPerTable?: number | null | undefined;
  maxSnapshots?: number | undefined;
  compress?: boolean | undefined;
}

export interface DataRestoreDatabase {
  query: <T = Record<string, unknown>>(sql: string, ...values: unknown[]) => Promise<readonly T[]>;
  execute: (sql: string, ...values: unknown[]) => Promise<number>;
  withTransaction?: (<T>(fn: (tx: DataRestoreDatabase) => Promise<T>) => Promise<T>) | undefined;
  log?: ((message: string) => void) | undefined;
}

export interface RestoreDataSnapshotOptions {
  provider: Provider;
  db: DataRestoreDatabase;
  snapshotName?: string | undefined;
  rootDir?: string | undefined;
  dryRun?: boolean | undefined;
  skipSnapshot?: boolean | undefined;
  yes?: boolean | undefined;
  isInteractive?: boolean | undefined;
  prompt?: ((question: string) => Promise<string>) | undefined;
  maxSnapshots?: number | undefined;
  pageSize?: number | undefined;
  compress?: boolean | undefined;
  log?: ((message: string) => void) | undefined;
}

export interface RestoreDataSnapshotResult {
  dryRun: boolean;
  aborted?: boolean | undefined;
  provider: Provider;
  snapshot: DataSnapshotEntry;
  tablesToRestore: string[];
  skippedTables: string[];
  truncatedTables: string[];
  totalRows: number;
  restoredRows: number;
  backupRelativePath?: string | undefined;
}

export interface DestructiveConfirmationOptions {
  provider: Provider;
  action: 'apply' | 'rollback';
  groups: readonly MigrationDestructiveGroup[];
  yes?: boolean | undefined;
  isInteractive?: boolean | undefined;
  prompt?: ((question: string) => Promise<string>) | undefined;
  log?: ((message: string) => void) | undefined;
}

function quoteQualifiedTableName(tableName: string, provider: Provider): string {
  const dialect = dialectFor(provider);
  const parts = tableName
    .split('.')
    .map(part => part.trim())
    .filter(Boolean);
  if (parts.length <= 1) {
    return dialect.quote(parts[0] ?? tableName);
  }
  return parts.map(part => dialect.quote(part)).join('.');
}

function sqlStringLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export function isCompressedSnapshotFile(fileName: string): boolean {
  return fileName.endsWith('.json.gz');
}

/**
 * Returns whether a filename follows an AN5 logical JSON/gzip snapshot naming convention.
 */
export function isDataSnapshotFileName(fileName: string): boolean {
  return (
    (fileName.endsWith('.json') || fileName.endsWith('.json.gz')) &&
    (fileName.startsWith('pre-migrate-') ||
      fileName.startsWith('data-dump-') ||
      fileName.startsWith('pre-restore-'))
  );
}

function snapshotGroupPrefix(fileName: string): string {
  if (fileName.startsWith('pre-migrate-')) return 'pre-migrate-';
  if (fileName.startsWith('pre-restore-')) return 'pre-restore-';
  if (fileName.startsWith('data-dump-')) return 'data-dump-';
  return '';
}

function stripSnapshotExtension(fileName: string): string {
  if (fileName.endsWith('.json.gz')) return fileName.slice(0, -8);
  if (fileName.endsWith('.json')) return fileName.slice(0, -5);
  return fileName;
}

function extractSnapshotSortKey(fileName: string): string {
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
export function buildBoundedSelectSql(
  tableName: string,
  provider: Provider,
  maxRows = DEFAULT_MAX_ROWS_PER_TABLE,
): string {
  const limit = Number.isSafeInteger(maxRows) && maxRows > 0 ? maxRows + 1 : DEFAULT_MAX_ROWS_PER_TABLE + 1;
  const quoted = quoteQualifiedTableName(tableName, provider);
  if (provider === 'mssql') {
    return `SELECT TOP (${limit}) * FROM ${quoted}`;
  }
  return `SELECT * FROM ${quoted} LIMIT ${limit}`;
}

/**
 * Builds a dialect-specific paginated SELECT query for streaming/chunked logical table exports.
 */
export function buildPagedSelectSql(
  tableName: string,
  provider: Provider,
  offset: number,
  limit = DEFAULT_DUMP_PAGE_SIZE,
): string {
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

function normalizeSnapshotValue(value: unknown): unknown {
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
    const out: Record<string, unknown> = {};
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
export function decodeSnapshotValue(value: unknown): unknown {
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
    const record = value as Record<string, unknown>;
    if (record.$type === 'bytes' && typeof record.base64 === 'string') {
      return Buffer.from(record.base64, 'base64');
    }
    return JSON.stringify(value);
  }
  return value;
}

function serializeDataSnapshot(snapshot: MigrationDataSnapshot): string {
  const normalized = normalizeSnapshotValue(snapshot);
  return `${JSON.stringify(normalized, null, 2)}\n`;
}

function dedupeTables(tables: readonly string[]): string[] {
  const uniqueTables: string[] = [];
  const seen = new Set<string>();
  for (const table of tables) {
    const trimmed = table.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueTables.push(trimmed);
  }
  return uniqueTables;
}

function allocateSnapshotPath(
  prefix: string,
  ext: '.json' | '.json.gz',
  rootDir: string,
): { snapDir: string; snapPath: string } {
  const snapDir = path.join(rootDir, '.an5', 'snapshots');
  fs.mkdirSync(snapDir, { recursive: true });

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let snapPath = path.join(snapDir, `${prefix}${stamp}${ext}`);
  let seq = 1;
  while (fs.existsSync(snapPath) || fs.existsSync(`${snapPath}.tmp`)) {
    snapPath = path.join(snapDir, `${prefix}${stamp}-${String(seq).padStart(2, '0')}${ext}`);
    seq += 1;
  }
  return { snapDir, snapPath };
}

function pruneOldSnapshots(snapDir: string, fileName: string, maxSnapshots: number): void {
  const groupPrefix = snapshotGroupPrefix(fileName);
  const existing = fs
    .readdirSync(snapDir)
    .filter(file => (groupPrefix ? file.startsWith(groupPrefix) : isDataSnapshotFileName(file)) && isDataSnapshotFileName(file))
    .sort((a, b) => extractSnapshotSortKey(b).localeCompare(extractSnapshotSortKey(a)));
  for (const old of existing.slice(maxSnapshots)) {
    try {
      fs.unlinkSync(path.join(snapDir, old));
    } catch {
      // Ignore cleanup errors for stale logical snapshot files.
    }
  }
}

function writeSnapshotFileWithRetention(
  snapshot: MigrationDataSnapshot,
  prefix: string,
  rootDir: string,
  maxSnapshots: number,
): { relativePath: string; fullPath: string } {
  const { snapDir, snapPath } = allocateSnapshotPath(prefix, '.json', rootDir);
  fs.writeFileSync(snapPath, serializeDataSnapshot(snapshot), 'utf8');
  pruneOldSnapshots(snapDir, path.basename(snapPath), maxSnapshots);

  return {
    relativePath: path.relative(rootDir, snapPath),
    fullPath: snapPath,
  };
}

async function writeChunk(stream: Writable, chunk: string): Promise<void> {
  if (stream.write(chunk, 'utf8')) return;
  await new Promise<void>((resolve, reject) => {
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onError = (err: Error) => {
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

function openSnapshotStream(
  targetPath: string,
  compress: boolean,
): { sink: Writable; finalize: () => Promise<void>; destroy: () => void } {
  const fileStream = fs.createWriteStream(targetPath, { encoding: 'utf8' });
  const gzipStream = compress ? zlib.createGzip({ level: zlib.constants.Z_DEFAULT_COMPRESSION }) : null;
  if (gzipStream) {
    gzipStream.pipe(fileStream);
  }
  const sink: Writable = gzipStream ?? fileStream;

  const finalize = async (): Promise<void> => {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const done = (err?: Error) => {
        if (settled) return;
        settled = true;
        fileStream.off('error', onError);
        gzipStream?.off('error', onError);
        fileStream.off('close', onClose);
        if (err) reject(err);
        else resolve();
      };
      const onError = (err: Error) => done(err);
      const onClose = () => done();
      fileStream.once('error', onError);
      gzipStream?.once('error', onError);
      fileStream.once('close', onClose);
      sink.end();
    });
  };

  const destroy = (): void => {
    gzipStream?.destroy();
    fileStream.destroy();
  };

  return { sink, finalize, destroy };
}

/**
 * Exports a bounded JSON row-data backup for affected tables under `<rootDir>/.an5/snapshots/`
 * before running destructive migration statements on non-SQLite databases.
 */
export async function snapshotMigrationTables(
  options: SnapshotMigrationTablesOptions,
): Promise<SnapshotMigrationTablesResult | undefined> {
  const uniqueTables = dedupeTables(options.tables);
  if (uniqueTables.length === 0) return undefined;

  const rootDir = options.rootDir ?? process.cwd();
  const maxRowsPerTable =
    options.maxRowsPerTable && Number.isSafeInteger(options.maxRowsPerTable) && options.maxRowsPerTable > 0
      ? options.maxRowsPerTable
      : DEFAULT_MAX_ROWS_PER_TABLE;
  const maxSnapshots = options.maxSnapshots && options.maxSnapshots > 0
    ? options.maxSnapshots
    : DEFAULT_MAX_DATA_SNAPSHOTS;

  const tables: Record<string, MigrationDataSnapshotTable> = {};
  const truncatedTables: string[] = [];
  let totalRows = 0;

  for (const table of uniqueTables) {
    const sql = buildBoundedSelectSql(table, options.provider, maxRowsPerTable);
    try {
      const fetched = await options.queryRows(sql);
      const truncated = fetched.length > maxRowsPerTable;
      const rows = truncated ? fetched.slice(0, maxRowsPerTable) : fetched;
      if (truncated) truncatedTables.push(table);
      totalRows += rows.length;
      tables[table] = {
        table,
        rowCount: rows.length,
        truncated,
        rows,
      };
    } catch (err) {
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

  const snapshot: MigrationDataSnapshot = {
    version: 1,
    provider: options.provider,
    action: options.action,
    createdAt: new Date().toISOString(),
    migrations: [...options.migrations],
    maxRowsPerTable,
    tables,
  };
  const written = writeSnapshotFileWithRetention(
    snapshot,
    `pre-migrate-${options.action}-${options.provider}.`,
    rootDir,
    maxSnapshots,
  );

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
export async function snapshotDatabaseTables(
  options: SnapshotDatabaseTablesOptions,
): Promise<SnapshotMigrationTablesResult> {
  const uniqueTables = dedupeTables(options.tables);
  const rootDir = options.rootDir ?? process.cwd();
  const action = options.action ?? 'dump';
  const compress = Boolean(options.compress);
  const pageSize =
    options.pageSize && Number.isSafeInteger(options.pageSize) && options.pageSize > 0
      ? options.pageSize
      : DEFAULT_DUMP_PAGE_SIZE;
  const maxRowsPerTable =
    options.maxRowsPerTable && Number.isSafeInteger(options.maxRowsPerTable) && options.maxRowsPerTable > 0
      ? options.maxRowsPerTable
      : null;
  const maxSnapshots = options.maxSnapshots && options.maxSnapshots > 0
    ? options.maxSnapshots
    : DEFAULT_MAX_DATA_SNAPSHOTS;

  const prefix = action === 'restore'
    ? `pre-restore-${options.provider}.`
    : `data-dump-${options.provider}.`;
  const { snapDir, snapPath } = allocateSnapshotPath(
    prefix,
    compress ? '.json.gz' : '.json',
    rootDir,
  );
  const tmpPath = `${snapPath}.tmp`;
  const { sink, finalize, destroy } = openSnapshotStream(tmpPath, compress);

  const truncatedTables: string[] = [];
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
      const table = uniqueTables[tableIdx]!;
      let offset = 0;
      let rowCount = 0;
      let truncated = false;
      let tableError: string | undefined;

      await writeChunk(
        sink,
        `    ${JSON.stringify(table)}: {\n      "table": ${JSON.stringify(table)},\n      "rows": [`,
      );

      try {
        while (true) {
          const remaining = maxRowsPerTable !== null ? maxRowsPerTable - rowCount : undefined;
          const requestLimit =
            remaining !== undefined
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
            const probe = await options.queryRows(
              buildPagedSelectSql(table, options.provider, offset + page.length, 1),
            );
            if (probe.length > 0) {
              truncated = true;
              truncatedTables.push(table);
            }
            break;
          }
          offset += page.length;
        }
      } catch (err) {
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
    fs.renameSync(tmpPath, snapPath);
    pruneOldSnapshots(snapDir, path.basename(snapPath), maxSnapshots);
  } catch (err) {
    destroy();
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore temporary file cleanup errors.
    }
    throw err;
  }

  return {
    relativePath: path.relative(rootDir, snapPath),
    fullPath: snapPath,
    tableCount: uniqueTables.length,
    totalRows,
    truncatedTables,
    ...(compress ? { compressed: true } : {}),
  };
}

function readSnapshotJsonText(fullPath: string): string {
  if (isCompressedSnapshotFile(fullPath)) {
    return zlib.gunzipSync(fs.readFileSync(fullPath)).toString('utf8');
  }
  return fs.readFileSync(fullPath, 'utf8');
}

function summarizeSnapshotFile(fullPath: string): {
  provider: Provider;
  action: DataSnapshotAction;
  tableCount: number;
  totalRows: number;
  truncatedTables: string[];
} | undefined {
  try {
    const parsed = JSON.parse(readSnapshotJsonText(fullPath)) as Partial<MigrationDataSnapshot>;
    if (!parsed || parsed.version !== 1 || typeof parsed.provider !== 'string' || !parsed.tables || typeof parsed.tables !== 'object') {
      return undefined;
    }
    const entries = Object.values(parsed.tables);
    const totalRows = entries.reduce((sum, table) => sum + (typeof table?.rowCount === 'number' ? table.rowCount : 0), 0);
    const truncatedTables = entries.filter(table => table?.truncated).map(table => table.table);
    return {
      provider: parsed.provider as Provider,
      action: (parsed.action ?? 'dump') as DataSnapshotAction,
      tableCount: entries.length,
      totalRows,
      truncatedTables,
    };
  } catch {
    return undefined;
  }
}

/**
 * Lists saved logical JSON / gzip snapshot files inside `<rootDir>/.an5/snapshots/`, newest first.
 * When `provider` is passed, only snapshots belonging to that provider are returned.
 */
export function listDataSnapshots(rootDir = process.cwd(), provider?: Provider): DataSnapshotEntry[] {
  const snapDir = path.join(rootDir, '.an5', 'snapshots');
  if (!fs.existsSync(snapDir) || !fs.statSync(snapDir).isDirectory()) {
    return [];
  }

  const names = fs
    .readdirSync(snapDir)
    .filter(isDataSnapshotFileName)
    .sort((a, b) => extractSnapshotSortKey(b).localeCompare(extractSnapshotSortKey(a)));

  const entries: DataSnapshotEntry[] = [];
  for (const fileName of names) {
    const fullPath = path.join(snapDir, fileName);
    const stat = fs.statSync(fullPath);
    if (!stat.isFile()) continue;
    const summary = summarizeSnapshotFile(fullPath);
    if (provider && summary?.provider !== provider) continue;
    entries.push({
      fileName,
      relativePath: path.relative(rootDir, fullPath),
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
export function readDataSnapshot(fileName: string, rootDir = process.cwd()): MigrationDataSnapshot {
  const trimmed = fileName.trim();
  if (
    !trimmed ||
    trimmed.startsWith('-') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    (!trimmed.endsWith('.json') && !trimmed.endsWith('.json.gz'))
  ) {
    throw new Error('Data snapshot name must be a .json or .json.gz filename inside .an5/snapshots without path separators.');
  }
  const snapDir = path.join(rootDir, '.an5', 'snapshots');
  const fullPath = path.join(snapDir, trimmed);
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    throw new Error(`Data snapshot not found in .an5/snapshots: ${trimmed}`);
  }
  const parsed = JSON.parse(readSnapshotJsonText(fullPath)) as MigrationDataSnapshot;
  if (!parsed || parsed.version !== 1 || typeof parsed.provider !== 'string' || !parsed.tables || typeof parsed.tables !== 'object') {
    throw new Error(`Invalid AN5 logical data snapshot file: ${trimmed}`);
  }
  return parsed;
}

/**
 * Resolves either a named `.json` snapshot inside `.an5/snapshots/` or the newest
 * logical snapshot belonging to `provider`.
 */
export function resolveDataSnapshot(
  provider: Provider,
  snapshotName?: string,
  rootDir = process.cwd(),
): { entry: DataSnapshotEntry; snapshot: MigrationDataSnapshot } {
  const providerLabel = PROVIDER_LABELS[provider] ?? provider;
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
    const snapshotLabel = PROVIDER_LABELS[parsed.provider] ?? parsed.provider;
    throw new Error(
      `Snapshot "${snapshotName.trim()}" targets ${snapshotLabel}, not ${providerLabel}.`,
    );
  }
  const matched = entries.find(entry => entry.fileName === snapshotName.trim());
  const fullPath = path.join(rootDir, '.an5', 'snapshots', snapshotName.trim());
  const stat = fs.statSync(fullPath);
  const entry: DataSnapshotEntry = matched ?? {
    fileName: snapshotName.trim(),
    relativePath: path.relative(rootDir, fullPath),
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

async function confirmLogicalRestore(options: {
  provider: Provider;
  snapshotName: string;
  tableCount: number;
  truncatedTables: readonly string[];
  yes?: boolean | undefined;
  isInteractive?: boolean | undefined;
  prompt?: ((question: string) => Promise<string>) | undefined;
  log?: ((message: string) => void) | undefined;
}): Promise<boolean> {
  const log = options.log ?? ((msg: string) => console.log(msg));
  const providerLabel = PROVIDER_LABELS[options.provider] ?? options.provider;

  log(
    `⚠️  Restoring ${options.snapshotName} on ${providerLabel} will replace all existing rows in ${options.tableCount} table(s).`,
  );
  if (options.truncatedTables.length > 0) {
    log(
      `⚠️  Warning: snapshot tables marked truncated (${options.truncatedTables.join(', ')}) contain only a bounded subset of rows.`,
    );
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
    const answer = await ask(
      `Replace rows in ${options.tableCount} ${providerLabel} table(s) from ${options.snapshotName}? Type "yes" or "y" to continue: `,
    );
    const normalized = answer.trim().toLowerCase();
    return normalized === 'y' || normalized === 'yes';
  } catch {
    return false;
  }
}

async function tableHasIdentityColumnMssql(db: DataRestoreDatabase, tableName: string): Promise<boolean> {
  const rows = await db.query<{ count: number }>(
    `SELECT COUNT(*) AS count FROM sys.identity_columns WHERE object_id = OBJECT_ID(${sqlStringLiteral(tableName)})`,
  );
  return Number(rows[0]?.count ?? 0) > 0;
}

/**
 * Restores rows from a logical JSON snapshot back into the target database, ordering
 * deletes child-first and inserts parent-first to satisfy foreign-key constraints, saving a
 * pre-restore backup unless `skipSnapshot` is set, and executing inside a transaction when available.
 */
export async function restoreDataSnapshot(
  options: RestoreDataSnapshotOptions,
): Promise<RestoreDataSnapshotResult> {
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

  const cleanupDb: CleanupDatabase = {
    query: <T = Record<string, unknown>>(sql: string) => options.db.query<T>(sql),
    execute: async (sql: string) => {
      await options.db.execute(sql);
    },
    log,
  };
  const defaultSchema = await resolveDefaultSchema(options.provider, cleanupDb);
  const fkEdges = await listForeignKeyEdges(options.provider, cleanupDb, activeNames);
  const deleteOrder = orderTablesForDrop(activeNames, fkEdges, defaultSchema);
  const insertOrder = [...deleteOrder].reverse();

  let backupRelativePath: string | undefined;
  if (!options.skipSnapshot) {
    const backup = await snapshotDatabaseTables({
      provider: options.provider,
      action: 'restore',
      tables: activeNames,
      queryRows: (sql) => options.db.query<Record<string, unknown>>(sql) as Promise<Record<string, unknown>[]>,
      rootDir,
      pageSize: options.pageSize,
      maxRowsPerTable: null,
      maxSnapshots: options.maxSnapshots,
      compress: options.compress ?? entry.compressed,
    });
    backupRelativePath = backup.relativePath;
  }

  const dialect = dialectFor(options.provider);
  const tableMap = new Map(activeTables.map(item => [item.table, item]));

  const runRestoreWork = async (txDb: DataRestoreDatabase): Promise<number> => {
    for (const tableName of deleteOrder) {
      const quotedTable = quoteQualifiedTableName(tableName, options.provider);
      await txDb.execute(`DELETE FROM ${quotedTable}`);
    }

    let restoredRows = 0;
    for (const tableName of insertOrder) {
      const tableSnap = tableMap.get(tableName);
      if (!tableSnap || tableSnap.rows.length === 0) continue;

      const quotedTable = quoteQualifiedTableName(tableName, options.provider);
      const useIdentityInsert =
        options.provider === 'mssql' && (await tableHasIdentityColumnMssql(txDb, tableName));

      if (useIdentityInsert) {
        await txDb.execute(`SET IDENTITY_INSERT ${quotedTable} ON`);
      }
      try {
        for (const row of tableSnap.rows) {
          const cols = Object.keys(row);
          if (cols.length === 0) continue;
          const quotedCols = cols.map(col => dialect.quote(col)).join(', ');
          const placeholders = cols.map((_, idx) => `@p_${idx}`).join(', ');
          const params = cols.map(col => decodeSnapshotValue(row[col]));
          await txDb.execute(
            `INSERT INTO ${quotedTable} (${quotedCols}) VALUES (${placeholders})`,
            ...params,
          );
          restoredRows += 1;
        }
      } finally {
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

async function defaultTerminalPrompt(question: string): Promise<string> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

/**
 * Warns and interactively confirms destructive `db:migrate` operations (`apply` / `rollback`)
 * before mutating the database, while allowing `--yes`/`-y` or non-interactive scripts to proceed.
 */
export async function confirmDestructiveMigration(
  options: DestructiveConfirmationOptions,
): Promise<boolean> {
  const activeGroups = options.groups.filter(group => group.findings.length > 0);
  if (activeGroups.length === 0) return true;

  const log = options.log ?? ((msg: string) => console.log(msg));
  const providerLabel = PROVIDER_LABELS[options.provider] ?? options.provider;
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
  } catch {
    return false;
  }
}
