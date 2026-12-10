import fs from 'fs';
import path from 'path';

const SQLITE_SUFFIXES = ['.sqlite', '.sqlite3', '.db'];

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
export function resolveSqliteFilePath(connectionString: string, rootDir = process.cwd()): string | null {
  const trimmed = connectionString.trim();
  if (!trimmed) return null;

  let rawTarget: string | null = null;
  if (/^(?:sqlite|file):/i.test(trimmed)) {
    rawTarget = trimmed
      .replace(/^(?:sqlite|file):\/\/\//i, '/')
      .replace(/^(?:sqlite|file):\/\//i, '')
      .replace(/^(?:sqlite|file):/i, '')
      .trim();
  } else {
    const lower = trimmed.toLowerCase();
    if (SQLITE_SUFFIXES.some((suffix) => lower.endsWith(suffix))) {
      rawTarget = trimmed;
    }
  }

  if (!rawTarget || rawTarget === ':memory:' || rawTarget.startsWith(':memory:?')) {
    return null;
  }

  return path.isAbsolute(rawTarget) ? rawTarget : path.resolve(rootDir, rawTarget);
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
