'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const distRoot = path.join(__dirname, '..', 'dist');
const cliScript = path.join(distRoot, 'cli.js');
const migrateScript = path.join(distRoot, 'migrate.js');

const {
  detectDestructiveSqlStatements,
  extractDestructiveBackupTables,
  parseMigrationCommandOptions,
} = require(path.join(distRoot, 'migration-core.js'));
const {
  buildBoundedSelectSql,
  buildPagedSelectSql,
  confirmDestructiveMigration,
  decodeSnapshotValue,
  listDataSnapshots,
  listDataSnapshotsAsync,
  readDataSnapshot,
  resolveDataSnapshot,
  resolveDataSnapshotMetadataAsync,
  restoreDataSnapshot,
  snapshotDatabaseTables,
  snapshotMigrationTables,
  streamSnapshotTableRows,
} = require(path.join(distRoot, 'data-snapshot.js'));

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

const maybeLiveSqlite = loadSqlite() ? test : test.skip;

test('detectDestructiveSqlStatements classifies executable DDL and ignores comments and literals', () => {
  const sql = `
    -- Commented out drops must not trigger destructive warnings:
    -- DROP TABLE [dbo].[AuditLog];
    /* Block comment DROP TABLE "ignored_table" */
    CREATE TABLE [dbo].[SafeTable] ([id] INT PRIMARY KEY, [note] NVARCHAR(100) DEFAULT 'DROP TABLE literal');
    GO
    DROP VIEW [reporting].[ActiveUsers];
    GO
    ALTER TABLE [dbo].[Users] DROP CONSTRAINT [UQ_users_legacy];
    ALTER TABLE [dbo].[Users] DROP COLUMN [legacyNote];
    ALTER TABLE [dbo].[Users] ALTER COLUMN [status] VARCHAR(40) NOT NULL;
    GO
    DROP INDEX [IX_orders_old] ON [dbo].[Orders];
    DROP TABLE IF EXISTS [dbo].[OldOrders];
    TRUNCATE TABLE "public"."temp_events";
    ALTER TABLE \`items\` MODIFY COLUMN \`label\` VARCHAR(150) NOT NULL;
  `;

  const findings = detectDestructiveSqlStatements(sql, 'mssql');
  assert.deepEqual(
    findings.map(item => ({ kind: item.kind, table: item.table, column: item.column })),
    [
      { kind: 'DROP_VIEW', table: 'reporting.ActiveUsers', column: undefined },
      { kind: 'DROP_CONSTRAINT', table: 'dbo.Users', column: undefined },
      { kind: 'DROP_COLUMN', table: 'dbo.Users', column: 'legacyNote' },
      { kind: 'ALTER_COLUMN', table: 'dbo.Users', column: 'status' },
      { kind: 'DROP_INDEX', table: 'dbo.Orders', column: undefined },
      { kind: 'DROP_TABLE', table: 'dbo.OldOrders', column: undefined },
      { kind: 'TRUNCATE_TABLE', table: 'public.temp_events', column: undefined },
      { kind: 'ALTER_COLUMN', table: 'items', column: 'label' },
    ],
  );

  // Reserved internal tables and views/indexes are excluded from row-data backup extraction.
  const withReserved = [
    ...findings,
    { kind: 'DROP_TABLE', table: '_an5_migrations', sql: 'DROP TABLE _an5_migrations', summary: 'DROP TABLE _an5_migrations' },
  ];
  assert.deepEqual(
    extractDestructiveBackupTables(withReserved),
    ['dbo.Users', 'dbo.OldOrders', 'public.temp_events', 'items'],
  );
});

test('parseMigrationCommandOptions parses --yes and -y while keeping existing default object shape', () => {
  assert.deepEqual(parseMigrationCommandOptions(['--yes', '--no-snapshot', '1']), {
    preview: false,
    skipSnapshot: true,
    yes: true,
    rest: ['1'],
  });
  assert.deepEqual(parseMigrationCommandOptions(['-y', '--to', '002.sql']), {
    preview: false,
    skipSnapshot: false,
    yes: true,
    rest: ['--to', '002.sql'],
  });
  assert.throws(() => parseMigrationCommandOptions(['--force']), /Unknown migration option: --force/);
});

