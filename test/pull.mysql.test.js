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
  buildViewBlock,
  columnTypeForProvider,
  defaultAttributeForColumn,
  mysqlTypeForColumn,
} = require(path.join(distRoot, 'generator', 'src', 'pull-schema.js'));
const { SchemaParser } = require(path.join(distRoot, 'generator', 'src', 'parser.js'));
const { parseSchemaText } = require(path.join(distRoot, 'migration-core.js'));
const { An5Adapter } = require('@an5/adapters');

const MYSQL_URL = process.env.MYSQL_DATABASE_URL;
const maybeLive = MYSQL_URL ? test : test.skip;

function scopedConnectionString(connectionString, database) {
  const url = new URL(connectionString);
  url.pathname = `/${database}`;
  return url.toString();
}

test('mysqlTypeForColumn maps standard, parameterized, boolean, bit, and enum MySQL types', () => {
  assert.equal(mysqlTypeForColumn({ dataType: 'int', columnType: 'int' }), 'INT');
  assert.equal(mysqlTypeForColumn({ dataType: 'bigint', columnType: 'bigint unsigned' }), 'BIGINT');
  assert.equal(mysqlTypeForColumn({ dataType: 'smallint', columnType: 'smallint' }), 'SMALLINT');
  assert.equal(mysqlTypeForColumn({ dataType: 'mediumint', columnType: 'mediumint' }), 'MEDIUMINT');
  assert.equal(mysqlTypeForColumn({ dataType: 'tinyint', columnType: 'tinyint(1)' }), 'BOOLEAN');
  assert.equal(mysqlTypeForColumn({ dataType: 'tinyint', columnType: 'tinyint' }), 'TINYINT');
  assert.equal(mysqlTypeForColumn({ dataType: 'bit', columnType: 'bit(1)' }), 'BIT');
  assert.equal(mysqlTypeForColumn({ dataType: 'bit', columnType: 'bit(8)' }), 'BIT(8)');
  assert.equal(mysqlTypeForColumn({ dataType: 'float', columnType: 'float' }), 'FLOAT');
  assert.equal(mysqlTypeForColumn({ dataType: 'double', columnType: 'double' }), 'DOUBLE');
  assert.equal(mysqlTypeForColumn({ dataType: 'decimal', precision: 10, scale: 2 }), 'DECIMAL(10,2)');
  assert.equal(mysqlTypeForColumn({ dataType: 'decimal', precision: null, scale: null }), 'DECIMAL');
  assert.equal(mysqlTypeForColumn({ dataType: 'varchar', maxLength: 64 }), 'VARCHAR(64)');
  assert.equal(mysqlTypeForColumn({ dataType: 'char', maxLength: 8 }), 'CHAR(8)');
  assert.equal(mysqlTypeForColumn({ dataType: 'text' }), 'TEXT');
  assert.equal(mysqlTypeForColumn({ dataType: 'mediumtext' }), 'MEDIUMTEXT');
  assert.equal(mysqlTypeForColumn({ dataType: 'longtext' }), 'LONGTEXT');
  assert.equal(mysqlTypeForColumn({ dataType: 'json' }), 'JSON');
  assert.equal(mysqlTypeForColumn({ dataType: 'blob' }), 'BLOB');
  assert.equal(mysqlTypeForColumn({ dataType: 'varbinary', maxLength: 32 }), 'VARBINARY(32)');
  assert.equal(mysqlTypeForColumn({ dataType: 'date' }), 'DATE');
  assert.equal(mysqlTypeForColumn({ dataType: 'datetime', datetimePrecision: 0 }), 'DATETIME');
  assert.equal(mysqlTypeForColumn({ dataType: 'datetime', datetimePrecision: 3 }), 'DATETIME(3)');
  assert.equal(mysqlTypeForColumn({ dataType: 'timestamp', datetimePrecision: 6 }), 'TIMESTAMP(6)');
  assert.equal(mysqlTypeForColumn({ dataType: 'time', datetimePrecision: 0 }), 'TIME');
  assert.equal(mysqlTypeForColumn({ dataType: 'year' }), 'YEAR');
  assert.equal(
    mysqlTypeForColumn({ dataType: 'enum', columnType: "enum('open', 'closed')" }),
    "ENUM('open','closed')",
  );
  assert.equal(
    mysqlTypeForColumn({ dataType: 'set', columnType: "set('a', 'b')" }),
    "SET('a','b')",
  );
  // MariaDB-only UUID is intentionally omitted from PROVIDER_FIELD_TYPES.mysql.
  assert.equal(mysqlTypeForColumn({ dataType: 'uuid' }), 'TEXT');

  assert.equal(
    columnTypeForProvider(
      { columnName: 'code', dataType: 'varchar', maxLength: 32, precision: 0, scale: 0, isNullable: false },
      'mysql',
    ),
    'VARCHAR(32)',
  );

  // Every generated MySQL type must survive the schema validator.
  const schema = `
    model MysqlSample {
      id        INT            @id @default(autoincrement())
      sku       VARCHAR(64)
      tag       CHAR(8)
      price     DECIMAL(10,2)
      active    BOOLEAN
      flag      BIT
      kind      ENUM('open','closed')
      payload   JSON
      raw       VARBINARY(32)
      createdAt DATETIME
      updatedAt DATETIME(3)
    }
  `;
  const [model] = parseSchemaText(schema, 'mysql');
  assert.equal(model.fields.length, 11);
});

