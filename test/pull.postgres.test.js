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
  isPostgresSequenceDefault,
  postgresTypeForColumn,
  qualifiedBlockKey,
  stripPostgresTypeCast,
} = require(path.join(distRoot, 'generator', 'src', 'pull-schema.js'));
const { SchemaParser } = require(path.join(distRoot, 'generator', 'src', 'parser.js'));
const { dialectFor } = require(path.join(distRoot, 'generator', 'src', 'dialect.js'));
const { parseSchemaText } = require(path.join(distRoot, 'migration-core.js'));
const { An5Adapter } = require('@an5/adapters');

const POSTGRES_URL = process.env.POSTGRES_DATABASE_URL;
const maybeLive = POSTGRES_URL ? test : test.skip;

function scopedConnectionString(connectionString, schema) {
  const url = new URL(connectionString);
  const options = [url.searchParams.get('options'), `-c search_path=${schema}`].filter(Boolean).join(' ');
  url.searchParams.set('options', options);
  return url.toString();
}

test('postgresTypeForColumn maps standard, parameterized, and extension PostgreSQL types', () => {
  assert.equal(postgresTypeForColumn({ dataType: 'integer' }), 'INTEGER');
  assert.equal(postgresTypeForColumn({ dataType: 'int4' }), 'INTEGER');
  assert.equal(postgresTypeForColumn({ dataType: 'bigint' }), 'BIGINT');
  assert.equal(postgresTypeForColumn({ dataType: 'smallint' }), 'SMALLINT');
  assert.equal(postgresTypeForColumn({ dataType: 'real' }), 'REAL');
  assert.equal(postgresTypeForColumn({ dataType: 'double precision' }), 'DOUBLE PRECISION');
  assert.equal(postgresTypeForColumn({ dataType: 'boolean' }), 'BOOLEAN');
  assert.equal(postgresTypeForColumn({ dataType: 'text' }), 'TEXT');
  assert.equal(postgresTypeForColumn({ dataType: 'uuid' }), 'UUID');
  assert.equal(postgresTypeForColumn({ dataType: 'json' }), 'JSON');
  assert.equal(postgresTypeForColumn({ dataType: 'jsonb' }), 'JSONB');
  assert.equal(postgresTypeForColumn({ dataType: 'bytea' }), 'BYTEA');
  assert.equal(postgresTypeForColumn({ dataType: 'date' }), 'DATE');
  assert.equal(postgresTypeForColumn({ dataType: 'interval' }), 'INTERVAL');
  assert.equal(postgresTypeForColumn({ dataType: 'inet' }), 'INET');
  assert.equal(postgresTypeForColumn({ dataType: 'cidr' }), 'CIDR');
  assert.equal(postgresTypeForColumn({ dataType: 'money' }), 'MONEY');
  assert.equal(postgresTypeForColumn({ dataType: 'xml' }), 'XML');

  assert.equal(postgresTypeForColumn({ dataType: 'character varying', maxLength: 64 }), 'VARCHAR(64)');
  assert.equal(postgresTypeForColumn({ dataType: 'character varying', maxLength: null }), 'VARCHAR');
  assert.equal(postgresTypeForColumn({ dataType: 'character', maxLength: 8 }), 'CHAR(8)');
  assert.equal(postgresTypeForColumn({ dataType: 'numeric', precision: 10, scale: 2 }), 'NUMERIC(10,2)');
  assert.equal(postgresTypeForColumn({ dataType: 'numeric', precision: null, scale: null }), 'NUMERIC');

  assert.equal(postgresTypeForColumn({ dataType: 'timestamp with time zone', datetimePrecision: 6 }), 'TIMESTAMPTZ');
  assert.equal(postgresTypeForColumn({ dataType: 'timestamp with time zone', datetimePrecision: 3 }), 'TIMESTAMPTZ(3)');
  assert.equal(postgresTypeForColumn({ dataType: 'timestamp without time zone', datetimePrecision: 6 }), 'TIMESTAMP');
  assert.equal(postgresTypeForColumn({ dataType: 'time with time zone', datetimePrecision: 6 }), 'TIMETZ');
  assert.equal(postgresTypeForColumn({ dataType: 'time without time zone', datetimePrecision: 0 }), 'TIME(0)');

  assert.equal(
    postgresTypeForColumn({ dataType: 'USER-DEFINED', udtName: 'vector', formattedType: 'vector(1536)' }),
    'VECTOR(1536)',
  );
  assert.equal(
    postgresTypeForColumn({ dataType: 'USER-DEFINED', udtName: 'vector', formattedType: 'public.vector(384)' }),
    'VECTOR(384)',
  );
  assert.equal(
    postgresTypeForColumn({ dataType: 'USER-DEFINED', udtName: 'vector', formattedType: '"pg_ext".vector(384)' }),
    'VECTOR(384)',
  );
  assert.equal(
    postgresTypeForColumn({ dataType: 'USER-DEFINED', udtName: 'geography', formattedType: 'geography' }),
    'GEOGRAPHY',
  );
  assert.equal(postgresTypeForColumn({ dataType: 'unknown', udtName: 'unknown' }), 'TEXT');

  assert.equal(
    columnTypeForProvider({ columnName: 'code', dataType: 'character varying', maxLength: 32, precision: 0, scale: 0, isNullable: false }, 'postgres'),
    'VARCHAR(32)',
  );

  // Every generated PostgreSQL type must survive the schema validator.
  const schema = `
    model PgSample {
      id         INTEGER      @id
      sku        VARCHAR(64)
      tag        CHAR(8)
      price      NUMERIC(10,2)
      active     BOOLEAN
      payload    JSONB
      raw        BYTEA
      externalId UUID
      createdAt  TIMESTAMPTZ
      updatedAt  TIMESTAMP(3)
      embedding  VECTOR(1536)
    }
  `;
  const [model] = parseSchemaText(schema, 'postgres');
  assert.equal(model.fields.length, 11);
});

