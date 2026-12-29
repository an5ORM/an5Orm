import fs from 'fs';
import path from 'path';
import readline from 'readline/promises';
import type { Readable, Writable } from 'stream';
import { StringDecoder } from 'string_decoder';
import zlib from 'zlib';
import {
  listForeignKeyEdges,
  orderTablesForDrop,
  resolveDefaultSchema,
  type CleanupDatabase,
} from './cleanup-core';
import { dialectFor, splitQualifiedParts } from './generator/src/dialect';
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
  const parts = splitQualifiedParts(tableName);
  if (parts.length === 0) {
    return dialect.quote(tableName.trim());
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

export interface DecodeSnapshotValueOptions {
  /** PostgreSQL column category hint (`'array'` preserves native arrays for `pg`; `'json'` serializes scalars as valid JSON). */
  pgKind?: 'array' | 'json';
}

function decodePostgresArrayElement(value: unknown): unknown {
  if (value === undefined || value === null) {
    return null;
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return Buffer.from(value);
  }
  if (Array.isArray(value)) {
    return value.map(item => decodePostgresArrayElement(item));
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (record.$type === 'bytes' && typeof record.base64 === 'string') {
      return Buffer.from(record.base64, 'base64');
    }
  }
  return value;
}

/**
 * Decodes normalized JSON snapshot column values back into driver-ready SQL parameters.
 */
export function decodeSnapshotValue(value: unknown, options?: DecodeSnapshotValueOptions): unknown {
  if (value === undefined || value === null) {
    return null;
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return Buffer.from(value);
  }
  if (value instanceof Date) {
    return value;
  }
  if (options?.pgKind === 'json') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    if (options?.pgKind === 'array') {
      return value.map(item => decodePostgresArrayElement(item));
    }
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
    const parts = splitQualifiedParts(trimmed);
    const key = parts.length > 0
      ? parts.map(part => part.toLowerCase()).join('\0')
      : trimmed.toLowerCase();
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

function resolveSnapshotFilePathSync(fileName: string, rootDir = process.cwd()): { trimmed: string; fullPath: string } {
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
  return { trimmed, fullPath };
}

interface StreamedSnapshotTableMeta {
  key: string;
  table: string;
  rowCount: number;
  actualRowCount: number;
  truncated: boolean;
  skipped?: boolean | undefined;
  error?: string | undefined;
}

interface StreamedSnapshotSummary {
  version: number;
  provider: Provider;
  action: DataSnapshotAction;
  tableCount: number;
  totalRows: number;
  truncatedTables: string[];
  tables: Record<string, StreamedSnapshotTableMeta>;
}

type ParserFrame =
  | { kind: 'root'; step: 'keyOrEnd' | 'key' | 'colon' | 'value' | 'afterValue'; pendingKey?: string }
  | { kind: 'tables'; step: 'keyOrEnd' | 'key' | 'colon' | 'value' | 'afterValue'; pendingKey?: string }
  | {
      kind: 'tableObj';
      step: 'keyOrEnd' | 'key' | 'colon' | 'value' | 'afterValue';
      tableKey: string;
      meta: StreamedSnapshotTableMeta;
      pendingKey?: string;
    }
  | {
      kind: 'rowsArray';
      step: 'itemOrEnd' | 'item' | 'afterItem';
      tableObj: Extract<ParserFrame, { kind: 'tableObj' }>;
      isTarget: boolean;
    };

type ActiveValueState =
  | { mode: 'compound'; depth: number; inString: boolean; escaped: boolean; keep: boolean; buf: string }
  | { mode: 'string'; escaped: boolean; keep: boolean; buf: string }
  | { mode: 'primitive'; keep: boolean; buf: string };

/**
 * Incremental SAX-style JSON scanner for AN5 logical snapshots.
 * Reads header and per-table metadata in O(tables) memory and, when `targetTable`
 * is specified, parses and yields rows one object at a time without buffering
 * other tables or prior rows.
 */
class SnapshotJsonParser {
  private readonly targetTable: string | undefined;
  private readonly frames: ParserFrame[] = [];
  private readonly meta: Record<string, unknown> = {};
  private readonly tablesMeta: Record<string, StreamedSnapshotTableMeta> = {};
  private pendingRows: Record<string, unknown>[] = [];
  private readingKey: { escaped: boolean; buf: string } | null = null;
  private activeValue: ActiveValueState | null = null;
  private sawRoot = false;
  private rootClosed = false;
  private seenBomCheck = false;

  constructor(targetTable?: string) {
    this.targetTable = targetTable;
  }

  drainRows(): Record<string, unknown>[] {
    if (this.pendingRows.length === 0) return [];
    const batch = this.pendingRows;
    this.pendingRows = [];
    return batch;
  }

  private top(): ParserFrame | undefined {
    return this.frames[this.frames.length - 1];
  }

  private finishActiveValue(raw: string): void {
    const frame = this.top();
    if (!frame) {
      throw new Error('Invalid AN5 logical data snapshot file: unexpected value outside root object.');
    }

    if (frame.kind === 'rowsArray') {
      frame.tableObj.meta.actualRowCount += 1;
      if (frame.isTarget) {
        const parsedRow = JSON.parse(raw) as unknown;
        if (!parsedRow || typeof parsedRow !== 'object' || Array.isArray(parsedRow)) {
          throw new Error('Invalid AN5 logical data snapshot file: row entry must be a JSON object.');
        }
        this.pendingRows.push(parsedRow as Record<string, unknown>);
      }
      frame.step = 'afterItem';
      return;
    }

    const key = frame.pendingKey;
    if (key !== undefined) {
      const parsedVal = JSON.parse(raw) as unknown;
      if (frame.kind === 'root') {
        this.meta[key] = parsedVal;
      } else if (frame.kind === 'tableObj') {
        if (key === 'table' && typeof parsedVal === 'string') {
          frame.meta.table = parsedVal;
        } else if (key === 'rowCount' && typeof parsedVal === 'number') {
          frame.meta.rowCount = parsedVal;
        } else if (key === 'truncated' && typeof parsedVal === 'boolean') {
          frame.meta.truncated = parsedVal;
        } else if (key === 'skipped' && typeof parsedVal === 'boolean') {
          frame.meta.skipped = parsedVal;
        } else if (key === 'error' && typeof parsedVal === 'string') {
          frame.meta.error = parsedVal;
        }
      }
    }
    frame.step = 'afterValue';
  }

  private completeKey(rawKey: string): void {
    const frame = this.top();
    if (!frame || frame.kind === 'rowsArray') {
      throw new Error('Invalid AN5 logical data snapshot file: unexpected object key.');
    }
    frame.pendingKey = JSON.parse(rawKey) as string;
    frame.step = 'colon';
  }

  private startValue(ch: string, frame: ParserFrame): void {
    if (frame.kind === 'root' && frame.pendingKey === 'tables') {
      if (ch !== '{') {
        throw new Error('Invalid AN5 logical data snapshot file: tables must be a JSON object.');
      }
      this.frames.push({ kind: 'tables', step: 'keyOrEnd' });
      return;
    }

    if (frame.kind === 'tables') {
      if (ch !== '{') {
        throw new Error('Invalid AN5 logical data snapshot file: table entry must be a JSON object.');
      }
      const key = frame.pendingKey ?? '';
      this.frames.push({
        kind: 'tableObj',
        step: 'keyOrEnd',
        tableKey: key,
        meta: {
          key,
          table: key,
          rowCount: 0,
          actualRowCount: 0,
          truncated: false,
        },
      });
      return;
    }

    if (frame.kind === 'tableObj' && frame.pendingKey === 'rows') {
      if (ch !== '[') {
        throw new Error('Invalid AN5 logical data snapshot file: table rows must be a JSON array.');
      }
      const isTarget =
        this.targetTable !== undefined &&
        (frame.tableKey === this.targetTable || frame.meta.table === this.targetTable);
      this.frames.push({
        kind: 'rowsArray',
        step: 'itemOrEnd',
        tableObj: frame,
        isTarget,
      });
      return;
    }

    const keep = frame.kind !== 'rowsArray' || frame.isTarget;
    if (ch === '{' || ch === '[') {
      this.activeValue = {
        mode: 'compound',
        depth: 1,
        inString: false,
        escaped: false,
        keep,
        buf: keep ? ch : '',
      };
    } else if (ch === '"') {
      this.activeValue = {
        mode: 'string',
        escaped: false,
        keep,
        buf: keep ? ch : '',
      };
    } else if (ch === '-' || (ch >= '0' && ch <= '9') || ch === 't' || ch === 'f' || ch === 'n') {
      this.activeValue = {
        mode: 'primitive',
        keep,
        buf: keep ? ch : '',
      };
    } else {
      throw new Error(`Invalid AN5 logical data snapshot file: unexpected value token "${ch}".`);
    }
  }

  private handleTokenChar(ch: string): void {
    const isWs = ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t';
    if (isWs) return;

    const frame = this.top();
    if (!frame) {
      if (!this.sawRoot && ch === '{') {
        this.sawRoot = true;
        this.frames.push({ kind: 'root', step: 'keyOrEnd' });
        return;
      }
      throw new Error('Invalid AN5 logical data snapshot file: unexpected trailing or root token.');
    }

    if (frame.kind === 'rowsArray') {
      if (frame.step === 'itemOrEnd') {
        if (ch === ']') {
          this.frames.pop();
          frame.tableObj.step = 'afterValue';
          return;
        }
        this.startValue(ch, frame);
        return;
      }
      if (frame.step === 'item') {
        this.startValue(ch, frame);
        return;
      }
      if (ch === ',') {
        frame.step = 'item';
        return;
      }
      if (ch === ']') {
        this.frames.pop();
        frame.tableObj.step = 'afterValue';
        return;
      }
      throw new Error(`Invalid AN5 logical data snapshot file: expected "," or "]" in rows array, found "${ch}".`);
    }

    if (frame.step === 'keyOrEnd' || frame.step === 'key') {
      if (ch === '}' && frame.step === 'keyOrEnd') {
        this.popObjectFrame(frame);
        return;
      }
      if (ch === '"') {
        this.readingKey = { escaped: false, buf: '"' };
        return;
      }
      throw new Error(`Invalid AN5 logical data snapshot file: expected object key, found "${ch}".`);
    }

    if (frame.step === 'colon') {
      if (ch === ':') {
        frame.step = 'value';
        return;
      }
      throw new Error(`Invalid AN5 logical data snapshot file: expected ":", found "${ch}".`);
    }

    if (frame.step === 'value') {
      this.startValue(ch, frame);
      return;
    }

    // afterValue
    if (ch === ',') {
      frame.step = 'key';
      return;
    }
    if (ch === '}') {
      this.popObjectFrame(frame);
      return;
    }
    throw new Error(`Invalid AN5 logical data snapshot file: expected "," or "}", found "${ch}".`);
  }

  private popObjectFrame(frame: Exclude<ParserFrame, { kind: 'rowsArray' }>): void {
    this.frames.pop();
    if (frame.kind === 'root') {
      this.rootClosed = true;
      return;
    }
    if (frame.kind === 'tables') {
      const parent = this.top();
      if (parent && parent.kind === 'root') parent.step = 'afterValue';
      return;
    }
    if (frame.kind === 'tableObj') {
      this.tablesMeta[frame.meta.table] = frame.meta;
      const parent = this.top();
      if (parent && parent.kind === 'tables') parent.step = 'afterValue';
    }
  }

  pushText(chunk: string): void {
    let startIdx = 0;
    if (!this.seenBomCheck && chunk.length > 0) {
      this.seenBomCheck = true;
      if (chunk.charCodeAt(0) === 0xfeff) {
        startIdx = 1;
      }
    }

    for (let i = startIdx; i < chunk.length; i += 1) {
      const ch = chunk[i]!;

      if (this.readingKey) {
        this.readingKey.buf += ch;
        if (this.readingKey.escaped) {
          this.readingKey.escaped = false;
        } else if (ch === '\\') {
          this.readingKey.escaped = true;
        } else if (ch === '"') {
          const rawKey = this.readingKey.buf;
          this.readingKey = null;
          this.completeKey(rawKey);
        }
        continue;
      }

      if (this.activeValue) {
        const val = this.activeValue;
        if (val.mode === 'compound') {
          if (val.keep) val.buf += ch;
          if (val.inString) {
            if (val.escaped) val.escaped = false;
            else if (ch === '\\') val.escaped = true;
            else if (ch === '"') val.inString = false;
          } else if (ch === '"') {
            val.inString = true;
          } else if (ch === '{' || ch === '[') {
            val.depth += 1;
          } else if (ch === '}' || ch === ']') {
            val.depth -= 1;
            if (val.depth === 0) {
              this.activeValue = null;
              this.finishActiveValue(val.buf);
            }
          }
          continue;
        }

        if (val.mode === 'string') {
          if (val.keep) val.buf += ch;
          if (val.escaped) val.escaped = false;
          else if (ch === '\\') val.escaped = true;
          else if (ch === '"') {
            this.activeValue = null;
            this.finishActiveValue(val.buf);
          }
          continue;
        }

        // primitive
        if (ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t' || ch === ',' || ch === '}' || ch === ']') {
          this.activeValue = null;
          this.finishActiveValue(val.buf);
          this.handleTokenChar(ch);
        } else if (val.keep) {
          val.buf += ch;
        }
        continue;
      }

      this.handleTokenChar(ch);
    }
  }

  finish(): StreamedSnapshotSummary {
    if (this.activeValue?.mode === 'primitive') {
      const val = this.activeValue;
      this.activeValue = null;
      this.finishActiveValue(val.buf);
    }
    if (this.readingKey || this.activeValue || !this.rootClosed || this.frames.length > 0) {
      throw new Error('Invalid AN5 logical data snapshot file: unexpected end of JSON stream.');
    }

    const version = this.meta.version;
    const provider = this.meta.provider;
    if (version !== 1 || typeof provider !== 'string' || !this.sawRoot) {
      throw new Error('Invalid AN5 logical data snapshot file: missing version or provider.');
    }

    const entries = Object.values(this.tablesMeta);
    const totalRows = entries.reduce(
      (sum, table) => sum + (table.rowCount > 0 ? table.rowCount : table.actualRowCount),
      0,
    );
    const truncatedTables = entries.filter(table => table.truncated).map(table => table.table);

    return {
      version: 1,
      provider: provider as Provider,
      action: ((typeof this.meta.action === 'string' ? this.meta.action : 'dump') as DataSnapshotAction),
      tableCount: entries.length,
      totalRows,
      truncatedTables,
      tables: this.tablesMeta,
    };
  }
}

