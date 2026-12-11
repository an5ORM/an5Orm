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
  buildCreateTableSql,
  buildCreateViewSql,
  buildDownMigrationSql,
  buildMigrationFile,
  formatDbColumnSqlType,
  generateColumnDiff,
  generateDiff,
  parseMigrationSections,
  parseSchemaText,
  splitSqlBatches,
  tableIdentityName,
} = require(path.join(distRoot, 'migration-core.js'));
const { An5Adapter } = require('@an5/adapters');

const MSSQL_URL = process.env.MSSQL_DATABASE_URL;
const maybeLive = MSSQL_URL && /^sqlserver:\/\//i.test(MSSQL_URL) ? test : test.skip;

function scopedConnectionString(connectionString, database) {
  if (/;database=[^;]*/i.test(connectionString)) {
    return connectionString.replace(/;database=[^;]*/i, `;database=${database}`);
  }
  return `${connectionString.replace(/;+$/, '')};database=${database}`;
}

test('splitSqlBatches and parseMigrationSections preserve T-SQL bracketed identifiers and GO boundaries', () => {
  const sql = `
    -- migrate:preflight
    IF EXISTS (SELECT 1 FROM [dbo].[weird;table] WHERE [col;1] IS NULL)
      THROW 51000, 'an5 migration preflight failed: null value', 1
    GO

    -- migrate:up
    CREATE TABLE [weird;table] ([id] INT PRIMARY KEY, [col;1] VARCHAR(32))
    GO
    CREATE VIEW [active;view] AS SELECT [id] FROM [weird;table]
    GO

    -- migrate:down
    DROP VIEW [active;view]
    GO
    DROP TABLE [weird;table]
  `;
  const sections = parseMigrationSections(sql);
  assert.match(sections.preflight, /THROW 51000/);
  const upBatches = splitSqlBatches(sections.up);
  assert.equal(upBatches.length, 2);
  assert.match(upBatches[0], /CREATE TABLE \[weird;table\]/);
  assert.match(upBatches[1], /CREATE VIEW \[active;view\]/);

  const bracketedMarker = `
    -- migrate:up
    CREATE TABLE [-- migrate:down] ([id] INT PRIMARY KEY)
    -- migrate:down
    DROP TABLE [-- migrate:down]
  `;
  const parsedMarker = parseMigrationSections(bracketedMarker);
  assert.match(parsedMarker.up, /CREATE TABLE \[-- migrate:down\]/);
  assert.match(parsedMarker.down, /DROP TABLE \[-- migrate:down\]/);
});

test('formatDbColumnSqlType reconstructs SQL Server column types including VARCHAR, CHAR, and VECTOR', () => {
  assert.equal(formatDbColumnSqlType({ columnName: 'id', dataType: 'int' }, 'mssql'), 'INT');
  assert.equal(formatDbColumnSqlType({ columnName: 'uName', dataType: 'nvarchar', maxLength: 200 }, 'mssql'), 'NVARCHAR(100)');
  assert.equal(formatDbColumnSqlType({ columnName: 'uCode', dataType: 'nchar', maxLength: 16 }, 'mssql'), 'NCHAR(8)');
  assert.equal(formatDbColumnSqlType({ columnName: 'aName', dataType: 'varchar', maxLength: 100 }, 'mssql'), 'VARCHAR(100)');
  assert.equal(formatDbColumnSqlType({ columnName: 'aMax', dataType: 'varchar', maxLength: -1 }, 'mssql'), 'VARCHAR(MAX)');
  assert.equal(formatDbColumnSqlType({ columnName: 'aCode', dataType: 'char', maxLength: 8 }, 'mssql'), 'CHAR(8)');
  assert.equal(formatDbColumnSqlType({ columnName: 'blob', dataType: 'varbinary', maxLength: -1 }, 'mssql'), 'VARBINARY(MAX)');
  assert.equal(formatDbColumnSqlType({ columnName: 'hash', dataType: 'binary', maxLength: 32 }, 'mssql'), 'BINARY(32)');
  assert.equal(formatDbColumnSqlType({ columnName: 'price', dataType: 'decimal', precision: 10, scale: 2 }, 'mssql'), 'DECIMAL(10,2)');
  assert.equal(formatDbColumnSqlType({ columnName: 'createdAt', dataType: 'datetime2', scale: 7 }, 'mssql'), 'DATETIME2(7)');
  assert.equal(formatDbColumnSqlType({ columnName: 'updatedAt', dataType: 'datetime2', scale: 3 }, 'mssql'), 'DATETIME2(3)');
  assert.equal(formatDbColumnSqlType({ columnName: 'embedding', dataType: 'vector', vectorDimensions: 1536, vectorBaseType: 'float32' }, 'mssql'), 'VECTOR(1536)');
  assert.equal(formatDbColumnSqlType({ columnName: 'halfVec', dataType: 'vector', vectorDimensions: 3072, vectorBaseType: 'float16' }, 'mssql'), 'VECTOR(3072,FLOAT16)');
  assert.equal(tableIdentityName('[dbo].[widgets]', 'dbo'), 'widgets');
  assert.equal(tableIdentityName('[reporting].[widgets]', 'dbo'), 'reporting.widgets');
});

