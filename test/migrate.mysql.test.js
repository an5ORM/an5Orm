'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');

const distRoot = path.join(__dirname, '..', 'dist');
const {
  buildAddColumnPreflightSql,
  buildAlterColumnPreflightSql,
  buildCreateTableSql,
  buildCreateViewSql,
  buildDownMigrationSql,
  buildMigrationFile,
  buildUniqueConstraintPreflightSql,
  formatDbColumnSqlType,
  generateColumnDiff,
  generateDiff,
  parseMigrationSections,
  parseSchemaText,
  splitSqlStatements,
  tableIdentityName,
} = require(path.join(distRoot, 'migration-core.js'));

test('splitSqlStatements and parseMigrationSections preserve MySQL backtick identifiers', () => {
  const sql = `
    -- migrate:up
    CREATE TABLE \`weird;table\` (\`id\` INT PRIMARY KEY, \`col;1\` VARCHAR(32));
    CREATE INDEX \`ix_weird\` ON \`weird;table\` (\`col;1\`);
    -- migrate:down
    DROP INDEX \`ix_weird\` ON \`weird;table\`;
    DROP TABLE \`weird;table\`;
  `;
  const sections = parseMigrationSections(sql);
  const upStatements = splitSqlStatements(sections.up);
  assert.equal(upStatements.length, 2);
  assert.match(upStatements[0], /CREATE TABLE `weird;table`/);
  assert.match(upStatements[1], /CREATE INDEX `ix_weird`/);

  const quotedMarker = `
    -- migrate:up
    CREATE TABLE \`-- migrate:down\` (\`id\` INT PRIMARY KEY);
    -- migrate:down
    DROP TABLE \`-- migrate:down\`;
  `;
  const parsedMarker = parseMigrationSections(quotedMarker);
  assert.match(parsedMarker.up, /CREATE TABLE `-- migrate:down`/);
  assert.match(parsedMarker.down, /DROP TABLE `-- migrate:down`/);
});

test('formatDbColumnSqlType reconstructs MySQL column types and normalizes BOOLEAN/ENUM', () => {
  assert.equal(formatDbColumnSqlType({ columnName: 'id', dataType: 'int', columnType: 'int' }, 'mysql'), 'INT');
  assert.equal(formatDbColumnSqlType({ columnName: 'sku', dataType: 'varchar', maxLength: 64 }, 'mysql'), 'VARCHAR(64)');
  assert.equal(formatDbColumnSqlType({ columnName: 'code', dataType: 'char', maxLength: 8 }, 'mysql'), 'CHAR(8)');
  assert.equal(formatDbColumnSqlType({ columnName: 'price', dataType: 'decimal', precision: 10, scale: 2 }, 'mysql'), 'DECIMAL(10,2)');
  assert.equal(formatDbColumnSqlType({ columnName: 'active', dataType: 'tinyint', columnType: 'tinyint(1)' }, 'mysql'), 'BOOLEAN');
  assert.equal(formatDbColumnSqlType({ columnName: 'level', dataType: 'tinyint', columnType: 'tinyint' }, 'mysql'), 'TINYINT');
  assert.equal(formatDbColumnSqlType({ columnName: 'flag', dataType: 'bit', columnType: 'bit(1)' }, 'mysql'), 'BIT');
  assert.equal(formatDbColumnSqlType({ columnName: 'created', dataType: 'datetime', datetimePrecision: 0 }, 'mysql'), 'DATETIME');
  assert.equal(formatDbColumnSqlType({ columnName: 'updated', dataType: 'datetime', datetimePrecision: 3 }, 'mysql'), 'DATETIME(3)');
  assert.equal(formatDbColumnSqlType({ columnName: 'status', dataType: 'enum', columnType: "enum('open', 'closed')" }, 'mysql'), "ENUM('OPEN','CLOSED')");
  assert.equal(tableIdentityName('`an5_ci`.`widgets`', 'an5_ci'), 'widgets');
});

