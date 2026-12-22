'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const distRoot = path.join(__dirname, '..', 'dist');
const pullScript = path.join(distRoot, 'pull.js');
const migrateScript = path.join(distRoot, 'migrate.js');
const { buildViewBlock, sqliteTypeForColumn } = require(path.join(distRoot, 'generator', 'src', 'pull-schema.js'));
const { SchemaParser } = require(path.join(distRoot, 'generator', 'src', 'parser.js'));

function loadSqlite() {
  for (const candidate of [
    path.join(__dirname, '..', 'node_modules', 'better-sqlite3'),
    path.join(__dirname, '..', '..', 'an5example', 'node_modules', 'better-sqlite3'),
    path.join(__dirname, '..', '..', 'node_modules', 'better-sqlite3'),
  ]) {
    if (fs.existsSync(candidate)) return require(candidate);
  }
  return null;
}

const SQLite = loadSqlite();
const maybeLive = SQLite ? test : test.skip;

test('sqliteTypeForColumn preserves valid SQLite types and maps affinity fallbacks', () => {
  assert.equal(sqliteTypeForColumn({ dataType: 'INTEGER' }), 'INTEGER');
  assert.equal(sqliteTypeForColumn({ dataType: 'varchar(255)' }), 'VARCHAR(255)');
  assert.equal(sqliteTypeForColumn({ dataType: 'numeric(10, 2)' }), 'NUMERIC(10,2)');
  assert.equal(sqliteTypeForColumn({ dataType: 'BLOB' }), 'BLOB');
  assert.equal(sqliteTypeForColumn({ dataType: '' }), 'TEXT');
  assert.equal(sqliteTypeForColumn({ dataType: 'INT4' }), 'INTEGER');
  assert.equal(sqliteTypeForColumn({ dataType: 'FLOAT8' }), 'REAL');
  assert.equal(sqliteTypeForColumn({ dataType: 'BYTEA' }), 'BLOB');
});

test('buildViewBlock supports SQLite columns without MSSQL length scaling', () => {
  const block = buildViewBlock({
    modelName: 'ActiveWidget',
    viewName: 'active_widgets',
    schemaName: '',
    provider: 'sqlite',
    columns: [
      { columnName: 'id', dataType: 'INTEGER', maxLength: 0, precision: 0, scale: 0, isNullable: false },
      { columnName: 'sku', dataType: 'VARCHAR(64)', maxLength: 0, precision: 0, scale: 0, isNullable: false },
      { columnName: 'label', dataType: '', maxLength: 0, precision: 0, scale: 0, isNullable: true },
    ],
    definition: 'CREATE VIEW [active_widgets] AS SELECT id, sku, sku AS label FROM widgets',
  });
  assert.ok(block);
  assert.match(block, /id INTEGER/);
  assert.match(block, /sku VARCHAR\(64\)/);
  assert.match(block, /label TEXT\?/);
  assert.match(block, /@@map\("active_widgets"\)/);
  assert.match(block, /SELECT id, sku, sku AS label FROM widgets/);
});