test('MySQL defaults, auto_increment, booleans, bit literals, and unquoted strings map to @default', () => {
  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: null, dataType: 'int', isIdentity: true, provider: 'mysql' }),
    { isAutoIncrement: true, attribute: '@default(autoincrement())' },
  );
  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: 'uuid()', dataType: 'varchar', extra: 'DEFAULT_GENERATED', provider: 'mysql' }),
    { isAutoIncrement: false, attribute: '@default(uuid())' },
  );
  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: 'CURRENT_TIMESTAMP(3)', dataType: 'datetime', extra: 'DEFAULT_GENERATED', provider: 'mysql' }),
    { isAutoIncrement: false, attribute: '@default(now())' },
  );
  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: '1', dataType: 'tinyint', columnType: 'tinyint(1)', provider: 'mysql' }),
    { isAutoIncrement: false, attribute: '@default(true)' },
  );
  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: '0', dataType: 'tinyint', columnType: 'tinyint(1)', provider: 'mysql' }),
    { isAutoIncrement: false, attribute: '@default(false)' },
  );
  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: '7', dataType: 'tinyint', columnType: 'tinyint', provider: 'mysql' }),
    { isAutoIncrement: false, attribute: '@default(7)' },
  );
  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: "b'1'", dataType: 'bit', columnType: 'bit(1)', provider: 'mysql' }),
    { isAutoIncrement: false, attribute: '@default(true)' },
  );
  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: '0.00', dataType: 'decimal', provider: 'mysql' }),
    { isAutoIncrement: false, attribute: '@default(0.00)' },
  );
  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: 'open', dataType: 'varchar', provider: 'mysql' }),
    { isAutoIncrement: false, attribute: '@default("open")' },
  );
  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: '', dataType: 'varchar', provider: 'mysql' }),
    { isAutoIncrement: false, attribute: '@default("")' },
  );
  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: "it's ok", dataType: 'varchar', provider: 'mysql' }),
    { isAutoIncrement: false, attribute: '@default("it\'s ok")' },
  );
  assert.deepEqual(
    defaultAttributeForColumn({ defaultValue: 'open', dataType: 'enum', columnType: "enum('open','closed')", provider: 'mysql' }),
    { isAutoIncrement: false, attribute: '@default("open")' },
  );
  assert.deepEqual(
    defaultAttributeForColumn({
      defaultValue: "(_utf8mb4'draft')",
      dataType: 'text',
      extra: 'DEFAULT_GENERATED',
      provider: 'mysql',
    }),
    { isAutoIncrement: false, attribute: '@default("draft")' },
  );
});

