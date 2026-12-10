'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const distRoot = path.join(__dirname, '..', 'dist');
const migrateScript = path.join(distRoot, 'migrate.js');
const {
  buildDownMigrationSql,
  buildMigrationFile,
  generateDiff,
  parseSchemaText,
  splitSqlStatements,
} = require(path.join(distRoot, 'migration-core.js'));

function canRunSqliteAdapter() {
  for (const candidate of [
    path.join(__dirname, '..', 'node_modules', 'better-sqlite3'),
    path.join(__dirname, '..', '..', 'an5example', 'node_modules', 'better-sqlite3'),
    path.join(__dirname, '..', '..', 'node_modules', 'better-sqlite3'),
  ]) {
    if (fs.existsSync(candidate)) return true;
  }
  return false;
}

test('splitSqlStatements splits SQLite DDL while respecting quotes and comments', () => {
  const sql = `
    -- leading comment; with semicolon
    CREATE TABLE [widgets] ([id] TEXT PRIMARY KEY, [note] TEXT DEFAULT 'a;b');
    /* block comment ; inside */
    CREATE INDEX [IX_widgets_note] ON [widgets] ([note]);
    -- trailing comment only
  `;
  const statements = splitSqlStatements(sql);
  assert.equal(statements.length, 2);
  assert.match(statements[0], /DEFAULT 'a;b'/);
  assert.match(statements[1], /CREATE INDEX \[IX_widgets_note\]/);
});

test('migration-core generates SQLite-compatible diff and rollback SQL', async () => {
  const schema = parseSchemaText(`
model Widget {
  id        TEXT    @id
  sku       TEXT    @unique
  code      TEXT?   @unique
  embedding VECTOR(3)?
  @@map("widgets")
  @@index([code])
}

view ActiveWidget {
  id  TEXT
  sku TEXT
  @@map("active_widgets")
  @@sql("SELECT id, sku FROM widgets WHERE code IS NOT NULL")
}
`, 'sqlite');

  const ops = await generateDiff(
    schema,
    ['widgets'],
    async () => [
      { columnName: 'id', dataType: 'TEXT', isNullable: false, isPrimaryKey: true, isIdentity: false, provider: 'sqlite' },
      { columnName: 'sku', dataType: 'TEXT', isNullable: false, isPrimaryKey: false, isIdentity: false, provider: 'sqlite' },
      { columnName: 'embedding', dataType: 'BLOB', isNullable: true, isPrimaryKey: false, isIdentity: false, provider: 'sqlite' },
    ],
    async () => ({ indexes: [], uniqueConstraints: [], uniqueColumnSets: [['sku']] }),
    ['active_widgets'],
    async () => 'CREATE VIEW [active_widgets] AS SELECT id, sku FROM widgets',
    'sqlite',
  );

  // `sku` inline unique and `embedding` VECTOR(3)->BLOB must not produce false diffs.
  assert.equal(ops.some((op) => op.type === 'ALTER_COLUMN'), false);
  assert.equal(ops.some((op) => op.type === 'ADD_UNIQUE' && op.column === 'sku'), false);

  // Adding a @unique column in SQLite emits ADD_COLUMN + CREATE UNIQUE INDEX.
  assert.ok(ops.some((op) => op.type === 'ADD_COLUMN' && op.column === 'code'));
  const addUniqueCode = ops.find((op) => op.type === 'ADD_UNIQUE' && op.column === 'code');
  assert.ok(addUniqueCode);
  assert.match(addUniqueCode.sql, /CREATE UNIQUE INDEX \[UQ_widgets_code\] ON \[widgets\] \(\[code\]\)/);

  // Replacing a view in SQLite prepends DROP VIEW IF EXISTS.
  const replaceView = ops.find((op) => op.type === 'CREATE_VIEW');
  assert.ok(replaceView);
  assert.match(replaceView.sql, /DROP VIEW IF EXISTS \[active_widgets\];/);
  assert.match(replaceView.previousSql, /DROP VIEW IF EXISTS \[active_widgets\];/);

  // Preflight SQL is omitted for SQLite (no Postgres DO $$ blocks).
  const file = buildMigrationFile('2026-12-03T00-00-00', ops, 'sqlite');
  assert.equal(file.includes('DO $$'), false);
  assert.equal(file.includes('-- migrate:preflight'), false);

  // Down SQL uses SQLite DROP INDEX (without ON table) and restores the previous view.
  const down = buildDownMigrationSql(ops, 'sqlite');
  assert.match(down, /DROP INDEX \[UQ_widgets_code\]/);
  assert.match(down, /DROP INDEX \[IX_widgets_code\]/);
  assert.equal(down.includes(' ON [widgets]'), false);
  assert.match(down, /ALTER TABLE \[widgets\] DROP COLUMN \[code\]/);
});

