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
  try {
    require('node:sqlite');
    return true;
  } catch {
    return false;
  }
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
