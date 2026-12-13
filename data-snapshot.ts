import fs from 'fs';
import path from 'path';
import readline from 'readline/promises';
import { dialectFor } from './generator/src/dialect';
import { PROVIDER_LABELS, Provider } from './generator/src/field-types';
import { MigrationDestructiveGroup } from './migration-core';

export const DEFAULT_MAX_DATA_SNAPSHOTS = 5;
export const DEFAULT_MAX_ROWS_PER_TABLE = 1000;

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
  action: 'apply' | 'rollback';
  createdAt: string;
  migrations: string[];
  maxRowsPerTable: number;
  tables: Record<string, MigrationDataSnapshotTable>;
}

export interface DataSnapshotEntry {
  fileName: string;
  relativePath: string;
  fullPath: string;
  sizeBytes: number;
  modifiedAt: string;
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

function serializeDataSnapshot(snapshot: MigrationDataSnapshot): string {
  const normalized = normalizeSnapshotValue(snapshot);
  return `${JSON.stringify(normalized, null, 2)}\n`;
}

/**
 * Exports a bounded JSON row-data backup for affected tables under `<rootDir>/.an5/snapshots/`
 * before running destructive migration statements on non-SQLite databases.
 */
export async function snapshotMigrationTables(
  options: SnapshotMigrationTablesOptions,
): Promise<SnapshotMigrationTablesResult | undefined> {
  const uniqueTables: string[] = [];
  const seen = new Set<string>();
  for (const table of options.tables) {
    const trimmed = table.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueTables.push(trimmed);
  }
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

  const snapDir = path.join(rootDir, '.an5', 'snapshots');
  fs.mkdirSync(snapDir, { recursive: true });

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const prefix = `pre-migrate-${options.action}-${options.provider}.`;
  let snapPath = path.join(snapDir, `${prefix}${stamp}.json`);
  let seq = 1;
  while (fs.existsSync(snapPath)) {
    snapPath = path.join(snapDir, `${prefix}${stamp}-${String(seq).padStart(2, '0')}.json`);
    seq += 1;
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
  fs.writeFileSync(snapPath, serializeDataSnapshot(snapshot), 'utf8');

  const existing = fs
    .readdirSync(snapDir)
    .filter(file => file.startsWith('pre-migrate-') && file.endsWith('.json'))
    .sort((a, b) => b.slice(0, -5).localeCompare(a.slice(0, -5)));
  for (const old of existing.slice(maxSnapshots)) {
    try {
      fs.unlinkSync(path.join(snapDir, old));
    } catch {
      // Ignore cleanup errors for stale pre-migration backups.
    }
  }

  return {
    relativePath: path.relative(rootDir, snapPath),
    fullPath: snapPath,
    tableCount: uniqueTables.length,
    totalRows,
    truncatedTables,
  };
}

/**
 * Lists saved `pre-migrate-*.json` backup files inside `<rootDir>/.an5/snapshots/`, newest first.
 */
export function listDataSnapshots(rootDir = process.cwd()): DataSnapshotEntry[] {
  const snapDir = path.join(rootDir, '.an5', 'snapshots');
  if (!fs.existsSync(snapDir) || !fs.statSync(snapDir).isDirectory()) {
    return [];
  }

  const names = fs
    .readdirSync(snapDir)
    .filter(file => file.startsWith('pre-migrate-') && file.endsWith('.json'))
    .sort((a, b) => b.slice(0, -5).localeCompare(a.slice(0, -5)));

  const entries: DataSnapshotEntry[] = [];
  for (const fileName of names) {
    const fullPath = path.join(snapDir, fileName);
    const stat = fs.statSync(fullPath);
    if (!stat.isFile()) continue;
    entries.push({
      fileName,
      relativePath: path.relative(rootDir, fullPath),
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
export function readDataSnapshot(fileName: string, rootDir = process.cwd()): MigrationDataSnapshot {
  const trimmed = fileName.trim();
  if (
    !trimmed ||
    trimmed.startsWith('-') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    !trimmed.endsWith('.json')
  ) {
    throw new Error('Data snapshot name must be a .json filename inside .an5/snapshots without path separators.');
  }
  const snapDir = path.join(rootDir, '.an5', 'snapshots');
  const fullPath = path.join(snapDir, trimmed);
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    throw new Error(`Data snapshot not found in .an5/snapshots: ${trimmed}`);
  }
  return JSON.parse(fs.readFileSync(fullPath, 'utf8')) as MigrationDataSnapshot;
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
  } catch {
    return false;
  }
}
