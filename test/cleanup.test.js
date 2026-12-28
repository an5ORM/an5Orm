'use strict';

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const distRoot = path.join(__dirname, '..', 'dist');
const cleanupScript = path.join(distRoot, 'cleanup.js');
const {
  cleanupObjectIdentity,
  declaredCleanupObjects,
  executeCleanup,
  isReservedInternalTable,
  orderTablesForDrop,
  parseCleanupOptions,
  planCleanup,
} = require(path.join(distRoot, 'cleanup-core.js'));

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
const maybeSqlite = SQLite ? test : test.skip;

test('parseCleanupOptions supports --preview/--dry-run/--no-snapshot and rejects unknown flags', () => {
  assert.deepEqual(parseCleanupOptions([]), { preview: false, skipSnapshot: false });
  assert.deepEqual(parseCleanupOptions(['--preview']), { preview: true, skipSnapshot: false });
  assert.deepEqual(parseCleanupOptions(['--dry-run']), { preview: true, skipSnapshot: false });
  assert.deepEqual(parseCleanupOptions(['--no-snapshot']), { preview: false, skipSnapshot: true });
  assert.deepEqual(parseCleanupOptions(['--preview', '--no-snapshot']), { preview: true, skipSnapshot: true });
  assert.throws(() => parseCleanupOptions(['--force']), /Unknown option "--force"/);
  assert.throws(() => parseCleanupOptions(['extra']), /Unknown option "extra"/);
});

test('declaredCleanupObjects and cleanupObjectIdentity normalize @@map and @@schema', () => {
  const schema = `
    // Commented model Ignored { id INT @id }
    model User {
      id Int @id
      @@map("app_users")
      @@schema("public")
    }

    model AuditEvent {
      id Int @id
      @@map("audit_events")
      @@schema("analytics")
    }

    view ActiveUser {
      id Int
      @@map("active_users")
      @@schema("analytics")
      @@sql("SELECT id FROM public.app_users")
    }
  `;

  const pg = declaredCleanupObjects(schema, 'public');
  assert.deepEqual(Array.from(pg.tables).sort(), ['analytics.audit_events', 'app_users']);
  assert.deepEqual(Array.from(pg.views).sort(), ['analytics.active_users']);

  assert.equal(cleanupObjectIdentity('[dbo].[Users]', 'dbo'), 'users');
  assert.equal(cleanupObjectIdentity('"public"."app_users"', 'public'), 'app_users');
  assert.equal(cleanupObjectIdentity('"analytics"."Audit_Events"', 'public'), 'analytics.audit_events');
  assert.equal(isReservedInternalTable('_an5_migrations'), true);
  assert.equal(isReservedInternalTable('dbo._an5_migrations'), true);
  assert.equal(isReservedInternalTable('sqlite_sequence'), true);
  assert.equal(isReservedInternalTable('widgets'), false);

  // Quoted dotted identifiers and inline/block-commented schema blocks
  assert.equal(cleanupObjectIdentity('"my.schema"."events.v2"', 'public'), 'my.schema.events.v2');
  assert.equal(cleanupObjectIdentity('"public"."events.v2"', 'public'), 'events.v2');

  const edgeSchema = `
    /*
      model CommentedOut { id Int @id }
    */
    model ConfigItem { id Int @id @@map("config.items") @@schema("ops.core") }
    model Payload {
      id   Int    @id
      body String @default("{}")
      @@map("payloads")
    }
    model AfterPayload {
      id Int @id
      @@map("after_payloads")
    }
  `;
  const edge = declaredCleanupObjects(edgeSchema, 'public');
  assert.deepEqual(Array.from(edge.tables).sort(), ['after_payloads', 'ops.core.config.items', 'payloads']);
});

test('orderTablesForDrop orders child tables before referenced parents and survives cycles', () => {
  const ordered = orderTablesForDrop(
    ['customers', 'orders', 'order_items'],
    [
      { parentTable: 'orders', referencedTable: 'customers' },
      { parentTable: 'order_items', referencedTable: 'orders' },
    ],
  );
  assert.deepEqual(ordered, ['order_items', 'orders', 'customers']);

  const cyclic = orderTablesForDrop(
    ['alpha', 'beta'],
    [
      { parentTable: 'alpha', referencedTable: 'beta' },
      { parentTable: 'beta', referencedTable: 'alpha' },
    ],
  );
  assert.equal(cyclic.length, 2);
  assert.deepEqual([...cyclic].sort(), ['alpha', 'beta']);
});

