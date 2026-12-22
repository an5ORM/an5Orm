'use strict';

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const ROOT = path.join(__dirname, '..');
const CLI_PATH = path.join(ROOT, 'dist', 'cli.js');
const {
  listSqliteSnapshots,
  parseSnapshotOptions,
  resolveSqliteSnapshot,
  restoreSqliteSnapshot,
  snapshotSqliteIfNeeded,
} = require(path.join(ROOT, 'dist', 'sqlite-snapshot.js'));

function loadSqlite() {
  for (const candidate of [
    path.join(ROOT, 'node_modules', 'better-sqlite3'),
    path.join(ROOT, '..', 'an5example', 'node_modules', 'better-sqlite3'),
    path.join(ROOT, '..', 'node_modules', 'better-sqlite3'),
  ]) {
    if (fs.existsSync(candidate)) return require(candidate);
  }
  return null;
}

const SQLite = loadSqlite();
const maybeSqlite = SQLite ? test : test.skip;

test('parseSnapshotOptions handles list/create/restore, default action, flags, and rejections', () => {
  assert.deepEqual(parseSnapshotOptions([]), {
    action: 'list',
    snapshotName: undefined,
    preview: false,
    skipSnapshot: false,
  });
  assert.deepEqual(parseSnapshotOptions(['list']), {
    action: 'list',
    snapshotName: undefined,
    preview: false,
    skipSnapshot: false,
  });
  assert.deepEqual(parseSnapshotOptions(['create']), {
    action: 'create',
    snapshotName: undefined,
    preview: false,
    skipSnapshot: false,
  });
  assert.deepEqual(parseSnapshotOptions([], 'restore'), {
    action: 'restore',
    snapshotName: undefined,
    preview: false,
    skipSnapshot: false,
  });
  assert.deepEqual(parseSnapshotOptions(['restore', 'app.sqlite.2026.bak', '--dry-run', '--no-snapshot']), {
    action: 'restore',
    snapshotName: 'app.sqlite.2026.bak',
    preview: true,
    skipSnapshot: true,
  });
  assert.deepEqual(parseSnapshotOptions(['--preview', 'app.sqlite.2026.bak'], 'restore'), {
    action: 'restore',
    snapshotName: 'app.sqlite.2026.bak',
    preview: true,
    skipSnapshot: false,
  });

  assert.throws(() => parseSnapshotOptions(['list', '--preview']), /only supported for snapshot restore/);
  assert.throws(() => parseSnapshotOptions(['create', '--no-snapshot']), /only supported for snapshot restore/);
  assert.throws(() => parseSnapshotOptions(['list', '--yes']), /only supported for snapshot restore/);
  assert.throws(() => parseSnapshotOptions(['restore', '--max-rows', '10']), /only supported for snapshot create/);
  assert.throws(() => parseSnapshotOptions(['list', '--tables', 'users']), /only supported for snapshot create/);
  assert.throws(() => parseSnapshotOptions(['create', '--page-size', '0']), /positive integer/);
  assert.throws(() => parseSnapshotOptions(['create', '--tables', ',']), /at least one table/);
  assert.throws(() => parseSnapshotOptions(['list', 'extra']), /Unexpected argument "extra"/);
  assert.throws(() => parseSnapshotOptions(['restore', '--unknown']), /Unknown option "--unknown"/);
  assert.throws(
    () => parseSnapshotOptions(['restore', 'a.bak', 'b.bak']),
    /at most one snapshot filename/,
  );

  assert.deepEqual(
    parseSnapshotOptions(['create', '--tables', 'users,orders', '--page-size=250', '--max-rows', '5000']),
    {
      action: 'create',
      snapshotName: undefined,
      preview: false,
      skipSnapshot: false,
      maxRows: 5000,
      pageSize: 250,
      tables: ['users', 'orders'],
    },
  );
  assert.deepEqual(
    parseSnapshotOptions(['pre-migrate-apply-postgres.2026.json', '--yes'], 'restore'),
    {
      action: 'restore',
      snapshotName: 'pre-migrate-apply-postgres.2026.json',
      preview: false,
      skipSnapshot: false,
      yes: true,
    },
  );
  assert.deepEqual(parseSnapshotOptions(['create', '--compress']), {
    action: 'create',
    snapshotName: undefined,
    preview: false,
    skipSnapshot: false,
    compress: true,
  });
  assert.deepEqual(parseSnapshotOptions(['create', '-z', '--gzip']), {
    action: 'create',
    snapshotName: undefined,
    preview: false,
    skipSnapshot: false,
    compress: true,
  });
  assert.throws(() => parseSnapshotOptions(['list', '--compress']), /only supported for snapshot create/);
  assert.throws(() => parseSnapshotOptions(['restore', '-z']), /only supported for snapshot create/);
});