test('MySQL CREATE TABLE uses table-level named constraints and valid down SQL', async () => {
  const schema = parseSchemaText(`
    model Account {
      id        INT          @id @default(autoincrement())
      code      VARCHAR(100) @unique(map: "uq_accounts_code")
      email     VARCHAR(120) @unique
      status    VARCHAR(32)?
      active    BOOLEAN      @default(true)
      @@map("accounts")
      @@unique([email, status], map: "uq_accounts_email_status")
      @@index([status], map: "ix_accounts_status")
    }

    view ActiveAccount {
      id   INT
      code VARCHAR(100)
      @@map("active_accounts")
      @@sql("SELECT id, code FROM accounts WHERE active = 1")
    }
  `, 'mysql');

  const createSql = buildCreateTableSql(schema[0], 'mysql');
  assert.match(createSql, /CREATE TABLE `accounts`/);
  assert.match(createSql, /`id` INT AUTO_INCREMENT PRIMARY KEY/);
  assert.match(createSql, /CONSTRAINT `uq_accounts_code` UNIQUE \(`code`\)/);
  assert.match(createSql, /CONSTRAINT `UQ_accounts_email` UNIQUE \(`email`\)/);
  assert.match(createSql, /CONSTRAINT `uq_accounts_email_status` UNIQUE \(`email`, `status`\)/);
  assert.doesNotMatch(createSql, /NOT NULL CONSTRAINT/);

  const viewSql = buildCreateViewSql(schema[1], 'mysql');
  assert.match(viewSql, /CREATE OR REPLACE VIEW `active_accounts` AS/);

  const ops = await generateDiff(schema, [], async () => [], undefined, [], undefined, 'mysql', 'an5_ci');
  const migration = buildMigrationFile('2026-12-04T12-00-00', ops, 'mysql');
  assert.match(migration, /CREATE INDEX `ix_accounts_status` ON `accounts` \(`status`\);/);
  assert.doesNotMatch(migration, /\bGO\b|DO \$\$|THROW 51000/);

  const down = buildDownMigrationSql(ops, 'mysql');
  assert.match(down, /DROP VIEW IF EXISTS `active_accounts`/);
  assert.match(down, /DROP INDEX `ix_accounts_status` ON `accounts`/);
  assert.match(down, /DROP TABLE `accounts`/);
});

