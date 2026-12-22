import fs from 'fs';
import path from 'path';

const SQLITE_SUFFIXES = ['.sqlite', '.sqlite3', '.db'];
const SQLITE_SIDECAR_SUFFIXES = ['-wal', '-shm', '-journal'];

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

function parsePositiveIntOption(optionName: string, rawValue: string | undefined): number {
  if (!rawValue || !/^\d+$/.test(rawValue)) {
    throw new Error(`Option "${optionName}" requires a positive integer value.`);
  }
  const parsed = Number.parseInt(rawValue, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`Option "${optionName}" requires a positive integer value.`);
  }
  return parsed;
}

function parseTablesOption(rawValue: string | undefined): string[] {
  if (!rawValue) {
    throw new Error('Option "--tables" requires a comma-separated list of table names.');
  }
  const parsed = rawValue
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  if (parsed.length === 0) {
    throw new Error('Option "--tables" requires at least one table name.');
  }
  return parsed;
}

/**
 * Parses CLI arguments for `db:snapshot` (`list`, `create`, `restore`) and `db:restore`.
 */
export function parseSnapshotOptions(
  rawArgs: string[],
  defaultAction: SnapshotAction = 'list',
): SnapshotOptions {
  let action: SnapshotAction = defaultAction;
  let args = rawArgs;
  const first = rawArgs[0];
  if (first === 'list' || first === 'create' || first === 'restore') {
    action = first;
    args = rawArgs.slice(1);
  }

  let preview = false;
  let skipSnapshot = false;
  let yes = false;
  let maxRows: number | undefined;
  let pageSize: number | undefined;
  let tables: string[] | undefined;
  let compress = false;
  let snapshotName: string | undefined;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === '--preview' || arg === '--dry-run') {
      if (action !== 'restore') {
        throw new Error(`Option "${arg}" is only supported for snapshot restore.`);
      }
      preview = true;
      continue;
    }
    if (arg === '--no-snapshot') {
      if (action !== 'restore') {
        throw new Error(`Option "${arg}" is only supported for snapshot restore.`);
      }
      skipSnapshot = true;
      continue;
    }
    if (arg === '--yes' || arg === '-y') {
      if (action !== 'restore') {
        throw new Error(`Option "${arg}" is only supported for snapshot restore.`);
      }
      yes = true;
      continue;
    }
    if (arg === '--max-rows' || arg.startsWith('--max-rows=')) {
      if (action !== 'create') {
        throw new Error('Option "--max-rows" is only supported for snapshot create.');
      }
      const value = arg.startsWith('--max-rows=') ? arg.slice('--max-rows='.length) : args[++i];
      maxRows = parsePositiveIntOption('--max-rows', value);
      continue;
    }
    if (arg === '--page-size' || arg.startsWith('--page-size=')) {
      if (action !== 'create') {
        throw new Error('Option "--page-size" is only supported for snapshot create.');
      }
      const value = arg.startsWith('--page-size=') ? arg.slice('--page-size='.length) : args[++i];
      pageSize = parsePositiveIntOption('--page-size', value);
      continue;
    }
    if (arg === '--tables' || arg.startsWith('--tables=')) {
      if (action !== 'create') {
        throw new Error('Option "--tables" is only supported for snapshot create.');
      }
      const value = arg.startsWith('--tables=') ? arg.slice('--tables='.length) : args[++i];
      const nextTables = parseTablesOption(value);
      tables = tables ? [...tables, ...nextTables] : nextTables;
      continue;
    }
    if (arg === '--compress' || arg === '--gzip' || arg === '-z') {
      if (action !== 'create') {
        throw new Error(`Option "${arg}" is only supported for snapshot create.`);
      }
      compress = true;
      continue;
    }
    if (arg.startsWith('-')) {
      throw new Error(`Unknown option "${arg}".`);
    }
    if (action !== 'restore') {
      throw new Error(`Unexpected argument "${arg}" for snapshot ${action}.`);
    }
    if (snapshotName !== undefined) {
      throw new Error(`Unexpected extra argument "${arg}"; pass at most one snapshot filename.`);
    }
    snapshotName = arg;
  }

  return {
    action,
    snapshotName,
    preview,
    skipSnapshot,
    ...(yes ? { yes: true } : {}),
    ...(maxRows !== undefined ? { maxRows } : {}),
    ...(pageSize !== undefined ? { pageSize } : {}),
    ...(tables !== undefined ? { tables } : {}),
    ...(compress ? { compress: true } : {}),
  };
}

const NON_SQLITE_SCHEME_PREFIX = /^(?:postgres(?:ql)?|mysql2?|mariadb|mssql|sqlserver|googlesheets):/i;

