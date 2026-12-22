"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseSnapshotOptions = parseSnapshotOptions;
exports.resolveSqliteFilePath = resolveSqliteFilePath;
exports.snapshotSqliteIfNeeded = snapshotSqliteIfNeeded;
exports.listSqliteSnapshots = listSqliteSnapshots;
exports.resolveSqliteSnapshot = resolveSqliteSnapshot;
exports.restoreSqliteSnapshot = restoreSqliteSnapshot;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const SQLITE_SUFFIXES = ['.sqlite', '.sqlite3', '.db'];
const SQLITE_SIDECAR_SUFFIXES = ['-wal', '-shm', '-journal'];
function parsePositiveIntOption(optionName, rawValue) {
    if (!rawValue || !/^\d+$/.test(rawValue)) {
        throw new Error(`Option "${optionName}" requires a positive integer value.`);
    }
    const parsed = Number.parseInt(rawValue, 10);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
        throw new Error(`Option "${optionName}" requires a positive integer value.`);
    }
    return parsed;
}
function parseTablesOption(rawValue) {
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
function parseSnapshotOptions(rawArgs, defaultAction = 'list') {
    let action = defaultAction;
    let args = rawArgs;
    const first = rawArgs[0];
    if (first === 'list' || first === 'create' || first === 'restore') {
        action = first;
        args = rawArgs.slice(1);
    }
    let preview = false;
    let skipSnapshot = false;
    let yes = false;
    let maxRows;
    let pageSize;
    let tables;
    let compress = false;
    let snapshotName;
    for (let i = 0; i < args.length; i += 1) {
        const arg = args[i];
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
function extractAdoDataSource(connectionString) {
    if (!/^(?:data\s*source|datasource)\s*=/i.test(connectionString) && /^[a-z][a-z0-9+.-]*:/i.test(connectionString)) {
        return null;
    }
    if (!connectionString.includes(';') && !/^(?:data\s*source|datasource)\s*=/i.test(connectionString)) {
        return null;
    }
    for (const rawPart of connectionString.split(';')) {
        const part = rawPart.trim();
        const eqIdx = part.indexOf('=');
        if (eqIdx === -1)
            continue;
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
function resolveSqliteFilePath(connectionString, rootDir = process.cwd()) {
    const trimmed = connectionString.trim();
    if (!trimmed || NON_SQLITE_SCHEME_PREFIX.test(trimmed))
        return null;
    const adoTarget = extractAdoDataSource(trimmed);
    const candidate = adoTarget ?? trimmed;
    if (!candidate)
        return null;
    let rawTarget = null;
    if (/^(?:sqlite|file):/i.test(candidate)) {
        const cleanUri = candidate.split('#')[0].split('?')[0].trim();
        if (/^(?:sqlite|file):(?:\/\/\/?|\/\/localhost\/)?:memory:$/i.test(cleanUri)) {
            return null;
        }
        rawTarget = cleanUri
            .replace(/^(?:sqlite|file):\/\/localhost\//i, '/')
            .replace(/^(?:sqlite|file):\/\/\//i, '/')
            .replace(/^(?:sqlite|file):\/\//i, '')
            .replace(/^(?:sqlite|file):/i, '')
            .trim();
    }
    else {
        const cleanCandidate = candidate.split('#')[0].split('?')[0].trim();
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
    return path_1.default.isAbsolute(rawTarget) ? rawTarget : path_1.default.resolve(rootDir, rawTarget);
}
function requireSqliteFilePath(connectionString, rootDir) {
    const dbPath = resolveSqliteFilePath(connectionString, rootDir);
    if (!dbPath) {
        throw new Error('SQLite snapshots require a file-backed SQLite connection string (sqlite:, file:, Data Source=, or .sqlite/.sqlite3/.db path).');
    }
    return dbPath;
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
/**
 * Lists saved `.an5/snapshots/*.bak` backups for a file-backed SQLite database, newest first.
 */
function listSqliteSnapshots(connectionString, rootDir = process.cwd()) {
    const dbPath = requireSqliteFilePath(connectionString, rootDir);
    const snapDir = path_1.default.join(rootDir, '.an5', 'snapshots');
    if (!fs_1.default.existsSync(snapDir) || !fs_1.default.statSync(snapDir).isDirectory()) {
        return [];
    }
    const prefix = `${path_1.default.basename(dbPath)}.`;
    const names = fs_1.default
        .readdirSync(snapDir)
        .filter((f) => f.startsWith(prefix) && f.endsWith('.bak'))
        .sort((a, b) => b.slice(0, -4).localeCompare(a.slice(0, -4)));
    const entries = [];
    for (const fileName of names) {
        const fullPath = path_1.default.join(snapDir, fileName);
        const stat = fs_1.default.statSync(fullPath);
        if (!stat.isFile())
            continue;
        entries.push({
            fileName,
            relativePath: path_1.default.relative(rootDir, fullPath),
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
function resolveSqliteSnapshot(connectionString, snapshotName, rootDir = process.cwd()) {
    const dbPath = requireSqliteFilePath(connectionString, rootDir);
    const baseName = path_1.default.basename(dbPath);
    const entries = listSqliteSnapshots(connectionString, rootDir);
    if (snapshotName === undefined) {
        const latest = entries[0];
        if (!latest) {
            throw new Error(`No SQLite snapshots found for ${baseName} in .an5/snapshots.`);
        }
        return latest;
    }
    const trimmed = snapshotName.trim();
    if (!trimmed ||
        trimmed.startsWith('-') ||
        trimmed.includes('/') ||
        trimmed.includes('\\') ||
        trimmed.includes('..')) {
        throw new Error('Snapshot name must be a filename inside .an5/snapshots without path separators.');
    }
    const matched = entries.find((entry) => entry.fileName === trimmed);
    if (matched)
        return matched;
    const snapDir = path_1.default.join(rootDir, '.an5', 'snapshots');
    const candidate = path_1.default.join(snapDir, trimmed);
    if (fs_1.default.existsSync(candidate) && fs_1.default.statSync(candidate).isFile()) {
        throw new Error(`Snapshot "${trimmed}" does not belong to target SQLite database "${baseName}".`);
    }
    throw new Error(`Snapshot "${trimmed}" was not found for ${baseName} in .an5/snapshots.`);
}
/**
 * Restores a saved `.an5/snapshots/*.bak` backup to the target SQLite database,
 * optionally taking a pre-restore safety snapshot and clearing stale `-wal`/`-shm`/`-journal` sidecars.
 */
function restoreSqliteSnapshot(connectionString, options = {}) {
    const rootDir = options.rootDir ?? process.cwd();
    const dbPath = requireSqliteFilePath(connectionString, rootDir);
    const snapshot = resolveSqliteSnapshot(connectionString, options.snapshotName, rootDir);
    const targetRelativePath = path_1.default.relative(rootDir, dbPath) || path_1.default.basename(dbPath);
    const existingSidecars = SQLITE_SIDECAR_SUFFIXES
        .map((suffix) => `${dbPath}${suffix}`)
        .filter((sidecar) => fs_1.default.existsSync(sidecar));
    if (options.dryRun) {
        return {
            dryRun: true,
            targetPath: dbPath,
            targetRelativePath,
            snapshot,
            removedSidecars: existingSidecars.map((sidecar) => path_1.default.relative(rootDir, sidecar)),
        };
    }
    const targetDir = path_1.default.dirname(dbPath);
    fs_1.default.mkdirSync(targetDir, { recursive: true });
    // Stage a copy next to the destination first so retention pruning during the
    // pre-restore safety snapshot cannot delete the snapshot being restored.
    const tmpPath = path_1.default.join(targetDir, `.${path_1.default.basename(dbPath)}.an5-restore-${process.pid}-${Date.now()}.tmp`);
    fs_1.default.copyFileSync(snapshot.fullPath, tmpPath);
    let backupRelativePath;
    try {
        if (fs_1.default.existsSync(dbPath) && !options.skipSnapshot) {
            backupRelativePath = snapshotSqliteIfNeeded(connectionString, {
                rootDir,
                maxSnapshots: options.maxSnapshots,
            });
        }
        fs_1.default.renameSync(tmpPath, dbPath);
    }
    catch (err) {
        try {
            if (fs_1.default.existsSync(tmpPath))
                fs_1.default.unlinkSync(tmpPath);
        }
        catch {
            // Ignore staging cleanup errors.
        }
        throw err;
    }
    const removedSidecars = [];
    for (const sidecar of existingSidecars) {
        if (!fs_1.default.existsSync(sidecar))
            continue;
        fs_1.default.unlinkSync(sidecar);
        removedSidecars.push(path_1.default.relative(rootDir, sidecar));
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
//# sourceMappingURL=sqlite-snapshot.js.map