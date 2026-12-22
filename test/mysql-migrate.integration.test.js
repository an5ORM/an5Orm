'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');
const { An5Adapter } = require('@an5/adapters');
const { buildMigrationFile } = require('../dist/migration-core.js');

const MYSQL_URL = process.env.MYSQL_DATABASE_URL;
const REQUIRE_LIVE_DB =
  process.env.REQUIRE_LIVE_DB === '1' || process.env.REQUIRE_MYSQL_LIVE_DB === '1';

function scopedConnectionString(connectionString, database) {
  const url = new URL(connectionString);
  url.pathname = `/${database}`;
  return url.toString();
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
  throw new Error(`MySQL did not become ready: ${lastError?.message || lastError}`);
}

function runMigrationCli(workspace, connectionString, ...args) {
  return execFileSync(process.execPath, [
    path.join(__dirname, '..', 'dist', 'migrate.js'),
    ...args,
  ], {
    cwd: workspace,
    env: { ...process.env, DATABASE_URL: connectionString },
    encoding: 'utf8',
    timeout: 90000,
  });
}

function runMigrationCliAsync(workspace, connectionString, ...args) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [
      path.join(__dirname, '..', 'dist', 'migrate.js'),
      ...args,
    ], {
      cwd: workspace,
      env: { ...process.env, DATABASE_URL: connectionString },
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
    `SELECT table_name AS \`name\` FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = @p_0`,
    tableName,
  );
  return rows.length > 0;
}

async function viewExists(adapter, viewName) {
  const rows = await adapter.$queryRawUnsafe(
    `SELECT table_name AS \`name\` FROM information_schema.views WHERE table_schema = DATABASE() AND table_name = @p_0`,
    viewName,
  );
  return rows.length > 0;
}

