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
const {
  buildIndexDirectiveLine,
  buildViewBlock,
  columnTypeForProvider,
  defaultAttributeForColumn,
  qualifiedBlockKey,
  sqlServerTypeForColumn,
} = require(path.join(distRoot, 'generator', 'src', 'pull-schema.js'));
const { parseSchemaText } = require(path.join(distRoot, 'migration-core.js'));
const { SchemaParser } = require(path.join(distRoot, 'generator', 'src', 'parser.js'));
const { An5Adapter } = require('@an5/adapters');

const MSSQL_URL = process.env.MSSQL_DATABASE_URL;
const maybeLive = MSSQL_URL && /^sqlserver:\/\//i.test(MSSQL_URL) ? test : test.skip;

function scopedConnectionString(connectionString, database) {
  if (/;database=[^;]*/i.test(connectionString)) {
    return connectionString.replace(/;database=[^;]*/i, `;database=${database}`);
  }
  return `${connectionString.replace(/;+$/, '')};database=${database}`;
}

test('sqlServerTypeForColumn distinguishes byte-length VARCHAR/CHAR from UTF-16 NVARCHAR/NCHAR and preserves precision', () => {
  assert.equal(sqlServerTypeForColumn({ columnName: 'uName', dataType: 'nvarchar', maxLength: 200, precision: 0, scale: 0, isNullable: false }), 'NVARCHAR(100)');
  assert.equal(sqlServerTypeForColumn({ columnName: 'uMax', dataType: 'nvarchar', maxLength: -1, precision: 0, scale: 0, isNullable: true }), 'NVARCHAR(MAX)');
  assert.equal(sqlServerTypeForColumn({ columnName: 'uCode', dataType: 'nchar', maxLength: 16, precision: 0, scale: 0, isNullable: false }), 'NCHAR(8)');
  assert.equal(sqlServerTypeForColumn({ columnName: 'aName', dataType: 'varchar', maxLength: 100, precision: 0, scale: 0, isNullable: false }), 'VARCHAR(100)');
  assert.equal(sqlServerTypeForColumn({ columnName: 'aMax', dataType: 'varchar', maxLength: -1, precision: 0, scale: 0, isNullable: true }), 'VARCHAR(MAX)');
  assert.equal(sqlServerTypeForColumn({ columnName: 'aCode', dataType: 'char', maxLength: 8, precision: 0, scale: 0, isNullable: false }), 'CHAR(8)');
  assert.equal(sqlServerTypeForColumn({ columnName: 'flagChar', dataType: 'char', maxLength: 1, precision: 0, scale: 0, isNullable: false }), 'CHAR(1)');
  assert.equal(sqlServerTypeForColumn({ columnName: 'blob', dataType: 'varbinary', maxLength: 64, precision: 0, scale: 0, isNullable: true }), 'VARBINARY(64)');
  assert.equal(sqlServerTypeForColumn({ columnName: 'blobMax', dataType: 'varbinary', maxLength: -1, precision: 0, scale: 0, isNullable: true }), 'VARBINARY(MAX)');
  assert.equal(sqlServerTypeForColumn({ columnName: 'hash', dataType: 'binary', maxLength: 32, precision: 0, scale: 0, isNullable: false }), 'BINARY(32)');
  assert.equal(sqlServerTypeForColumn({ columnName: 'price', dataType: 'decimal', maxLength: 9, precision: 10, scale: 2, isNullable: false }), 'DECIMAL(10, 2)');
  assert.equal(sqlServerTypeForColumn({ columnName: 'rate', dataType: 'numeric', maxLength: 9, precision: 12, scale: 4, isNullable: false }), 'NUMERIC(12, 4)');
  assert.equal(sqlServerTypeForColumn({ columnName: 'createdAt', dataType: 'datetime2', maxLength: 8, precision: 27, scale: 7, isNullable: false }), 'DATETIME2');
  assert.equal(sqlServerTypeForColumn({ columnName: 'updatedAt', dataType: 'datetime2', maxLength: 7, precision: 23, scale: 3, isNullable: false }), 'DATETIME2(3)');
  assert.equal(sqlServerTypeForColumn({ columnName: 'slot', dataType: 'time', maxLength: 5, precision: 16, scale: 7, isNullable: true }), 'TIME');
  assert.equal(sqlServerTypeForColumn({ columnName: 'slotExact', dataType: 'time', maxLength: 3, precision: 8, scale: 0, isNullable: true }), 'TIME(0)');
  assert.equal(sqlServerTypeForColumn({ columnName: 'loggedAt', dataType: 'datetimeoffset', maxLength: 10, precision: 34, scale: 7, isNullable: true }), 'DATETIMEOFFSET');
  assert.equal(sqlServerTypeForColumn({ columnName: 'loggedMs', dataType: 'datetimeoffset', maxLength: 9, precision: 30, scale: 3, isNullable: true }), 'DATETIMEOFFSET(3)');
  assert.equal(sqlServerTypeForColumn({ columnName: 'embedding', dataType: 'vector', maxLength: 6000, precision: 0, scale: 0, isNullable: true, vectorDimensions: 1536 }), 'VECTOR(1536)');
  assert.equal(sqlServerTypeForColumn({ columnName: 'halfVec', dataType: 'vector', maxLength: 6000, precision: 0, scale: 0, isNullable: true, vectorDimensions: 3072, vectorBaseType: 'float16' }), 'VECTOR(3072, float16)');

  assert.equal(
    columnTypeForProvider({ columnName: 'code', dataType: 'varchar', maxLength: 32, precision: 0, scale: 0, isNullable: false }, 'mssql'),
    'VARCHAR(32)',
  );

  // Every generated SQL Server type must survive the schema validator.
  const schema = `
    model MssqlSample {
      id        INT            @id @default(autoincrement())
      sku       VARCHAR(100)
      tag       CHAR(8)
      flag      CHAR(1)
      title     NVARCHAR(120)
      code      NCHAR(6)
      price     DECIMAL(10, 2)
      createdAt DATETIME2
      updatedAt DATETIME2(3)
      loggedAt  DATETIMEOFFSET(3)
      slot      TIME(0)
      payload   VARBINARY(64)
      embedding VECTOR(1536)
    }
  `;
  const [model] = parseSchemaText(schema, 'mssql');
  assert.equal(model.fields.length, 13);
});