test('MySQL diff emits ADD_COLUMN + ADD_UNIQUE, MODIFY COLUMN, and DROP INDEX rollback SQL', async () => {
  const schema = parseSchemaText(`
    model Widget {
      id     INT          @id @default(autoincrement())
      name   VARCHAR(100)
      active BOOLEAN      @default(true)
      price  DECIMAL(10, 2)
      code   VARCHAR(32)? @unique
      @@map("widgets")
      @@index([name])
    }
  `, 'mysql');

  const ops = await generateDiff(
    schema,
    ['widgets'],
    async () => [
      { columnName: 'id', dataType: 'int', columnType: 'int', isNullable: false, isPrimaryKey: true, isIdentity: true, provider: 'mysql' },
      { columnName: 'name', dataType: 'varchar', maxLength: 200, isNullable: true, isPrimaryKey: false, isIdentity: false, provider: 'mysql' },
      { columnName: 'active', dataType: 'tinyint', columnType: 'tinyint(1)', isNullable: false, isPrimaryKey: false, isIdentity: false, provider: 'mysql' },
      { columnName: 'price', dataType: 'decimal', precision: 10, scale: 2, isNullable: false, isPrimaryKey: false, isIdentity: false, provider: 'mysql' },
    ],
    async () => ({ indexes: [], uniqueConstraints: [] }),
    [],
    undefined,
    'mysql',
    'an5_ci',
  );

  // `active` (BOOLEAN vs tinyint(1)) and `price` (DECIMAL(10, 2) vs decimal(10,2)) must not diff.
  assert.equal(ops.some((op) => op.column === 'active'), false);
  assert.equal(ops.some((op) => op.column === 'price'), false);

  const alterName = ops.find((op) => op.type === 'ALTER_COLUMN' && op.column === 'name');
  assert.ok(alterName);
  assert.equal(alterName.sql, 'ALTER TABLE `widgets` MODIFY COLUMN `name` VARCHAR(100) NOT NULL');
  assert.equal((alterName.preflightSql || []).length, 2);
  assert.match(alterName.preflightSql[0], /_an5_fail[\s\S]*WHERE `name` IS NULL[\s\S]*contains NULL values/);
  assert.match(alterName.preflightSql[1], /_an5_fail[\s\S]*char_length\(`name`\) > 100[\s\S]*longer than 100/);
  assert.doesNotMatch(alterName.preflightSql.join('\n'), /THROW|TRY_CONVERT|LEN\(|DO \$\$|COUNT_BIG|\[[^\]]+\]/);
  assert.ok((alterName.riskWarnings || []).length >= 2);

  const addCode = ops.find((op) => op.type === 'ADD_COLUMN' && op.column === 'code');
  assert.ok(addCode);
  assert.equal(addCode.sql, 'ALTER TABLE `widgets` ADD `code` VARCHAR(32)');

  const addUniqueCode = ops.find((op) => op.type === 'ADD_UNIQUE' && op.column === 'code');
  assert.ok(addUniqueCode);
  assert.equal(addUniqueCode.sql, 'ALTER TABLE `widgets` ADD CONSTRAINT `UQ_widgets_code` UNIQUE (`code`)');
  // `code` is newly added via ADD_COLUMN in the same diff, so preflight cannot query it yet.
  assert.deepEqual(addUniqueCode.preflightSql, []);

  const file = buildMigrationFile('2026-12-04T12-01-00', ops, 'mysql');
  assert.equal(file.includes('-- migrate:preflight'), true);
  assert.ok(file.indexOf('-- migrate:preflight') < file.indexOf('-- migrate:up'));
  assert.match(file, /-- WARNING: Column size shrinks/);
  assert.match(file, /ALTER TABLE `widgets` MODIFY COLUMN `name` VARCHAR\(100\) NOT NULL;/);
  assert.match(file, /ALTER TABLE `widgets` ADD CONSTRAINT `UQ_widgets_code` UNIQUE \(`code`\);/);
  assert.equal(splitSqlStatements(parseMigrationSections(file).preflight).length, 2);

  // Adding @unique on an already-existing column DOES emit duplicate preflight SQL.
  const existingUniqueModel = parseSchemaText(`
    model Widget {
      id   INT @id
      sku  VARCHAR(64) @unique
      @@map("widgets")
    }
  `, 'mysql');
  const existingUniqueOps = await generateDiff(
    existingUniqueModel,
    ['widgets'],
    async () => [
      { columnName: 'id', dataType: 'int', isNullable: false, isPrimaryKey: true, isIdentity: false, provider: 'mysql' },
      { columnName: 'sku', dataType: 'varchar', maxLength: 64, isNullable: false, isPrimaryKey: false, isIdentity: false, provider: 'mysql' },
    ],
    async () => ({ indexes: [], uniqueConstraints: [] }),
    [],
    undefined,
    'mysql',
    'an5_ci',
  );
  const existingAddUq = existingUniqueOps.find((op) => op.type === 'ADD_UNIQUE' && op.column === 'sku');
  assert.ok(existingAddUq);
  assert.equal((existingAddUq.preflightSql || []).length, 1);
  assert.match(existingAddUq.preflightSql[0], /WHERE `sku` IS NOT NULL[\s\S]*GROUP BY `sku`[\s\S]*HAVING COUNT\(\*\) > 1/);

  const down = buildDownMigrationSql(ops, 'mysql');
  assert.match(down, /DROP INDEX `IX_widgets_name` ON `widgets`/);
  assert.match(down, /ALTER TABLE `widgets` DROP INDEX `UQ_widgets_code`/);
  assert.match(down, /ALTER TABLE `widgets` DROP COLUMN `code`/);
  assert.match(down, /ALTER TABLE `widgets` MODIFY COLUMN `name` VARCHAR\(200\) NULL/);
  assert.doesNotMatch(down, /DROP CONSTRAINT/);

  // Stale managed artifacts emit commented DROP statements valid for MySQL.
  const staleOps = [];
  const staleModel = parseSchemaText('model W {\n  id INT @id\n  @@map("widgets")\n}\n', 'mysql');
  const diffWithStale = await generateDiff(
    staleModel,
    ['widgets'],
    async () => [{ columnName: 'id', dataType: 'int', isNullable: false, isPrimaryKey: true, isIdentity: true, provider: 'mysql' }],
    async () => ({ indexes: ['IX_widgets_old'], uniqueConstraints: ['UQ_widgets_old'] }),
    [],
    undefined,
    'mysql',
    'an5_ci',
  );
  const dropIdx = diffWithStale.find((op) => op.type === 'DROP_INDEX');
  const dropUq = diffWithStale.find((op) => op.type === 'DROP_UNIQUE');
  assert.equal(dropIdx.sql, '-- DROP INDEX `IX_widgets_old` ON `widgets`');
  assert.equal(dropUq.sql, '-- ALTER TABLE `widgets` DROP INDEX `UQ_widgets_old`');
  assert.equal(staleOps.length, 0);
});