function summarizeSnapshotFileSync(fullPath: string): StreamedSnapshotSummary | undefined {
  if (isCompressedSnapshotFile(fullPath)) {
    try {
      const compressed = fs.readFileSync(fullPath);
      const parser = new SnapshotJsonParser();
      parser.pushText(zlib.gunzipSync(compressed).toString('utf8'));
      return parser.finish();
    } catch {
      return undefined;
    }
  }

  let fd: number | undefined;
  try {
    fd = fs.openSync(fullPath, 'r');
    const parser = new SnapshotJsonParser();
    const decoder = new StringDecoder('utf8');
    const buf = Buffer.allocUnsafe(64 * 1024);
    while (true) {
      const bytesRead = fs.readSync(fd, buf, 0, buf.length, null);
      if (bytesRead === 0) break;
      parser.pushText(decoder.write(buf.subarray(0, bytesRead)));
    }
    const tail = decoder.end();
    if (tail) parser.pushText(tail);
    return parser.finish();
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close error.
      }
    }
  }
}

async function openDecodedSnapshotStream(fullPath: string): Promise<{
  readable: Readable;
  cleanup: () => void;
}> {
  const fileStream = fs.createReadStream(fullPath, { highWaterMark: 64 * 1024 });
  if (!isCompressedSnapshotFile(fullPath)) {
    return {
      readable: fileStream,
      cleanup: () => fileStream.destroy(),
    };
  }
  const gunzip = zlib.createGunzip();
  fileStream.on('error', (err) => gunzip.destroy(err));
  fileStream.pipe(gunzip);
  return {
    readable: gunzip,
    cleanup: () => {
      fileStream.destroy();
      gunzip.destroy();
    },
  };
}