test('SQL Server defaults map to .an5 @default attributes', () => {
  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: null, dataType: 'int', isIdentity: true, provider: 'mssql' }),
    { isAutoIncrement: true, attribute: '@default(autoincrement())' },
  );
  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: '(newid())', dataType: 'uniqueidentifier', provider: 'mssql' }),
    { isAutoIncrement: false, attribute: '@default(uuid())' },
  );
  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: '(getdate())', dataType: 'datetime2', provider: 'mssql' }),
    { isAutoIncrement: false, attribute: '@default(now())' },
  );
  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: '(sysdatetime())', dataType: 'datetime2', provider: 'mssql' }),
    { isAutoIncrement: false, attribute: '@default(now())' },
  );
  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: '((1))', dataType: 'bit', provider: 'mssql' }),
    { isAutoIncrement: false, attribute: '@default(true)' },
  );
  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: '((0))', dataType: 'bit', provider: 'mssql' }),
    { isAutoIncrement: false, attribute: '@default(false)' },
  );
  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: '((42))', dataType: 'int', provider: 'mssql' }),
    { isAutoIncrement: false, attribute: '@default(42)' },
  );
  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: "('open')", dataType: 'varchar', provider: 'mssql' }),
    { isAutoIncrement: false, attribute: '@default("open")' },
  );
});

test('buildIndexDirectiveLine and buildViewBlock preserve MSSQL index metadata and schemas', () => {
  const defaultIdx = buildIndexDirectiveLine({
    name: 'IX_widgets_status',
    columns: ['status'],
    safeTable: 'widgets',
    safeIndexIdent: 'status',
    supportsNamedConstraints: true,
  });
  assert.equal(defaultIdx, '@@index([status])');

  const coveredFilteredIdx = buildIndexDirectiveLine({
    name: 'ix_custom_widgets_score',
    columns: ['score'],
    includeColumns: ['note', 'status'],
    filter: '([score] IS NOT NULL)',
    safeTable: 'widgets',
    safeIndexIdent: 'score',
    supportsNamedConstraints: true,
  });
  assert.equal(
    coveredFilteredIdx,
    '@@index([score], map: "ix_custom_widgets_score", include: [note, status], filter: "([score] IS NOT NULL)")',
  );

  const [parsedIdxModel] = parseSchemaText(`
    model Widget {
      id     INT           @id
      score  INT
      note   NVARCHAR(255)?
      status VARCHAR(32)
      ${coveredFilteredIdx}
    }
  `, 'mssql');
  assert.deepEqual(parsedIdxModel.indexes[0], {
    fields: ['score'],
    name: 'ix_custom_widgets_score',
    includeFields: ['note', 'status'],
    filter: '([score] IS NOT NULL)',
  });

  assert.equal(qualifiedBlockKey('active_widgets', 'dbo', 'dbo'), 'active_widgets');
  assert.equal(qualifiedBlockKey('active_widgets', 'reporting', 'dbo'), 'reporting.active_widgets');

  const viewBlock = buildViewBlock({
    modelName: 'ReportingAudit',
    viewName: 'audits',
    schemaName: 'reporting',
    provider: 'mssql',
    defaultSchema: 'dbo',
    columns: [
      { columnName: 'id', dataType: 'int', maxLength: 0, precision: 0, scale: 0, isNullable: false },
      { columnName: 'code', dataType: 'varchar', maxLength: 32, precision: 0, scale: 0, isNullable: false },
    ],
    definition: 'CREATE VIEW [reporting].[audits] AS SELECT id, code FROM [reporting].[audit_log]',
  });
  assert.ok(viewBlock);
  assert.match(viewBlock, /code VARCHAR\(32\)/);
  assert.match(viewBlock, /@@schema\("reporting"\)/);
  const [parsedView] = parseSchemaText(viewBlock, 'mssql');
  assert.equal(parsedView.tableName, 'reporting.audits');
});