test('PostgreSQL defaults, sequences, and type casts map to .an5 @default attributes', () => {
  assert.equal(isPostgresSequenceDefault("nextval('widgets_id_seq'::regclass)", 'integer'), true);
  assert.equal(isPostgresSequenceDefault("nextval('widgets_id_seq'::regclass)", 'bigint'), true);
  assert.equal(isPostgresSequenceDefault("nextval('widgets_code_seq'::regclass)", 'text'), false);

  assert.equal(stripPostgresTypeCast("'open'::character varying"), "'open'");
  assert.equal(stripPostgresTypeCast("'a::b'::text"), "'a::b'");
  assert.equal(stripPostgresTypeCast("('draft'::bpchar)"), "'draft'");
  assert.equal(stripPostgresTypeCast('(0)::numeric'), '0');
  assert.equal(stripPostgresTypeCast('(1) + (2)'), '(1) + (2)');
  assert.equal(stripPostgresTypeCast('((1) + (2))'), '(1) + (2)');
  assert.equal(stripPostgresTypeCast("('a'::text) || ('b'::text)"), "('a'::text) || ('b'::text)");
  assert.equal(stripPostgresTypeCast("('a)b'::text)"), "'a)b'");
  assert.equal(stripPostgresTypeCast('((((-1)::numeric(10,2))::integer))'), '-1');
  assert.equal(stripPostgresTypeCast("'active'::public.order_status"), "'active'");

  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: '((((-1)::numeric(10,2))::integer))', dataType: 'integer', provider: 'postgres' }),
    { isAutoIncrement: false, attribute: '@default(-1)' },
  );
  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: "('a)b'::text)", dataType: 'text', provider: 'postgres' }),
    { isAutoIncrement: false, attribute: '@default("a)b")' },
  );
  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: '((1) + (2))', dataType: 'integer', provider: 'postgres' }),
    { isAutoIncrement: false, attribute: '' },
  );

  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: null, dataType: 'integer', isIdentity: true, provider: 'postgres' }),
    { isAutoIncrement: true, attribute: '@default(autoincrement())' },
  );
  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: "nextval('widgets_id_seq'::regclass)", dataType: 'integer', isIdentity: false, provider: 'postgres' }),
    { isAutoIncrement: true, attribute: '@default(autoincrement())' },
  );
  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: 'gen_random_uuid()', dataType: 'uuid', provider: 'postgres' }),
    { isAutoIncrement: false, attribute: '@default(uuid())' },
  );
  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: 'now()', dataType: 'timestamp with time zone', provider: 'postgres' }),
    { isAutoIncrement: false, attribute: '@default(now())' },
  );
  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: "'open'::character varying", dataType: 'character varying', provider: 'postgres' }),
    { isAutoIncrement: false, attribute: '@default("open")' },
  );
  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: "'a::b'::text", dataType: 'text', provider: 'postgres' }),
    { isAutoIncrement: false, attribute: '@default("a::b")' },
  );
  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: '(0)::numeric', dataType: 'numeric', provider: 'postgres' }),
    { isAutoIncrement: false, attribute: '@default(0)' },
  );
  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: 'true', dataType: 'boolean', provider: 'postgres' }),
    { isAutoIncrement: false, attribute: '@default(true)' },
  );
});