test('buildViewBlock emits valid MySQL view blocks without redundant @@schema', () => {
  const viewBlock = buildViewBlock({
    modelName: 'ActiveWidget',
    viewName: 'active_widgets',
    schemaName: 'an5_ci',
    provider: 'mysql',
    defaultSchema: 'an5_ci',
    columns: [
      { columnName: 'id', dataType: 'int', columnType: 'int', maxLength: 0, precision: 0, scale: 0, isNullable: false },
      { columnName: 'sku', dataType: 'varchar', maxLength: 64, precision: 0, scale: 0, isNullable: false },
      { columnName: 'active', dataType: 'tinyint', columnType: 'tinyint(1)', maxLength: 0, precision: 0, scale: 0, isNullable: true },
    ],
    definition: 'select `an5_ci`.`widgets`.`id` AS `id`,`an5_ci`.`widgets`.`sku` AS `sku`,`an5_ci`.`widgets`.`active` AS `active` from `an5_ci`.`widgets`',
  });
  assert.ok(viewBlock);
  assert.match(viewBlock, /id INT/);
  assert.match(viewBlock, /sku VARCHAR\(64\)/);
  assert.match(viewBlock, /active BOOLEAN\?/);
  assert.match(viewBlock, /@@map\("active_widgets"\)/);
  assert.doesNotMatch(viewBlock, /@@schema\(/);

  const [parsed] = parseSchemaText(viewBlock, 'mysql');
  assert.equal(parsed.tableName, 'active_widgets');
});

maybeLive('db:pull introspects MySQL tables, indexes, defaults, and views into valid .an5 schemas', async () => {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`.toLowerCase();
  const dbName = `an5_pull_${suffix}`;
  const connectionString = scopedConnectionString(MYSQL_URL, dbName);
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-mysql-pull-'));
  const schemaDir = path.join(workDir, 'schema');
  fs.mkdirSync(schemaDir, { recursive: true });

  const setup = new An5Adapter({ connectionString: MYSQL_URL });
  let dbCreated = false;
  try {
    await setup.$connect();
    await setup._executeRaw(`CREATE DATABASE \`${dbName}\``);
    dbCreated = true;

    const db = new An5Adapter({ connectionString });
    try {
      await db.$connect();
      await db._executeRaw(`
        CREATE TABLE \`widgets\` (
          \`id\` INT AUTO_INCREMENT PRIMARY KEY,
          \`externalId\` VARCHAR(36) NOT NULL DEFAULT (UUID()),
          \`sku\` VARCHAR(64) NOT NULL UNIQUE,
          \`name\` VARCHAR(120) NULL,
          \`price\` DECIMAL(10, 2) NOT NULL DEFAULT 0,
          \`active\` BOOLEAN NOT NULL DEFAULT true,
          \`status\` VARCHAR(32) NOT NULL DEFAULT 'open',
          \`kind\` ENUM('open', 'closed') NOT NULL DEFAULT 'open',
          \`createdAt\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          \`updatedAt\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
          \`payload\` JSON NULL,
          CONSTRAINT \`UQ_widgets_name_price\` UNIQUE (\`name\`, \`price\`),
          INDEX \`IX_widgets_status\` (\`status\`)
        )
      `);
      await db._executeRaw(`
        CREATE VIEW \`active_widgets\` AS
        SELECT \`id\`, \`sku\`, \`name\` FROM \`widgets\` WHERE \`active\` = 1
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

    const out1 = runNode(pullScript);
    assert.match(out1, /Database schema pulling completed successfully/);

    const corePath = path.join(schemaDir, 'core.an5');
    assert.ok(fs.existsSync(corePath), 'core.an5 should be written');
    const pulled = fs.readFileSync(corePath, 'utf8');

    assert.match(pulled, /model Widget \{/);
    assert.match(pulled, /id INT @id @default\(autoincrement\(\)\)/);
    assert.match(pulled, /externalId VARCHAR\(36\) @default\(uuid\(\)\)/);
    assert.match(pulled, /sku VARCHAR\(64\) @unique\(map: "sku"\)/);
    assert.match(pulled, /name VARCHAR\(120\)\?/);
    assert.match(pulled, /price DECIMAL\(10,2\) @default\(0\.00\)/);
    assert.match(pulled, /active BOOLEAN @default\(true\)/);
    assert.match(pulled, /status VARCHAR\(32\) @default\("open"\)/);
    assert.match(pulled, /kind ENUM\('open','closed'\) @default\("open"\)/);
    assert.match(pulled, /createdAt DATETIME @default\(now\(\)\)/);
    assert.match(pulled, /updatedAt DATETIME\(3\) @default\(now\(\)\)/);
    assert.match(pulled, /payload JSON\?/);
    assert.match(pulled, /@@unique\(\[name, price\], map: "UQ_widgets_name_price"\)/);
    assert.match(pulled, /@@index\(\[status\]\)/);
    assert.doesNotMatch(pulled, /@@schema\(/);

    assert.match(pulled, /view ActiveWidget \{/);
    assert.match(pulled, /@@map\("active_widgets"\)/);

    // Pulled schema must parse cleanly for mysql.
    const parsed = await new SchemaParser(schemaDir, 'mysql').parse();
    assert.ok(parsed.some((m) => m.name === 'Widget'));
    assert.ok(parsed.some((m) => m.name === 'ActiveWidget' && m.isView));

    // Running db:pull a second time updates in place without duplicating blocks.
    runNode(pullScript);
    const pulledAgain = fs.readFileSync(corePath, 'utf8');
    assert.equal((pulledAgain.match(/model Widget \{/g) || []).length, 1);
    assert.equal((pulledAgain.match(/view ActiveWidget \{/g) || []).length, 1);

    // Pulled schema must match the source MySQL database under db:migrate diff.
    const diffOut = runNode(migrateScript, 'diff');
    assert.match(diffOut, /Schema is in sync with database/);
  } finally {
    if (dbCreated) {
      await setup._executeRaw(`DROP DATABASE IF EXISTS \`${dbName}\``).catch(() => {});
    }
    await setup.$disconnect().catch(() => {});
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