test('SQL Server schema-qualified tables and views emit valid T-SQL, GO fencing, and rollback SQL', async () => {
  const schema = parseSchemaText(`
    model Event {
      id        INT            @id @default(autoincrement())
      code      VARCHAR(64)    @unique(map: "uq_events_code")
      score     INT            @default(0)
      price     DECIMAL(10, 2)
      createdAt DATETIME2      @default(now())
      note      NVARCHAR(255)?
      embedding VECTOR(3)?
      @@map("events")
      @@schema("reporting")
      @@index([score], map: "ix_events_score", include: [note], filter: "score IS NOT NULL")
    }

    view ActiveEvent {
      id   INT
      code VARCHAR(64)
      @@map("active_events")
      @@schema("reporting")
      @@sql("SELECT id, code FROM reporting.events WHERE score > 0")
    }
  `, 'mssql');

  const createSql = buildCreateTableSql(schema[0], 'mssql');
  assert.match(createSql, /CREATE TABLE \[reporting\]\.\[events\]/);
  assert.match(createSql, /\[id\] INT IDENTITY\(1,1\) PRIMARY KEY/);
  assert.match(createSql, /CONSTRAINT \[uq_events_code\] UNIQUE/);

  const viewSql = buildCreateViewSql(schema[1], 'mssql');
  assert.match(viewSql, /CREATE OR ALTER VIEW \[reporting\]\.\[active_events\] AS/);

  const initialOps = await generateDiff(schema, [], async () => [], undefined, [], undefined, 'mssql', 'dbo');
  const initialFile = buildMigrationFile('2026-12-11T12-00-00', initialOps, 'mssql');
  assert.match(
    initialFile,
    /CREATE INDEX \[ix_events_score\] ON \[reporting\]\.\[events\] \(\[score\]\) INCLUDE \(\[note\]\) WHERE score IS NOT NULL/,
  );
  assert.match(initialFile, /GO\n-- CREATE_VIEW: reporting\.active_events\nCREATE OR ALTER VIEW \[reporting\]\.\[active_events\]/);

  const initialDown = buildDownMigrationSql(initialOps, 'mssql');
  assert.match(initialDown, /DROP VIEW \[reporting\]\.\[active_events\]/);
  assert.match(initialDown, /DROP INDEX \[ix_events_score\] ON \[reporting\]\.\[events\]/);
  assert.match(initialDown, /DROP TABLE \[reporting\]\.\[events\]/);

  // Pulled DECIMAL(10, 2), DATETIME2 (scale 7), VARCHAR(64), and VECTOR(3) must not produce false ALTER_COLUMN diffs.
  const inSyncOps = await generateDiff(
    [schema[0], schema[1]],
    ['reporting.events'],
    async () => [
      { columnName: 'id', dataType: 'int', isNullable: false, isPrimaryKey: true, isIdentity: true, provider: 'mssql' },
      { columnName: 'code', dataType: 'varchar', maxLength: 64, isNullable: false, isPrimaryKey: false, isIdentity: false, provider: 'mssql' },
      { columnName: 'score', dataType: 'int', isNullable: false, isPrimaryKey: false, isIdentity: false, provider: 'mssql' },
      { columnName: 'price', dataType: 'decimal', precision: 10, scale: 2, isNullable: false, isPrimaryKey: false, isIdentity: false, provider: 'mssql' },
      { columnName: 'createdAt', dataType: 'datetime2', scale: 7, isNullable: false, isPrimaryKey: false, isIdentity: false, provider: 'mssql' },
      { columnName: 'note', dataType: 'nvarchar', maxLength: 510, isNullable: true, isPrimaryKey: false, isIdentity: false, provider: 'mssql' },
      { columnName: 'embedding', dataType: 'vector', vectorDimensions: 3, vectorBaseType: 'float32', isNullable: true, isPrimaryKey: false, isIdentity: false, provider: 'mssql' },
    ],
    async () => ({ indexes: ['ix_events_score', 'IX_reporting_events_old'], uniqueConstraints: ['uq_events_code', 'UQ_reporting_events_old'] }),
    ['reporting.active_events'],
    async () => '-- CREATE_VIEW: reporting.active_events\nCREATE OR ALTER VIEW [reporting].[active_events] AS\nSELECT id, code FROM reporting.events WHERE score > 0',
    'mssql',
    'dbo',
  );
  assert.equal(inSyncOps.some((op) => op.type === 'ALTER_COLUMN'), false);
  assert.equal(inSyncOps.some((op) => op.type === 'CREATE_VIEW'), false);
  const dropStaleIdx = inSyncOps.find((op) => op.type === 'DROP_INDEX');
  const dropStaleUq = inSyncOps.find((op) => op.type === 'DROP_UNIQUE');
  assert.equal(dropStaleIdx.sql, '-- DROP INDEX [IX_reporting_events_old] ON [reporting].[events]');
  assert.equal(dropStaleUq.sql, '-- ALTER TABLE [reporting].[events] DROP CONSTRAINT [UQ_reporting_events_old]');
});