async function inspectSnapshotMetadataStream(fullPath: string): Promise<StreamedSnapshotSummary> {
  const { readable, cleanup } = await openDecodedSnapshotStream(fullPath);
  const parser = new SnapshotJsonParser();
  const decoder = new StringDecoder('utf8');
  try {
    for await (const rawChunk of readable) {
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      parser.pushText(decoder.write(chunk));
    }
    const tail = decoder.end();
    if (tail) parser.pushText(tail);
    return parser.finish();
  } finally {
    cleanup();
  }
}

/**
 * Streams row objects for a single table from a `.json` or `.json.gz` logical
 * snapshot without retaining the rest of the file or previous rows in memory.
 */
export async function streamSnapshotTableRows(
  fullPath: string,
  targetTable: string,
  onRow: (row: Record<string, unknown>) => Promise<void> | void,
): Promise<number> {
  const { readable, cleanup } = await openDecodedSnapshotStream(fullPath);
  const parser = new SnapshotJsonParser(targetTable);
  const decoder = new StringDecoder('utf8');
  let streamed = 0;
  try {
    for await (const rawChunk of readable) {
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      parser.pushText(decoder.write(chunk));
      for (const row of parser.drainRows()) {
        await onRow(row);
        streamed += 1;
      }
    }
    const tail = decoder.end();
    if (tail) {
      parser.pushText(tail);
      for (const row of parser.drainRows()) {
        await onRow(row);
        streamed += 1;
      }
    }
    parser.finish();
    return streamed;
  } finally {
    cleanup();
  }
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
  const summary = summarizeSnapshotFileSync(fullPath);
  if (!summary) return undefined;
  return {
    provider: summary.provider,
    action: summary.action,
    tableCount: summary.tableCount,
    totalRows: summary.totalRows,
    truncatedTables: summary.truncatedTables,
  };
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
 * Lists saved logical JSON / gzip snapshot files inside `<rootDir>/.an5/snapshots/`, newest first,
 * streaming metadata from both `.json` and `.json.gz` dumps without whole-file `gunzipSync`/`JSON.parse`.
 */
export async function listDataSnapshotsAsync(rootDir = process.cwd(), provider?: Provider): Promise<DataSnapshotEntry[]> {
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
    let summary: StreamedSnapshotSummary | undefined;
    try {
      summary = await inspectSnapshotMetadataStream(fullPath);
    } catch {
      summary = undefined;
    }
    if (provider && summary?.provider !== provider) continue;
    entries.push({
      fileName,
      relativePath: path.relative(rootDir, fullPath),
      fullPath,
      sizeBytes: stat.size,
      modifiedAt: stat.mtime.toISOString(),
      ...(isCompressedSnapshotFile(fileName) ? { compressed: true } : {}),
      ...(summary
        ? {
            provider: summary.provider,
            action: summary.action,
            tableCount: summary.tableCount,
            totalRows: summary.totalRows,
            truncatedTables: summary.truncatedTables,
          }
        : {}),
    });
  }
  return entries;
}