test('confirmDestructiveMigration handles non-destructive, interactive prompts, --yes, and non-TTY modes', async () => {
  const sampleGroup = [
    {
      file: '2026-12-13_migration.sql',
      findings: [{ kind: 'DROP_TABLE', table: 'legacy_users', sql: 'DROP TABLE "legacy_users"', summary: 'DROP TABLE legacy_users' }],
    },
  ];

  let promptCalls = 0;
  const noopLogs = [];
  assert.equal(
    await confirmDestructiveMigration({
      provider: 'postgres',
      action: 'apply',
      groups: [],
      isInteractive: true,
      prompt: async () => {
        promptCalls++;
        return 'n';
      },
      log: line => noopLogs.push(line),
    }),
    true,
  );
  assert.equal(promptCalls, 0);
  assert.equal(noopLogs.length, 0);

  // Interactive prompt accepts yes/y and declines empty/no.
  for (const answer of ['y', 'YES', ' yes ']) {
    const logs = [];
    const ok = await confirmDestructiveMigration({
      provider: 'postgres',
      action: 'apply',
      groups: sampleGroup,
      isInteractive: true,
      prompt: async () => answer,
      log: line => logs.push(line),
    });
    assert.equal(ok, true);
    assert.ok(logs.some(line => line.includes('PostgreSQL')));
    assert.ok(logs.some(line => line.includes('apply only to SQLite')));
  }

  for (const answer of ['n', 'no', '']) {
    const ok = await confirmDestructiveMigration({
      provider: 'mssql',
      action: 'rollback',
      groups: sampleGroup,
      isInteractive: true,
      prompt: async () => answer,
      log: () => undefined,
    });
    assert.equal(ok, false);
  }

  // Prompt errors or EOF abort cleanly instead of proceeding.
  assert.equal(
    await confirmDestructiveMigration({
      provider: 'mysql',
      action: 'apply',
      groups: sampleGroup,
      isInteractive: true,
      prompt: async () => {
        throw new Error('stream closed');
      },
      log: () => undefined,
    }),
    false,
  );

  // --yes skips interactive prompt.
  const yesLogs = [];
  let promptedOnYes = false;
  assert.equal(
    await confirmDestructiveMigration({
      provider: 'postgres',
      action: 'apply',
      groups: sampleGroup,
      yes: true,
      isInteractive: true,
      prompt: async () => {
        promptedOnYes = true;
        return 'no';
      },
      log: line => yesLogs.push(line),
    }),
    true,
  );
  assert.equal(promptedOnYes, false);
  assert.ok(yesLogs.some(line => line.includes('(--yes)')));

  // Non-interactive sessions warn clearly and continue so automated CI / tool callers stay unblocked.
  const nonTtyLogs = [];
  assert.equal(
    await confirmDestructiveMigration({
      provider: 'mssql',
      action: 'rollback',
      groups: sampleGroup,
      isInteractive: false,
      log: line => nonTtyLogs.push(line),
    }),
    true,
  );
  assert.ok(nonTtyLogs.some(line => line.includes('Non-interactive session detected')));
});