maybeLive('db:pull introspects SQLite tables, indexes, defaults, and views into valid .an5 schemas', async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-sqlite-pull-'));
  const schemaDir = path.join(workDir, 'schema');
  const dbPath = path.join(workDir, 'source.sqlite');
  fs.mkdirSync(schemaDir, { recursive: true });

  const db = new SQLite(dbPath);
  try {
    db.exec(`
      CREATE TABLE _an5_migrations (
        id TEXT PRIMARY KEY,
        checksum TEXT NOT NULL,
        appliedAt TEXT NOT NULL
      );
      INSERT INTO _an5_migrations (id, checksum, appliedAt) VALUES ('001_init.sql', 'abc', '2026-01-01T00:00:00Z');
      CREATE TABLE widgets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sku VARCHAR(64) NOT NULL UNIQUE,
        name TEXT NULL,
        weight REAL NOT NULL DEFAULT 0,
        active BOOLEAN NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'open',
        createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        embedding BLOB NULL,
        UNIQUE (name, weight)
      );
      CREATE INDEX IX_widgets_status ON widgets (status);
      CREATE VIEW active_widgets AS SELECT id, sku, name FROM widgets WHERE active = 1;
    `);
  } finally {
    db.close();
  }

  fs.writeFileSync(
    path.join(workDir, 'an5Orm.config.js'),
    `module.exports = {
  connectionString: ${JSON.stringify(`sqlite:${dbPath}`)},
  schemaDir: './schema',
};\n`,
    'utf8',
  );

  const runNode = (script, ...args) =>
    execFileSync(process.execPath, [script, ...args], {
      cwd: workDir,
      encoding: 'utf8',
      env: { ...process.env, DATABASE_URL: '' },
    });

  try {
    const out1 = runNode(pullScript);
    assert.match(out1, /Database schema pulling completed successfully/);

    const corePath = path.join(schemaDir, 'core.an5');
    assert.ok(fs.existsSync(corePath), 'core.an5 should be written');
    const pulled = fs.readFileSync(corePath, 'utf8');

    assert.match(pulled, /model Widget \{/);
    assert.match(pulled, /id INTEGER @id @default\(autoincrement\(\)\)/);
    assert.match(pulled, /sku VARCHAR\(64\) @unique/);
    assert.match(pulled, /name TEXT\?/);
    assert.match(pulled, /weight REAL @default\(0\)/);
    assert.match(pulled, /active BOOLEAN @default\(true\)/);
    assert.match(pulled, /status TEXT @default\("open"\)/);
    assert.match(pulled, /createdAt DATETIME @default\(now\(\)\)/);
    assert.match(pulled, /embedding BLOB\?/);
    assert.match(pulled, /@@unique\(\[name, weight\]\)/);
    assert.match(pulled, /@@index\(\[status\]\)/);
    assert.match(pulled, /view ActiveWidget \{/);
    assert.match(pulled, /@@map\("active_widgets"\)/);
    assert.doesNotMatch(pulled, /_an5_migrations/);

    // Pulled schema must parse cleanly for sqlite.
    const parsed = await new SchemaParser(schemaDir, 'sqlite').parse();
    assert.equal(parsed.length, 2);

    // Running db:pull a second time updates in place without duplicating blocks.
    runNode(pullScript);
    const pulledAgain = fs.readFileSync(corePath, 'utf8');
    assert.equal((pulledAgain.match(/model Widget \{/g) || []).length, 1);
    assert.equal((pulledAgain.match(/view ActiveWidget \{/g) || []).length, 1);

    // Pulled schema must match the source SQLite database under db:migrate diff.
    const diffOut = runNode(migrateScript, 'diff');
    assert.match(diffOut, /Schema is in sync with database/);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('pull.ts excludes _an5_migrations and qualifies SQL Server OBJECT_ID lookups by schema', () => {
  const pullSource = fs.readFileSync(path.join(__dirname, '..', 'pull.ts'), 'utf8');
  assert.match(pullSource, /t\.is_ms_shipped = 0[\s\S]*t\.name <> '_an5_migrations'/);
  assert.match(pullSource, /const mssqlObjectName = schemaName \? `\$\{schemaName\}\.\$\{tableName\}` : tableName;/);
  assert.match(pullSource, /WHERE c\.object_id = OBJECT_ID\(@p_0\)[\s\S]*mssqlObjectName\);/);
  assert.match(pullSource, /WHERE i\.object_id = OBJECT_ID\(@p_0\)[\s\S]*mssqlObjectName\);/);
});

maybeLive('db:pull updates mapped models containing braces in place without dropping relations', async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-sqlite-pull-braces-'));
  const schemaDir = path.join(workDir, 'schema');
  const dbPath = path.join(workDir, 'source.sqlite');
  fs.mkdirSync(schemaDir, { recursive: true });

  const db = new SQLite(dbPath);
  try {
    db.exec(`
      CREATE TABLE custom_widgets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        payload TEXT NOT NULL DEFAULT '{}',
        title TEXT NOT NULL
      );
      CREATE TABLE posts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        widgetId INTEGER NOT NULL
      );
    `);
  } finally {
    db.close();
  }

  fs.writeFileSync(
    path.join(schemaDir, 'inventory.an5'),
    `model CustomWidget {
  id      INTEGER @id @default(autoincrement())
  payload TEXT    @default("{}") @description("Empty JSON object {}")
  posts   Post[]

  @@map("custom_widgets")
}
`,
    'utf8',
  );
  fs.writeFileSync(
    path.join(schemaDir, 'core.an5'),
    `model Post {
  id       INTEGER @id @default(autoincrement())
  widgetId INTEGER
}
`,
    'utf8',
  );
  fs.writeFileSync(
    path.join(workDir, 'an5Orm.config.js'),
    `module.exports = {
  connectionString: ${JSON.stringify(`sqlite:${dbPath}`)},
  schemaDir: './schema',
};
`,
    'utf8',
  );

  try {
    const out = execFileSync(process.execPath, [pullScript], {
      cwd: workDir,
      encoding: 'utf8',
      env: { ...process.env, DATABASE_URL: '' },
    });
    assert.match(out, /Database schema pulling completed successfully/);

    const inventory = fs.readFileSync(path.join(schemaDir, 'inventory.an5'), 'utf8');
    const core = fs.readFileSync(path.join(schemaDir, 'core.an5'), 'utf8');
    assert.equal((inventory.match(/model CustomWidget \{/g) || []).length, 1);
    assert.doesNotMatch(core, /Custom_widget|CustomWidget/);
    assert.match(inventory, /payload TEXT @default\("\{\}"\)/);
    assert.match(inventory, /title TEXT/);
    assert.match(inventory, /posts\s+Post\[\]/);
    assert.match(inventory, /@@map\("custom_widgets"\)/);
    assert.equal((inventory.match(/@@map\("custom_widgets"\)/g) || []).length, 1);

    const parsed = await new SchemaParser(schemaDir, 'sqlite').parse();
    assert.equal(parsed.length, 2);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