/**
 * Resolves either a named logical snapshot or the newest snapshot for `provider` by
 * streaming only its metadata (`O(tables)` memory regardless of row payload size).
 */
export async function resolveDataSnapshotMetadataAsync(
  provider: Provider,
  snapshotName?: string,
  rootDir = process.cwd(),
): Promise<{ entry: DataSnapshotEntry; tables: Record<string, StreamedSnapshotTableMeta> }> {
  const providerLabel = PROVIDER_LABELS[provider] ?? provider;

  if (snapshotName === undefined) {
    const entries = await listDataSnapshotsAsync(rootDir, provider);
    const latest = entries[0];
    if (!latest) {
      throw new Error(`No logical data snapshots found for ${providerLabel} in .an5/snapshots.`);
    }
    let summary: StreamedSnapshotSummary;
    try {
      summary = await inspectSnapshotMetadataStream(latest.fullPath);
    } catch {
      throw new Error(`Invalid AN5 logical data snapshot file: ${latest.fileName}`);
    }
    return { entry: latest, tables: summary.tables };
  }

  const { trimmed, fullPath } = resolveSnapshotFilePathSync(snapshotName, rootDir);
  let summary: StreamedSnapshotSummary;
  try {
    summary = await inspectSnapshotMetadataStream(fullPath);
  } catch {
    throw new Error(`Invalid AN5 logical data snapshot file: ${trimmed}`);
  }
  if (summary.provider !== provider) {
    const snapshotLabel = PROVIDER_LABELS[summary.provider] ?? summary.provider;
    throw new Error(
      `Snapshot "${trimmed}" targets ${snapshotLabel}, not ${providerLabel}.`,
    );
  }
  const stat = fs.statSync(fullPath);
  const entry: DataSnapshotEntry = {
    fileName: trimmed,
    relativePath: path.relative(rootDir, fullPath),
    fullPath,
    sizeBytes: stat.size,
    modifiedAt: stat.mtime.toISOString(),
    ...(isCompressedSnapshotFile(trimmed) ? { compressed: true } : {}),
    provider: summary.provider,
    action: summary.action,
    tableCount: summary.tableCount,
    totalRows: summary.totalRows,
    truncatedTables: summary.truncatedTables,
  };
  return { entry, tables: summary.tables };
}