async function main() {
  if (!MYSQL_URL) {
    const message = 'No MySQL test database configured. Set MYSQL_DATABASE_URL to a disposable database.';
    if (REQUIRE_LIVE_DB) throw new Error(message);
    console.log(`${message} Skipping MySQL migration integration.`);
    return;
  }
  if (!/^(?:mysql2?|mariadb):\/\//i.test(MYSQL_URL)) {
    throw new Error('MYSQL_DATABASE_URL must use a mysql://, mysql2://, or mariadb:// URL.');
  }

  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`.toLowerCase();
  const dbName = `an5_migrate_${suffix}`;
  const connectionString = scopedConnectionString(MYSQL_URL, dbName);
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-mysql-migrate-'));
  const migrationsDir = path.join(workspace, 'migrations');
  const schemaDir = path.join(workspace, 'schema');
  const tableName = `mymigrateprobe_${suffix}`;
  const viewName = `mymigrateview_${suffix}`;
  const concurrentTableName = `mymigrateprobe_concurrent_${suffix}`;
  const setup = new An5Adapter({ connectionString: MYSQL_URL });
  let database;
  let dbCreated = false;

  try {
    await waitForConnection(setup);
    await setup._executeRaw(`CREATE DATABASE \`${dbName}\``);
    dbCreated = true;

    fs.mkdirSync(migrationsDir, { recursive: true });
    fs.mkdirSync(schemaDir, { recursive: true });
    fs.writeFileSync(
      path.join(workspace, 'an5Orm.config.js'),
      'module.exports = { schemaDir: "schema" };\n',
    );
    fs.writeFileSync(path.join(schemaDir, 'Probe.an5'), [
      'model MyMigrateProbe {',
      '  id     INT          @id @default(autoincrement())',
      '  sku    VARCHAR(64)  @unique',
      '  label  VARCHAR(100)?',
      '  active BOOLEAN      @default(true)',
      '  price  DECIMAL(10, 2) @default(0)',
      `  @@map("${tableName}")`,
      '  @@index([label])',
      '}',
      '',
    ].join('\n'));

    database = new An5Adapter({ connectionString });
    await database.$connect();

    // 1. Initial diff, generate, preview, and concurrent apply
    const diff1 = runMigrationCli(workspace, connectionString, 'diff');
    assert.match(diff1, new RegExp(`CREATE_TABLE: ${tableName}`));
    assert.match(diff1, new RegExp(`ADD_INDEX: ${tableName}`));
    runMigrationCli(workspace, connectionString, 'generate');
    const generated1 = fs.readdirSync(migrationsDir).filter((file) => file.endsWith('.sql')).sort();
    assert.strictEqual(generated1.length, 1);
    const generatedSql1 = fs.readFileSync(path.join(migrationsDir, generated1[0]), 'utf8');
    assert.match(generatedSql1, new RegExp(`CREATE TABLE \`${tableName}\``));
    assert.match(generatedSql1, new RegExp(`CONSTRAINT \`UQ_${tableName}_sku\` UNIQUE \\(\`sku\`\\)`));
    assert.doesNotMatch(generatedSql1, /\bGO\b|DO \$\$|\[[^\]]+\]|IDENTITY\(1,1\)/);

    const concurrentId = 'zzzz_mysql_concurrent.sql';
    fs.writeFileSync(path.join(migrationsDir, concurrentId), buildMigrationFile('mysql-concurrent', [{
      type: 'CREATE_TABLE',
      table: concurrentTableName,
      sql: `CREATE TABLE \`${concurrentTableName}\` (\`id\` INT PRIMARY KEY)`,
    }], 'mysql'));

    assert.strictEqual(await tableExists(database, tableName), false);
    assert.strictEqual(await tableExists(database, '_an5_migrations'), false);
    const previewApply = runMigrationCli(workspace, connectionString, 'apply', '--preview');
    assert.match(previewApply, new RegExp(`CREATE TABLE \`${tableName}\``));
    const previewRollback = runMigrationCli(workspace, connectionString, 'rollback', '--preview', '2');
    assert.match(previewRollback, /No applied migrations to roll back/);
    assert.strictEqual(await tableExists(database, tableName), false);
    assert.strictEqual(await tableExists(database, '_an5_migrations'), false);

    await Promise.all([
      runMigrationCliAsync(workspace, connectionString, 'apply'),
      runMigrationCliAsync(workspace, connectionString, 'apply'),
    ]);
    assert.strictEqual(await tableExists(database, tableName), true);
    assert.strictEqual(await tableExists(database, concurrentTableName), true);
    const appliedRows1 = await database.$queryRawUnsafe('SELECT id FROM `_an5_migrations` ORDER BY id');
    assert.deepStrictEqual(appliedRows1.map((row) => row.id), [...generated1, concurrentId].sort());

    // Roll back the extra concurrent probe migration cleanly before checking diff/status on the schema model.
    runMigrationCli(workspace, connectionString, 'rollback', '1');
    fs.unlinkSync(path.join(migrationsDir, concurrentId));
    assert.strictEqual(await tableExists(database, concurrentTableName), false);

    const synced1 = runMigrationCli(workspace, connectionString, 'diff');
    assert.match(synced1, /Schema is in sync with database/);

    const status1 = runMigrationCli(workspace, connectionString, 'status');
    assert.match(status1, /Applied migrations: 1/);
    assert.match(status1, /Pending migrations: 0/);

    // 2. Evolve schema: widen/narrow column, add @unique column, add mapped @unique + @@index, add view
    const mappedUq = `uq_${tableName}_tag`;
    const mappedIx = `ix_${tableName}_code`;
    fs.writeFileSync(path.join(schemaDir, 'Probe.an5'), [
      'model MyMigrateProbe {',
      '  id     INT          @id @default(autoincrement())',
      '  sku    VARCHAR(64)  @unique',
      '  label  VARCHAR(150)',
      '  active BOOLEAN      @default(true)',
      '  price  DECIMAL(10, 2) @default(0)',
      '  code   VARCHAR(32)? @unique',
      `  tag    VARCHAR(32)? @unique(map: "${mappedUq}")`,
      `  @@map("${tableName}")`,
      '  @@index([label])',
      `  @@index([code], map: "${mappedIx}")`,
      '}',
      '',
      'view MyMigrateView {',
      '  id  INT',
      '  sku VARCHAR(64)',
      `  @@map("${viewName}")`,
      `  @@sql("SELECT id, sku FROM ${tableName} WHERE active = 1")`,
      '}',
      '',
    ].join('\n'));

    const diff2 = runMigrationCli(workspace, connectionString, 'diff');
    assert.match(diff2, new RegExp(`ALTER_COLUMN: ${tableName}`));
    assert.match(diff2, new RegExp(`ADD_COLUMN: ${tableName}`));
    assert.match(diff2, new RegExp(`ADD_UNIQUE: ${tableName}`));
    assert.match(diff2, new RegExp(`CREATE_VIEW: ${viewName}`));

    runMigrationCli(workspace, connectionString, 'generate');
    const generated2 = fs.readdirSync(migrationsDir).filter((file) => file.endsWith('.sql')).sort();
    assert.strictEqual(generated2.length, 2);
    const secondFile = generated2[1];
    assert.ok(secondFile);
    assert.notStrictEqual(secondFile, generated1[0]);
    const secondSql = fs.readFileSync(path.join(migrationsDir, secondFile), 'utf8');
    assert.match(secondSql, /-- migrate:preflight/);
    assert.match(secondSql, /_an5_fail[\s\S]*`label` IS NULL/);
    assert.match(secondSql, new RegExp(`ADD CONSTRAINT \`${mappedUq}\` UNIQUE \\(\`tag\`\\)`));
    assert.match(secondSql, new RegExp(`CREATE INDEX \`${mappedIx}\` ON \`${tableName}\` \\(\`code\`\\)`));

    runMigrationCli(workspace, connectionString, 'apply');
    assert.strictEqual(await viewExists(database, viewName), true);
    assert.match(runMigrationCli(workspace, connectionString, 'diff'), /Schema is in sync with database/);

    const status2 = runMigrationCli(workspace, connectionString, 'status');
    assert.match(status2, /Applied migrations: 2/);

    // 3. Roll back step 2 (drops view, index, unique constraint via DROP INDEX, column, and restores MODIFY COLUMN)
    const rollbackPreview = runMigrationCli(workspace, connectionString, 'rollback', '--preview', '1');
    assert.match(rollbackPreview, new RegExp(`DROP VIEW IF EXISTS \`${viewName}\``));
    assert.match(rollbackPreview, new RegExp(`DROP INDEX \`${mappedIx}\` ON \`${tableName}\``));
    assert.match(rollbackPreview, new RegExp(`ALTER TABLE \`${tableName}\` DROP INDEX \`${mappedUq}\``));
    assert.match(rollbackPreview, new RegExp(`ALTER TABLE \`${tableName}\` DROP INDEX \`UQ_${tableName}_code\``));
    assert.match(rollbackPreview, new RegExp(`ALTER TABLE \`${tableName}\` MODIFY COLUMN \`label\` VARCHAR\\(100\\) NULL`));

    runMigrationCli(workspace, connectionString, 'rollback', '1');
    assert.strictEqual(await viewExists(database, viewName), false);

    for (let i = 1; i <= 5; i++) {
      await database.$executeRawUnsafe(
        `INSERT INTO \`${tableName}\` (\`sku\`, \`label\`) VALUES (?, ?)`,
        `sku-${i}`,
        `my-row-${i}`,
      );
    }
    const runMysqlSnapshot = (...args) =>
      execFileSync(process.execPath, [
        require.resolve('tsx/cli'),
        path.join(__dirname, '..', 'snapshot.ts'),
        ...args,
      ], {
        cwd: workspace,
        env: { ...process.env, DATABASE_URL: connectionString },
        encoding: 'utf8',
        timeout: 90000,
      });
    assert.match(
      runMysqlSnapshot('create', '--tables', tableName, '--page-size', '2'),
      /Saved logical MySQL data snapshot \(1 table\(s\), 5 row\(s\)\)/,
    );
    assert.match(runMysqlSnapshot('list'), /data-dump-mysql\..+\.json/);
    await database.$executeRawUnsafe(`DELETE FROM \`${tableName}\``);
    await database.$executeRawUnsafe(
      `INSERT INTO \`${tableName}\` (\`sku\`, \`label\`) VALUES ('sku-stale', 'stale')`,
    );
    assert.match(runMysqlSnapshot('restore', '--preview'), /Preview: would restore 1 MySQL table\(s\) \(5 row\(s\)\)/);
    assert.match(runMysqlSnapshot('restore', '--yes'), /Restored 5 row\(s\) across 1 MySQL table\(s\)/);
    const restoredMysqlRows = await database.$queryRawUnsafe(
      `SELECT \`sku\`, \`label\` FROM \`${tableName}\` ORDER BY \`id\``,
    );
    assert.strictEqual(restoredMysqlRows.length, 5);
    assert.strictEqual(restoredMysqlRows[0].sku, 'sku-1');
    assert.strictEqual(restoredMysqlRows[4].label, 'my-row-5');
    const syncedAfterRollback1 = runMigrationCli(workspace, connectionString, 'diff');
    // Restore original schema to verify v1 is back in sync after rollback of v2.
    fs.writeFileSync(path.join(schemaDir, 'Probe.an5'), [
      'model MyMigrateProbe {',
      '  id     INT          @id @default(autoincrement())',
      '  sku    VARCHAR(64)  @unique',
      '  label  VARCHAR(100)?',
      '  active BOOLEAN      @default(true)',
      '  price  DECIMAL(10, 2) @default(0)',
      `  @@map("${tableName}")`,
      '  @@index([label])',
      '}',
      '',
    ].join('\n'));
    assert.match(syncedAfterRollback1, /CREATE_VIEW/);
    assert.match(runMigrationCli(workspace, connectionString, 'diff'), /Schema is in sync with database/);

    // 3b. Live MySQL preflight verification: NULL / oversized / duplicate data must abort before ALTER TABLE
    const secondSqlPath = path.join(migrationsDir, secondFile);
    fs.unlinkSync(secondSqlPath);
    await database.$executeRawUnsafe(
      `INSERT INTO \`${tableName}\` (\`sku\`, \`label\`) VALUES ('sku-preflight-null', NULL)`,
    );
    fs.writeFileSync(path.join(schemaDir, 'Probe.an5'), [
      'model MyMigrateProbe {',
      '  id     INT          @id @default(autoincrement())',
      '  sku    VARCHAR(64)  @unique',
      '  label  VARCHAR(20)  @unique',
      '  active BOOLEAN      @default(true)',
      '  price  DECIMAL(10, 2) @default(0)',
      `  @@map("${tableName}")`,
      '  @@index([label])',
      '}',
      '',
    ].join('\n'));
    runMigrationCli(workspace, connectionString, 'generate');
    const preflightFiles = fs.readdirSync(migrationsDir).filter((file) => file.endsWith('.sql')).sort();
    assert.strictEqual(preflightFiles.length, 2);
    const preflightFile = preflightFiles[1];
    const preflightSql = fs.readFileSync(path.join(migrationsDir, preflightFile), 'utf8');
    assert.match(preflightSql, /-- migrate:preflight/);
    assert.match(preflightSql, /contains NULL values/);
    assert.match(preflightSql, /longer than 20/);
    assert.match(preflightSql, /has duplicate values for a UNIQUE constraint/);

    await assert.rejects(
      () => runMigrationCliAsync(workspace, connectionString, 'apply'),
      /an5 migration preflight failed:.*contains NULL values/,
    );
    assert.match(runMigrationCli(workspace, connectionString, 'status'), /Applied migrations: 1/);

    await database.$executeRawUnsafe(
      `UPDATE \`${tableName}\` SET \`label\` = 'this-label-exceeds-twenty-chars' WHERE \`sku\` = 'sku-preflight-null'`,
    );
    await assert.rejects(
      () => runMigrationCliAsync(workspace, connectionString, 'apply'),
      /an5 migration preflight failed:.*longer than 20/,
    );
    assert.match(runMigrationCli(workspace, connectionString, 'status'), /Applied migrations: 1/);

    await database.$executeRawUnsafe(
      `UPDATE \`${tableName}\` SET \`label\` = 'my-row-1' WHERE \`sku\` = 'sku-preflight-null'`,
    );
    await assert.rejects(
      () => runMigrationCliAsync(workspace, connectionString, 'apply'),
      /an5 migration preflight failed:.*has duplicate values for a UNIQUE constraint/,
    );
    assert.match(runMigrationCli(workspace, connectionString, 'status'), /Applied migrations: 1/);

    await database.$executeRawUnsafe(
      `UPDATE \`${tableName}\` SET \`label\` = 'ok-label' WHERE \`sku\` = 'sku-preflight-null'`,
    );
    runMigrationCli(workspace, connectionString, 'apply');
    assert.match(runMigrationCli(workspace, connectionString, 'status'), /Applied migrations: 2/);
    runMigrationCli(workspace, connectionString, 'rollback', '1');
    fs.unlinkSync(path.join(migrationsDir, preflightFile));

    // 4. Roll back the initial migration completely using --to
    runMigrationCli(workspace, connectionString, 'rollback', '--to', generated1[0]);
    assert.strictEqual(await tableExists(database, tableName), false);
    const statusEmpty = runMigrationCli(workspace, connectionString, 'status');
    assert.match(statusEmpty, /Applied migrations: 0/);
    assert.match(statusEmpty, /Pending migrations: 1/);

    console.log('MySQL migration integration passed');
  } finally {
    if (database) await database.$disconnect().catch(() => {});
    if (dbCreated) await setup._executeRaw(`DROP DATABASE IF EXISTS \`${dbName}\``).catch(() => {});
    await setup.$disconnect().catch(() => {});
    fs.rmSync(workspace, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