test('MySQL ALTER_COLUMN preserves @default and autoincrement() in MODIFY COLUMN', () => {
  const [model] = parseSchemaText(`
    model Item {
      id    BIGINT @id @default(autoincrement())
      label VARCHAR(120) @default("draft")
    }
  `, 'mysql');
  const ops = [];
  generateColumnDiff(
    model,
    [
      { columnName: 'id', dataType: 'int', isNullable: false, isPrimaryKey: true, isIdentity: true, provider: 'mysql' },
      { columnName: 'label', dataType: 'varchar', maxLength: 60, isNullable: false, isPrimaryKey: false, isIdentity: false, provider: 'mysql' },
    ],
    ops,
    'mysql',
  );
  assert.equal(ops[0].sql, 'ALTER TABLE `items` MODIFY COLUMN `id` BIGINT NOT NULL AUTO_INCREMENT');
  assert.equal(ops[1].sql, "ALTER TABLE `items` MODIFY COLUMN `label` VARCHAR(120) NOT NULL DEFAULT 'draft'");
});

test('MySQL view diff ignores MySQL catalog VIEW_DEFINITION canonicalization while detecting real edits', async () => {
  const schema = parseSchemaText(`
    model Widget {
      id     INT         @id
      sku    VARCHAR(64)
      active BOOLEAN     @default(true)
      @@map("widgets")
    }

    view ActiveWidget {
      id  INT
      sku VARCHAR(64)
      @@map("active_widgets")
      @@sql("SELECT id, sku FROM widgets WHERE active = 1")
    }
  `, 'mysql');

  const unchanged = await generateDiff(
    schema,
    ['widgets'],
    async () => [
      { columnName: 'id', dataType: 'int', isNullable: false, isPrimaryKey: true, isIdentity: false, provider: 'mysql' },
      { columnName: 'sku', dataType: 'varchar', maxLength: 64, isNullable: false, isPrimaryKey: false, isIdentity: false, provider: 'mysql' },
      { columnName: 'active', dataType: 'tinyint', columnType: 'tinyint(1)', isNullable: false, isPrimaryKey: false, isIdentity: false, provider: 'mysql' },
    ],
    async () => ({ indexes: [], uniqueConstraints: [] }),
    ['active_widgets'],
    async () =>
      'select `an5_ci`.`widgets`.`id` AS `id`,`an5_ci`.`widgets`.`sku` AS `sku` from `an5_ci`.`widgets` where (`an5_ci`.`widgets`.`active` = 1)',
    'mysql',
    'an5_ci',
  );
  assert.equal(unchanged.some((op) => op.type === 'CREATE_VIEW'), false);

  const changed = await generateDiff(
    schema,
    ['widgets'],
    async () => [
      { columnName: 'id', dataType: 'int', isNullable: false, isPrimaryKey: true, isIdentity: false, provider: 'mysql' },
      { columnName: 'sku', dataType: 'varchar', maxLength: 64, isNullable: false, isPrimaryKey: false, isIdentity: false, provider: 'mysql' },
      { columnName: 'active', dataType: 'tinyint', columnType: 'tinyint(1)', isNullable: false, isPrimaryKey: false, isIdentity: false, provider: 'mysql' },
    ],
    async () => ({ indexes: [], uniqueConstraints: [] }),
    ['active_widgets'],
    async () =>
      'select `an5_ci`.`widgets`.`id` AS `id`,`an5_ci`.`widgets`.`sku` AS `sku` from `an5_ci`.`widgets` where (`an5_ci`.`widgets`.`active` = 0)',
    'mysql',
    'an5_ci',
  );
  assert.equal(changed.some((op) => op.type === 'CREATE_VIEW'), true);
});