test('SQL Server ALTER_COLUMN emits preflight THROW checks and reversible DATETIME2(7) rollback SQL', () => {
  const [model] = parseSchemaText(`
    model Item {
      id        INT          @id
      label     VARCHAR(80)
      updatedAt DATETIME2(3)
    }
  `, 'mssql');
  const ops = [];
  generateColumnDiff(
    model,
    [
      { columnName: 'id', dataType: 'int', isNullable: false, isPrimaryKey: true, isIdentity: false, provider: 'mssql' },
      { columnName: 'label', dataType: 'varchar', maxLength: 200, isNullable: true, isPrimaryKey: false, isIdentity: false, provider: 'mssql' },
      { columnName: 'updatedAt', dataType: 'datetime2', scale: 7, isNullable: false, isPrimaryKey: false, isIdentity: false, provider: 'mssql' },
    ],
    ops,
    'mssql',
  );

  assert.equal(ops.length, 2);
  assert.equal(ops[0].sql, 'ALTER TABLE [items] ALTER COLUMN [label] VARCHAR(80) NOT NULL');
  assert.match(ops[0].preflightSql[0], /WHERE \[label\] IS NULL[\s\S]*THROW 51000/);
  assert.match(ops[0].preflightSql[1], /LEN\(\[label\]\) > 80[\s\S]*THROW 51000/);
  assert.equal(ops[1].sql, 'ALTER TABLE [items] ALTER COLUMN [updatedAt] DATETIME2(3) NOT NULL');
  assert.equal(ops[1].previousSqlType, 'DATETIME2(7)');

  const down = buildDownMigrationSql(ops, 'mssql');
  assert.match(down, /ALTER TABLE \[items\] ALTER COLUMN \[updatedAt\] DATETIME2\(7\) NOT NULL/);
  assert.match(down, /ALTER TABLE \[items\] ALTER COLUMN \[label\] VARCHAR\(200\) NULL/);
});

