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
  confirmDestructiveMigration,
  listDataSnapshots,
  readDataSnapshot,
  snapshotMigrationTables,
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