test('listSqliteSnapshots, resolveSqliteSnapshot, and restoreSqliteSnapshot enforce safety and clear sidecars', () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-snapshot-helper-'));
  try {
    const dbPath = path.join(workDir, 'app.sqlite');
    const otherDbPath = path.join(workDir, 'other.sqlite');
    const conn = `sqlite:${dbPath}`;

    assert.deepEqual(listSqliteSnapshots(conn, workDir), []);
    assert.throws(() => resolveSqliteSnapshot(conn, undefined, workDir), /No SQLite snapshots found/);
    assert.throws(() => listSqliteSnapshots(':memory:', workDir), /file-backed SQLite connection/);
    assert.throws(() => listSqliteSnapshots('postgres://user:pass@localhost:5432/app', workDir), /file-backed SQLite/);

    // Create 5 snapshots so the oldest one sits at the retention boundary.
    const createdNames = [];
    for (let i = 1; i <= 5; i++) {
      fs.writeFileSync(dbPath, `state-${i}`, 'utf8');
      const rel = snapshotSqliteIfNeeded(conn, { rootDir: workDir, maxSnapshots: 5 });
      assert.ok(rel);
      createdNames.push(path.basename(rel));
    }

    // Create a snapshot for a different database file in the same directory.
    fs.writeFileSync(otherDbPath, 'other-db', 'utf8');
    const otherRel = snapshotSqliteIfNeeded(`sqlite:${otherDbPath}`, { rootDir: workDir });
    assert.ok(otherRel);
    const otherName = path.basename(otherRel);

    const listed = listSqliteSnapshots(conn, workDir);
    assert.equal(listed.length, 5);
    assert.equal(listed[0].fileName, createdNames[4]);
    assert.equal(listed[4].fileName, createdNames[0]);

    // Reject path traversal and snapshots from another database.
    assert.throws(() => resolveSqliteSnapshot(conn, '../secret.bak', workDir), /without path separators/);
    assert.throws(() => resolveSqliteSnapshot(conn, 'sub/file.bak', workDir), /without path separators/);
    assert.throws(() => resolveSqliteSnapshot(conn, otherName, workDir), /does not belong to target SQLite database/);
    assert.throws(() => resolveSqliteSnapshot(conn, 'missing.bak', workDir), /was not found/);

    // Mutate current database and plant stale WAL/SHM/journal sidecars.
    fs.writeFileSync(dbPath, 'state-corrupted', 'utf8');
    fs.writeFileSync(`${dbPath}-wal`, 'stale-wal', 'utf8');
    fs.writeFileSync(`${dbPath}-shm`, 'stale-shm', 'utf8');
    fs.writeFileSync(`${dbPath}-journal`, 'stale-journal', 'utf8');

    // Preview does not overwrite the database or remove sidecars or create a backup.
    const preview = restoreSqliteSnapshot(conn, {
      dryRun: true,
      snapshotName: createdNames[0],
      rootDir: workDir,
    });
    assert.equal(preview.dryRun, true);
    assert.equal(preview.snapshot.fileName, createdNames[0]);
    assert.equal(preview.removedSidecars.length, 3);
    assert.equal(fs.readFileSync(dbPath, 'utf8'), 'state-corrupted');
    assert.equal(fs.existsSync(`${dbPath}-wal`), true);

    // Restoring the oldest snapshot (createdNames[0]) succeeds even when retention pruning runs
    // during the pre-restore safety snapshot, and clears stale WAL/SHM/journal sidecars.
    const restored = restoreSqliteSnapshot(conn, {
      snapshotName: createdNames[0],
      rootDir: workDir,
      maxSnapshots: 5,
    });
    assert.equal(restored.dryRun, false);
    assert.ok(restored.backupRelativePath, 'Pre-restore safety snapshot should be created');
    assert.equal(
      fs.readFileSync(path.join(workDir, restored.backupRelativePath), 'utf8'),
      'state-corrupted',
    );
    assert.equal(fs.readFileSync(dbPath, 'utf8'), 'state-1');
    assert.equal(fs.existsSync(`${dbPath}-wal`), false);
    assert.equal(fs.existsSync(`${dbPath}-shm`), false);
    assert.equal(fs.existsSync(`${dbPath}-journal`), false);
    assert.equal(restored.removedSidecars.length, 3);

    // Listing and restoring also work seamlessly with ADO Data Source and file: query URIs.
    const adoConn = `Data Source=${dbPath};Mode=ReadWrite`;
    const fileQueryConn = `file:${dbPath}?mode=rwc`;
    const listedAdo = listSqliteSnapshots(adoConn, workDir);
    assert.ok(listedAdo.length > 0);
    fs.writeFileSync(dbPath, 'state-before-file-query-restore', 'utf8');
    const queryRestored = restoreSqliteSnapshot(fileQueryConn, {
      snapshotName: createdNames[createdNames.length - 1],
      rootDir: workDir,
      maxSnapshots: 5,
    });
    assert.equal(fs.readFileSync(dbPath, 'utf8'), 'state-5');
    assert.ok(queryRestored.backupRelativePath);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

maybeSqlite('CLI db:snapshot and db:restore checkpoint WAL, list, preview, and restore SQLite data end-to-end', () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-snapshot-cli-'));
  const dbPath = path.join(workDir, 'dev.sqlite');

  fs.writeFileSync(
    path.join(workDir, 'an5Orm.config.js'),
    `module.exports = {
  connectionString: ${JSON.stringify(`sqlite:${dbPath}`)},
  schemaDir: './an5Schema',
};
`,
    'utf8',
  );

  const cleanEnv = { ...process.env, DATABASE_URL: '' };
  const runCli = (args) =>
    execFileSync(process.execPath, [CLI_PATH, ...args], {
      cwd: workDir,
      encoding: 'utf8',
      env: cleanEnv,
    });

  try {
    // Seed initial database in WAL mode.
    {
      const db = new SQLite(dbPath);
      try {
        db.pragma('journal_mode = WAL');
        db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT NOT NULL)');
        db.prepare("INSERT INTO items (id, label) VALUES (1, 'before-change')").run();
      } finally {
        db.close();
      }
    }

    // Empty list before any snapshots.
    assert.match(runCli(['db:snapshot', 'list']), /No SQLite snapshots found/);

    // Create manual snapshot via CLI.
    const createOut = runCli(['db:snapshot', 'create']);
    assert.match(createOut, /Saved SQLite snapshot:/);

    const listOut = runCli(['db:snapshot']);
    assert.match(listOut, /dev\.sqlite\..+\.bak/);
    assert.match(listOut, /\(latest\)/);

    // Mutate database in WAL mode after snapshot.
    {
      const db = new SQLite(dbPath);
      try {
        db.pragma('journal_mode = WAL');
        db.prepare("UPDATE items SET label = 'after-mutation' WHERE id = 1").run();
        db.prepare("INSERT INTO items (id, label) VALUES (2, 'extra-row')").run();
      } finally {
        db.close();
      }
    }

    // Preview restore does not alter database rows.
    const previewOut = runCli(['db:restore', '--preview']);
    assert.match(previewOut, /Preview: would restore/);
    assert.match(previewOut, /Dry-run preview complete/);
    {
      const db = new SQLite(dbPath);
      try {
        const rows = db.prepare('SELECT id, label FROM items ORDER BY id').all();
        assert.deepEqual(rows, [
          { id: 1, label: 'after-mutation' },
          { id: 2, label: 'extra-row' },
        ]);
      } finally {
        db.close();
      }
    }

    const snapshotsBeforeRestore = listSqliteSnapshots(`sqlite:${dbPath}`, workDir);
    assert.equal(snapshotsBeforeRestore.length, 1);
    const initialSnap = snapshotsBeforeRestore[0].fileName;

    // Restore via db:restore <filename>; saves a pre-restore safety snapshot of the mutated state
    // (including WAL checkpointed data) and restores the initial snapshot cleanly.
    const restoreOut = runCli(['db:restore', initialSnap]);
    assert.match(restoreOut, /Saved pre-restore SQLite snapshot:/);
    assert.match(restoreOut, /Restored SQLite database/);

    {
      const db = new SQLite(dbPath);
      try {
        const rows = db.prepare('SELECT id, label FROM items ORDER BY id').all();
        assert.deepEqual(rows, [{ id: 1, label: 'before-change' }]);
      } finally {
        db.close();
      }
    }

    const snapshotsAfterRestore = listSqliteSnapshots(`sqlite:${dbPath}`, workDir);
    assert.equal(snapshotsAfterRestore.length, 2);

    // Non-SQLite providers list logical JSON snapshots cleanly instead of failing.
    const pg = spawnSync(process.execPath, [CLI_PATH, 'db:snapshot', 'list'], {
      cwd: workDir,
      encoding: 'utf8',
      env: { ...cleanEnv, DATABASE_URL: 'postgres://user:pass@localhost:5432/app' },
    });
    assert.equal(pg.status, 0);
    assert.match(`${pg.stdout}\n${pg.stderr}`, /No logical data snapshots found for PostgreSQL/);

    // SQLite rejects logical-dump-only flags explicitly, and Google Sheets is refused.
    const sqliteFlags = spawnSync(process.execPath, [CLI_PATH, 'db:snapshot', 'create', '--tables', 'items'], {
      cwd: workDir,
      encoding: 'utf8',
      env: cleanEnv,
    });
    assert.notEqual(sqliteFlags.status, 0);
    assert.match(`${sqliteFlags.stdout}\n${sqliteFlags.stderr}`, /apply only to logical JSON snapshots/);

    const sheets = spawnSync(process.execPath, [CLI_PATH, 'db:snapshot', 'list'], {
      cwd: workDir,
      encoding: 'utf8',
      env: { ...cleanEnv, DATABASE_URL: 'googlesheets://1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms' },
    });
    assert.notEqual(sheets.status, 0);
    assert.match(`${sheets.stdout}\n${sheets.stderr}`, /does not support Google Sheets/);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