const maybeLive = canRunSqliteAdapter() ? test : test.skip;

maybeLive('db:migrate diff, generate, apply, status, and rollback work end-to-end on SQLite', () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-sqlite-migrate-'));
  const schemaDir = path.join(workDir, 'schema');
  const dbPath = path.join(workDir, 'test.sqlite');
  fs.mkdirSync(schemaDir, { recursive: true });

  fs.writeFileSync(
    path.join(workDir, 'an5Orm.config.js'),
    `module.exports = {
  connectionString: ${JSON.stringify(`sqlite:${dbPath}`)},
  schemaDir: './schema',
};\n`,
    'utf8',
  );

  const runMigrate = (...args) =>
    execFileSync(process.execPath, [migrateScript, ...args], {
      cwd: workDir,
      encoding: 'utf8',
      env: { ...process.env, DATABASE_URL: '' },
    });

  try {
    // 1. Initial schema with @unique, @@unique, @@index, VECTOR(3), and a view
    fs.writeFileSync(
      path.join(schemaDir, 'app.an5'),
      `model Widget {
  id        TEXT       @id
  sku       TEXT       @unique
  name      TEXT?
  weight    REAL       @default(0)
  embedding VECTOR(3)?
  @@map("widgets")
  @@unique([name, weight])
  @@index([name])
}

view ActiveWidget {
  id  TEXT
  sku TEXT
  @@map("active_widgets")
  @@sql("SELECT id, sku FROM widgets")
}
`,
      'utf8',
    );

    const diff1 = runMigrate('diff');
    assert.match(diff1, /CREATE_TABLE: widgets/);
    assert.match(diff1, /ADD_INDEX: widgets/);
    assert.match(diff1, /CREATE_VIEW: active_widgets/);

    const gen1 = runMigrate('generate');
    assert.match(gen1, /Migration written to:/);

    const preview1 = runMigrate('apply', '--preview');
    assert.match(preview1, /CREATE TABLE \[widgets\]/);

    const apply1 = runMigrate('apply');
    assert.match(apply1, /Applied /);

    const synced1 = runMigrate('diff');
    assert.match(synced1, /Schema is in sync with database/);

    const status1 = runMigrate('status');
    assert.match(status1, /Applied migrations: 1/);
    assert.match(status1, /Pending migrations: 0/);

    // 2. Evolve schema: add nullable column, add @unique column, add index, update view
    fs.writeFileSync(
      path.join(schemaDir, 'app.an5'),
      `model Widget {
  id        TEXT       @id
  sku       TEXT       @unique
  name      TEXT?
  weight    REAL       @default(0)
  embedding VECTOR(3)?
  bio       TEXT?
  code      TEXT?      @unique
  @@map("widgets")
  @@unique([name, weight])
  @@index([name])
  @@index([bio])
}

view ActiveWidget {
  id  TEXT
  sku TEXT
  @@map("active_widgets")
  @@sql("SELECT id, sku FROM widgets WHERE bio IS NOT NULL")
}
`,
      'utf8',
    );

    const gen2 = runMigrate('generate');
    assert.match(gen2, /Migration written to:/);

    const apply2 = runMigrate('apply');
    assert.match(apply2, /Applied /);

    const synced2 = runMigrate('diff');
    assert.match(synced2, /Schema is in sync with database/);

    const status2 = runMigrate('status');
    assert.match(status2, /Applied migrations: 2/);
    assert.match(status2, /Pending migrations: 0/);

    // 3. Roll back latest migration with --to (reverts columns, indexes, and view to v1)
    const migrationFiles = fs.readdirSync(path.join(workDir, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
    assert.equal(migrationFiles.length, 2);

    const rollbackPreview = runMigrate('rollback', '--preview', '--to', migrationFiles[1]);
    assert.match(rollbackPreview, /DROP INDEX \[UQ_widgets_code\]/);
    assert.match(rollbackPreview, /DROP COLUMN \[bio\]/);

    const rollback1 = runMigrate('rollback', '--to', migrationFiles[1]);
    assert.match(rollback1, /Rolled back /);

    const statusAfterRollback1 = runMigrate('status');
    assert.match(statusAfterRollback1, /Applied migrations: 1/);
    assert.match(statusAfterRollback1, /Pending migrations: 1/);

    // 4. Roll back the initial migration completely using --to
    const rollback2 = runMigrate('rollback', '--to', migrationFiles[0]);
    assert.match(rollback2, /Rolled back /);

    const statusEmpty = runMigrate('status');
    assert.match(statusEmpty, /Applied migrations: 0/);
    assert.match(statusEmpty, /Pending migrations: 2/);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('migration-core generates SQLite table-rebuild DDL and reversible down SQL for ALTER_COLUMN', async () => {
  const schema = parseSchemaText(`
model Widget {
  id     INTEGER @id @default(autoincrement())
  sku    TEXT    @unique
  name   TEXT
  weight TEXT    @default("0")
  bio    TEXT?
  @@map("widgets")
  @@unique([name, weight])
  @@index([name])
  @@index([bio])
}
`, 'sqlite');

  const ops = await generateDiff(
    schema,
    ['widgets', '_an5_new_widgets'],
    async () => [
      { columnName: 'id', dataType: 'INTEGER', isNullable: false, isPrimaryKey: true, isIdentity: true, provider: 'sqlite' },
      { columnName: 'sku', dataType: 'TEXT', isNullable: false, isPrimaryKey: false, isIdentity: false, provider: 'sqlite' },
      { columnName: 'name', dataType: 'TEXT', isNullable: true, isPrimaryKey: false, isIdentity: false, provider: 'sqlite' },
      { columnName: 'weight', dataType: 'REAL', isNullable: false, isPrimaryKey: false, isIdentity: false, defaultValue: '0', provider: 'sqlite' },
      { columnName: 'legacy', dataType: 'TEXT', isNullable: true, isPrimaryKey: false, isIdentity: false, provider: 'sqlite' },
    ],
    async () => ({
      indexes: ['IX_widgets_name'],
      uniqueConstraints: [],
      uniqueColumnSets: [['sku'], ['name', 'weight']],
      inlineUniqueColumnSets: [['sku'], ['name', 'weight']],
      indexDefinitions: [
        { name: 'IX_widgets_name', sql: 'CREATE INDEX [IX_widgets_name] ON [widgets] ([name])' },
      ],
    }),
    [],
    undefined,
    'sqlite',
  );

  // Single atomic rebuild op emitted before ADD_COLUMN on the same table
  const alterIndex = ops.findIndex((op) => op.type === 'ALTER_COLUMN');
  const addColIndex = ops.findIndex((op) => op.type === 'ADD_COLUMN' && op.column === 'bio');
  assert.ok(alterIndex >= 0);
  assert.ok(addColIndex > alterIndex);
  assert.equal(ops.filter((op) => op.type === 'ALTER_COLUMN').length, 1);

  const alterOp = ops[alterIndex];
  assert.equal(alterOp.column, 'name, weight');
  assert.ok(alterOp.riskWarnings?.some((w) => w.includes('NULL to NOT NULL')));
  assert.ok(alterOp.riskWarnings?.some((w) => w.includes('REAL to TEXT')));

  // Avoids collision with existing `_an5_new_widgets`, preserves `legacy`, restores `IX_widgets_name`
  assert.match(alterOp.sql, /CREATE TABLE \[_an5_new_widgets_1\]/);
  assert.match(alterOp.sql, /\[id\] INTEGER PRIMARY KEY AUTOINCREMENT/);
  assert.match(alterOp.sql, /\[sku\] TEXT NOT NULL CONSTRAINT \[UQ_widgets_sku\] UNIQUE/);
  assert.match(alterOp.sql, /\[name\] TEXT NOT NULL/);
  assert.match(alterOp.sql, /\[weight\] TEXT NOT NULL DEFAULT '0'/);
  assert.match(alterOp.sql, /\[legacy\] TEXT/);
  assert.match(alterOp.sql, /UNIQUE \(\[name\], \[weight\]\)/);
  assert.match(
    alterOp.sql,
    /INSERT INTO \[_an5_new_widgets_1\] \(\[id\], \[sku\], \[name\], \[weight\], \[legacy\]\) SELECT \[id\], \[sku\], \[name\], \[weight\], \[legacy\] FROM \[widgets\]/,
  );
  assert.match(alterOp.sql, /DROP TABLE \[widgets\]/);
  assert.match(alterOp.sql, /ALTER TABLE \[_an5_new_widgets_1\] RENAME TO \[widgets\]/);
  assert.match(alterOp.sql, /CREATE INDEX \[IX_widgets_name\] ON \[widgets\] \(\[name\]\)/);

  // Commented DROP_COLUMN remains safe and non-destructive
  const dropLegacy = ops.find((op) => op.type === 'DROP_COLUMN' && op.column === 'legacy');
  assert.ok(dropLegacy);
  assert.match(dropLegacy.sql, /^-- ALTER TABLE \[widgets\] DROP COLUMN \[legacy\]/);

  // Rollback SQL drops added index/column first, then rebuilds table back to v1 types and defaults
  const file = buildMigrationFile('2026-12-06T00-00-00', ops, 'sqlite');
  assert.match(file, /-- WARNING: Column changes from NULL to NOT NULL/);
  const down = buildDownMigrationSql(ops, 'sqlite');
  const dropIdxPos = down.indexOf('DROP INDEX [IX_widgets_bio]');
  const dropColPos = down.indexOf('ALTER TABLE [widgets] DROP COLUMN [bio]');
  const rebuildDownPos = down.indexOf('CREATE TABLE [_an5_new_widgets_1]');
  assert.ok(dropIdxPos >= 0 && dropColPos > dropIdxPos && rebuildDownPos > dropColPos);
  assert.match(down, /\[name\] TEXT,/);
  assert.match(down, /\[weight\] REAL NOT NULL DEFAULT 0/);
  assert.match(down, /CREATE INDEX \[IX_widgets_name\] ON \[widgets\] \(\[name\]\)/);
});

maybeLive('db:migrate applies and rolls back SQLite ALTER_COLUMN table rebuilds end-to-end with foreign keys', () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-sqlite-rebuild-'));
  const schemaDir = path.join(workDir, 'schema');
  const dbPath = path.join(workDir, 'rebuild.sqlite');
  fs.mkdirSync(schemaDir, { recursive: true });

  fs.writeFileSync(
    path.join(workDir, 'an5Orm.config.js'),
    `module.exports = {
  connectionString: ${JSON.stringify(`sqlite:${dbPath}`)},
  schemaDir: './schema',
};
`,
    'utf8',
  );

  const runMigrate = (...args) =>
    execFileSync(process.execPath, [migrateScript, ...args], {
      cwd: workDir,
      encoding: 'utf8',
      env: { ...process.env, DATABASE_URL: '' },
    });

  const Database = require('better-sqlite3');

  try {
    // 1. Apply v1 schema
    fs.writeFileSync(
      path.join(schemaDir, 'app.an5'),
      `model Widget {
  id     INTEGER @id @default(autoincrement())
  sku    TEXT    @unique
  name   TEXT?
  weight REAL    @default(0)
  code   TEXT?   @unique
  @@map("widgets")
  @@unique([name, weight])
  @@index([name])
}
`,
      'utf8',
    );

    assert.match(runMigrate('generate'), /Migration written to:/);
    // Preview must not create a SQLite snapshot.
    const previewApply = runMigrate('apply', '--preview');
    assert.match(previewApply, /CREATE TABLE \[widgets\]/);
    const snapDir = path.join(workDir, '.an5', 'snapshots');
    assert.equal(fs.existsSync(snapDir), false, 'apply --preview must not create snapshots');

    // Initial apply creates a snapshot when the SQLite file already exists; force an existing file first.
    assert.match(runMigrate('apply', '--no-snapshot'), /Applied /);
    assert.equal(fs.existsSync(snapDir), false, 'apply --no-snapshot must not create snapshots');

    // Seed data plus a child table with a foreign key referencing widgets(id)
    {
      const db = new Database(dbPath);
      try {
        db.pragma('foreign_keys = ON');
        db.exec(`
          CREATE TABLE [widget_notes] (
            [id] INTEGER PRIMARY KEY AUTOINCREMENT,
            [widget_id] INTEGER NOT NULL REFERENCES [widgets]([id]),
            [body] TEXT NOT NULL
          );
          INSERT INTO [widgets] ([sku], [name], [weight], [code]) VALUES ('SKU-1', 'Alpha', 1.5, 'C1');
          INSERT INTO [widget_notes] ([widget_id], [body]) VALUES (1, 'Primary widget');
        `);
      } finally {
        db.close();
      }
    }

    // 2. Evolve schema: alter nullability on `name`, alter type/default on `weight`, add `bio` + index
    fs.writeFileSync(
      path.join(schemaDir, 'app.an5'),
      `model Widget {
  id     INTEGER @id @default(autoincrement())
  sku    TEXT    @unique
  name   TEXT
  weight TEXT    @default("0")
  code   TEXT?   @unique
  bio    TEXT?
  @@map("widgets")
  @@unique([name, weight])
  @@index([name])
  @@index([bio])
}
`,
      'utf8',
    );

    const diff2 = runMigrate('diff');
    assert.match(diff2, /ALTER_COLUMN: widgets/);
    assert.match(diff2, /CREATE TABLE \[_an5_new_widgets\]/);
    assert.match(runMigrate('generate'), /Migration written to:/);

    const preview2 = runMigrate('apply', '--preview');
    assert.match(preview2, /ALTER TABLE \[_an5_new_widgets\] RENAME TO \[widgets\]/);

    assert.match(runMigrate('apply'), /Applied /);
    const diffAfterApply = runMigrate('diff');
    assert.equal(diffAfterApply.includes('widgets'), false);
    assert.match(diffAfterApply, /DROP_TABLE: widget_notes/);

    // Verify rebuilt table columns, preserved rows, indexes, and foreign-key child table
    {
      const db = new Database(dbPath);
      try {
        const cols = db.prepare('PRAGMA table_info([widgets])').all();
        const byName = Object.fromEntries(cols.map((c) => [c.name, c]));
        assert.equal(byName.name.notnull, 1);
        assert.equal(byName.weight.type, 'TEXT');
        assert.equal(byName.bio.type, 'TEXT');

        const rows = db.prepare('SELECT id, sku, name, weight, code, bio FROM [widgets]').all();
        assert.deepEqual(rows, [{ id: 1, sku: 'SKU-1', name: 'Alpha', weight: '1.5', code: 'C1', bio: null }]);

        const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'widgets'").all().map((r) => r.name);
        assert.ok(indexes.includes('IX_widgets_name'));
        assert.ok(indexes.includes('IX_widgets_bio'));
        assert.throws(
          () => db.prepare("INSERT INTO [widgets] ([sku], [name], [weight], [code]) VALUES ('SKU-DUP', 'Beta', 2.0, 'C1')").run(),
          /UNIQUE constraint failed/,
        );

        const notes = db.prepare('SELECT widget_id, body FROM [widget_notes]').all();
        assert.deepEqual(notes, [{ widget_id: 1, body: 'Primary widget' }]);
        assert.deepEqual(db.pragma('foreign_key_check'), []);
      } finally {
        db.close();
      }
    }

    // 3. Roll back v2 and verify original types/nullability/data are restored
    const migrationFiles = fs.readdirSync(path.join(workDir, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
    assert.equal(migrationFiles.length, 2);

    assert.match(runMigrate('rollback', '--to', migrationFiles[1]), /Rolled back /);
    {
      const db = new Database(dbPath);
      try {
        const cols = db.prepare('PRAGMA table_info([widgets])').all();
        const byName = Object.fromEntries(cols.map((c) => [c.name, c]));
        assert.equal(byName.name.notnull, 0);
        assert.equal(byName.weight.type, 'REAL');
        assert.equal(byName.bio, undefined);
        const rows = db.prepare('SELECT id, sku, name, weight, code FROM [widgets]').all();
        assert.deepEqual(rows, [{ id: 1, sku: 'SKU-1', name: 'Alpha', weight: 1.5, code: 'C1' }]);
      } finally {
        db.close();
      }
    }

    // 4. Verify NULL-to-NOT NULL rebuild fails atomically and leaves no temp table behind
    {
      const db = new Database(dbPath);
      try {
        db.prepare("INSERT INTO [widgets] ([sku], [name], [weight], [code]) VALUES ('SKU-2', NULL, 2.0, 'C2')").run();
      } finally {
        db.close();
      }
    }

    assert.throws(() => runMigrate('apply'), /NOT NULL constraint failed/);
    {
      const db = new Database(dbPath);
      try {
        const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
        assert.equal(tables.includes('_an5_new_widgets'), false);
        assert.ok(tables.includes('widgets'));
        assert.equal(db.prepare('SELECT COUNT(*) AS cnt FROM [widgets]').get().cnt, 2);
      } finally {
        db.close();
      }
    }
    assert.match(runMigrate('status'), /Applied migrations: 1/);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('migration-core allowDestructive handles SQLite rebuild + dropped column and inline-unique column drops', async () => {
  const schema = parseSchemaText(`
    model Widget {
      id   INTEGER @id @default(autoincrement())
      name TEXT
      @@map("widgets")
      @@index([name])
    }
  `, 'sqlite');

  // Case 1: ALTER_COLUMN rebuild + stale index + dropped column omits dropped column from rebuild.
  const rebuildOps = await generateDiff(
    schema,
    ['widgets'],
    async () => [
      { columnName: 'id', dataType: 'INTEGER', isNullable: false, isPrimaryKey: true, isIdentity: true, provider: 'sqlite' },
      { columnName: 'name', dataType: 'TEXT', isNullable: true, isPrimaryKey: false, isIdentity: false, provider: 'sqlite' },
      { columnName: 'legacy', dataType: 'TEXT', isNullable: true, isPrimaryKey: false, isIdentity: false, provider: 'sqlite' },
    ],
    async () => ({
      indexes: ['IX_widgets_name', 'IX_widgets_legacy'],
      uniqueConstraints: [],
      uniqueColumnSets: [],
      inlineUniqueColumnSets: [],
      indexDefinitions: [
        { name: 'IX_widgets_name', sql: 'CREATE INDEX [IX_widgets_name] ON [widgets] ([name])' },
        { name: 'IX_widgets_legacy', sql: 'CREATE INDEX [IX_widgets_legacy] ON [widgets] ([legacy])' },
      ],
    }),
    [],
    undefined,
    'sqlite',
    undefined,
    { allowDestructive: true },
  );

  assert.equal(rebuildOps[0].type, 'DROP_INDEX');
  assert.equal(rebuildOps[0].sql, 'DROP INDEX [IX_widgets_legacy]');
  const alterOp = rebuildOps.find((op) => op.type === 'ALTER_COLUMN');
  assert.ok(alterOp);
  assert.equal(alterOp.sql.includes('[legacy]'), false);
  assert.equal(alterOp.sql.includes('IX_widgets_legacy'), false);
  assert.match(alterOp.sql, /CREATE INDEX \[IX_widgets_name\]/);
  assert.equal(alterOp.rollbackSql, undefined);

  // Case 2: Dropping an inline UNIQUE column on SQLite uses a table rebuild when no ALTER_COLUMN exists.
  const inlineUniqueOps = await generateDiff(
    schema,
    ['widgets'],
    async () => [
      { columnName: 'id', dataType: 'INTEGER', isNullable: false, isPrimaryKey: true, isIdentity: true, provider: 'sqlite' },
      { columnName: 'name', dataType: 'TEXT', isNullable: false, isPrimaryKey: false, isIdentity: false, provider: 'sqlite' },
      { columnName: 'old_sku', dataType: 'TEXT', isNullable: false, isPrimaryKey: false, isIdentity: false, provider: 'sqlite' },
    ],
    async () => ({
      indexes: ['IX_widgets_name'],
      uniqueConstraints: [],
      uniqueColumnSets: [['old_sku']],
      inlineUniqueColumnSets: [['old_sku']],
      indexDefinitions: [
        { name: 'IX_widgets_name', sql: 'CREATE INDEX [IX_widgets_name] ON [widgets] ([name])' },
      ],
    }),
    [],
    undefined,
    'sqlite',
    undefined,
    { allowDestructive: true },
  );

  assert.equal(inlineUniqueOps.length, 1);
  assert.equal(inlineUniqueOps[0].type, 'DROP_COLUMN');
  assert.match(inlineUniqueOps[0].sql, /CREATE TABLE \[_an5_new_widgets\]/);
  assert.equal(inlineUniqueOps[0].sql.includes('[old_sku]'), false);
});

maybeLive('db:migrate diff and generate --allow-destructive drop columns, indexes, views, and tables end-to-end on SQLite', () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-sqlite-destructive-'));
  const schemaDir = path.join(workDir, 'schema');
  const dbPath = path.join(workDir, 'destructive.sqlite');
  fs.mkdirSync(schemaDir, { recursive: true });

  fs.writeFileSync(
    path.join(workDir, 'an5Orm.config.js'),
    `module.exports = {
  connectionString: ${JSON.stringify(`sqlite:${dbPath}`)},
  schemaDir: './schema',
};\n`,
    'utf8',
  );

  const runMigrate = (...args) =>
    execFileSync(process.execPath, [migrateScript, ...args], {
      cwd: workDir,
      encoding: 'utf8',
      env: { ...process.env, DATABASE_URL: '' },
    });

  const Database = require('better-sqlite3');

  try {
    fs.writeFileSync(
      path.join(schemaDir, 'app.an5'),
      `model Widget {
  id     INTEGER @id @default(autoincrement())
  name   TEXT
  legacy TEXT?
  @@map("widgets")
  @@index([name])
  @@index([legacy])
}

model Orphan {
  id INTEGER @id @default(autoincrement())
  @@map("orphans")
}

view OrphanView {
  id INTEGER
  @@map("orphan_view")
  @@sql("SELECT id FROM orphans")
}
`,
      'utf8',
    );

    assert.match(runMigrate('generate'), /Migration written to:/);
    // Preview must not create a SQLite snapshot.
    const previewApply = runMigrate('apply', '--preview');
    assert.match(previewApply, /CREATE TABLE \[widgets\]/);
    const snapDir = path.join(workDir, '.an5', 'snapshots');
    assert.equal(fs.existsSync(snapDir), false, 'apply --preview must not create snapshots');

    // Initial apply creates a snapshot when the SQLite file already exists; force an existing file first.
    assert.match(runMigrate('apply', '--no-snapshot'), /Applied /);
    assert.equal(fs.existsSync(snapDir), false, 'apply --no-snapshot must not create snapshots');

    {
      const db = new Database(dbPath);
      try {
        db.prepare("INSERT INTO [widgets] ([name], [legacy]) VALUES ('Alpha', 'old')").run();
      } finally {
        db.close();
      }
    }

    // Remove legacy column + index, Orphan table, and OrphanView
    fs.writeFileSync(
      path.join(schemaDir, 'app.an5'),
      `model Widget {
  id   INTEGER @id @default(autoincrement())
  name TEXT
  @@map("widgets")
  @@index([name])
}
`,
      'utf8',
    );

    // Default diff stays safe and prints the --allow-destructive hint.
    const safeDiff = runMigrate('diff');
    assert.match(safeDiff, /-- ALTER TABLE \[widgets\] DROP COLUMN \[legacy\]/);
    assert.match(safeDiff, /-- DROP TABLE \[orphans\]/);
    assert.match(safeDiff, /-- DROP VIEW \[orphan_view\]/);
    assert.match(safeDiff, /--allow-destructive/);

    // Opt-in destructive diff and generate emit executable SQL.
    const destructiveDiff = runMigrate('diff', '--allow-destructive');
    assert.match(destructiveDiff, /DROP INDEX \[IX_widgets_legacy\]/);
    assert.match(destructiveDiff, /ALTER TABLE \[widgets\] DROP COLUMN \[legacy\]/);
    assert.match(destructiveDiff, /DROP VIEW IF EXISTS \[orphan_view\]/);
    assert.match(destructiveDiff, /DROP TABLE \[orphans\]/);

    const genOut = runMigrate('generate', '--allow-destructive');
    assert.match(genOut, /executable destructive operation/);
    const destructiveApplyOut = runMigrate('apply');
    assert.match(destructiveApplyOut, /Saved SQLite snapshot:/);
    assert.match(destructiveApplyOut, /Applied /);

    const snapsAfterDestructiveApply = fs.readdirSync(snapDir).filter((name) => name.endsWith('.bak'));
    assert.equal(snapsAfterDestructiveApply.length, 1, 'destructive apply should create one SQLite snapshot');

    // Verify the pre-destructive snapshot still holds the dropped table and legacy column.
    {
      const snapDb = new Database(path.join(snapDir, snapsAfterDestructiveApply[0]));
      try {
        const snapTables = snapDb.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
        assert.ok(snapTables.includes('orphans'));
        const snapCols = snapDb.prepare('PRAGMA table_info([widgets])').all().map((c) => c.name);
        assert.ok(snapCols.includes('legacy'));
      } finally {
        snapDb.close();
      }
    }

    const synced = runMigrate('diff', '--allow-destructive');
    assert.match(synced, /Schema is in sync with database/);

    {
      const db = new Database(dbPath);
      try {
        const cols = db.prepare('PRAGMA table_info([widgets])').all().map((c) => c.name);
        assert.deepEqual(cols, ['id', 'name']);
        const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
        assert.equal(tables.includes('orphans'), false);
        assert.ok(tables.includes('_an5_migrations'));
        const views = db.prepare("SELECT name FROM sqlite_master WHERE type = 'view'").all().map((r) => r.name);
        assert.deepEqual(views, []);
        const rows = db.prepare('SELECT id, name FROM [widgets]').all();
        assert.deepEqual(rows, [{ id: 1, name: 'Alpha' }]);
      } finally {
        db.close();
      }
    }

    // Destructive migration deliberately leaves rollback explicit/non-destructive.
    assert.throws(() => runMigrate('rollback'), /does not contain rollback SQL/);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

maybeLive('db:migrate rollback creates a SQLite snapshot unless --preview or --no-snapshot is passed', () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-sqlite-rollback-snap-'));
  const schemaDir = path.join(workDir, 'schema');
  const dbPath = path.join(workDir, 'rollback.sqlite');
  fs.mkdirSync(schemaDir, { recursive: true });

  fs.writeFileSync(
    path.join(workDir, 'an5Orm.config.js'),
    `module.exports = {
  connectionString: ${JSON.stringify(`sqlite:${dbPath}`)},
  schemaDir: './schema',
};
`,
    'utf8',
  );

  const runMigrate = (...args) =>
    execFileSync(process.execPath, [migrateScript, ...args], {
      cwd: workDir,
      encoding: 'utf8',
      env: { ...process.env, DATABASE_URL: '' },
    });

  const Database = require('better-sqlite3');
  new Database(dbPath).close();

  try {
    fs.writeFileSync(
      path.join(schemaDir, 'app.an5'),
      `model Item {
  id   INTEGER @id @default(autoincrement())
  name TEXT
  @@map("items")
}
`,
      'utf8',
    );
    assert.match(runMigrate('generate'), /Migration written to:/);
    assert.match(runMigrate('apply'), /Saved SQLite snapshot:/);

    fs.writeFileSync(
      path.join(schemaDir, 'app.an5'),
      `model Item {
  id   INTEGER @id @default(autoincrement())
  name TEXT
  note TEXT?
  @@map("items")
}
`,
      'utf8',
    );
    assert.match(runMigrate('generate'), /Migration written to:/);
    assert.match(runMigrate('apply', '--no-snapshot'), /Applied /);

    const snapDir = path.join(workDir, '.an5', 'snapshots');
    assert.equal(fs.readdirSync(snapDir).filter((name) => name.endsWith('.bak')).length, 1);

    const previewRollback = runMigrate('rollback', '--preview');
    assert.match(previewRollback, /DROP COLUMN \[note\]/);
    assert.equal(fs.readdirSync(snapDir).filter((name) => name.endsWith('.bak')).length, 1);

    const rollbackWithSnap = runMigrate('rollback');
    assert.match(rollbackWithSnap, /Saved SQLite snapshot:/);
    assert.match(rollbackWithSnap, /Rolled back /);
    assert.equal(fs.readdirSync(snapDir).filter((name) => name.endsWith('.bak')).length, 2);

    const rollbackNoSnap = runMigrate('rollback', '--no-snapshot');
    assert.equal(rollbackNoSnap.includes('Saved SQLite snapshot:'), false);
    assert.match(rollbackNoSnap, /Rolled back /);
    assert.equal(fs.readdirSync(snapDir).filter((name) => name.endsWith('.bak')).length, 2);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
