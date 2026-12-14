const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, execFileSync } = require('child_process');
const { buildMigrationFile } = require('../dist/migration-core.js');
const { An5Adapter, createAn5Adapter, setAdapterMetadata } = require('@an5/adapters');

const MSSQL_URL = process.env.MSSQL_DATABASE_URL || process.env.DATABASE_URL;
const REQUIRE_LIVE_DB = process.env.REQUIRE_LIVE_DB === '1' || process.env.REQUIRE_ORM_LIVE_DB === '1';

function q(name) {
  return `[${String(name).replace(/]/g, ']]')}]`;
}

async function waitForConnection(adapter) {
  let lastError;
  for (let i = 0; i < 40; i++) {
    try {
      await adapter.$connect();
      return;
    } catch (err) {
      lastError = err;
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }
  throw new Error(`SQL Server did not become ready: ${lastError?.message || lastError}`);
}

function runMigrationCli(workspace, command) {
  const parts = Array.isArray(command) ? command : [command];
  const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  execFileSync(npx, ['tsx', path.join(__dirname, '..', 'migrate.ts'), ...parts], {
    cwd: workspace,
    env: { ...process.env, DATABASE_URL: MSSQL_URL },
    stdio: 'pipe',
    timeout: 90000,
  });
}

function runMigrationCliAsync(workspace, command) {
  const parts = Array.isArray(command) ? command : [command];
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [
      require.resolve('tsx/cli'),
      path.join(__dirname, '..', 'migrate.ts'),
      ...parts,
    ], {
      cwd: workspace,
      env: { ...process.env, DATABASE_URL: MSSQL_URL },
      encoding: 'utf8',
      timeout: 90000,
    }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(`Migration CLI failed: ${error.message}\n${stdout || ''}\n${stderr || ''}`));
        return;
      }
      resolve(`${stdout || ''}${stderr || ''}`);
    });
  });
}

async function tableExists(adapter, tableName) {
  const rows = await adapter.$queryRawUnsafe(
    `SELECT name FROM sys.tables WHERE object_id = OBJECT_ID(@p_0)`,
    `dbo.${tableName}`
  );
  return rows.length > 0;
}