/**
 * Safely reads and validates a logical JSON or `.json.gz` snapshot file by filename only (rejecting path traversal).
 */
export function readDataSnapshot(fileName: string, rootDir = process.cwd()): MigrationDataSnapshot {
  const { trimmed, fullPath } = resolveSnapshotFilePathSync(fileName, rootDir);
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
  const quoted = quoteQualifiedTableName(tableName, 'mssql');
  const lookupName = quoted === `[${tableName}]` ? tableName : quoted;
  const rows = await db.query<{ count: number }>(
    `SELECT COUNT(*) AS count FROM sys.identity_columns WHERE object_id = OBJECT_ID(${sqlStringLiteral(lookupName)})`,
  );
  return Number(rows[0]?.count ?? 0) > 0;
}

interface PostgresSequenceColumn {
  columnName: string;
  identityMode: string;
  sequenceName: string | null;
  seqStart?: number | bigint | string | null | undefined;
  seqMin?: number | bigint | string | null | undefined;
  seqMax?: number | bigint | string | null | undefined;
}

function parsePostgresBigIntLiteral(value: unknown, fallback: string): string {
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value).toString();
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return value.trim();
  return fallback;
}

async function getPostgresSequenceColumns(
  db: DataRestoreDatabase,
  quotedTable: string,
): Promise<readonly PostgresSequenceColumn[]> {
  return db.query<PostgresSequenceColumn>(`
    SELECT
      a.attname AS "columnName",
      a.attidentity::text AS "identityMode",
      pg_get_serial_sequence(
        quote_ident(n.nspname) || '.' || quote_ident(c.relname),
        a.attname
      ) AS "sequenceName",
      s.seqstart AS "seqStart",
      s.seqmin AS "seqMin",
      s.seqmax AS "seqMax"
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_sequence s
      ON s.seqrelid = to_regclass(
        pg_get_serial_sequence(
          quote_ident(n.nspname) || '.' || quote_ident(c.relname),
          a.attname
        )
      )
    WHERE c.oid = to_regclass(${sqlStringLiteral(quotedTable)})
      AND a.attnum > 0
      AND NOT a.attisdropped
      AND (
        a.attidentity IN ('a', 'd')
        OR pg_get_serial_sequence(
          quote_ident(n.nspname) || '.' || quote_ident(c.relname),
          a.attname
        ) IS NOT NULL
      )
    ORDER BY a.attnum
  `);
}