test('planCleanup builds dialect-accurate DDL across MSSQL, PostgreSQL, MySQL, and SQLite while preserving _an5_migrations', async () => {
  const schema = `
    model User {
      id Int @id
      @@map("users")
    }

    view ActiveUser {
      id Int
      @@map("active_users")
      @@sql("SELECT id FROM users")
    }
  `;

  // PostgreSQL with non-default schema, orphan view, kept->orphan FK, and _an5_migrations
  const pgQueries = [];
  const pgPlan = await planCleanup(schema, 'postgres', {
    query: async (sql) => {
      pgQueries.push(sql);
      if (/current_schema\(\)/i.test(sql) && !/FROM pg_tables/i.test(sql) && !/FROM pg_views/i.test(sql) && !/FROM pg_constraint/i.test(sql)) {
        return [{ name: 'public' }];
      }
      if (/FROM pg_tables/i.test(sql)) {
        return [{ name: 'users' }, { name: 'analytics.legacy_logs' }, { name: '_an5_migrations' }];
      }
      if (/FROM pg_views/i.test(sql)) {
        return [{ name: 'active_users' }, { name: 'analytics.legacy_view' }];
      }
      if (/FROM pg_constraint/i.test(sql)) {
        return [
          { constraintName: 'fk_users_legacy', parentTable: 'users', referencedTable: 'analytics.legacy_logs' },
        ];
      }
      return [];
    },
    execute: async () => {
      throw new Error('planCleanup must not execute DDL');
    },
    log: () => {},
  });

  assert.ok(pgQueries.some((q) => /tablename <> '_an5_migrations'/.test(q)));
  assert.deepEqual(pgPlan.viewsToDrop, ['analytics.legacy_view']);
  assert.deepEqual(pgPlan.tablesToDrop, ['analytics.legacy_logs']);
  assert.deepEqual(pgPlan.statements, [
    'DROP VIEW IF EXISTS "analytics"."legacy_view"',
    'ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "fk_users_legacy"',
    'DROP TABLE IF EXISTS "analytics"."legacy_logs"',
  ]);

  // MySQL
  const mysqlPlan = await planCleanup(schema, 'mysql', {
    query: async (sql) => {
      if (/SELECT DATABASE\(\)/i.test(sql)) return [{ name: 'app_db' }];
      if (/information_schema\.tables/i.test(sql)) return [{ name: 'users' }, { name: 'legacy_items' }];
      if (/information_schema\.views/i.test(sql)) return [{ name: 'active_users' }, { name: 'legacy_summary' }];
      if (/KEY_COLUMN_USAGE/i.test(sql)) {
        return [{ constraintName: 'fk_users_item', parentTable: 'users', referencedTable: 'legacy_items' }];
      }
      return [];
    },
    execute: async () => {},
    log: () => {},
  });
  assert.deepEqual(mysqlPlan.statements, [
    'DROP VIEW IF EXISTS `legacy_summary`',
    'ALTER TABLE `users` DROP FOREIGN KEY `fk_users_item`',
    'DROP TABLE IF EXISTS `legacy_items`',
  ]);

  // SQL Server
  const mssqlPlan = await planCleanup(schema, 'mssql', {
    query: async (sql) => {
      if (/FROM sys\.tables/i.test(sql)) return [{ name: 'users' }, { name: 'sales.old_orders' }];
      if (/FROM sys\.views/i.test(sql)) return [{ name: 'active_users' }, { name: 'sales.old_view' }];
      if (/FROM sys\.foreign_keys/i.test(sql)) {
        return [{ constraintName: 'FK_users_old', parentTable: 'users', referencedTable: 'sales.old_orders' }];
      }
      return [];
    },
    execute: async () => {},
    log: () => {},
  });
  assert.deepEqual(mssqlPlan.statements, [
    'DROP VIEW IF EXISTS [sales].[old_view]',
    'ALTER TABLE [users] DROP CONSTRAINT [FK_users_old]',
    'DROP TABLE IF EXISTS [sales].[old_orders]',
  ]);
});