async function main() {
  if (!MSSQL_URL || !/^sqlserver:\/\//i.test(MSSQL_URL)) {
    const message = 'No SQL Server live database URL configured. Set MSSQL_DATABASE_URL or DATABASE_URL.';
    if (REQUIRE_LIVE_DB) throw new Error(message);
    console.log(`${message} Skipping ORM live DB integration.`);
    return;
  }

  process.env.DATABASE_URL = MSSQL_URL;

  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`.toLowerCase();
  const userTable = `an5_orm_live_users_${suffix}`;
  const orderTable = `an5_orm_live_orders_${suffix}`;
  const migrationTable = `an5_orm_migrate_${suffix}`;
  const migrationTableB = `an5_orm_migrate_b_${suffix}`;
  const concurrentMigrationTables = [
    `an5_orm_migrate_concurrent_a_${suffix}`,
    `an5_orm_migrate_concurrent_b_${suffix}`,
  ];
  const concurrentMigrationIds = concurrentMigrationTables.map((table, index) => `zzzzzz_concurrent_${suffix}_${index}.sql`);
  const migrationIds = [`9999_${migrationTable}.sql`, `9999_${migrationTableB}.sql`];
  const userTableSql = `[dbo].${q(userTable)}`;
  const orderTableSql = `[dbo].${q(orderTable)}`;
  const migrationTableSql = `[dbo].${q(migrationTable)}`;
  const migrationTableBSql = `[dbo].${q(migrationTableB)}`;
  const concurrentMigrationWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-orm-migrate-concurrent-'));
  const concurrentMigrationsDir = path.join(concurrentMigrationWorkspace, 'migrations');
  fs.mkdirSync(concurrentMigrationsDir, { recursive: true });
  fs.writeFileSync(path.join(concurrentMigrationWorkspace, 'an5Orm.config.js'), 'module.exports = { schemaDir: "schema" };\n');

  const setup = new An5Adapter({ connectionString: MSSQL_URL, connectionTimeout: 30000, requestTimeout: 60000 });
  let db;

  const metadata = {
    modelToTable: {
      liveUser: `dbo.${userTable}`,
      LiveUser: `dbo.${userTable}`,
      liveUsers: `dbo.${userTable}`,
      LiveUsers: `dbo.${userTable}`,
      liveOrder: `dbo.${orderTable}`,
      LiveOrder: `dbo.${orderTable}`,
      liveOrders: `dbo.${orderTable}`,
      LiveOrders: `dbo.${orderTable}`,
    },
    modelFields: {
      liveUser: {
        id: { ts: 'string', sql: 'NVARCHAR(64)' },
        email: { ts: 'string', sql: 'NVARCHAR(255)' },
        name: { ts: 'string', sql: 'NVARCHAR(255)' },
        score: { ts: 'number', sql: 'INT' },
        embedding: { ts: 'number[] | string', sql: 'VECTOR(3)' },
        createdAt: { ts: 'Date', sql: 'DATETIME2' },
        updatedAt: { ts: 'Date', sql: 'DATETIME2' },
      },
      liveOrder: {
        id: { ts: 'string', sql: 'NVARCHAR(64)' },
        userId: { ts: 'string', sql: 'NVARCHAR(64)' },
        total: { ts: 'number', sql: 'INT' },
        status: { ts: 'string', sql: 'NVARCHAR(64)' },
      },
    },
    relationMap: {
      liveUser: {
        orders: { modelName: 'liveOrder', relationType: 'many', foreignKey: 'userId', localKey: 'id' },
      },
      liveOrder: {
        user: { modelName: 'liveUser', relationType: 'one', foreignKey: 'userId', localKey: 'id' },
      },
    },
  };

  try {
    await waitForConnection(setup);
    await setup._executeRaw(`IF OBJECT_ID('dbo.${orderTable}', 'U') IS NOT NULL DROP TABLE ${orderTableSql}`);
    await setup._executeRaw(`IF OBJECT_ID('dbo.${userTable}', 'U') IS NOT NULL DROP TABLE ${userTableSql}`);
    await setup._executeRaw(`
      CREATE TABLE ${userTableSql} (
        [id] NVARCHAR(64) NOT NULL PRIMARY KEY,
        [email] NVARCHAR(255) NOT NULL UNIQUE,
        [name] NVARCHAR(255) NULL,
        [score] INT NOT NULL DEFAULT 0,
        [embedding] VECTOR(3) NULL,
        [createdAt] DATETIME2 NULL,
        [updatedAt] DATETIME2 NULL
      )
    `);
    await setup._executeRaw(`
      CREATE TABLE ${orderTableSql} (
        [id] NVARCHAR(64) NOT NULL PRIMARY KEY,
        [userId] NVARCHAR(64) NULL,
        [total] INT NOT NULL DEFAULT 0,
        [status] NVARCHAR(64) NULL,
        CONSTRAINT ${q(`FK_${orderTable}_user`)} FOREIGN KEY ([userId]) REFERENCES ${userTableSql}([id])
      )
    `);

    setAdapterMetadata(metadata);
    db = createAn5Adapter({ connectionString: MSSQL_URL, connectionTimeout: 30000, requestTimeout: 60000 });

    const created = await db.liveUser.create({
      data: {
        id: 'u1',
        email: 'alpha@example.com',
        name: 'Alpha',
        score: 10,
        embedding: '[1,0,0]',
        orders: {
          create: [
            { id: 'o1', total: 10, status: 'open' },
            { id: 'o2', total: 25, status: 'paid' },
          ],
        },
      },
      include: {
        orders: { orderBy: { total: 'asc' } },
        _count: true,
      },
    });

    assert.strictEqual(created.id, 'u1');
    assert.deepStrictEqual(created.orders.map((row) => row.id), ['o1', 'o2']);
    assert.deepStrictEqual(created._count, { orders: 2 });

    await db.liveUser.create({
      data: {
        id: 'u2',
        email: 'beta@example.com',
        name: 'Beta',
        score: 20,
        embedding: '[0.8,0.2,0]',
        orders: { create: { id: 'o3', total: 5, status: 'open' } },
      },
    });

    const relationFiltered = await db.liveUser.findMany({
      where: {
        orders: { some: { total: { gte: 20 } } },
        NOT: { name: { equals: 'Beta' } },
      },
      include: { orders: { select: { id: true, total: true } }, _count: true },
    });
    assert.deepStrictEqual(relationFiltered.map((row) => row.id), ['u1']);
    assert.deepStrictEqual(relationFiltered[0].orders.map((row) => row.id).sort(), ['o1', 'o2']);
    assert.strictEqual(relationFiltered[0]._count.orders, 2);

    const selected = await db.liveUser.findMany({
      where: { id: 'u1' },
      select: {
        name: true,
        orders: { select: { id: true }, orderBy: { id: 'asc' } },
        _count: true,
      },
    });
    assert.deepStrictEqual(selected, [{ name: 'Alpha', orders: [{ id: 'o1' }, { id: 'o2' }], _count: { orders: 2 } }]);

    const updated = await db.liveUser.update({
      where: { id: 'u1' },
      data: {
        score: { increment: 5 },
        orders: {
          update: { where: { id: 'o1' }, data: { total: { multiply: 2 } } },
          disconnect: { id: 'o2' },
          create: { id: 'o4', total: 30, status: 'paid' },
        },
      },
      include: { orders: { orderBy: { id: 'asc' } }, _count: true },
    });
    assert.strictEqual(Number(updated.score), 15);
    assert.deepStrictEqual(updated.orders.map((row) => row.id), ['o1', 'o4']);
    assert.deepStrictEqual(updated.orders.map((row) => Number(row.total)), [20, 30]);
    assert.strictEqual(updated._count.orders, 2);

    const disconnected = await db.liveOrder.findUnique({ where: { id: 'o2' }, include: { user: true } });
    assert.strictEqual(disconnected.userId, null);
    assert.strictEqual(disconnected.user, null);

    const aggregate = await db.liveOrder.aggregate({
      where: { userId: { not: null } },
      _count: true,
      _sum: { total: true },
      _avg: { total: true },
    });
    assert.strictEqual(Number(aggregate._count._all), 3);
    assert.strictEqual(Number(aggregate._sum.total), 55);
    assert.ok(Math.abs(Number(aggregate._avg.total) - 18.3333) < 0.5);

    const grouped = await db.liveOrder.groupBy({
      by: 'status',
      _count: true,
      _sum: { total: true },
      orderBy: { status: 'asc' },
    });
    const byStatus = Object.fromEntries(grouped.map((row) => [row.status, { count: Number(row._count), sum: Number(row._sum_total) }]));
    assert.deepStrictEqual(byStatus.open, { count: 2, sum: 25 });
    assert.deepStrictEqual(byStatus.paid, { count: 2, sum: 55 });

    await assert.rejects(
      () => db.$transaction(async (tx) => {
        await tx.liveUser.updateMany({ where: { id: 'u1' }, data: { score: { set: 999 } } });
        throw new Error('rollback live orm');
      }),
      /rollback live orm/
    );
    assert.strictEqual(Number((await db.liveUser.findUnique({ where: { id: 'u1' } })).score), 15);

    await db.$transaction(async (tx) => {
      return tx.liveUser.updateMany({ where: { id: 'u1' }, data: { score: { decrement: 2 } } });
    });
    assert.strictEqual(Number((await db.liveUser.findUnique({ where: { id: 'u1' } })).score), 13);

    const vectorRows = await db.liveUser.vectorSearch({ vector: [1, 0, 0], take: 2, vectorField: 'embedding' });
    assert.deepStrictEqual(vectorRows.map((row) => row.id), ['u1', 'u2']);
    assert.ok(vectorRows.every((row) => typeof row.distance === 'number'));

    // Logical paginated dump & FK-ordered restore test on live SQL Server
    const snapshotWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-orm-snapshot-live-'));
    try {
      fs.writeFileSync(path.join(snapshotWorkspace, 'an5Orm.config.js'), 'module.exports = { schemaDir: "schema" };\n');
      const runMssqlSnapshot = (...args) =>
        execFileSync(process.execPath, [
          require.resolve('tsx/cli'),
          path.join(__dirname, '..', 'snapshot.ts'),
          ...args,
        ], {
          cwd: snapshotWorkspace,
          env: { ...process.env, DATABASE_URL: MSSQL_URL },
          encoding: 'utf8',
          timeout: 90000,
        });

      const snapCreate = runMssqlSnapshot('create', '--tables', `${userTable},${orderTable}`, '--page-size', '1');
      assert.match(snapCreate, /Saved logical SQL Server data snapshot \(2 table\(s\), 6 row\(s\)\)/);
      assert.match(runMssqlSnapshot('list'), /data-dump-mssql\..+\.json/);

      await setup._executeRaw(`DELETE FROM ${orderTableSql}`);
      await setup._executeRaw(`DELETE FROM ${userTableSql}`);
      assert.match(
        runMssqlSnapshot('restore', '--preview'),
        /Preview: would restore 2 SQL Server table\(s\) \(6 row\(s\)\)/,
      );
      assert.match(
        runMssqlSnapshot('restore', '--yes'),
        /Restored 6 row\(s\) across 2 SQL Server table\(s\)/,
      );
      const usersRestored = await setup.$queryRawUnsafe(`SELECT [id] FROM ${userTableSql} ORDER BY [id]`);
      const ordersRestored = await setup.$queryRawUnsafe(`SELECT [id] FROM ${orderTableSql} ORDER BY [id]`);
      assert.deepStrictEqual(usersRestored.map((row) => row.id), ['u1', 'u2']);
      assert.strictEqual(ordersRestored.length, 4);
    } finally {
      fs.rmSync(snapshotWorkspace, { recursive: true, force: true });
    }

    const migrationWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-orm-migrate-live-'));
    const migrationsDir = path.join(migrationWorkspace, 'migrations');
    fs.mkdirSync(migrationsDir, { recursive: true });
    fs.writeFileSync(path.join(migrationWorkspace, 'an5Orm.config.js'), 'module.exports = { schemaDir: "schema" };\n');
    fs.writeFileSync(path.join(migrationsDir, `9999_${migrationTable}.sql`), buildMigrationFile('9999-live', [
      {
        type: 'CREATE_TABLE',
        table: `dbo.${migrationTable}`,
        sql: `CREATE TABLE ${migrationTableSql} (
  [id] INT NOT NULL PRIMARY KEY,
  [name] NVARCHAR(64) NULL
)`,
      },
      {
        type: 'ADD_COLUMN',
        table: `dbo.${migrationTable}`,
        column: 'flag',
        sql: `ALTER TABLE ${migrationTableSql} ADD [flag] BIT NULL`,
      },
    ]));
    fs.writeFileSync(path.join(migrationsDir, `9999_${migrationTableB}.sql`), buildMigrationFile('9999-live-b', [
      {
        type: 'CREATE_TABLE',
        table: `dbo.${migrationTableB}`,
        sql: `CREATE TABLE ${migrationTableBSql} (
  [id] INT NOT NULL PRIMARY KEY
)`,
      },
    ]));

    await setup._executeRaw(`IF OBJECT_ID('dbo.${migrationTable}', 'U') IS NOT NULL DROP TABLE ${migrationTableSql}`);
    await setup._executeRaw(`IF OBJECT_ID('dbo.${migrationTableB}', 'U') IS NOT NULL DROP TABLE ${migrationTableBSql}`);
    const trackingTableExistedBeforePreview = await tableExists(setup, '_an5_migrations');
    const trackingRowsBeforePreview = trackingTableExistedBeforePreview
      ? await setup.$queryRawUnsafe(
        `SELECT [id] FROM [dbo].[_an5_migrations] WHERE [id] IN (@p_0, @p_1)`,
        ...migrationIds,
      )
      : [];
    assert.deepStrictEqual(trackingRowsBeforePreview, []);
    runMigrationCli(migrationWorkspace, ['apply', '--preview']);
    runMigrationCli(migrationWorkspace, ['rollback', '--preview', '2']);
    assert.strictEqual(await tableExists(setup, '_an5_migrations'), trackingTableExistedBeforePreview);
    if (trackingTableExistedBeforePreview) {
      const trackingRowsAfterPreview = await setup.$queryRawUnsafe(
        `SELECT [id] FROM [dbo].[_an5_migrations] WHERE [id] IN (@p_0, @p_1)`,
        ...migrationIds,
      );
      assert.deepStrictEqual(trackingRowsAfterPreview, []);
    }
    assert.strictEqual(await tableExists(setup, migrationTable), false);
    runMigrationCli(migrationWorkspace, 'apply');
    assert.strictEqual(await tableExists(setup, migrationTable), true);
    assert.strictEqual(await tableExists(setup, migrationTableB), true);
    runMigrationCli(migrationWorkspace, ['rollback', '--preview', '2']);
    assert.strictEqual(await tableExists(setup, migrationTable), true);
    runMigrationCli(migrationWorkspace, ['rollback', '2']);
    assert.strictEqual(await tableExists(setup, migrationTable), false);
    assert.strictEqual(await tableExists(setup, migrationTableB), false);

    for (let index = 0; index < concurrentMigrationTables.length; index++) {
      const table = concurrentMigrationTables[index];
      const migrationId = concurrentMigrationIds[index];
      fs.writeFileSync(path.join(concurrentMigrationsDir, migrationId), buildMigrationFile(`concurrent-${index}`, [
        {
          type: 'CREATE_TABLE',
          table: `dbo.${table}`,
          sql: `CREATE TABLE [dbo].${q(table)} ([id] INT NOT NULL PRIMARY KEY)`,
        },
      ]));
    }

    const trackingTableExisted = await tableExists(setup, '_an5_migrations');
    const concurrentRowsBeforePreview = trackingTableExisted
      ? await setup.$queryRawUnsafe(
        `SELECT [id] FROM [dbo].[_an5_migrations] WHERE [id] IN (@p_0, @p_1)`,
        ...concurrentMigrationIds,
      )
      : [];
    assert.deepStrictEqual(concurrentRowsBeforePreview, []);
    runMigrationCli(concurrentMigrationWorkspace, ['apply', '--preview']);
    runMigrationCli(concurrentMigrationWorkspace, ['rollback', '--preview']);
    assert.strictEqual(await tableExists(setup, '_an5_migrations'), trackingTableExisted);
    for (const table of concurrentMigrationTables) {
      assert.strictEqual(await tableExists(setup, table), false, 'preview must not apply schema SQL');
    }

    await Promise.all([
      runMigrationCliAsync(concurrentMigrationWorkspace, 'apply'),
      runMigrationCliAsync(concurrentMigrationWorkspace, 'apply'),
    ]);
    for (const table of concurrentMigrationTables) {
      assert.strictEqual(await tableExists(setup, table), true, 'concurrent apply must apply every migration');
    }
    const concurrentAppliedRows = await setup.$queryRawUnsafe(
      `SELECT [id] FROM [dbo].[_an5_migrations] WHERE [id] IN (@p_0, @p_1) ORDER BY [id]`,
      ...concurrentMigrationIds,
    );
    assert.deepStrictEqual(concurrentAppliedRows.map((row) => row.id), [...concurrentMigrationIds].sort());
    runMigrationCli(concurrentMigrationWorkspace, ['rollback', '2']);
    for (const table of concurrentMigrationTables) {
      assert.strictEqual(await tableExists(setup, table), false, 'rollback must remove each migration table');
    }

    // Mapped + advanced index metadata: schema diff generate → apply → rollback (live).
    // Covers @unique(map), @@index(map, include, filter) end to end against SQL Server.
    // Two phases: create the bare table first, then add the mapped artifacts so the
    // generated migration exercises ALTER TABLE ... ADD CONSTRAINT and CREATE INDEX
    // (plus DROP counterparts on rollback) rather than inline CREATE TABLE constraints.
    const idxTable = `an5_orm_idx_${suffix}`;
    const idxTableSql = `[dbo].${q(idxTable)}`;
    const uqName = `uq_${idxTable}_email`;
    const ixName = `ix_${idxTable}_score`;
    const idxWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-orm-idx-live-'));
    fs.mkdirSync(path.join(idxWorkspace, 'migrations'), { recursive: true });
    fs.mkdirSync(path.join(idxWorkspace, 'schema'), { recursive: true });
    fs.writeFileSync(path.join(idxWorkspace, 'an5Orm.config.js'), 'module.exports = { schemaDir: "schema" };\n');
    const writeIdxSchema = (withMeta) => fs.writeFileSync(path.join(idxWorkspace, 'schema', 'Indexed.an5'), [
      'model LiveIndexed {',
      '  id    INT           @id',
      withMeta ? `  email NVARCHAR(255) @unique(map: "${uqName}")` : '  email NVARCHAR(255)',
      '  score INT           @default(0)',
      '  note  NVARCHAR(255)?',
      '',
      `  @@map("${idxTable}")`,
      ...(withMeta ? [`  @@index([score], map: "${ixName}", include: [note], filter: "[score] IS NOT NULL")`] : []),
      '}',
      '',
    ].join('\n'));
    const generatedSqlFiles = () => fs.readdirSync(path.join(idxWorkspace, 'migrations')).filter((f) => f.endsWith('.sql')).sort();

    const indexNames = async () => (await setup.$queryRawUnsafe(
      `SELECT name FROM sys.indexes WHERE object_id = OBJECT_ID(@p_0) AND name IN (@p_1, @p_2)`,
      `dbo.${idxTable}`,
      uqName,
      ixName
    )).map((row) => row.name).sort();

    writeIdxSchema(false);
    runMigrationCli(idxWorkspace, 'generate');
    assert.strictEqual(generatedSqlFiles().length, 1);
    runMigrationCli(idxWorkspace, 'apply');
    assert.strictEqual(await tableExists(setup, idxTable), true);
    assert.deepStrictEqual(await indexNames(), []);

    writeIdxSchema(true);
    runMigrationCli(idxWorkspace, 'generate');
    assert.strictEqual(generatedSqlFiles().length, 2);
    const generatedSql = fs.readFileSync(path.join(idxWorkspace, 'migrations', generatedSqlFiles()[1]), 'utf8');
    assert.ok(generatedSql.includes(`CONSTRAINT [${uqName}]`), 'generated migration has mapped unique constraint');
    assert.ok(generatedSql.includes(`CREATE INDEX [${ixName}]`), 'generated migration has mapped index');
    assert.ok(generatedSql.includes('INCLUDE ([note])'), 'generated migration honors index include');
    assert.ok(generatedSql.includes('WHERE [score] IS NOT NULL'), 'generated migration honors index filter');
    assert.ok(generatedSql.includes(`DROP INDEX [${ixName}]`), 'generated rollback drops the index');
    assert.ok(generatedSql.includes(`DROP CONSTRAINT [${uqName}]`), 'generated rollback drops the constraint');

    runMigrationCli(idxWorkspace, 'apply');
    assert.deepStrictEqual(await indexNames(), [ixName, uqName].sort());
    runMigrationCli(idxWorkspace, ['rollback', '1']);
    assert.deepStrictEqual(await indexNames(), []);
    assert.strictEqual(await tableExists(setup, idxTable), true);

    const deleted = await db.liveOrder.delete({ where: { id: 'o3' } });
    assert.strictEqual(deleted.id, 'o3');
    assert.deepStrictEqual(await db.liveOrder.deleteMany({ where: { userId: null } }), { count: 1 });

    console.log('an5Orm live DB integration passed');
  } finally {
    if (db) await db.$disconnect().catch(() => {});
    await setup._executeRaw(`IF OBJECT_ID('dbo.${orderTable}', 'U') IS NOT NULL DROP TABLE ${orderTableSql}`).catch(() => {});
    await setup._executeRaw(`IF OBJECT_ID('dbo.${migrationTable}', 'U') IS NOT NULL DROP TABLE ${migrationTableSql}`).catch(() => {});
    await setup._executeRaw(`IF OBJECT_ID('dbo.${migrationTableB}', 'U') IS NOT NULL DROP TABLE ${migrationTableBSql}`).catch(() => {});
    for (const table of concurrentMigrationTables) {
      await setup._executeRaw(`IF OBJECT_ID('dbo.${table}', 'U') IS NOT NULL DROP TABLE [dbo].${q(table)}`).catch(() => {});
    }
    if (await tableExists(setup, '_an5_migrations').catch(() => false)) {
      await setup.$executeRawUnsafe(
        `DELETE FROM [dbo].[_an5_migrations] WHERE [id] IN (@p_0, @p_1, @p_2, @p_3)`,
        ...migrationIds,
        ...concurrentMigrationIds,
      ).catch(() => {});
    }
    await setup._executeRaw(`IF OBJECT_ID('dbo.an5_orm_idx_${suffix}', 'U') IS NOT NULL DROP TABLE [dbo].[an5_orm_idx_${suffix}]`).catch(() => {});
    await setup._executeRaw(`IF OBJECT_ID('dbo.${userTable}', 'U') IS NOT NULL DROP TABLE ${userTableSql}`).catch(() => {});
    await setup.$disconnect().catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
