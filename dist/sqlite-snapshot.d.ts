export interface SqliteSnapshotOptions {
    dryRun?: boolean | undefined;
    skipSnapshot?: boolean | undefined;
    rootDir?: string | undefined;
    maxSnapshots?: number | undefined;
}
export type SnapshotAction = 'list' | 'create' | 'restore';
export interface SnapshotOptions {
    action: SnapshotAction;
    snapshotName?: string | undefined;
    preview: boolean;
    skipSnapshot: boolean;
    yes?: boolean | undefined;
    maxRows?: number | undefined;
    pageSize?: number | undefined;
    tables?: string[] | undefined;
    compress?: boolean | undefined;
}
export interface SqliteSnapshotEntry {
    fileName: string;
    relativePath: string;
    fullPath: string;
    sizeBytes: number;
    modifiedAt: string;
}
export interface SqliteRestoreOptions {
    dryRun?: boolean | undefined;
    skipSnapshot?: boolean | undefined;
    rootDir?: string | undefined;
    snapshotName?: string | undefined;
    maxSnapshots?: number | undefined;
}
export interface SqliteRestoreResult {
    dryRun: boolean;
    targetPath: string;
    targetRelativePath: string;
    snapshot: SqliteSnapshotEntry;
    backupRelativePath?: string | undefined;
    removedSidecars: string[];
}
/**
 * Parses CLI arguments for `db:snapshot` (`list`, `create`, `restore`) and `db:restore`.
 */
export declare function parseSnapshotOptions(rawArgs: string[], defaultAction?: SnapshotAction): SnapshotOptions;
/**
 * Resolves a file-backed SQLite connection string (`sqlite:`, `file:`, `Data Source=`,
 * or bare `.sqlite`/`.sqlite3`/`.db` paths with optional query/fragment parameters)
 * to an absolute file path, returning `null` for non-SQLite or in-memory targets.
 */
export declare function resolveSqliteFilePath(connectionString: string, rootDir?: string): string | null;
/**
 * Saves a pre-mutation backup copy of an existing file-backed SQLite database
 * under `<rootDir>/.an5/snapshots/` and retains the newest snapshots.
 */
export declare function snapshotSqliteIfNeeded(connectionString: string, options?: SqliteSnapshotOptions): string | undefined;
/**
 * Lists saved `.an5/snapshots/*.bak` backups for a file-backed SQLite database, newest first.
 */
export declare function listSqliteSnapshots(connectionString: string, rootDir?: string): SqliteSnapshotEntry[];
/**
 * Resolves either a named snapshot inside `.an5/snapshots/` or the newest snapshot
 * for the target file-backed SQLite database.
 */
export declare function resolveSqliteSnapshot(connectionString: string, snapshotName?: string, rootDir?: string): SqliteSnapshotEntry;
/**
 * Restores a saved `.an5/snapshots/*.bak` backup to the target SQLite database,
 * optionally taking a pre-restore safety snapshot and clearing stale `-wal`/`-shm`/`-journal` sidecars.
 */
export declare function restoreSqliteSnapshot(connectionString: string, options?: SqliteRestoreOptions): SqliteRestoreResult;
//# sourceMappingURL=sqlite-snapshot.d.ts.map