test('buildViewBlock omits default PostgreSQL schema and preserves non-default schemas', () => {
  assert.equal(qualifiedBlockKey('active_widgets', 'public', 'public'), 'active_widgets');
  assert.equal(qualifiedBlockKey('active_widgets', 'reporting', 'public'), 'reporting.active_widgets');

  const defaultSchemaView = buildViewBlock({
    modelName: 'ActiveWidget',
    viewName: 'active_widgets',
    schemaName: 'public',
    provider: 'postgres',
    defaultSchema: 'public',
    columns: [
      { columnName: 'id', dataType: 'integer', maxLength: 0, precision: 0, scale: 0, isNullable: false },
      { columnName: 'sku', dataType: 'character varying', maxLength: 64, precision: 0, scale: 0, isNullable: false },
      { columnName: 'note', dataType: 'unknown', maxLength: 0, precision: 0, scale: 0, isNullable: true },
    ],
    definition: 'SELECT id,\n    sku,\n    \'ok\'::text AS note\n   FROM widgets;',
  });
  assert.ok(defaultSchemaView);
  assert.match(defaultSchemaView, /id INTEGER/);
  assert.match(defaultSchemaView, /sku VARCHAR\(64\)/);
  assert.match(defaultSchemaView, /note TEXT\?/);
  assert.match(defaultSchemaView, /@@map\("active_widgets"\)/);
  assert.doesNotMatch(defaultSchemaView, /@@schema\(/);

  const [parsedDefault] = parseSchemaText(defaultSchemaView, 'postgres');
  assert.equal(parsedDefault.tableName, 'active_widgets');

  const reportingView = buildViewBlock({
    modelName: 'ReportingAudit',
    viewName: 'audits',
    schemaName: 'reporting',
    provider: 'postgres',
    defaultSchema: 'public',
    columns: [
      { columnName: 'id', dataType: 'uuid', maxLength: 0, precision: 0, scale: 0, isNullable: false },
    ],
    definition: 'SELECT id FROM reporting.audit_log;',
  });
  assert.ok(reportingView);
  assert.match(reportingView, /@@map\("audits"\)/);
  assert.match(reportingView, /@@schema\("reporting"\)/);

  const [parsedReporting] = parseSchemaText(reportingView, 'postgres');
  assert.equal(parsedReporting.tableName, 'reporting.audits');
});

test('PostgreSQL db:pull preserves covered/partial index predicates with escaped double quotes and unescapes them cleanly', () => {
  const pullSource = fs.readFileSync(path.join(__dirname, '..', 'pull.ts'), 'utf8');
  assert.match(pullSource, /\(pi\.indnkeyatts > 0 AND k\.ord > pi\.indnkeyatts\) AS "isIncludedColumn"/);
  assert.match(pullSource, /pg_get_expr\(pi\.indpred, pi\.indrelid\) AS "filterDefinition"/);

  const directive = buildIndexDirectiveLine({
    name: 'ix_widgets_status_covered',
    columns: ['status'],
    includeColumns: ['name', 'price'],
    filter: '(active AND ("externalId" IS NOT NULL))',
    safeTable: 'widgets',
    safeIndexIdent: 'status',
    supportsNamedConstraints: true,
  });
  assert.equal(
    directive,
    '@@index([status], map: "ix_widgets_status_covered", include: [name, price], filter: "(active AND (\\"externalId\\" IS NOT NULL))")',
  );

  const [parsed] = parseSchemaText(`
    model Widget {
      id         INTEGER      @id @default(autoincrement())
      externalId UUID
      status     VARCHAR(32)
      name       TEXT?
      price      NUMERIC(10,2)
      active     BOOLEAN
      ${directive}
    }
  `, 'postgres');

  assert.deepEqual(parsed.indexes[0], {
    fields: ['status'],
    name: 'ix_widgets_status_covered',
    includeFields: ['name', 'price'],
    filter: '(active AND ("externalId" IS NOT NULL))',
  });

  const ddl = dialectFor('postgres').createIndex('"ix_widgets_status_covered"', '"widgets"', ['"status"'], {
    includeFields: ['"name"', '"price"'],
    filter: parsed.indexes[0].filter,
  });
  assert.equal(
    ddl,
    'CREATE INDEX "ix_widgets_status_covered" ON "widgets" ("status") INCLUDE ("name", "price") WHERE (active AND ("externalId" IS NOT NULL))',
  );
});

maybeLive('db:pull introspects PostgreSQL tables, indexes, defaults, schemas, and views into valid .an5 schemas', async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`.toLowerCase();
  const primarySchema = `an5_pull_${suffix}`;
  const secondarySchema = `an5_pull_ext_${suffix}`;
  const connectionString = scopedConnectionString(POSTGRES_URL, primarySchema);
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-pg-pull-'));
  const schemaDir = path.join(workDir, 'schema');
  fs.mkdirSync(schemaDir, { recursive: true });

  const setup = new An5Adapter({ connectionString: POSTGRES_URL });
  let created = false;
  try {
    await setup.$connect();
    await setup._executeRaw(`CREATE SCHEMA "${primarySchema}"`);
    await setup._executeRaw(`CREATE SCHEMA "${secondarySchema}"`);
    created = true;

    await setup._executeRaw(`
      CREATE TABLE "${primarySchema}"."widgets" (
        "id" INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        "externalId" UUID NOT NULL DEFAULT gen_random_uuid(),
        "sku" VARCHAR(64) NOT NULL UNIQUE,
        "name" TEXT NULL,
        "price" NUMERIC(10, 2) NOT NULL DEFAULT 0,
        "active" BOOLEAN NOT NULL DEFAULT TRUE,
        "status" VARCHAR(32) NOT NULL DEFAULT 'open',
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "payload" JSONB NULL,
        CONSTRAINT "UQ_widgets_name_price" UNIQUE ("name", "price")
      )
    `);
    await setup._executeRaw(
      `CREATE INDEX "IX_widgets_status" ON "${primarySchema}"."widgets" ("status")`,
    );
    await setup._executeRaw(
      `CREATE INDEX "ix_widgets_status_covered" ON "${primarySchema}"."widgets" ("status") INCLUDE ("name") WHERE ("active" = true AND "externalId" IS NOT NULL)`,
    );
    await setup._executeRaw(`
      CREATE VIEW "${primarySchema}"."active_widgets" AS
      SELECT id, sku, name FROM "${primarySchema}"."widgets" WHERE active = TRUE
    `);
    await setup._executeRaw(`
      CREATE TABLE "${secondarySchema}"."audits" (
        "id" SERIAL PRIMARY KEY,
        "event" TEXT NOT NULL
      )
    `);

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

    const out1 = runNode(pullScript);
    assert.match(out1, /Database schema pulling completed successfully/);

    const corePath = path.join(schemaDir, 'core.an5');
    assert.ok(fs.existsSync(corePath), 'core.an5 should be written');
    const pulled = fs.readFileSync(corePath, 'utf8');

    assert.match(pulled, /model Widget \{/);
    assert.match(pulled, /id INTEGER @id @default\(autoincrement\(\)\)/);
    assert.match(pulled, /externalId UUID @default\(uuid\(\)\)/);
    assert.match(pulled, /sku VARCHAR\(64\) @unique\(map: "widgets_sku_key"\)/);
    assert.match(pulled, /name TEXT\?/);
    assert.match(pulled, /price NUMERIC\(10,2\) @default\(0\)/);
    assert.match(pulled, /active BOOLEAN @default\(true\)/);
    assert.match(pulled, /status VARCHAR\(32\) @default\("open"\)/);
    assert.match(pulled, /createdAt TIMESTAMPTZ @default\(now\(\)\)/);
    assert.match(pulled, /payload JSONB\?/);
    assert.match(pulled, /@@unique\(\[name, price\], map: "UQ_widgets_name_price"\)/);
    assert.match(pulled, /@@index\(\[status\]\)/);
    assert.match(pulled, /@@index\(\[status\], map: "ix_widgets_status_covered", include: \[name\], filter: ".*externalId.*IS NOT NULL.*"\)/);

    assert.match(pulled, /model Audit \{/);
    assert.match(pulled, new RegExp(`@@schema\\("${secondarySchema}"\\)`));

    assert.match(pulled, /view ActiveWidget \{/);
    assert.match(pulled, /@@map\("active_widgets"\)/);

    // Pulled schema must parse cleanly for postgres.
    const parsed = await new SchemaParser(schemaDir, 'postgres').parse();
    assert.ok(parsed.some((m) => m.name === 'Widget'));
    assert.ok(parsed.some((m) => m.name === 'Audit' && m.schemaName === secondarySchema));
    assert.ok(parsed.some((m) => m.name === 'ActiveWidget' && m.isView));

    // Running db:pull a second time updates in place without duplicating blocks.
    runNode(pullScript);
    const pulledAgain = fs.readFileSync(corePath, 'utf8');
    assert.equal((pulledAgain.match(/model Widget \{/g) || []).length, 1);
    assert.equal((pulledAgain.match(/model Audit \{/g) || []).length, 1);
    assert.equal((pulledAgain.match(/view ActiveWidget \{/g) || []).length, 1);

    // Pulled schema must match the source PostgreSQL database under db:migrate diff.
    const diffOut = runNode(migrateScript, 'diff');
    assert.match(diffOut, /Schema is in sync with database/);
  } finally {
    if (created) {
      await setup._executeRaw(`DROP SCHEMA IF EXISTS "${secondarySchema}" CASCADE`).catch(() => {});
      await setup._executeRaw(`DROP SCHEMA IF EXISTS "${primarySchema}" CASCADE`).catch(() => {});
    }
    await setup.$disconnect().catch(() => {});
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
