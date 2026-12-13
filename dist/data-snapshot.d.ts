import { Provider } from './generator/src/field-types';
import { MigrationDestructiveGroup } from './migration-core';
export declare const DEFAULT_MAX_DATA_SNAPSHOTS = 5;
export declare const DEFAULT_MAX_ROWS_PER_TABLE = 1000;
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
/**
 * Builds a dialect-specific bounded SELECT query (fetching maxRows + 1 rows so callers
 * can detect truncation without issuing an extra COUNT(*) query).
 */
export declare function buildBoundedSelectSql(tableName: string, provider: Provider, maxRows?: number): string;
/**
 * Exports a bounded JSON row-data backup for affected tables under `<rootDir>/.an5/snapshots/`
 * before running destructive migration statements on non-SQLite databases.
 */
export declare function snapshotMigrationTables(options: SnapshotMigrationTablesOptions): Promise<SnapshotMigrationTablesResult | undefined>;
/**
 * Lists saved `pre-migrate-*.json` backup files inside `<rootDir>/.an5/snapshots/`, newest first.
 */
export declare function listDataSnapshots(rootDir?: string): DataSnapshotEntry[];
/**
 * Safely reads and validates a `pre-migrate-*.json` backup file by filename only (rejecting path traversal).
 */
export declare function readDataSnapshot(fileName: string, rootDir?: string): MigrationDataSnapshot;
/**
 * Warns and interactively confirms destructive `db:migrate` operations (`apply` / `rollback`)
 * before mutating the database, while allowing `--yes`/`-y` or non-interactive scripts to proceed.
 */
export declare function confirmDestructiveMigration(options: DestructiveConfirmationOptions): Promise<boolean>;
