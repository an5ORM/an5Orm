"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolveSqliteFilePath = resolveSqliteFilePath;
exports.snapshotSqliteIfNeeded = snapshotSqliteIfNeeded;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const SQLITE_SUFFIXES = ['.sqlite', '.sqlite3', '.db'];
/**
 * Resolves a file-backed SQLite connection string to an absolute file path,
 * returning `null` for non-SQLite or in-memory targets.
 */
function resolveSqliteFilePath(connectionString, rootDir = process.cwd()) {
    const trimmed = connectionString.trim();
    if (!trimmed)
        return null;
    let rawTarget = null;
    if (/^(?:sqlite|file):/i.test(trimmed)) {
        rawTarget = trimmed
            .replace(/^(?:sqlite|file):\/\/\//i, '/')
            .replace(/^(?:sqlite|file):\/\//i, '')
            .replace(/^(?:sqlite|file):/i, '')
            .trim();
    }
    else {
        const lower = trimmed.toLowerCase();
        if (SQLITE_SUFFIXES.some((suffix) => lower.endsWith(suffix))) {
            rawTarget = trimmed;
        }
    }
    if (!rawTarget || rawTarget === ':memory:' || rawTarget.startsWith(':memory:?')) {
        return null;
    }
    return path_1.default.isAbsolute(rawTarget) ? rawTarget : path_1.default.resolve(rootDir, rawTarget);
}
/**
 * Saves a pre-mutation backup copy of an existing file-backed SQLite database
 * under `<rootDir>/.an5/snapshots/` and retains the newest snapshots.
 */
function snapshotSqliteIfNeeded(connectionString, options = {}) {
    if (options.dryRun || options.skipSnapshot)
        return undefined;
    const rootDir = options.rootDir ?? process.cwd();
    const dbPath = resolveSqliteFilePath(connectionString, rootDir);
    if (!dbPath || !fs_1.default.existsSync(dbPath) || !fs_1.default.statSync(dbPath).isFile()) {
        return undefined;
    }
    const snapDir = path_1.default.join(rootDir, '.an5', 'snapshots');
    fs_1.default.mkdirSync(snapDir, { recursive: true });
    const baseName = path_1.default.basename(dbPath);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    let snapPath = path_1.default.join(snapDir, `${baseName}.${stamp}.bak`);
    let seq = 1;
    while (fs_1.default.existsSync(snapPath)) {
        snapPath = path_1.default.join(snapDir, `${baseName}.${stamp}-${String(seq).padStart(2, '0')}.bak`);
        seq += 1;
    }
    fs_1.default.copyFileSync(dbPath, snapPath);
    const maxSnapshots = options.maxSnapshots ?? 5;
    const prefix = `${baseName}.`;
    // Strip `.bak` before sorting so `-01` suffixes sort strictly after the unsuffixed millisecond stamp.
    const existing = fs_1.default
        .readdirSync(snapDir)
        .filter((f) => f.startsWith(prefix) && f.endsWith('.bak'))
        .sort((a, b) => b.slice(0, -4).localeCompare(a.slice(0, -4)));
    for (const old of existing.slice(maxSnapshots)) {
        try {
            fs_1.default.unlinkSync(path_1.default.join(snapDir, old));
        }
        catch {
            // Ignore cleanup errors for stale snapshot files.
        }
    }
    return path_1.default.relative(rootDir, snapPath);
}