test('snapshotMigrationTables saves bounded JSON backups, tolerates missing tables, prunes old backups, and prevents path traversal', async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-data-snapshot-'));
  try {
    assert.equal(buildBoundedSelectSql('reporting.events', 'mssql', 100), 'SELECT TOP (101) * FROM [reporting].[events]');
    assert.equal(buildBoundedSelectSql('public.events', 'postgres', 100), 'SELECT * FROM "public"."events" LIMIT 101');
    assert.equal(buildBoundedSelectSql('events', 'mysql', 100), 'SELECT * FROM `events` LIMIT 101');

    const executedQueries = [];
    const created = await snapshotMigrationTables({
      provider: 'postgres',
      action: 'apply',
      migrations: ['2026-12-13_drop_legacy.sql'],
      tables: ['public.users', 'missing_table'],
      rootDir: workDir,
      maxRowsPerTable: 2,
      maxSnapshots: 2,
      queryRows: async (sql) => {
        executedQueries.push(sql);
        if (sql.includes('"public"."users"')) {
          return [
            { id: BigInt(1), email: 'a@example.com', payload: Buffer.from('hi'), createdAt: new Date('2026-12-01T00:00:00Z') },
            { id: BigInt(2), email: 'b@example.com', payload: null, createdAt: new Date('2026-12-02T00:00:00Z') },
            { id: BigInt(3), email: 'c@example.com', payload: null, createdAt: new Date('2026-12-03T00:00:00Z') },
          ];
        }
        throw new Error('relation "missing_table" does not exist');
      },
    });

    assert.ok(created);
    assert.equal(created.tableCount, 2);
    assert.equal(created.totalRows, 2);
    assert.deepEqual(created.truncatedTables, ['public.users']);
    assert.ok(fs.existsSync(created.fullPath));
    assert.deepEqual(executedQueries, [
      'SELECT * FROM "public"."users" LIMIT 3',
      'SELECT * FROM "missing_table" LIMIT 3',
    ]);

    const entries = listDataSnapshots(workDir);
    assert.equal(entries.length, 1);
    const parsed = readDataSnapshot(entries[0].fileName, workDir);
    assert.equal(parsed.provider, 'postgres');
    assert.equal(parsed.action, 'apply');
    assert.equal(parsed.tables['public.users'].truncated, true);
    assert.equal(parsed.tables['public.users'].rows.length, 2);
    assert.equal(parsed.tables['public.users'].rows[0].id, '1');
    assert.deepEqual(parsed.tables['public.users'].rows[0].payload, {
      $type: 'bytes',
      base64: Buffer.from('hi').toString('base64'),
    });
    assert.equal(parsed.tables.missing_table.skipped, true);
    assert.match(parsed.tables.missing_table.error, /does not exist/);

    // Verify pruning retains only `maxSnapshots` (2) backups across multiple invocations.
    for (let i = 0; i < 3; i++) {
      await snapshotMigrationTables({
        provider: 'mssql',
        action: 'rollback',
        migrations: [`00${i}.sql`],
        tables: ['widgets'],
        rootDir: workDir,
        maxSnapshots: 2,
        queryRows: async () => [{ id: i }],
      });
    }
    assert.equal(listDataSnapshots(workDir).length, 2);

    // Path traversal checks
    assert.throws(() => readDataSnapshot('../outside.json', workDir), /without path separators/);
    assert.throws(() => readDataSnapshot('sub/snap.json', workDir), /without path separators/);
    assert.throws(() => readDataSnapshot('../outside.json.gz', workDir), /without path separators/);
    assert.throws(() => readDataSnapshot('bad.txt', workDir), /without path separators/);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

maybeLiveSqlite('CLI db:migrate apply --yes handles destructive SQLite migration safely with pre-mutation .bak snapshot', () => {
  const helpOut = execFileSync(process.execPath, [cliScript, '--help'], { encoding: 'utf8' });
  assert.match(helpOut, /apply \[--preview\] \[--no-snapshot\] \[--yes \| -y\]/);
  assert.match(helpOut, /rollback \[--preview\] \[--no-snapshot\] \[--yes \| -y\]/);

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-mig-safety-cli-'));
  const migrationsDir = path.join(workDir, 'migrations');
  const schemaDir = path.join(workDir, 'schema');
  const dbPath = path.join(workDir, 'app.sqlite');
  fs.mkdirSync(migrationsDir, { recursive: true });
  fs.mkdirSync(schemaDir, { recursive: true });

  fs.writeFileSync(
    path.join(workDir, 'an5Orm.config.js'),
    `module.exports = { connectionString: ${JSON.stringify(`sqlite:${dbPath}`)}, schemaDir: './schema' };\n`,
    'utf8',
  );
  fs.writeFileSync(path.join(schemaDir, 'User.an5'), 'model User {\n  id INT @id\n}\n', 'utf8');

  fs.writeFileSync(
    path.join(migrationsDir, '2026-12-13T01-00-00_init.sql'),
    [
      '-- migrate:up',
      'CREATE TABLE [users] ([id] INTEGER PRIMARY KEY, [legacy] TEXT);',
      'CREATE TABLE [obsolete] ([id] INTEGER PRIMARY KEY);',
      '',
      '-- migrate:down',
      'DROP TABLE [obsolete];',
      'DROP TABLE [users];',
      '',
    ].join('\n'),
    'utf8',
  );

  const runMigrate = (...args) =>
    execFileSync(process.execPath, [migrateScript, ...args], {
      cwd: workDir,
      encoding: 'utf8',
      env: { ...process.env, DATABASE_URL: '' },
    });

  try {
    runMigrate('apply');

    fs.writeFileSync(
      path.join(migrationsDir, '2026-12-13T02-00-00_drop.sql'),
      [
        '-- migrate:up',
        'ALTER TABLE [users] DROP COLUMN [legacy];',
        'DROP TABLE [obsolete];',
        '',
        '-- migrate:down',
        '-- Manual rollback',
        '',
      ].join('\n'),
      'utf8',
    );

    const snapDir = path.join(workDir, '.an5', 'snapshots');
    const snapshotsBefore = fs.existsSync(snapDir)
      ? fs.readdirSync(snapDir).filter(f => f.endsWith('.bak')).length
      : 0;

    const previewOut = runMigrate('apply', '--preview');
    assert.match(previewOut, /DROP TABLE \[obsolete\]/);
    const snapshotsAfterPreview = fs.existsSync(snapDir)
      ? fs.readdirSync(snapDir).filter(f => f.endsWith('.bak')).length
      : 0;
    assert.equal(snapshotsAfterPreview, snapshotsBefore);

    const applyOut = runMigrate('apply', '--yes');
    assert.match(applyOut, /Detected 2 destructive SQL operation\(s\)/);
    assert.match(applyOut, /Proceeding with destructive migration apply \(--yes\)/);
    assert.match(applyOut, /Saved SQLite snapshot:/);
    assert.equal(fs.existsSync(snapDir), true);
    assert.equal(fs.readdirSync(snapDir).filter(f => f.endsWith('.bak')).length, snapshotsBefore + 1);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('snapshotDatabaseTables paginates beyond bounded caps and restoreDataSnapshot enforces FK order, identity insert, and safety guards', async () => {
  assert.equal(
    buildPagedSelectSql('dbo.users', 'mssql', 50, 25),
    'SELECT * FROM [dbo].[users] ORDER BY (SELECT NULL) OFFSET 50 ROWS FETCH NEXT 25 ROWS ONLY',
  );
  assert.equal(
    buildPagedSelectSql('public.users', 'postgres', 0, 500),
    'SELECT * FROM "public"."users" LIMIT 500 OFFSET 0',
  );
  assert.equal(
    buildPagedSelectSql('users', 'mysql', 10, 20),
    'SELECT * FROM `users` LIMIT 20 OFFSET 10',
  );
  assert.throws(() => buildPagedSelectSql('users', 'postgres', -1, 10), /non-negative integer/);
  assert.throws(() => buildPagedSelectSql('users', 'postgres', 0, 0), /positive integer/);

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-logical-dump-restore-'));
  try {
    const allUsers = [
      { id: 1, name: 'Alice', avatar: Buffer.from('img-a') },
      { id: 2, name: 'Bob', avatar: null },
    ];
    const allOrders = [
      { id: 10, userId: 1, total: 100 },
      { id: 11, userId: 1, total: 200 },
      { id: 12, userId: 2, total: 300 },
      { id: 13, userId: 2, total: 400 },
      { id: 14, userId: 2, total: 500 },
    ];
    const pagedQueries = [];

    // 1. Unbounded paginated dump across multiple pages (5 rows at pageSize=2 => 3 pages, truncated=false).
    const fullDump = await snapshotDatabaseTables({
      provider: 'mssql',
      tables: ['users', 'orders'],
      rootDir: workDir,
      pageSize: 2,
      queryRows: async (sql) => {
        pagedQueries.push(sql);
        const match = sql.match(/OFFSET (\d+) ROWS FETCH NEXT (\d+) ROWS ONLY/);
        const offset = Number(match[1]);
        const limit = Number(match[2]);
        const source = sql.includes('[orders]') ? allOrders : allUsers;
        return source.slice(offset, offset + limit);
      },
    });
    assert.equal(fullDump.tableCount, 2);
    assert.equal(fullDump.totalRows, 7);
    assert.deepEqual(fullDump.truncatedTables, []);
    assert.ok(path.basename(fullDump.fullPath).startsWith('data-dump-mssql.'));
    assert.equal(pagedQueries.filter(q => q.includes('[orders]')).length, 3);

    const dumpParsed = readDataSnapshot(path.basename(fullDump.fullPath), workDir);
    assert.equal(dumpParsed.action, 'dump');
    assert.equal(dumpParsed.maxRowsPerTable, null);
    assert.equal(dumpParsed.tables.orders.rows.length, 5);
    assert.equal(dumpParsed.tables.orders.truncated, false);

    // 2. Bounded multi-page dump detects exact-boundary overflow via 1-row probe.
    const boundedDump = await snapshotDatabaseTables({
      provider: 'postgres',
      tables: ['orders'],
      rootDir: workDir,
      pageSize: 2,
      maxRowsPerTable: 4,
      queryRows: async (sql) => {
        const match = sql.match(/LIMIT (\d+) OFFSET (\d+)/);
        const limit = Number(match[1]);
        const offset = Number(match[2]);
        return allOrders.slice(offset, offset + limit);
      },
    });
    assert.equal(boundedDump.totalRows, 4);
    assert.deepEqual(boundedDump.truncatedTables, ['orders']);
    assert.equal(listDataSnapshots(workDir, 'mssql').length, 1);
    assert.equal(listDataSnapshots(workDir, 'postgres').length, 1);

    // Cross-provider mismatch check
    assert.throws(
      () => resolveDataSnapshot('mysql', path.basename(fullDump.fullPath), workDir),
      /targets SQL Server, not MySQL/,
    );

    // 3. Interactive abort leaves database untouched.
    const abortCalls = [];
    const aborted = await restoreDataSnapshot({
      provider: 'mssql',
      snapshotName: path.basename(fullDump.fullPath),
      rootDir: workDir,
      isInteractive: true,
      prompt: async () => 'n',
      log: () => undefined,
      db: {
        query: async () => { abortCalls.push('query'); return []; },
        execute: async () => { abortCalls.push('execute'); return 0; },
      },
    });
    assert.equal(aborted.aborted, true);
    assert.deepEqual(abortCalls, []);

    // 4. Dry-run preview summarizes without executing SQL.
    const preview = await restoreDataSnapshot({
      provider: 'mssql',
      snapshotName: path.basename(fullDump.fullPath),
      rootDir: workDir,
      dryRun: true,
      db: {
        query: async () => { throw new Error('preview must not query db'); },
        execute: async () => { throw new Error('preview must not execute db'); },
      },
    });
    assert.equal(preview.dryRun, true);
    assert.equal(preview.totalRows, 7);
    assert.deepEqual(preview.tablesToRestore, ['users', 'orders']);

    // 5. Mock MSSQL transactional restore: verifies pre-restore backup, FK ordering (orders deleted first,
    // users inserted first), IDENTITY_INSERT ON/OFF, and base64 bytes decoding.
    const statements = [];
    const restoreResult = await restoreDataSnapshot({
      provider: 'mssql',
      snapshotName: path.basename(fullDump.fullPath),
      rootDir: workDir,
      yes: true,
      log: () => undefined,
      db: {
        query: async (sql) => {
          if (sql.includes('sys.foreign_keys')) {
            return [{ constraintName: 'FK_orders_user', parentTable: 'orders', referencedTable: 'users' }];
          }
          if (sql.includes('sys.identity_columns')) {
            return [{ count: sql.includes("'users'") ? 1 : 0 }];
          }
          if (sql.includes('SELECT * FROM [users]')) return [{ id: 99, name: 'Stale', avatar: null }];
          if (sql.includes('SELECT * FROM [orders]')) return [];
          return [];
        },
        execute: async (sql, ...params) => {
          statements.push({ sql, params });
          return 1;
        },
        withTransaction: async (fn) =>
          fn({
            query: async (sql) => {
              if (sql.includes('sys.identity_columns')) {
                return [{ count: sql.includes("'users'") ? 1 : 0 }];
              }
              return [];
            },
            execute: async (sql, ...params) => {
              statements.push({ sql, params });
              return 1;
            },
          }),
      },
    });

    assert.equal(restoreResult.dryRun, false);
    assert.equal(restoreResult.restoredRows, 7);
    assert.ok(restoreResult.backupRelativePath);
    assert.deepEqual(restoreResult.tablesToRestore, ['users', 'orders']);

    const sqlOrder = statements.map(s => s.sql);
    const deleteOrdersIdx = sqlOrder.indexOf('DELETE FROM [orders]');
    const deleteUsersIdx = sqlOrder.indexOf('DELETE FROM [users]');
    const idOnIdx = sqlOrder.indexOf('SET IDENTITY_INSERT [users] ON');
    const idOffIdx = sqlOrder.indexOf('SET IDENTITY_INSERT [users] OFF');
    const firstUserInsertIdx = sqlOrder.findIndex(s => s.startsWith('INSERT INTO [users] '));
    const firstOrderInsertIdx = sqlOrder.findIndex(s => s.startsWith('INSERT INTO [orders] '));

    assert.ok(deleteOrdersIdx >= 0 && deleteUsersIdx > deleteOrdersIdx, 'child table must be deleted before parent');
    assert.ok(idOnIdx > deleteUsersIdx && firstUserInsertIdx > idOnIdx && idOffIdx > firstUserInsertIdx);
    assert.ok(firstOrderInsertIdx > idOffIdx, 'parent rows must be inserted before child rows');
    assert.ok(Buffer.isBuffer(statements[firstUserInsertIdx].params[2]));
    assert.equal(statements[firstUserInsertIdx].params[2].toString('utf8'), 'img-a');

    // JSON array/object decode helper check
    assert.equal(decodeSnapshotValue({ nested: true }), '{"nested":true}');
    assert.equal(decodeSnapshotValue([1, 2]), '[1,2]');
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

maybeLiveSqlite('restoreDataSnapshot restores foreign-key linked SQLite tables with binary blobs atomically', async () => {
  const SQLite = loadSqlite();
  const { An5Adapter } = require('@an5/adapters');
  const { adapterToRestoreDb } = require(path.join(distRoot, 'snapshot.js'));
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-sqlite-logical-restore-'));
  const dbPath = path.join(workDir, 'test.sqlite');
  const db = new SQLite(dbPath);
  const adapter = new An5Adapter({ connectionString: `sqlite:${dbPath}` });
  try {
    db.pragma('foreign_keys = ON');
    db.exec(`
      CREATE TABLE teams (id INTEGER PRIMARY KEY, name TEXT NOT NULL, badge BLOB);
      CREATE TABLE members (id INTEGER PRIMARY KEY, teamId INTEGER NOT NULL REFERENCES teams(id), role TEXT NOT NULL);
    `);
    const insertTeam = db.prepare('INSERT INTO teams (id, name, badge) VALUES (?, ?, ?)');
    const insertMember = db.prepare('INSERT INTO members (id, teamId, role) VALUES (?, ?, ?)');
    for (let i = 1; i <= 3; i++) {
      insertTeam.run(i, `Team ${i}`, Buffer.from(`badge-${i}`));
      insertMember.run(i * 10, i, `role-${i}`);
    }
    db.close();

    await adapter.$connect();
    await adapter.$executeRawUnsafe('PRAGMA foreign_keys = ON');
    const sqliteDb = adapterToRestoreDb(adapter);

    // Export all rows using pageSize=2 to exercise multi-page SQLite queries.
    const dump = await snapshotDatabaseTables({
      provider: 'sqlite',
      tables: ['teams', 'members'],
      queryRows: (sql) => sqliteDb.query(sql),
      rootDir: workDir,
      pageSize: 2,
    });
    assert.equal(dump.totalRows, 6);

    // Mutate database after dump.
    await adapter.$executeRawUnsafe('DELETE FROM members');
    await adapter.$executeRawUnsafe('DELETE FROM teams');
    await adapter.$executeRawUnsafe('INSERT INTO teams (id, name, badge) VALUES (@p_0, @p_1, @p_2)', 99, 'Mutated', Buffer.from('x'));
    const mutatedCount = await adapter.$queryRawUnsafe('SELECT COUNT(*) AS c FROM teams');
    assert.equal(Number(mutatedCount[0].c), 1);

    // Restores through An5Adapter.$transaction (tx.exec / tx._executeRaw) in FK-safe order.
    const restored = await restoreDataSnapshot({
      provider: 'sqlite',
      db: sqliteDb,
      snapshotName: path.basename(dump.fullPath),
      rootDir: workDir,
      yes: true,
      log: () => undefined,
    });
    assert.equal(restored.restoredRows, 6);
    assert.ok(restored.backupRelativePath);

    const teamsAfter = await adapter.$queryRawUnsafe('SELECT id, name, badge FROM teams ORDER BY id');
    assert.equal(teamsAfter.length, 3);
    assert.equal(teamsAfter[0].name, 'Team 1');
    assert.equal(Buffer.from(teamsAfter[0].badge).toString('utf8'), 'badge-1');
    const membersAfter = await adapter.$queryRawUnsafe('SELECT id, teamId, role FROM members ORDER BY id');
    assert.deepEqual(membersAfter, [
      { id: 10, teamId: 1, role: 'role-1' },
      { id: 20, teamId: 2, role: 'role-2' },
      { id: 30, teamId: 3, role: 'role-3' },
    ]);

    // Streaming gzip dump (.json.gz) + compressed pre-restore safety backup + restore verification.
    const gzDump = await snapshotDatabaseTables({
      provider: 'sqlite',
      tables: ['teams', 'members'],
      queryRows: (sql) => sqliteDb.query(sql),
      rootDir: workDir,
      pageSize: 2,
      compress: true,
    });
    assert.equal(gzDump.compressed, true);
    assert.ok(gzDump.fullPath.endsWith('.json.gz'));
    const rawGzBytes = fs.readFileSync(gzDump.fullPath);
    assert.equal(rawGzBytes[0], 0x1f);
    assert.equal(rawGzBytes[1], 0x8b);
    const gzListed = listDataSnapshots(workDir, 'sqlite');
    assert.ok(gzListed.some((entry) => entry.fileName === path.basename(gzDump.fullPath) && entry.compressed === true));
    const gzParsed = readDataSnapshot(path.basename(gzDump.fullPath), workDir);
    assert.equal(gzParsed.tables.teams.rowCount, 3);
    assert.equal(gzParsed.tables.members.rowCount, 3);

    await adapter.$executeRawUnsafe('DELETE FROM members');
    await adapter.$executeRawUnsafe('DELETE FROM teams');
    const gzRestored = await restoreDataSnapshot({
      provider: 'sqlite',
      db: sqliteDb,
      snapshotName: path.basename(gzDump.fullPath),
      rootDir: workDir,
      yes: true,
      log: () => undefined,
    });
    assert.equal(gzRestored.restoredRows, 6);
    assert.ok(gzRestored.backupRelativePath && gzRestored.backupRelativePath.endsWith('.json.gz'));
    const teamsAfterGz = await adapter.$queryRawUnsafe('SELECT id, name, badge FROM teams ORDER BY id');
    assert.equal(teamsAfterGz.length, 3);
    assert.equal(Buffer.from(teamsAfterGz[2].badge).toString('utf8'), 'badge-3');
  } finally {
    await adapter.$disconnect().catch(() => {});
    try { db.close(); } catch {}
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('streaming SAX snapshot inspection and restore handle .json and .json.gz without whole-file buffering', async () => {
  const zlib = require('node:zlib');
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-sax-restore-'));
  const snapDir = path.join(workDir, '.an5', 'snapshots');
  fs.mkdirSync(snapDir, { recursive: true });

  const customJsonName = 'data-dump-postgres.2026-12-20T01-00-00-000Z.json';
  const customGzName = 'data-dump-postgres.2026-12-20T02-00-00-000Z.json.gz';
  const nestedPayload = {
    tags: ['alpha', 'quote"here', 'brace}ok'],
    meta: { count: 2, empty: [], nil: null, flag: true },
  };
  // Deliberately vary key order (`rowCount` before `rows`), include leading UTF-8 BOM,
  // nested JSON values, escaped quotes, and multi-byte text to stress SAX chunk boundaries.
  const customJsonText = `\uFEFF${JSON.stringify({
    version: 1,
    provider: 'postgres',
    action: 'dump',
    createdAt: '2026-12-20T01:00:00.000Z',
    migrations: [],
    maxRowsPerTable: null,
    tables: {
      orders: {
        rowCount: 2,
        truncated: false,
        table: 'orders',
        rows: [
          { id: 100, userId: 1, note: 'escaped "quote" and } brace [', extra: nestedPayload },
          { id: 101, userId: 2, note: 'negative -42.5e1', extra: { arr: [1, 2, 3] } },
        ],
      },
      users: {
        table: 'users',
        rows: [
          { id: 1, name: 'Ada [Lovelace]', active: true, score: -10 },
          { id: 2, name: 'Grace "Hopper"', active: false, score: 99 },
        ],
        rowCount: 2,
        truncated: false,
      },
      skipped_tbl: {
        table: 'skipped_tbl',
        rows: [],
        rowCount: 0,
        truncated: false,
        skipped: true,
        error: 'permission denied',
      },
    },
  })}`;

  fs.writeFileSync(path.join(snapDir, customJsonName), customJsonText, 'utf8');
  fs.writeFileSync(path.join(snapDir, customGzName), zlib.gzipSync(Buffer.from(customJsonText, 'utf8')));

  const origReadFileSync = fs.readFileSync;
  const origGunzipSync = zlib.gunzipSync;
  fs.readFileSync = (filePath, ...rest) => {
    if (typeof filePath === 'string' && filePath.startsWith(snapDir) && (filePath.endsWith('.json') || filePath.endsWith('.json.gz'))) {
      throw new Error(`Unexpected sync readFileSync on snapshot: ${filePath}`);
    }
    return origReadFileSync.call(fs, filePath, ...rest);
  };
  zlib.gunzipSync = () => {
    throw new Error('Unexpected sync gunzipSync during streaming snapshot path');
  };

  try {
    // 1. Sync listDataSnapshots works on plain .json without sync readFileSync (chunked fd scan).
    const plainOnly = listDataSnapshots(workDir, 'postgres').filter(e => !e.compressed);
    assert.equal(plainOnly.length, 1);
    assert.equal(plainOnly[0].tableCount, 3);
    assert.equal(plainOnly[0].totalRows, 4);

    // 2. Async streaming list & resolve handle both .json and .json.gz without sync APIs.
    const listedAsync = await listDataSnapshotsAsync(workDir, 'postgres');
    assert.equal(listedAsync.length, 2);
    assert.equal(listedAsync[0].fileName, customGzName);
    assert.equal(listedAsync[0].totalRows, 4);

    const meta = await resolveDataSnapshotMetadataAsync('postgres', customGzName, workDir);
    assert.equal(meta.tables.orders.actualRowCount, 2);
    assert.equal(meta.tables.users.actualRowCount, 2);
    assert.equal(meta.tables.skipped_tbl.skipped, true);

    // 3. Direct single-table streaming skips other tables cleanly.
    const streamedUsers = [];
    const countUsers = await streamSnapshotTableRows(
      path.join(snapDir, customGzName),
      'users',
      async (row) => { streamedUsers.push(row); },
    );
    assert.equal(countUsers, 2);
    assert.equal(streamedUsers[0].name, 'Ada [Lovelace]');
    assert.equal(streamedUsers[1].score, 99);

    // 4. Full restoreDataSnapshot streams rows one by one in FK insertOrder (`users` before `orders`)
    // regardless of JSON key order (`orders` appeared first in the file).
    const insertedTables = [];
    const insertedExtras = [];
    const restored = await restoreDataSnapshot({
      provider: 'postgres',
      snapshotName: customGzName,
      rootDir: workDir,
      skipSnapshot: true,
      yes: true,
      log: () => undefined,
      db: {
        query: async (sql) => {
          if (sql.includes('pg_constraint')) {
            return [{ parentTable: 'orders', referencedTable: 'users' }];
          }
          if (sql.includes('SELECT current_schema()')) {
            return [{ name: 'public' }];
          }
          return [];
        },
        execute: async (sql, ...params) => {
          if (sql.startsWith('INSERT INTO "users"')) insertedTables.push('users');
          if (sql.startsWith('INSERT INTO "orders"')) {
            insertedTables.push('orders');
            insertedExtras.push(params[3]);
          }
          return 1;
        },
      },
    });
    assert.equal(restored.restoredRows, 4);
    assert.deepEqual(restored.tablesToRestore, ['users', 'orders']);
    assert.deepEqual(restored.skippedTables, ['skipped_tbl']);
    assert.deepEqual(insertedTables, ['users', 'users', 'orders', 'orders']);
    assert.equal(insertedExtras[0], JSON.stringify(nestedPayload));

    // 5. Truncated/malformed JSON stream is rejected strictly instead of returning partial rows.
    const badName = 'data-dump-postgres.2026-12-20T03-00-00-000Z.json.gz';
    fs.writeFileSync(path.join(snapDir, badName), zlib.gzipSync(Buffer.from('{"version":1,"provider":"postgres","tables":{"u":{"rows":[{"id":1}', 'utf8')));
    await assert.rejects(
      () => resolveDataSnapshotMetadataAsync('postgres', badName, workDir),
      /Invalid AN5 logical data snapshot file/,
    );
  } finally {
    fs.readFileSync = origReadFileSync;
    zlib.gunzipSync = origGunzipSync;
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('restoreDataSnapshot emits OVERRIDING SYSTEM VALUE for PostgreSQL GENERATED ALWAYS AS IDENTITY and resets sequences including empty tables', async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-pg-identity-restore-'));
  try {
    const users = [
      { id: 1, name: 'Alice' },
      { id: 2, name: 'Bob' },
    ];
    const orders = [
      { id: 10, userId: 1, total: 50 },
    ];
    const dump = await snapshotDatabaseTables({
      provider: 'postgres',
      tables: ['users', 'orders', 'audit_logs'],
      rootDir: workDir,
      queryRows: async (sql) => {
        if (sql.includes('"users"')) return users;
        if (sql.includes('"orders"')) return orders;
        return [];
      },
    });

    const events = [];
    const result = await restoreDataSnapshot({
      provider: 'postgres',
      snapshotName: path.basename(dump.fullPath),
      rootDir: workDir,
      skipSnapshot: true,
      yes: true,
      log: () => undefined,
      db: {
        query: async (sql) => {
          if (sql.includes('SELECT current_schema()')) return [{ name: 'public' }];
          if (sql.includes('pg_constraint')) {
            return [{ parentTable: 'orders', referencedTable: 'users' }];
          }
          if (sql.includes('pg_attribute')) {
            if (sql.includes(`'"users"'`)) {
              return [{
                columnName: 'id',
                identityMode: 'a',
                sequenceName: 'public.users_id_seq',
                seqStart: 1,
                seqMin: 1,
                seqMax: '9223372036854775807',
              }];
            }
            if (sql.includes(`'"orders"'`)) {
              return [{
                columnName: 'id',
                identityMode: 'd',
                sequenceName: 'public.orders_id_seq',
                seqStart: 1,
                seqMin: 1,
                seqMax: 2147483647,
              }];
            }
            if (sql.includes(`'"audit_logs"'`)) {
              return [{
                columnName: 'id',
                identityMode: '',
                sequenceName: 'public.audit_logs_id_seq',
                seqStart: 100,
                seqMin: 1,
                seqMax: 2147483647,
              }];
            }
          }
          if (sql.includes('SELECT setval(')) {
            events.push({ kind: 'setval', sql });
            return [{ value: 1 }];
          }
          return [];
        },
        execute: async (sql) => {
          events.push({ kind: 'execute', sql });
          return 1;
        },
      },
    });

    assert.equal(result.restoredRows, 3);
    const userInserts = events.filter(e => e.kind === 'execute' && e.sql.startsWith('INSERT INTO "users"'));
    const orderInserts = events.filter(e => e.kind === 'execute' && e.sql.startsWith('INSERT INTO "orders"'));
    assert.equal(userInserts.length, 2);
    assert.ok(userInserts.every(e => e.sql.includes('OVERRIDING SYSTEM VALUE VALUES')));
    assert.equal(orderInserts.length, 1);
    assert.ok(!orderInserts[0].sql.includes('OVERRIDING SYSTEM VALUE'));

    const setvals = events.filter(e => e.kind === 'setval');
    assert.equal(setvals.length, 3);
    assert.ok(setvals.some(e => e.sql.includes(`'public.users_id_seq'::regclass`) && e.sql.includes('9223372036854775807::bigint')));
    assert.ok(setvals.some(e => e.sql.includes(`'public.orders_id_seq'::regclass`)));
    assert.ok(setvals.some(e => e.sql.includes(`'public.audit_logs_id_seq'::regclass`) && e.sql.includes('THEN 100::bigint')));

    // Sequence reset for each table must execute after that table's inserts.
    const lastUserInsertIdx = events.findLastIndex(e => e.kind === 'execute' && e.sql.startsWith('INSERT INTO "users"'));
    const usersSetvalIdx = events.findIndex(e => e.kind === 'setval' && e.sql.includes('public.users_id_seq'));
    assert.ok(usersSetvalIdx > lastUserInsertIdx);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('snapshotDatabaseTables and restoreDataSnapshot preserve quoted dotted PostgreSQL schema and table names', async () => {
  assert.equal(
    buildBoundedSelectSql('"my.schema"."events.v2"', 'postgres', 10),
    'SELECT * FROM "my.schema"."events.v2" LIMIT 11',
  );
  assert.equal(
    buildPagedSelectSql('"my.schema"."events.v2"', 'postgres', 0, 50),
    'SELECT * FROM "my.schema"."events.v2" LIMIT 50 OFFSET 0',
  );
  assert.equal(
    buildPagedSelectSql('my.schema."events.v2"', 'postgres', 0, 50),
    'SELECT * FROM "my"."schema"."events.v2" LIMIT 50 OFFSET 0',
  );
  assert.equal(
    buildPagedSelectSql('[my.schema].[events.v2]', 'mssql', 0, 50),
    'SELECT * FROM [my.schema].[events.v2] ORDER BY (SELECT NULL) OFFSET 0 ROWS FETCH NEXT 50 ROWS ONLY',
  );

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-pg-dotted-snapshot-'));
  try {
    const queries = [];
    const dump = await snapshotDatabaseTables({
      provider: 'postgres',
      tables: ['"my.schema"."events.v2"', '"MY.SCHEMA"."EVENTS.V2"', '"analytics"."events"', 'analytics.events'],
      rootDir: workDir,
      queryRows: async (sql) => {
        queries.push(sql);
        if (sql.includes('"my.schema"."events.v2"')) return [{ id: 1, name: 'dotted' }];
        if (sql.includes('"analytics"."events"')) return [{ id: 2, name: 'analytics' }];
        return [];
      },
    });
    assert.equal(dump.tableCount, 2);
    assert.equal(dump.totalRows, 2);
    assert.ok(queries.some(q => q.startsWith('SELECT * FROM "my.schema"."events.v2" LIMIT 500 OFFSET 0')));
    assert.ok(queries.some(q => q.startsWith('SELECT * FROM "analytics"."events" LIMIT 500 OFFSET 0')));

    const executed = [];
    const result = await restoreDataSnapshot({
      provider: 'postgres',
      snapshotName: path.basename(dump.fullPath),
      rootDir: workDir,
      skipSnapshot: true,
      yes: true,
      log: () => undefined,
      db: {
        query: async (sql) => {
          queries.push(sql);
          if (sql.includes('SELECT current_schema()')) return [{ name: 'public' }];
          if (sql.includes('pg_constraint')) return [];
          if (sql.includes(`to_regclass('"my.schema"."events.v2"')`)) {
            return [{
              columnName: 'id',
              identityMode: 'd',
              sequenceName: '"my.schema"."events.v2_id_seq"',
              seqStart: 1,
              seqMin: 1,
              seqMax: 2147483647,
            }];
          }
          return [];
        },
        execute: async (sql) => {
          executed.push(sql);
          return 1;
        },
      },
    });
    assert.equal(result.restoredRows, 2);
    assert.ok(executed.includes('DELETE FROM "my.schema"."events.v2"'));
    assert.ok(executed.some(sql => sql.startsWith('INSERT INTO "my.schema"."events.v2" ("id", "name") VALUES')));
    assert.ok(queries.some(q => q.includes(`SELECT MAX("id")::bigint AS "maxVal"`) && q.includes(`FROM "my.schema"."events.v2"`)));
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('restoreDataSnapshot preserves native PostgreSQL array columns and JSON/JSONB scalars', async () => {
  assert.deepEqual(
    decodeSnapshotValue(['a', 'b'], { pgKind: 'array' }),
    ['a', 'b'],
  );
  assert.deepEqual(
    decodeSnapshotValue([{ $type: 'bytes', base64: Buffer.from('hi').toString('base64') }], { pgKind: 'array' }),
    [Buffer.from('hi')],
  );
  assert.equal(decodeSnapshotValue('hello', { pgKind: 'json' }), '"hello"');
  assert.equal(decodeSnapshotValue(42, { pgKind: 'json' }), '42');
  assert.equal(decodeSnapshotValue([1, 2], { pgKind: 'json' }), '[1,2]');
  assert.equal(decodeSnapshotValue(null, { pgKind: 'json' }), null);

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-pg-arrays-json-'));
  try {
    const dumpRows = [
      {
        id: 1,
        tags: ['alpha, one', 'two"quotes'],
        scores: [10, 20],
        blobs: [Buffer.from([1, 2, 3])],
        meta: ['nested', 'json-array'],
        scalarMeta: 'scalar-text',
      },
    ];
    const dump = await snapshotDatabaseTables({
      provider: 'postgres',
      tables: ['pg_complex'],
      rootDir: workDir,
      queryRows: async (sql) => (sql.includes('"pg_complex"') ? dumpRows : []),
    });

    const insertedParams = [];
    const result = await restoreDataSnapshot({
      provider: 'postgres',
      snapshotName: path.basename(dump.fullPath),
      rootDir: workDir,
      skipSnapshot: true,
      yes: true,
      log: () => undefined,
      db: {
        query: async (sql) => {
          if (sql.includes('SELECT current_schema()')) return [{ name: 'public' }];
          if (sql.includes('pg_constraint')) return [];
          if (sql.includes('typcategory')) {
            return [
              { columnName: 'tags', typeCategory: 'A', typeName: '_text' },
              { columnName: 'scores', typeCategory: 'A', typeName: '_int4' },
              { columnName: 'blobs', typeCategory: 'A', typeName: '_bytea' },
              { columnName: 'meta', typeCategory: 'U', typeName: 'jsonb' },
              { columnName: 'scalarMeta', typeCategory: 'U', typeName: 'jsonb' },
            ];
          }
          return [];
        },
        execute: async (sql, ...params) => {
          if (sql.startsWith('INSERT INTO "pg_complex"')) {
            insertedParams.push(params);
          }
          return 1;
        },
      },
    });

    assert.equal(result.restoredRows, 1);
    assert.equal(insertedParams.length, 1);
    const [idVal, tagsVal, scoresVal, blobsVal, metaVal, scalarMetaVal] = insertedParams[0];
    assert.equal(idVal, 1);
    assert.deepEqual(tagsVal, ['alpha, one', 'two"quotes']);
    assert.deepEqual(scoresVal, [10, 20]);
    assert.equal(Array.isArray(blobsVal) && Buffer.isBuffer(blobsVal[0]), true);
    assert.deepEqual(Array.from(blobsVal[0]), [1, 2, 3]);
    assert.equal(metaVal, '["nested","json-array"]');
    assert.equal(scalarMetaVal, '"scalar-text"');
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