maybeLive('db:migrate diff, generate, apply, sync, and rollback execute cleanly on live SQL Server', async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`.toLowerCase();
  const dbName = `an5_mssql_mig_${suffix}`;
  const connectionString = scopedConnectionString(MSSQL_URL, dbName);
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-mssql-mig-'));
  const schemaDir = path.join(workDir, 'schema');
  const migrationsDir = path.join(workDir, 'migrations');
  fs.mkdirSync(schemaDir, { recursive: true });
  fs.mkdirSync(migrationsDir, { recursive: true });

  const setup = new An5Adapter({ connectionString: MSSQL_URL, connectionTimeout: 30000, requestTimeout: 60000 });
  let dbCreated = false;
  try {
    await setup.$connect();
    await setup._executeRaw(`CREATE DATABASE [${dbName}]`);
    dbCreated = true;

    const db = new An5Adapter({ connectionString, connectionTimeout: 30000, requestTimeout: 60000 });
    try {
      await db.$connect();
      await db._executeRaw('CREATE SCHEMA [reporting]');
    } finally {
      await db.$disconnect().catch(() => {});
    }

    fs.writeFileSync(path.join(workDir, 'an5Orm.config.js'), "module.exports = { schemaDir: './schema' };\n");
    fs.writeFileSync(path.join(schemaDir, 'Models.an5'), `
      model Widget {
        id        INT            @id @default(autoincrement())
        sku       VARCHAR(100)   @unique(map: "uq_widgets_sku")
        tag       CHAR(8)
        price     DECIMAL(10, 2) @default(0)
        createdAt DATETIME2      @default(now())
        note      NVARCHAR(120)?
        embedding VECTOR(3)?
        @@map("widgets")
        @@index([price], map: "ix_widgets_price", include: [note], filter: "price > 0")
      }

      model Audit {
        id    INT         @id @default(autoincrement())
        label VARCHAR(64)
        @@map("audits")
        @@schema("reporting")
      }

      view ActiveAudit {
        id    INT
        label VARCHAR(64)
        @@map("active_audits")
        @@schema("reporting")
        @@sql("SELECT id, label FROM reporting.audits")
      }
    `);

    const runMigrate = (...args) =>
      execFileSync(process.execPath, [migrateScript, ...args], {
        cwd: workDir,
        encoding: 'utf8',
        env: { ...process.env, DATABASE_URL: connectionString },
      });

    const diff1 = runMigrate('diff');
    assert.match(diff1, /CREATE_TABLE: widgets/);
    assert.match(diff1, /CREATE_TABLE: reporting\.audits/);
    assert.match(diff1, /CREATE_VIEW: reporting\.active_audits/);

    runMigrate('generate');
    const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql'));
    assert.equal(files.length, 1);

    runMigrate('apply', '--preview');
    runMigrate('apply');

    const diffAfterApply = runMigrate('diff');
    assert.match(diffAfterApply, /Schema is in sync with database/);

    runMigrate('rollback', '1');
    const diffAfterRollback = runMigrate('diff');
    assert.match(diffAfterRollback, /CREATE_TABLE: widgets/);
  } finally {
    if (dbCreated) {
      await setup._executeRaw(`
        IF DB_ID('${dbName}') IS NOT NULL
        BEGIN
          ALTER DATABASE [${dbName}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE;
          DROP DATABASE [${dbName}];
        END
      `).catch(() => {});
    }
    await setup.$disconnect().catch(() => {});
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