async function getPostgresColumnKinds(
  db: DataRestoreDatabase,
  quotedTable: string,
): Promise<{ arrayCols: Set<string>; jsonCols: Set<string> }> {
  const rows = await db.query<{
    columnName: string;
    typeCategory?: string | null;
    typeName?: string | null;
  }>(`
    SELECT
      a.attname AS "columnName",
      pt.typcategory::text AS "typeCategory",
      pt.typname AS "typeName"
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_type pt ON pt.oid = a.atttypid
    WHERE c.oid = to_regclass(${sqlStringLiteral(quotedTable)})
      AND a.attnum > 0
      AND NOT a.attisdropped
      AND (pt.typcategory = 'A' OR pt.typname IN ('json', 'jsonb'))
  `);
  const arrayCols = new Set<string>();
  const jsonCols = new Set<string>();
  for (const row of rows) {
    if (!row || typeof row.columnName !== 'string') continue;
    if (row.typeCategory === 'A') {
      arrayCols.add(row.columnName);
    } else if (row.typeName === 'json' || row.typeName === 'jsonb') {
      jsonCols.add(row.columnName);
    }
  }
  return { arrayCols, jsonCols };
}

async function resetPostgresSequences(
  db: DataRestoreDatabase,
  quotedTable: string,
  sequenceColumns: readonly PostgresSequenceColumn[],
): Promise<void> {
  const dialect = dialectFor('postgres');
  for (const col of sequenceColumns) {
    if (!col.sequenceName) continue;
    const quotedCol = dialect.quote(col.columnName);
    const seqStart = parsePostgresBigIntLiteral(col.seqStart, '1');
    const seqMin = parsePostgresBigIntLiteral(col.seqMin, '1');
    const seqMax = col.seqMax !== undefined && col.seqMax !== null
      ? parsePostgresBigIntLiteral(col.seqMax, '')
      : '';
    const clampMaxBranch = seqMax
      ? `WHEN stats."maxVal" > ${seqMax}::bigint THEN ${seqMax}::bigint\n        `
      : '';
    await db.query(
      `SELECT setval(
        ${sqlStringLiteral(col.sequenceName)}::regclass,
        CASE
          WHEN stats."maxVal" IS NULL THEN ${seqStart}::bigint
          WHEN stats."maxVal" < ${seqMin}::bigint THEN ${seqMin}::bigint
          ${clampMaxBranch}ELSE stats."maxVal"
        END,
        CASE
          WHEN stats."maxVal" IS NULL THEN false
          WHEN stats."maxVal" < ${seqMin}::bigint THEN false
          ELSE true
        END
      ) AS "value"
      FROM (
        SELECT MAX(${quotedCol})::bigint AS "maxVal"
        FROM ${quotedTable}
      ) AS stats`,
    );
  }
}

