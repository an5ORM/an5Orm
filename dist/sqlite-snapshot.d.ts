export interface SqliteSnapshotOptions {
    dryRun?: boolean | undefined;
    skipSnapshot?: boolean | undefined;
    rootDir?: string | undefined;
    maxSnapshots?: number | undefined;
}
/**
 * Resolves a file-backed SQLite connection string to an absolute file path,
 * returning `null` for non-SQLite or in-memory targets.
 */
export declare function resolveSqliteFilePath(connectionString: string, rootDir?: string): string | null;
/**
 * Saves a pre-mutation backup copy of an existing file-backed SQLite database
 * under `<rootDir>/.an5/snapshots/` and retains the newest snapshots.
 */
export declare function snapshotSqliteIfNeeded(connectionString: string, options?: SqliteSnapshotOptions): string | undefined;