test('pull.ts separates MSSQL included index columns and qualifies view OBJECT_ID lookups by schema', () => {
  const pullSource = fs.readFileSync(path.join(__dirname, '..', 'pull.ts'), 'utf8');
  assert.match(pullSource, /ic\.is_included_column AS isIncludedColumn/);
  assert.match(pullSource, /i\.filter_definition AS filterDefinition/);
  assert.match(pullSource, /schemaName \? `\$\{schemaName\}\.\$\{viewName\}` : viewName/);
});

maybeLive('db:pull introspects SQL Server tables, VARCHAR/CHAR lengths, covered indexes, schemas, and views in sync', async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`.toLowerCase();
  const dbName = `an5_mssql_pull_${suffix}`;
  const connectionString = scopedConnectionString(MSSQL_URL, dbName);
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-mssql-pull-'));
  const schemaDir = path.join(workDir, 'schema');
  fs.mkdirSync(schemaDir, { recursive: true });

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
      await db._executeRaw(`
        CREATE TABLE [dbo].[widgets] (
          [id] INT IDENTITY(1,1) PRIMARY KEY,
          [sku] VARCHAR(100) NOT NULL CONSTRAINT [UQ_custom_widgets_sku] UNIQUE,
          [tag] CHAR(8) NOT NULL,
          [name] NVARCHAR(120) NULL,
          [price] DECIMAL(10, 2) NOT NULL CONSTRAINT [DF_widgets_price] DEFAULT ((0)),
          [active] BIT NOT NULL CONSTRAINT [DF_widgets_active] DEFAULT ((1)),
          [status] VARCHAR(32) NOT NULL CONSTRAINT [DF_widgets_status] DEFAULT ('open'),
          [createdAt] DATETIME2 NOT NULL CONSTRAINT [DF_widgets_createdAt] DEFAULT (GETDATE()),
          [updatedAt] DATETIME2(3) NULL,
          [embedding] VECTOR(3) NULL
        )
      `);
      await db._executeRaw(
        `CREATE INDEX [ix_widgets_status_covered] ON [dbo].[widgets] ([status]) INCLUDE ([name]) WHERE [status] IS NOT NULL`,
      );
      await db._executeRaw(`
        CREATE VIEW [dbo].[active_widgets] AS
        SELECT id, sku, tag, name FROM [dbo].[widgets] WHERE active = 1
      `);
      await db._executeRaw(`
        CREATE TABLE [reporting].[audits] (
          [id] INT IDENTITY(1,1) PRIMARY KEY,
          [event] VARCHAR(64) NOT NULL
        )
      `);
    } finally {
      await db.$disconnect().catch(() => {});
    }

    fs.writeFileSync(
      path.join(workDir, 'an5Orm.config.js'),
      `module.exports = { schemaDir: './schema' };\n`,
      'utf8',
    );

    const runNode = (script, ...args) =>
      execFileSync(process.execPath, [script, ...args], {
        cwd: workDir,
        encoding: 'utf8',
        env: { ...process.env, DATABASE_URL: connectionString },
      });

    const out = runNode(pullScript);
    assert.match(out, /Database schema pulling completed successfully/);

    const corePath = path.join(schemaDir, 'core.an5');
    const pulled = fs.readFileSync(corePath, 'utf8');
    assert.match(pulled, /sku VARCHAR\(100\) @unique\(map: "UQ_custom_widgets_sku"\)/);
    assert.match(pulled, /tag CHAR\(8\)/);
    assert.match(pulled, /name NVARCHAR\(120\)\?/);
    assert.match(pulled, /price DECIMAL\(10, 2\) @default\(0\)/);
    assert.match(pulled, /active BIT @default\(true\)/);
    assert.match(pulled, /status VARCHAR\(32\) @default\("open"\)/);
    assert.match(pulled, /createdAt DATETIME2 @default\(now\(\)\)/);
    assert.match(pulled, /updatedAt DATETIME2\(3\)\?/);
    assert.match(pulled, /embedding VECTOR\(3\)\?/);
    assert.match(pulled, /@@index\(\[status\], map: "ix_widgets_status_covered", include: \[name\], filter: "/);
    assert.match(pulled, /model Audit \{/);
    assert.match(pulled, /@@schema\("reporting"\)/);
    assert.match(pulled, /view ActiveWidget \{/);

    const parsed = await new SchemaParser(schemaDir, 'mssql').parse();
    assert.ok(parsed.some((m) => m.name === 'Widget'));
    assert.ok(parsed.some((m) => m.name === 'Audit' && m.schemaName === 'reporting'));
    assert.ok(parsed.some((m) => m.name === 'ActiveWidget' && m.isView));

    const diffOut = runNode(migrateScript, 'diff');
    assert.match(diffOut, /Schema is in sync with database/);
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