/**
 * Restores rows from a logical JSON snapshot back into the target database, ordering
 * deletes child-first and inserts parent-first to satisfy foreign-key constraints, saving a
 * pre-restore backup unless `skipSnapshot` is set, handling SQL Server `IDENTITY_INSERT`,
 * PostgreSQL `OVERRIDING SYSTEM VALUE` / sequence resets, and executing inside a transaction when available.
 */
export async function restoreDataSnapshot(
  options: RestoreDataSnapshotOptions,
): Promise<RestoreDataSnapshotResult> {
  const rootDir = options.rootDir ?? process.cwd();
  const log = options.log ?? options.db.log ?? (() => undefined);
  const { entry, tables } = await resolveDataSnapshotMetadataAsync(
    options.provider,
    options.snapshotName,
    rootDir,
  );

  const tableEntries = Object.values(tables);
  const skippedTables = tableEntries.filter(t => t.skipped).map(t => t.table);
  const activeTables = tableEntries.filter(t => !t.skipped);
  const activeNames = activeTables.map(t => t.table);
  const truncatedTables = activeTables.filter(t => t.truncated).map(t => t.table);
  const totalRows = activeTables.reduce(
    (sum, table) => sum + (table.rowCount > 0 ? table.rowCount : table.actualRowCount),
    0,
  );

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
      if (!tableSnap) continue;
      const hasRows = tableSnap.rowCount > 0 || tableSnap.actualRowCount > 0;
      const quotedTable = quoteQualifiedTableName(tableName, options.provider);
      const pgSequenceColumns = options.provider === 'postgres'
        ? await getPostgresSequenceColumns(txDb, quotedTable)
        : [];
      const pgColumnKinds = options.provider === 'postgres'
        ? await getPostgresColumnKinds(txDb, quotedTable)
        : undefined;
      const alwaysIdentityCols = new Set(
        pgSequenceColumns
          .filter(col => col.identityMode === 'a')
          .map(col => col.columnName),
      );

      if (hasRows) {
        const useIdentityInsert =
          options.provider === 'mssql' && (await tableHasIdentityColumnMssql(txDb, tableName));

        if (useIdentityInsert) {
          await txDb.execute(`SET IDENTITY_INSERT ${quotedTable} ON`);
        }
        try {
          await streamSnapshotTableRows(entry.fullPath, tableName, async (row) => {
            const cols = Object.keys(row);
            if (cols.length === 0) return;
            const quotedCols = cols.map(col => dialect.quote(col)).join(', ');
            const placeholders = cols.map((_, idx) => `@p_${idx}`).join(', ');
            const params = cols.map(col => {
              const pgKind = pgColumnKinds?.arrayCols.has(col)
                ? 'array'
                : pgColumnKinds?.jsonCols.has(col)
                  ? 'json'
                  : undefined;
              return decodeSnapshotValue(row[col], pgKind ? { pgKind } : undefined);
            });
            const overridingClause =
              options.provider === 'postgres' && cols.some(col => alwaysIdentityCols.has(col))
                ? ' OVERRIDING SYSTEM VALUE'
                : '';
            await txDb.execute(
              `INSERT INTO ${quotedTable} (${quotedCols})${overridingClause} VALUES (${placeholders})`,
              ...params,
            );
            restoredRows += 1;
          });
        } finally {
          if (useIdentityInsert) {
            await txDb.execute(`SET IDENTITY_INSERT ${quotedTable} OFF`);
          }
        }
      }

      if (options.provider === 'postgres' && pgSequenceColumns.length > 0) {
        await resetPostgresSequences(txDb, quotedTable, pgSequenceColumns);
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
