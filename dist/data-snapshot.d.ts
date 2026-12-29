import { Provider } from './generator/src/field-types';
import { MigrationDestructiveGroup } from './migration-core';
export declare const DEFAULT_MAX_DATA_SNAPSHOTS = 5;
export declare const DEFAULT_MAX_ROWS_PER_TABLE = 1000;
export declare const DEFAULT_DUMP_PAGE_SIZE = 500;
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
export declare function isCompressedSnapshotFile(fileName: string): boolean;
/**
 * Returns whether a filename follows an AN5 logical JSON/gzip snapshot naming convention.
 */
export declare function isDataSnapshotFileName(fileName: string): boolean;
/**
 * Builds a dialect-specific bounded SELECT query (fetching maxRows + 1 rows so callers
 * can detect truncation without issuing an extra COUNT(*) query).
 */
export declare function buildBoundedSelectSql(tableName: string, provider: Provider, maxRows?: number): string;
/**
 * Builds a dialect-specific paginated SELECT query for streaming/chunked logical table exports.
 */
export declare function buildPagedSelectSql(tableName: string, provider: Provider, offset: number, limit?: number): string;
export interface DecodeSnapshotValueOptions {
    /** PostgreSQL column category hint (`'array'` preserves native arrays for `pg`; `'json'` serializes scalars as valid JSON). */
    pgKind?: 'array' | 'json';
}
/**
 * Decodes normalized JSON snapshot column values back into driver-ready SQL parameters.
 */
export declare function decodeSnapshotValue(value: unknown, options?: DecodeSnapshotValueOptions): unknown;
/**
 * Exports a bounded JSON row-data backup for affected tables under `<rootDir>/.an5/snapshots/`
 * before running destructive migration statements on non-SQLite databases.
 */
export declare function snapshotMigrationTables(options: SnapshotMigrationTablesOptions): Promise<SnapshotMigrationTablesResult | undefined>;
/**
 * Streams full (or caller-bounded) paginated logical JSON row dumps for database tables
 * under `<rootDir>/.an5/snapshots/` (optionally gzip-compressed as `.json.gz` when
 * `compress` is set). Pages are written incrementally without buffering every table in memory.
 */
export declare function snapshotDatabaseTables(options: SnapshotDatabaseTablesOptions): Promise<SnapshotMigrationTablesResult>;
interface StreamedSnapshotTableMeta {
    key: string;
    table: string;
    rowCount: number;
    actualRowCount: number;
    truncated: boolean;
    skipped?: boolean | undefined;
    error?: string | undefined;
}
/**
 * Streams row objects for a single table from a `.json` or `.json.gz` logical
 * snapshot without retaining the rest of the file or previous rows in memory.
 */
export declare function streamSnapshotTableRows(fullPath: string, targetTable: string, onRow: (row: Record<string, unknown>) => Promise<void> | void): Promise<number>;
/**
 * Lists saved logical JSON / gzip snapshot files inside `<rootDir>/.an5/snapshots/`, newest first.
 * When `provider` is passed, only snapshots belonging to that provider are returned.
 */
export declare function listDataSnapshots(rootDir?: string, provider?: Provider): DataSnapshotEntry[];
/**
 * Lists saved logical JSON / gzip snapshot files inside `<rootDir>/.an5/snapshots/`, newest first,
 * streaming metadata from both `.json` and `.json.gz` dumps without whole-file `gunzipSync`/`JSON.parse`.
 */
export declare function listDataSnapshotsAsync(rootDir?: string, provider?: Provider): Promise<DataSnapshotEntry[]>;
/**
 * Resolves either a named logical snapshot or the newest snapshot for `provider` by
 * streaming only its metadata (`O(tables)` memory regardless of row payload size).
 */
export declare function resolveDataSnapshotMetadataAsync(provider: Provider, snapshotName?: string, rootDir?: string): Promise<{
    entry: DataSnapshotEntry;
    tables: Record<string, StreamedSnapshotTableMeta>;
}>;
/**
 * Safely reads and validates a logical JSON or `.json.gz` snapshot file by filename only (rejecting path traversal).
 */
export declare function readDataSnapshot(fileName: string, rootDir?: string): MigrationDataSnapshot;
/**
 * Resolves either a named `.json` snapshot inside `.an5/snapshots/` or the newest
 * logical snapshot belonging to `provider`.
 */
export declare function resolveDataSnapshot(provider: Provider, snapshotName?: string, rootDir?: string): {
    entry: DataSnapshotEntry;
    snapshot: MigrationDataSnapshot;
};
/**
 * Restores rows from a logical JSON snapshot back into the target database, ordering
 * deletes child-first and inserts parent-first to satisfy foreign-key constraints, saving a
 * pre-restore backup unless `skipSnapshot` is set, handling SQL Server `IDENTITY_INSERT`,
 * PostgreSQL `OVERRIDING SYSTEM VALUE` / sequence resets, and executing inside a transaction when available.
 */
export declare function restoreDataSnapshot(options: RestoreDataSnapshotOptions): Promise<RestoreDataSnapshotResult>;
/**
 * Warns and interactively confirms destructive `db:migrate` operations (`apply` / `rollback`)
 * before mutating the database, while allowing `--yes`/`-y` or non-interactive scripts to proceed.
 */
export declare function confirmDestructiveMigration(options: DestructiveConfirmationOptions): Promise<boolean>;
export {};