test('MySQL allowDestructive emits executable DROP statements in safe order', async () => {
  const schema = parseSchemaText(`
    model Widget {
      id INT @id
      @@map("widgets")
    }
  `, 'mysql');

  const ops = await generateDiff(
    schema,
    ['widgets', 'legacy_widgets'],
    async () => [
      { columnName: 'id', dataType: 'int', isNullable: false, isPrimaryKey: true, isIdentity: false, provider: 'mysql' },
      { columnName: 'old_col', dataType: 'varchar', maxLength: 64, isNullable: true, isPrimaryKey: false, isIdentity: false, provider: 'mysql' },
    ],
    async () => ({ indexes: ['IX_widgets_old'], uniqueConstraints: ['UQ_widgets_old'] }),
    ['legacy_view'],
    async () => 'SELECT id FROM legacy_widgets',
    'mysql',
    'an5_ci',
    { allowDestructive: true },
  );

  assert.deepEqual(
    ops.map((op) => op.type),
    ['DROP_INDEX', 'DROP_UNIQUE', 'DROP_COLUMN', 'DROP_VIEW', 'DROP_TABLE'],
  );
  assert.equal(ops[0].sql, 'DROP INDEX `IX_widgets_old` ON `widgets`');
  assert.equal(ops[1].sql, 'ALTER TABLE `widgets` DROP INDEX `UQ_widgets_old`');
  assert.equal(ops[2].sql, 'ALTER TABLE `widgets` DROP COLUMN `old_col`');
  assert.equal(ops[3].sql, 'DROP VIEW IF EXISTS `legacy_view`');
  assert.equal(ops[4].sql, 'DROP TABLE `legacy_widgets`');
});

test('MySQL preflight helpers cover TEXT narrowing, VARBINARY shrinking, required ADD_COLUMN, and composite UNIQUE constraints', () => {
  const textChecks = buildAlterColumnPreflightSql('widgets', 'bio', 'TEXT', 'VARCHAR(120)', false, false, 'mysql');
  assert.equal(textChecks.length, 1);
  assert.match(textChecks[0], /char_length\(`bio`\) > 120/);

  const binChecks = buildAlterColumnPreflightSql('widgets', 'payload', 'VARBINARY(256)', 'VARBINARY(64)', false, false, 'mysql');
  assert.equal(binChecks.length, 1);
  assert.match(binChecks[0], /octet_length\(`payload`\) > 64/);

  const addRequired = buildAddColumnPreflightSql('widgets', {
    name: 'owner_id',
    sqlType: 'INT',
    isOptional: false,
    isId: false,
    isUnique: false,
  }, 'mysql');
  assert.equal(addRequired.length, 1);
  assert.match(addRequired[0], /EXISTS \(SELECT 1 FROM `widgets`\)/);

  const addOptionalUnique = buildAddColumnPreflightSql('widgets', {
    name: 'code',
    sqlType: 'VARCHAR(32)',
    isOptional: true,
    isId: false,
    isUnique: true,
  }, 'mysql');
  assert.deepEqual(addOptionalUnique, []);

  const compositeUnique = buildUniqueConstraintPreflightSql('widgets', ['tenant_id', 'slug'], 'mysql');
  assert.equal(compositeUnique.length, 1);
  assert.match(compositeUnique[0], /WHERE `tenant_id` IS NOT NULL AND `slug` IS NOT NULL[\s\S]*GROUP BY `tenant_id`, `slug`[\s\S]*HAVING COUNT\(\*\) > 1/);
  assert.doesNotMatch(compositeUnique[0], /COUNT_BIG|THROW|DO \$\$/);
});