function extractAdoDataSource(connectionString: string): string | null {
  if (!/^(?:data\s*source|datasource)\s*=/i.test(connectionString) && /^[a-z][a-z0-9+.-]*:/i.test(connectionString)) {
    return null;
  }
  if (!connectionString.includes(';') && !/^(?:data\s*source|datasource)\s*=/i.test(connectionString)) {
    return null;
  }
  for (const rawPart of connectionString.split(';')) {
    const part = rawPart.trim();
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim().toLowerCase().replace(/[\s_-]+/g, '');
    if (key === 'datasource') {
      return part.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '').trim();
    }
  }
  return null;
}

/**
 * Resolves a file-backed SQLite connection string (`sqlite:`, `file:`, `Data Source=`,
 * or bare `.sqlite`/`.sqlite3`/`.db` paths with optional query/fragment parameters)
 * to an absolute file path, returning `null` for non-SQLite or in-memory targets.
 */
export function resolveSqliteFilePath(connectionString: string, rootDir = process.cwd()): string | null {
  const trimmed = connectionString.trim();
  if (!trimmed || NON_SQLITE_SCHEME_PREFIX.test(trimmed)) return null;

  const adoTarget = extractAdoDataSource(trimmed);
  const candidate = adoTarget ?? trimmed;
  if (!candidate) return null;

  let rawTarget: string | null = null;
  if (/^(?:sqlite|file):/i.test(candidate)) {
    const cleanUri = candidate.split('#')[0]!.split('?')[0]!.trim();
    if (/^(?:sqlite|file):(?:\/\/\/?|\/\/localhost\/)?:memory:$/i.test(cleanUri)) {
      return null;
    }
    rawTarget = cleanUri
      .replace(/^(?:sqlite|file):\/\/localhost\//i, '/')
      .replace(/^(?:sqlite|file):\/\/\//i, '/')
      .replace(/^(?:sqlite|file):\/\//i, '')
      .replace(/^(?:sqlite|file):/i, '')
      .trim();
  } else {
    const cleanCandidate = candidate.split('#')[0]!.split('?')[0]!.trim();
    if (/^:memory:$/i.test(cleanCandidate)) {
      return null;
    }
    if (SQLITE_SUFFIXES.some((suffix) => cleanCandidate.toLowerCase().endsWith(suffix))) {
      rawTarget = cleanCandidate;
    }
  }

  if (!rawTarget || /^:memory:$/i.test(rawTarget)) {
    return null;
  }

  return path.isAbsolute(rawTarget) ? rawTarget : path.resolve(rootDir, rawTarget);
}

function requireSqliteFilePath(connectionString: string, rootDir: string): string {
  const dbPath = resolveSqliteFilePath(connectionString, rootDir);
  if (!dbPath) {
    throw new Error(
      'SQLite snapshots require a file-backed SQLite connection string (sqlite:, file:, Data Source=, or .sqlite/.sqlite3/.db path).',
    );
  }
  return dbPath;
}

/**
 * Saves a pre-mutation backup copy of an existing file-backed SQLite database
 * under `<rootDir>/.an5/snapshots/` and retains the newest snapshots.
 */
export function snapshotSqliteIfNeeded(
  connectionString: string,
  options: SqliteSnapshotOptions = {},
): string | undefined {
  if (options.dryRun || options.skipSnapshot) return undefined;

  const rootDir = options.rootDir ?? process.cwd();
  const dbPath = resolveSqliteFilePath(connectionString, rootDir);
  if (!dbPath || !fs.existsSync(dbPath) || !fs.statSync(dbPath).isFile()) {
    return undefined;
  }

  const snapDir = path.join(rootDir, '.an5', 'snapshots');
  fs.mkdirSync(snapDir, { recursive: true });

  const baseName = path.basename(dbPath);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let snapPath = path.join(snapDir, `${baseName}.${stamp}.bak`);
  let seq = 1;
  while (fs.existsSync(snapPath)) {
    snapPath = path.join(snapDir, `${baseName}.${stamp}-${String(seq).padStart(2, '0')}.bak`);
    seq += 1;
  }

  fs.copyFileSync(dbPath, snapPath);

  const maxSnapshots = options.maxSnapshots ?? 5;
  const prefix = `${baseName}.`;
  // Strip `.bak` before sorting so `-01` suffixes sort strictly after the unsuffixed millisecond stamp.
  const existing = fs
    .readdirSync(snapDir)
    .filter((f) => f.startsWith(prefix) && f.endsWith('.bak'))
    .sort((a, b) => b.slice(0, -4).localeCompare(a.slice(0, -4)));
  for (const old of existing.slice(maxSnapshots)) {
    try {
      fs.unlinkSync(path.join(snapDir, old));
    } catch {
      // Ignore cleanup errors for stale snapshot files.
    }
  }

  return path.relative(rootDir, snapPath);
}

/**
 * Lists saved `.an5/snapshots/*.bak` backups for a file-backed SQLite database, newest first.
 */
export function listSqliteSnapshots(
  connectionString: string,
  rootDir = process.cwd(),
): SqliteSnapshotEntry[] {
  const dbPath = requireSqliteFilePath(connectionString, rootDir);
  const snapDir = path.join(rootDir, '.an5', 'snapshots');
  if (!fs.existsSync(snapDir) || !fs.statSync(snapDir).isDirectory()) {
    return [];
  }

  const prefix = `${path.basename(dbPath)}.`;
  const names = fs
    .readdirSync(snapDir)
    .filter((f) => f.startsWith(prefix) && f.endsWith('.bak'))
    .sort((a, b) => b.slice(0, -4).localeCompare(a.slice(0, -4)));

  const entries: SqliteSnapshotEntry[] = [];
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
 * Resolves either a named snapshot inside `.an5/snapshots/` or the newest snapshot
 * for the target file-backed SQLite database.
 */
export function resolveSqliteSnapshot(
  connectionString: string,
  snapshotName?: string,
  rootDir = process.cwd(),
): SqliteSnapshotEntry {
  const dbPath = requireSqliteFilePath(connectionString, rootDir);
  const baseName = path.basename(dbPath);
  const entries = listSqliteSnapshots(connectionString, rootDir);

  if (snapshotName === undefined) {
    const latest = entries[0];
    if (!latest) {
      throw new Error(`No SQLite snapshots found for ${baseName} in .an5/snapshots.`);
    }
    return latest;
  }

  const trimmed = snapshotName.trim();
  if (
    !trimmed ||
    trimmed.startsWith('-') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('..')
  ) {
    throw new Error('Snapshot name must be a filename inside .an5/snapshots without path separators.');
  }

  const matched = entries.find((entry) => entry.fileName === trimmed);
  if (matched) return matched;

  const snapDir = path.join(rootDir, '.an5', 'snapshots');
  const candidate = path.join(snapDir, trimmed);
  if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
    throw new Error(
      `Snapshot "${trimmed}" does not belong to target SQLite database "${baseName}".`,
    );
  }

  throw new Error(`Snapshot "${trimmed}" was not found for ${baseName} in .an5/snapshots.`);
}

/**
 * Restores a saved `.an5/snapshots/*.bak` backup to the target SQLite database,
 * optionally taking a pre-restore safety snapshot and clearing stale `-wal`/`-shm`/`-journal` sidecars.
 */
export function restoreSqliteSnapshot(
  connectionString: string,
  options: SqliteRestoreOptions = {},
): SqliteRestoreResult {
  const rootDir = options.rootDir ?? process.cwd();
  const dbPath = requireSqliteFilePath(connectionString, rootDir);
  const snapshot = resolveSqliteSnapshot(connectionString, options.snapshotName, rootDir);
  const targetRelativePath = path.relative(rootDir, dbPath) || path.basename(dbPath);

  const existingSidecars = SQLITE_SIDECAR_SUFFIXES
    .map((suffix) => `${dbPath}${suffix}`)
    .filter((sidecar) => fs.existsSync(sidecar));

  if (options.dryRun) {
    return {
      dryRun: true,
      targetPath: dbPath,
      targetRelativePath,
      snapshot,
      removedSidecars: existingSidecars.map((sidecar) => path.relative(rootDir, sidecar)),
    };
  }

  const targetDir = path.dirname(dbPath);
  fs.mkdirSync(targetDir, { recursive: true });

  // Stage a copy next to the destination first so retention pruning during the
  // pre-restore safety snapshot cannot delete the snapshot being restored.
  const tmpPath = path.join(
    targetDir,
    `.${path.basename(dbPath)}.an5-restore-${process.pid}-${Date.now()}.tmp`,
  );
  fs.copyFileSync(snapshot.fullPath, tmpPath);

  let backupRelativePath: string | undefined;
  try {
    if (fs.existsSync(dbPath) && !options.skipSnapshot) {
      backupRelativePath = snapshotSqliteIfNeeded(connectionString, {
        rootDir,
        maxSnapshots: options.maxSnapshots,
      });
    }
    fs.renameSync(tmpPath, dbPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore staging cleanup errors.
    }
    throw err;
  }

  const removedSidecars: string[] = [];
  for (const sidecar of existingSidecars) {
    if (!fs.existsSync(sidecar)) continue;
    fs.unlinkSync(sidecar);
    removedSidecars.push(path.relative(rootDir, sidecar));
  }

  return {
    dryRun: false,
    targetPath: dbPath,
    targetRelativePath,
    snapshot,
    backupRelativePath,
    removedSidecars,
  };
}