test('executeCleanup --preview logs statements without executing them', async () => {
  const executed = [];
  const logs = [];
  const result = await executeCleanup(
    'model User { id INT @id @@map("users") }',
    'mssql',
    {
      query: async (sql) => {
        if (/FROM sys\.tables/i.test(sql)) return [{ name: 'users' }, { name: 'orphan_table' }];
        if (/FROM sys\.views/i.test(sql)) return [{ name: 'orphan_view' }];
        return [];
      },
      execute: async (sql) => {
        executed.push(sql);
      },
      log: (msg) => logs.push(msg),
    },
    { preview: true },
  );

  assert.equal(result.preview, true);
  assert.equal(result.viewsDropped, 0);
  assert.equal(result.tablesDropped, 0);
  assert.deepEqual(executed, []);
  assert.deepEqual(result.statements, [
    'DROP VIEW IF EXISTS [orphan_view]',
    'DROP TABLE IF EXISTS [orphan_table]',
  ]);
  assert.ok(logs.some((line) => line.includes('[preview] DROP VIEW IF EXISTS [orphan_view]')));
  assert.ok(logs.some((line) => line.includes('[preview] DROP TABLE IF EXISTS [orphan_table]')));
});

test('db:cleanup CLI refuses unsupported providers and unknown flags before touching database', () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-cleanup-refusal-'));
  try {
    fs.mkdirSync(path.join(workDir, 'schema'), { recursive: true });
    fs.writeFileSync(path.join(workDir, 'schema', 'User.an5'), 'model User {\n  id TEXT @id\n}\n', 'utf8');
    fs.writeFileSync(
      path.join(workDir, 'an5Orm.config.js'),
      `module.exports = { schemaDir: './schema', connectionString: 'googlesheets://sheet123' };\n`,
      'utf8',
    );

    const badFlag = spawnSync(process.execPath, [cleanupScript, '--unknown-flag'], {
      cwd: workDir,
      encoding: 'utf8',
    });
    assert.notEqual(badFlag.status, 0);
    assert.match(badFlag.stderr, /Unknown option "--unknown-flag"/);

    const sheetsRun = spawnSync(process.execPath, [cleanupScript], {
      cwd: workDir,
      encoding: 'utf8',
    });
    assert.notEqual(sheetsRun.status, 0);
    assert.match(sheetsRun.stderr, /db:cleanup currently supports SQL Server, PostgreSQL, MySQL, and SQLite/);
    assert.match(sheetsRun.stderr, /Google Sheets/);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

maybeSqlite('db:cleanup previews and drops orphan views/tables on SQLite while keeping schema objects and _an5_migrations', () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-sqlite-cleanup-'));
  const schemaDir = path.join(workDir, 'schema');
  const dbPath = path.join(workDir, 'app.sqlite');
  fs.mkdirSync(schemaDir, { recursive: true });

  const db = new SQLite(dbPath);
  try {
    db.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE _an5_migrations (
        id TEXT PRIMARY KEY,
        checksum TEXT NOT NULL,
        appliedAt TEXT NOT NULL
      );
      INSERT INTO _an5_migrations (id, checksum, appliedAt) VALUES ('001_init.sql', 'abc', '2026-01-01T00:00:00Z');
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        email TEXT NOT NULL UNIQUE
      );
      CREATE TABLE legacy_parents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT NOT NULL
      );
      CREATE TABLE legacy_children (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        parentId INTEGER NOT NULL REFERENCES legacy_parents(id)
      );
      CREATE VIEW active_users AS SELECT id, email FROM users;
      CREATE VIEW legacy_view AS SELECT id, code FROM legacy_parents;
    `);
  } finally {
    db.close();
  }

  fs.writeFileSync(
    path.join(schemaDir, 'schema.an5'),
    `model User {
  id    INTEGER @id @default(autoincrement())
  email TEXT    @unique
  @@map("users")
}

view ActiveUser {
  id    INTEGER
  email TEXT
  @@map("active_users")
  @@sql("SELECT id, email FROM users")
}
`,
    'utf8',
  );
  fs.writeFileSync(
    path.join(workDir, 'an5Orm.config.js'),
    `module.exports = {
  schemaDir: './schema',
  connectionString: ${JSON.stringify(`sqlite:${dbPath}`)},
};
`,
    'utf8',
  );

  try {
    const previewOutput = execFileSync(process.execPath, [cleanupScript, '--preview'], {
      cwd: workDir,
      encoding: 'utf8',
    });
    assert.match(previewOutput, /Previewing database cleanup \(SQLite\)/);
    assert.match(previewOutput, /\[preview\] DROP VIEW IF EXISTS \[legacy_view\]/);
    assert.match(previewOutput, /\[preview\] DROP TABLE IF EXISTS \[legacy_children\]/);
    assert.match(previewOutput, /\[preview\] DROP TABLE IF EXISTS \[legacy_parents\]/);

    // Preview must not drop anything.
    const dbAfterPreview = new SQLite(dbPath);
    try {
      const tablesBefore = dbAfterPreview
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all()
        .map((r) => r.name);
      assert.ok(tablesBefore.includes('legacy_parents'));
      assert.ok(tablesBefore.includes('legacy_children'));
      assert.ok(tablesBefore.includes('_an5_migrations'));
    } finally {
      dbAfterPreview.close();
    }

    const snapDir = path.join(workDir, '.an5', 'snapshots');
    assert.equal(fs.existsSync(snapDir), false, 'Preview must not create a SQLite snapshot');

    // Run with --no-snapshot on a clean extra table? First drop only with default snapshot, then verify --no-snapshot on a new orphan table.
    const cleanupOutput = execFileSync(process.execPath, [cleanupScript], {
      cwd: workDir,
      encoding: 'utf8',
    });
    assert.match(cleanupOutput, /Saved SQLite snapshot:/);
    assert.match(cleanupOutput, /Cleanup completed/);
    assert.ok(fs.existsSync(snapDir), 'Default cleanup should create a SQLite snapshot');
    const snapshotsAfterFirst = fs.readdirSync(snapDir).filter((name) => name.endsWith('.bak'));
    assert.equal(snapshotsAfterFirst.length, 1);

    // Snapshot taken before cleanup still preserves the dropped legacy table.
    const snapDb = new SQLite(path.join(snapDir, snapshotsAfterFirst[0]));
    try {
      const snapTables = snapDb
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all()
        .map((r) => r.name);
      assert.ok(snapTables.includes('legacy_parents'));
    } finally {
      snapDb.close();
    }

    const dbAfterCleanup = new SQLite(dbPath);
    try {
      const tablesAfter = dbAfterCleanup
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .all()
        .map((r) => r.name);
      assert.deepEqual(tablesAfter, ['_an5_migrations', 'users']);

      const viewsAfter = dbAfterCleanup
        .prepare("SELECT name FROM sqlite_master WHERE type = 'view' ORDER BY name")
        .all()
        .map((r) => r.name);
      assert.deepEqual(viewsAfter, ['active_users']);

      const migrationRows = dbAfterCleanup.prepare('SELECT id FROM _an5_migrations').all();
      assert.equal(migrationRows.length, 1);

      // Recreate an orphan table to verify --no-snapshot skips creating a backup.
      dbAfterCleanup.exec('CREATE TABLE temp_orphan (id INTEGER PRIMARY KEY)');
    } finally {
      dbAfterCleanup.close();
    }

    const noSnapRun = execFileSync(process.execPath, [cleanupScript, '--no-snapshot'], {
      cwd: workDir,
      encoding: 'utf8',
    });
    assert.match(noSnapRun, /Cleanup completed/);
    assert.equal(noSnapRun.includes('Saved SQLite snapshot:'), false);
    assert.equal(fs.readdirSync(snapDir).filter((name) => name.endsWith('.bak')).length, 1);

    // Running cleanup again on a clean database skips snapshotting too.
    const secondRun = execFileSync(process.execPath, [cleanupScript], {
      cwd: workDir,
      encoding: 'utf8',
    });
    assert.match(secondRun, /Database is clean/);
    assert.equal(secondRun.includes('Saved SQLite snapshot:'), false);
    assert.equal(fs.readdirSync(snapDir).filter((name) => name.endsWith('.bak')).length, 1);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
