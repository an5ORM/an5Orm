const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, execFileSync } = require('child_process');
const { An5Adapter } = require('@an5/adapters');
const { buildMigrationFile } = require('../dist/migration-core.js');

const POSTGRES_URL = process.env.POSTGRES_DATABASE_URL;
const REQUIRE_LIVE_DB = process.env.REQUIRE_POSTGRES_LIVE_DB === '1';

function scopedConnectionString(connectionString, schema) {
  const url = new URL(connectionString);
  const options = [url.searchParams.get('options'), `-c search_path=${schema}`].filter(Boolean).join(' ');
  url.searchParams.set('options', options);
  return url.toString();
}

function runMigrationCli(workspace, connectionString, ...args) {
  return execFileSync(process.execPath, [
    require.resolve('tsx/cli'),
    path.join(__dirname, '..', 'migrate.ts'),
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
      require.resolve('tsx/cli'),
      path.join(__dirname, '..', 'migrate.ts'),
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

async function exists(adapter, relation) {
  const rows = await adapter.$queryRawUnsafe(
    'SELECT to_regclass(@p_0) IS NOT NULL AS "exists"',
    relation,
  );
  return rows[0]?.exists === true;
}

async function main() {
  if (!POSTGRES_URL) {
    const message = 'No PostgreSQL test database configured. Set POSTGRES_DATABASE_URL to a disposable database.';
    if (REQUIRE_LIVE_DB) throw new Error(message);
    console.log(`${message} Skipping PostgreSQL migration integration.`);
    return;
  }
  if (!/^postgres(?:ql)?:\/\//i.test(POSTGRES_URL)) {
    throw new Error('POSTGRES_DATABASE_URL must use a postgres:// or postgresql:// URL.');
  }

  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`.toLowerCase();
  const schema = `an5_migrate_${suffix}`;
  const extraSchema = `an5_migrate_extra_${suffix}`;
  const connectionString = scopedConnectionString(POSTGRES_URL, schema);
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-postgres-migrate-'));
  const migrationsDir = path.join(workspace, 'migrations');
  const schemaDir = path.join(workspace, 'schema');
  const tableName = `pgmigrateprobe_${suffix}`;
  const concurrentTableName = `pgmigrateprobe_concurrent_${suffix}`;
  const idxWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-postgres-idx-'));
  const setup = new An5Adapter({ connectionString: POSTGRES_URL });
  let database;
  let schemaCreated = false;
  let extraSchemaCreated = false;

  try {
    await setup.$connect();
    await setup._executeRaw(`CREATE SCHEMA "${schema}"`);
    schemaCreated = true;
    await setup._executeRaw(`CREATE SCHEMA "${extraSchema}"`);
    extraSchemaCreated = true;

    fs.mkdirSync(migrationsDir, { recursive: true });
    fs.mkdirSync(schemaDir, { recursive: true });
    fs.writeFileSync(
      path.join(workspace, 'an5Orm.config.js'),
      'module.exports = { schemaDir: "schema" };\n',
    );
    fs.writeFileSync(path.join(schemaDir, 'Probe.an5'), [
      'model PgMigrateProbe {',
      '  id INTEGER @id @default(autoincrement())',
      '  label VARCHAR(100)?',
      `  @@map("${tableName}")`,
      '}',
      '',
    ].join('\n'));

    database = new An5Adapter({ connectionString });
    await database.$connect();

    const diff = runMigrationCli(workspace, connectionString, 'diff');
    assert.match(diff, new RegExp(`CREATE_TABLE: ${tableName}`));
    runMigrationCli(workspace, connectionString, 'generate');
    const generated = fs.readdirSync(migrationsDir).filter(file => file.endsWith('.sql'));
    assert.strictEqual(generated.length, 1);
    const generatedSql = fs.readFileSync(path.join(migrationsDir, generated[0]), 'utf8');
    assert.match(generatedSql, /CREATE TABLE "pgmigrateprobe_/);
    assert.doesNotMatch(generatedSql, /\bGO\b|\[[^\]]+\]|IDENTITY\(1,1\)/);

    const concurrentId = 'zzzz_postgres_concurrent.sql';
    fs.writeFileSync(path.join(migrationsDir, concurrentId), buildMigrationFile('postgres-concurrent', [{
      type: 'CREATE_TABLE',
      table: concurrentTableName,
      sql: `CREATE TABLE "${concurrentTableName}" ("id" INTEGER PRIMARY KEY)`,
    }], 'postgres'));

    assert.strictEqual(await exists(database, tableName), false);
    assert.strictEqual(await exists(database, '_an5_migrations'), false);
    runMigrationCli(workspace, connectionString, 'apply', '--preview');
    runMigrationCli(workspace, connectionString, 'rollback', '--preview', '2');
    assert.strictEqual(await exists(database, tableName), false);
    assert.strictEqual(await exists(database, '_an5_migrations'), false);

    await Promise.all([
      runMigrationCliAsync(workspace, connectionString, 'apply'),
      runMigrationCliAsync(workspace, connectionString, 'apply'),
    ]);
    assert.strictEqual(await exists(database, tableName), true);

    for (let i = 1; i <= 5; i++) {
      await database.$executeRawUnsafe(
        `INSERT INTO "${tableName}" ("label") VALUES (@p_0)`,
        `pg-row-${i}`,
      );
    }
    const alwaysTableName = `pgalways_${suffix}`;
    await database._executeRaw(
      `CREATE TABLE "${alwaysTableName}" ("id" INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY, "label" VARCHAR(100) NOT NULL)`,
    );
    await database.$executeRawUnsafe(
      `INSERT INTO "${alwaysTableName}" ("id", "label") OVERRIDING SYSTEM VALUE VALUES (10, @p_0)`,
      'always-row-10',
    );

    const complexTableName = `pgcomplex_${suffix}`;
    await database._executeRaw(
      `CREATE TABLE "${complexTableName}" ("id" INTEGER PRIMARY KEY, "tags" TEXT[] NOT NULL, "scores" INTEGER[] NOT NULL, "payload" JSONB NOT NULL, "blob" BYTEA NOT NULL)`,
    );
    await database.$executeRawUnsafe(
      `INSERT INTO "${complexTableName}" ("id", "tags", "scores", "payload", "blob") VALUES (1, @p_0, @p_1, @p_2::jsonb, @p_3)`,
      ['alpha, one', 'two"quotes', 'c:\\path'],
      [10, 20],
      '["a","b"]',
      Buffer.from('an5-bin-1'),
    );
    await database.$executeRawUnsafe(
      `INSERT INTO "${complexTableName}" ("id", "tags", "scores", "payload", "blob") VALUES (2, @p_0, @p_1, @p_2::jsonb, @p_3)`,
      [],
      [],
      '"scalar-jsonb"',
      Buffer.from('an5-bin-2'),
    );

    const runPgSnapshot = (...args) =>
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

    const snapCreateOut = runPgSnapshot('create', '--tables', `${tableName},${alwaysTableName},${complexTableName}`, '--page-size', '2');
    assert.match(snapCreateOut, /Saved logical PostgreSQL data snapshot \(3 table\(s\), 8 row\(s\)\)/);
    assert.match(runPgSnapshot('list'), /data-dump-postgres\..+\.json/);

    // Reset sequences back to 1 to verify restore advances them past restored PKs
    // and handles GENERATED ALWAYS AS IDENTITY without PK collisions.
    await database.$executeRawUnsafe(`TRUNCATE TABLE "${tableName}", "${alwaysTableName}", "${complexTableName}" RESTART IDENTITY`);
    await database.$executeRawUnsafe(`INSERT INTO "${tableName}" ("label") VALUES ('corrupted')`);
    assert.match(runPgSnapshot('restore', '--preview'), /Preview: would restore 3 PostgreSQL table\(s\) \(8 row\(s\)\)/);
    assert.match(runPgSnapshot('restore', '--yes'), /Restored 8 row\(s\) across 3 PostgreSQL table\(s\)/);
    const restoredComplex = await database.$queryRawUnsafe(`SELECT "id", "tags", "scores", "payload", "blob" FROM "${complexTableName}" ORDER BY "id"`);
    assert.strictEqual(restoredComplex.length, 2);
    assert.deepStrictEqual(restoredComplex[0].tags, ['alpha, one', 'two"quotes', 'c:\\path']);
    assert.deepStrictEqual(restoredComplex[0].scores, [10, 20]);
    assert.deepStrictEqual(restoredComplex[0].payload, ['a', 'b']);
    assert.strictEqual(Buffer.from(restoredComplex[0].blob).toString('utf8'), 'an5-bin-1');
    assert.deepStrictEqual(restoredComplex[1].tags, []);
    assert.deepStrictEqual(restoredComplex[1].scores, []);
    assert.strictEqual(restoredComplex[1].payload, 'scalar-jsonb');
    assert.strictEqual(Buffer.from(restoredComplex[1].blob).toString('utf8'), 'an5-bin-2');

    const restoredPgRows = await database.$queryRawUnsafe(`SELECT "label" FROM "${tableName}" ORDER BY "id"`);
    assert.deepStrictEqual(
      restoredPgRows.map(row => row.label),
      ['pg-row-1', 'pg-row-2', 'pg-row-3', 'pg-row-4', 'pg-row-5'],
    );
    await database.$executeRawUnsafe(`INSERT INTO "${tableName}" ("label") VALUES ('pg-row-after-restore')`);
    const postRestoreRow = await database.$queryRawUnsafe(
      `SELECT "id", "label" FROM "${tableName}" WHERE "label" = 'pg-row-after-restore'`,
    );
    assert.strictEqual(Number(postRestoreRow[0]?.id), 6);

    await database.$executeRawUnsafe(`INSERT INTO "${alwaysTableName}" ("label") VALUES ('always-row-after-restore')`);
    const alwaysRows = await database.$queryRawUnsafe(`SELECT "id", "label" FROM "${alwaysTableName}" ORDER BY "id"`);
    assert.deepStrictEqual(
      alwaysRows.map(row => ({ id: Number(row.id), label: row.label })),
      [
        { id: 10, label: 'always-row-10' },
        { id: 11, label: 'always-row-after-restore' },
      ],
    );
    await database.$executeRawUnsafe(`DROP TABLE "${complexTableName}", "${alwaysTableName}"`);
    assert.strictEqual(await exists(database, concurrentTableName), true);
    const appliedRows = await database.$queryRawUnsafe(
      'SELECT id FROM "_an5_migrations" ORDER BY id',
    );
    assert.deepStrictEqual(appliedRows.map(row => row.id), [...generated, concurrentId].sort());

    runMigrationCli(workspace, connectionString, 'rollback', '--to', generated[0]);
    assert.strictEqual(await exists(database, tableName), false);
    assert.strictEqual(await exists(database, concurrentTableName), false);

    // Mapped + advanced index metadata & schema-qualified index rollback (live PostgreSQL).
    const idxTable = `pgidx_${suffix}`;
    const extraTable = `pgextra_${suffix}`;
    const uqName = `uq_${idxTable}_email`;
    const ixName = `ix_${idxTable}_score`;
    const extraIxName = `ix_${extraTable}_score`;
    fs.mkdirSync(path.join(idxWorkspace, 'migrations'), { recursive: true });
    fs.mkdirSync(path.join(idxWorkspace, 'schema'), { recursive: true });
    fs.writeFileSync(path.join(idxWorkspace, 'an5Orm.config.js'), 'module.exports = { schemaDir: "schema" };\n');
    const writeIdxSchema = (withMeta) => fs.writeFileSync(path.join(idxWorkspace, 'schema', 'Indexed.an5'), [
      'model PgLiveIndexed {',
      '  id    INTEGER       @id',
      withMeta ? `  email VARCHAR(255)  @unique(map: "${uqName}")` : '  email VARCHAR(255)',
      '  score INTEGER       @default(0)',
      '  note  VARCHAR(255)?',
      `  @@map("${idxTable}")`,
      ...(withMeta ? [`  @@index([score], map: "${ixName}", include: [note], filter: "score IS NOT NULL")`] : []),
      '}',
      '',
      'model PgExtraSchemaIndexed {',
      '  id    INTEGER @id',
      '  score INTEGER @default(0)',
      `  @@map("${extraTable}")`,
      `  @@schema("${extraSchema}")`,
      ...(withMeta ? [`  @@index([score], map: "${extraIxName}")`] : []),
      '}',
      '',
    ].join('\n'));
    const idxFiles = () => fs.readdirSync(path.join(idxWorkspace, 'migrations')).filter(f => f.endsWith('.sql')).sort();
    const pgArtifacts = async (targetSchema, targetTable) => {
      const idxRows = await setup.$queryRawUnsafe(`
        SELECT idx.relname AS name
        FROM pg_class tbl
        JOIN pg_namespace n ON n.oid = tbl.relnamespace
        JOIN pg_index pi ON pi.indrelid = tbl.oid
        JOIN pg_class idx ON idx.oid = pi.indexrelid
        WHERE n.nspname = @p_0 AND tbl.relname = @p_1 AND NOT pi.indisprimary
      `, targetSchema, targetTable);
      return idxRows.map(r => r.name).sort();
    };

    writeIdxSchema(false);
    runMigrationCli(idxWorkspace, connectionString, 'generate');
    assert.strictEqual(idxFiles().length, 1);
    runMigrationCli(idxWorkspace, connectionString, 'apply');
    assert.deepStrictEqual(await pgArtifacts(schema, idxTable), []);
    assert.deepStrictEqual(await pgArtifacts(extraSchema, extraTable), []);

    writeIdxSchema(true);
    runMigrationCli(idxWorkspace, connectionString, 'generate');
    assert.strictEqual(idxFiles().length, 2);
    const secondIdxSql = fs.readFileSync(path.join(idxWorkspace, 'migrations', idxFiles()[1]), 'utf8');
    assert.match(secondIdxSql, new RegExp(`CONSTRAINT "${uqName}" UNIQUE`));
    assert.match(secondIdxSql, new RegExp(`CREATE INDEX "${ixName}" ON "${idxTable}" \\("score"\\) INCLUDE \\("note"\\) WHERE score IS NOT NULL`));
    assert.match(secondIdxSql, new RegExp(`DROP INDEX "${ixName}"`));
    assert.match(secondIdxSql, new RegExp(`DROP INDEX "${extraSchema}"\\."${extraIxName}"`));
    assert.match(secondIdxSql, new RegExp(`DROP CONSTRAINT "${uqName}"`));

    runMigrationCli(idxWorkspace, connectionString, 'apply');
    assert.deepStrictEqual(await pgArtifacts(schema, idxTable), [ixName, uqName].sort());
    assert.deepStrictEqual(await pgArtifacts(extraSchema, extraTable), [extraIxName]);
    assert.match(runMigrationCli(idxWorkspace, connectionString, 'diff'), /Schema is in sync with database/);

    runMigrationCli(idxWorkspace, connectionString, 'rollback', '1');
    assert.deepStrictEqual(await pgArtifacts(schema, idxTable), []);
    assert.deepStrictEqual(await pgArtifacts(extraSchema, extraTable), []);
    fs.unlinkSync(path.join(idxWorkspace, 'migrations', idxFiles()[1]));

    // Schema-qualified PostgreSQL view creation, replacement, in-sync diff, and rollback to prior SQL.
    const viewName = `pgactive_${suffix}`;
    const writeViewSchema = (threshold) => fs.writeFileSync(path.join(idxWorkspace, 'schema', 'Indexed.an5'), [
      'model PgLiveIndexed {',
      '  id    INTEGER       @id',
      '  email VARCHAR(255)',
      '  score INTEGER       @default(0)',
      '  note  VARCHAR(255)?',
      `  @@map("${idxTable}")`,
      '}',
      '',
      'model PgExtraSchemaIndexed {',
      '  id    INTEGER @id',
      '  score INTEGER @default(0)',
      `  @@map("${extraTable}")`,
      `  @@schema("${extraSchema}")`,
      '}',
      '',
      'view PgExtraActiveView {',
      '  id    INTEGER',
      '  score INTEGER',
      `  @@map("${viewName}")`,
      `  @@schema("${extraSchema}")`,
      `  @@sql("SELECT id, score FROM ${extraSchema}.${extraTable} WHERE score > ${threshold}")`,
      '}',
      '',
    ].join('\n'));

    writeViewSchema(0);
    runMigrationCli(idxWorkspace, connectionString, 'generate');
    assert.strictEqual(idxFiles().length, 2);
    runMigrationCli(idxWorkspace, connectionString, 'apply');
    assert.strictEqual(await exists(setup, `"${extraSchema}"."${viewName}"`), true);
    assert.match(runMigrationCli(idxWorkspace, connectionString, 'diff'), /Schema is in sync with database/);

    writeViewSchema(10);
    runMigrationCli(idxWorkspace, connectionString, 'generate');
    assert.strictEqual(idxFiles().length, 3);
    const replaceViewSql = fs.readFileSync(path.join(idxWorkspace, 'migrations', idxFiles()[2]), 'utf8');
    assert.match(replaceViewSql, new RegExp(`CREATE OR REPLACE VIEW "${extraSchema}"\\."${viewName}"`));
    runMigrationCli(idxWorkspace, connectionString, 'apply');
    assert.match(runMigrationCli(idxWorkspace, connectionString, 'diff'), /Schema is in sync with database/);

    await setup.$executeRawUnsafe(`INSERT INTO "${extraSchema}"."${extraTable}" ("id", "score") VALUES (1, 5), (2, 20)`);
    const v2Rows = await setup.$queryRawUnsafe(`SELECT "id" FROM "${extraSchema}"."${viewName}" ORDER BY "id"`);
    assert.deepStrictEqual(v2Rows.map(r => Number(r.id)), [2]);

    runMigrationCli(idxWorkspace, connectionString, 'rollback', '1');
    const v1Rows = await setup.$queryRawUnsafe(`SELECT "id" FROM "${extraSchema}"."${viewName}" ORDER BY "id"`);
    assert.deepStrictEqual(v1Rows.map(r => Number(r.id)), [1, 2]);
    writeViewSchema(0);
    assert.match(runMigrationCli(idxWorkspace, connectionString, 'diff'), /Schema is in sync with database/);
    console.log('PostgreSQL migration integration passed');
  } finally {
    if (database) await database.$disconnect();
    if (extraSchemaCreated) await setup._executeRaw(`DROP SCHEMA "${extraSchema}" CASCADE`).catch(() => {});
    if (schemaCreated) await setup._executeRaw(`DROP SCHEMA "${schema}" CASCADE`);
    await setup.$disconnect();
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(idxWorkspace, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
