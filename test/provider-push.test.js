/**
 * db:push, per provider.
 *
 * What matters is that each provider gets SQL it understands, and that SQL Server
 * gets exactly what it got before the dialect layer existed — a project already
 * pushed to SQL Server must not see its DDL change underneath it.
 *
 * The two bugs these tests pin down are ones the old single-dialect code had:
 * `ALTER TABLE ... ADD` appended NULL to a *required* column (the inner `else` was
 * unreachable), and `@default(autoincrement())` was emitted as
 * `INT DEFAULT IDENTITY(1,1)`, which SQL Server rejects — identity is a property of
 * the column type, not a default value.
 *
 * Run: node --test test/provider-push.test.js
 */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const distSrc = path.join(__dirname, '..', 'dist', 'generator', 'src');
assert.ok(fs.existsSync(path.join(distSrc, 'dialect.js')), `Expected built dialect at ${distSrc}`);

const { dialectFor, defaultClause, normalizeViewSql } = require(path.join(distSrc, 'dialect.js'));

const column = (over = {}) => ({
  name: 'email',
  sqlType: 'NVARCHAR(255)',
  isId: false,
  isUnique: false,
  isOptional: false,
  ...over,
});

// ─── Quoting ─────────────────────────────────────────────────────────────────

test('identifiers are quoted the way each provider expects', () => {
  assert.equal(dialectFor('mssql').quote('email'), '[email]');
  assert.equal(dialectFor('sqlite').quote('email'), '[email]');
  assert.equal(dialectFor('postgres').quote('email'), '"email"');
  assert.equal(dialectFor('mysql').quote('email'), '`email`');
  // An embedded quote is doubled, not dropped.
  assert.equal(dialectFor('mssql').quote('we]ird'), '[we]]ird]');
  assert.equal(dialectFor('postgres').quote('we"ird'), '"we""ird"');
  assert.equal(dialectFor('mysql').quote('we`ird'), '`we``ird`');
  // Already-quoted input is not double-quoted.
  assert.equal(dialectFor('mssql').quote('[email]'), '[email]');
  assert.equal(dialectFor('postgres').quote('"email"'), '"email"');
});

test('a schema-qualified table keeps its prefix, an empty one drops it', () => {
  assert.equal(dialectFor('mssql').quoteTable('dbo.widgets'), '[dbo].[widgets]');
  assert.equal(dialectFor('postgres').quoteTable('main.widgets'), '"main"."widgets"');
  assert.equal(dialectFor('mysql').quoteTable('app.widgets'), '`app`.`widgets`');
  // `@@schema("")` for a database with no schemas.
  assert.equal(dialectFor('sqlite').quoteTable('widgets'), '[widgets]');
});

// ─── Existence checks ───────────────────────────────────────────────────────

test('each provider asks its own catalog whether the table exists', () => {
  assert.equal(
    dialectFor('mssql').tableExists('dbo.widgets'),
    "SELECT name FROM sys.tables WHERE object_id = OBJECT_ID('dbo.widgets')",
  );
  // An unqualified PostgreSQL name is looked for in current_schema(): search_path
  // decides where CREATE puts it, and that is usually not `public`.
  assert.equal(
    dialectFor('postgres').tableExists('widgets'),
    "SELECT tablename FROM pg_tables WHERE schemaname = current_schema() AND tablename = 'widgets'",
  );
  assert.equal(
    dialectFor('postgres').tableExists('main.widgets'),
    "SELECT tablename FROM pg_tables WHERE schemaname = 'main' AND tablename = 'widgets'",
  );
  assert.equal(
    dialectFor('mysql').tableExists('widgets'),
    "SELECT table_name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'widgets'",
  );
  assert.equal(
    dialectFor('sqlite').tableExists('widgets'),
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'widgets'",
  );
});

test('column and index lookups use the provider catalog', () => {
  assert.equal(
    dialectFor('mssql').columnExists('dbo.widgets', 'email'),
    "SELECT name FROM sys.columns WHERE object_id = OBJECT_ID('dbo.widgets') AND name = 'email'",
  );
  assert.match(dialectFor('postgres').columnExists('widgets', 'email'), /information_schema\.columns/);
  assert.match(dialectFor('mysql').columnExists('widgets', 'email'), /information_schema\.columns/);
  assert.equal(
    dialectFor('sqlite').columnExists('widgets', 'email'),
    "SELECT name FROM pragma_table_info('widgets') WHERE name = 'email'",
  );

  assert.match(dialectFor('mssql').indexExists('dbo.widgets', 'IX_w_email'), /sys\.indexes/);
  assert.match(dialectFor('postgres').indexExists('widgets', 'IX_w_email'), /pg_indexes/);
  assert.match(dialectFor('mysql').indexExists('widgets', 'IX_w_email'), /information_schema\.statistics/);
  assert.match(dialectFor('sqlite').indexExists('widgets', 'IX_w_email'), /sqlite_master/);

  assert.match(dialectFor('mssql').uniqueConstraintExists('dbo.widgets', 'UQ_w'), /type = 'UQ'/);
  assert.match(dialectFor('postgres').uniqueConstraintExists('widgets', 'UQ_w'), /pg_constraint/);
  assert.match(dialectFor('mysql').uniqueConstraintExists('widgets', 'UQ_w'), /table_constraints/);
  // SQLite has no named constraints, so the index catalog answers instead.
  assert.equal(dialectFor('sqlite').supportsNamedUniqueConstraint, false);
  assert.equal(
    dialectFor('sqlite').uniqueConstraintExists('widgets', 'UQ_w'),
    dialectFor('sqlite').indexExists('widgets', 'UQ_w'),
  );
});

test('an apostrophe in a name cannot break out of the literal', () => {
  assert.equal(
    dialectFor('sqlite').tableExists("o'brien"),
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'o''brien'",
  );
  assert.equal(
    dialectFor('mssql').columnExists('dbo.widgets', "o'brien"),
    "SELECT name FROM sys.columns WHERE object_id = OBJECT_ID('dbo.widgets') AND name = 'o''brien'",
  );
});

// ─── Column definitions: SQL Server must not change ─────────────────────────

test('SQL Server column definitions are what db:push already produced', () => {
  const mssql = dialectFor('mssql');
  assert.equal(mssql.columnDefinition(column()), '[email] NVARCHAR(255) NOT NULL');
  assert.equal(
    mssql.columnDefinition(column({ isId: true })),
    '[email] NVARCHAR(255) PRIMARY KEY',
  );
  assert.equal(
    mssql.columnDefinition(column({ isUnique: true })),
    '[email] NVARCHAR(255) NOT NULL UNIQUE',
  );
  assert.equal(
    mssql.columnDefinition(column({ isOptional: true })),
    '[email] NVARCHAR(255)',
  );
  // A default does not imply NOT NULL: the old code skipped the keyword whenever a
  // default was present, so `createdAt DATETIME2 @default(now())` created a
  // *nullable* column and a row could still leave it empty.
  assert.equal(
    mssql.columnDefinition(column({ defaultExpr: 'now()' })),
    '[email] NVARCHAR(255) NOT NULL DEFAULT CURRENT_TIMESTAMP',
  );
  assert.equal(mssql.addColumn('[dbo].[widgets]', column()), 'ALTER TABLE [dbo].[widgets] ADD [email] NVARCHAR(255) NOT NULL');
});

test('a required column is NOT NULL when added, which it was not before', () => {
  // The old code appended NULL to a required column: the branch meant to emit
  // NOT NULL sat behind `else` of a condition that was already known.
  for (const provider of ['mssql', 'postgres', 'mysql', 'sqlite']) {
    assert.match(
      dialectFor(provider).addColumn(dialectFor(provider).quoteTable('widgets'), column()),
      / NOT NULL$/,
      `${provider} should add a required column as NOT NULL`,
    );
  }
  for (const provider of ['mssql', 'postgres', 'mysql', 'sqlite']) {
    assert.doesNotMatch(
      dialectFor(provider).addColumn(dialectFor(provider).quoteTable('widgets'), column()),
      /(?<!NOT) NULL$/,
      `${provider} must not end an ADD COLUMN with a bare NULL`,
    );
  }
  assert.doesNotMatch(
    dialectFor('sqlite').addColumn('[widgets]', column({ isOptional: true })),
    /NOT NULL/,
    'an optional column stays nullable',
  );
});

test('autoincrement is an identity on the column type, not a default value', () => {
  // `INT DEFAULT IDENTITY(1,1)` is not valid T-SQL.
  assert.equal(
    dialectFor('mssql').columnDefinition(column({ name: 'id', sqlType: 'INT', isId: true, defaultExpr: 'autoincrement()' })),
    '[id] INT IDENTITY(1,1) PRIMARY KEY',
  );
  assert.equal(defaultClause('autoincrement()', 'mssql'), '');
  assert.equal(
    dialectFor('postgres').columnDefinition(column({ name: 'id', sqlType: 'INTEGER', isId: true, defaultExpr: 'autoincrement()' })),
    '"id" INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY',
  );
  // No NOT NULL: a primary key is already NOT NULL, and spelling it out is noise.
  assert.match(
    dialectFor('mysql').columnDefinition(column({ name: 'id', sqlType: 'INT', isId: true, defaultExpr: 'autoincrement()' })),
    /^`id` INT AUTO_INCREMENT PRIMARY KEY$/,
  );
  assert.equal(
    dialectFor('sqlite').columnDefinition(column({ name: 'id', sqlType: 'INTEGER', isId: true, defaultExpr: 'autoincrement()' })),
    '[id] INTEGER PRIMARY KEY AUTOINCREMENT',
  );
});

test('SQLite refuses an auto-increment it cannot do', () => {
  const sqlite = dialectFor('sqlite');
  assert.throws(
    () => sqlite.columnDefinition(column({ name: 'id', sqlType: 'BIGINT', isId: true, defaultExpr: 'autoincrement()' })),
    /needs the type INTEGER/,
  );
  assert.throws(
    () => sqlite.columnDefinition(column({ name: 'id', sqlType: 'INTEGER', defaultExpr: 'autoincrement()' })),
    /needs @id/,
  );
});

// ─── Defaults ────────────────────────────────────────────────────────────────

test('uuid() becomes the provider default function, or nothing where there is none', () => {
  assert.equal(defaultClause('uuid()', 'mssql'), 'DEFAULT NEWID()');
  assert.equal(defaultClause('cuid()', 'mssql'), 'DEFAULT NEWID()');
  assert.equal(defaultClause('uuid()', 'postgres'), 'DEFAULT gen_random_uuid()');
  assert.equal(defaultClause('uuid()', 'mysql'), 'DEFAULT (UUID())');
  // SQLite has no default functions; the adapter fills a string key in instead.
  assert.equal(defaultClause('uuid()', 'sqlite'), '');
  assert.equal(dialectFor('sqlite').columnDefinition(column({ isId: true, defaultExpr: 'uuid()' })), '[email] NVARCHAR(255) PRIMARY KEY');
});

test('now(), booleans and literals are carried over', () => {
  for (const provider of ['mssql', 'postgres', 'mysql', 'sqlite']) {
    assert.equal(defaultClause('now()', provider), 'DEFAULT CURRENT_TIMESTAMP', provider);
    assert.equal(defaultClause('true', provider), provider === 'postgres' ? 'DEFAULT TRUE' : 'DEFAULT 1', provider);
    assert.equal(defaultClause('false', provider), provider === 'postgres' ? 'DEFAULT FALSE' : 'DEFAULT 0', provider);
    assert.equal(defaultClause('"draft"', provider), "DEFAULT 'draft'", provider);
  }
  assert.equal(defaultClause(undefined, 'mssql'), '');
  assert.equal(defaultClause('', 'mssql'), '');
});

// ─── Statements ──────────────────────────────────────────────────────────────

test('CREATE TABLE and CREATE INDEX keep their shape across providers', () => {
  const postgres = dialectFor('postgres');
  assert.equal(
    postgres.createTable('"widgets"', ['"id" INTEGER PRIMARY KEY', '"email" VARCHAR(255) NOT NULL UNIQUE']),
    'CREATE TABLE "widgets" (\n  "id" INTEGER PRIMARY KEY,\n  "email" VARCHAR(255) NOT NULL UNIQUE\n)',
  );
  assert.equal(postgres.createIndex('"IX_w_email"', '"widgets"', ['"email"']), 'CREATE INDEX "IX_w_email" ON "widgets" ("email")');
  assert.equal(postgres.addUniqueConstraint('"UQ_w"', '"widgets"', ['"a"', '"b"']), 'ALTER TABLE "widgets" ADD CONSTRAINT "UQ_w" UNIQUE ("a", "b")');

  const mysql = dialectFor('mysql');
  assert.equal(mysql.createIndex('`IX_w_email`', '`widgets`', ['`email`']), 'CREATE INDEX `IX_w_email` ON `widgets` (`email`)');
  assert.equal(mysql.createUniqueIndex('`UQ_w`', '`widgets`', ['`a`']), 'CREATE UNIQUE INDEX `UQ_w` ON `widgets` (`a`)');

  const sqlite = dialectFor('sqlite');
  assert.equal(sqlite.createUniqueIndex('[UQ_w]', '[widgets]', ['[a]', '[b]']), 'CREATE UNIQUE INDEX [UQ_w] ON [widgets] ([a], [b])');
});

test('@@index include, filter and options reach the providers that support them', () => {
  // db:migrate already emitted these for SQL Server; db:push used to drop them, so
  // a pushed database was left without the covering/partial index the schema asked
  // for. Each provider gets the subset of the clause its engine understands.
  const options = {
    includeFields: ['[email]'],
    filter: '[age] > 0',
    options: 'FILLFACTOR = 90, ONLINE = ON',
  };
  assert.equal(
    dialectFor('mssql').createIndex('[IX_w]', '[widgets]', ['[age]'], options),
    'CREATE INDEX [IX_w] ON [widgets] ([age]) INCLUDE ([email]) WHERE [age] > 0 WITH (FILLFACTOR = 90, ONLINE = ON)',
  );
  assert.equal(
    dialectFor('postgres').createIndex('"IX_w"', '"widgets"', ['"age"'], {
      includeFields: ['"email"'],
      filter: 'age > 0',
      options: 'FILLFACTOR = 90',
    }),
    'CREATE INDEX "IX_w" ON "widgets" ("age") INCLUDE ("email") WHERE age > 0',
  );
  // SQLite has partial indexes but no covering indexes or WITH options.
  assert.equal(
    dialectFor('sqlite').createIndex('[IX_w]', '[widgets]', ['[age]'], { includeFields: ['[email]'], filter: 'age > 0' }),
    'CREATE INDEX [IX_w] ON [widgets] ([age]) WHERE age > 0',
  );
  // MySQL has neither, so the base index is still created rather than failing.
  assert.equal(
    dialectFor('mysql').createIndex('`IX_w`', '`widgets`', ['`age`'], options),
    'CREATE INDEX `IX_w` ON `widgets` (`age`)',
  );
});

// ─── Views ───────────────────────────────────────────────────────────────────

test('each provider creates a view with the syntax it owns', () => {
  assert.equal(
    dialectFor('mssql').createView('[dbo].[active_widgets]', 'SELECT id FROM widgets'),
    'CREATE OR ALTER VIEW [dbo].[active_widgets] AS\nSELECT id FROM widgets',
  );
  assert.equal(
    dialectFor('postgres').createView('"active_widgets"', 'SELECT id FROM widgets'),
    'CREATE OR REPLACE VIEW "active_widgets" AS\nSELECT id FROM widgets',
  );
  assert.equal(
    dialectFor('mysql').createView('`active_widgets`', 'SELECT id FROM widgets'),
    'CREATE OR REPLACE VIEW `active_widgets` AS\nSELECT id FROM widgets',
  );
  // SQLite has neither CREATE OR REPLACE nor OR ALTER, so push drops first.
  assert.equal(
    dialectFor('sqlite').createView('[active_widgets]', 'SELECT id FROM widgets'),
    'CREATE VIEW [active_widgets] AS\nSELECT id FROM widgets',
  );
  assert.equal(dialectFor('sqlite').dropView('[active_widgets]'), 'DROP VIEW IF EXISTS [active_widgets]');
  assert.equal(dialectFor('sqlite').supportsCreateOrReplaceView, false);
  for (const provider of ['mssql', 'postgres', 'mysql']) {
    assert.equal(dialectFor(provider).supportsCreateOrReplaceView, true, provider);
  }
  // A trailing semicolon would otherwise be followed by the batch separator.
  assert.equal(dialectFor('mssql').createView('[v]', 'SELECT 1;'), 'CREATE OR ALTER VIEW [v] AS\nSELECT 1');
  // A definition pasted from a catalog keeps its own header; only the schema's
  // name may appear in the statement push sends.
  assert.equal(
    dialectFor('mssql').createView('[v]', 'CREATE VIEW [other] AS SELECT 1;'),
    'CREATE OR ALTER VIEW [v] AS\nSELECT 1',
  );
});

test('view lookups use each provider catalog and compare normalized definitions', () => {
  assert.equal(
    dialectFor('mssql').viewExists('dbo.active_widgets'),
    "SELECT name FROM sys.views WHERE object_id = OBJECT_ID('dbo.active_widgets')",
  );
  assert.match(dialectFor('mssql').viewDefinition('dbo.active_widgets'), /OBJECT_DEFINITION/);
  assert.match(dialectFor('postgres').viewExists('widgets'), /pg_views/);
  assert.match(dialectFor('postgres').viewDefinition('widgets'), /pg_views/);
  assert.match(dialectFor('mysql').viewExists('widgets'), /information_schema\.views/);
  assert.match(dialectFor('mysql').viewDefinition('widgets'), /view_definition/);
  assert.equal(
    dialectFor('sqlite').viewExists('active_widgets'),
    "SELECT name FROM sqlite_master WHERE type = 'view' AND name = 'active_widgets'",
  );
  assert.match(dialectFor('sqlite').viewDefinition('active_widgets'), /type = 'view'/);

  // A catalog may return the full statement; the schema keeps only the SELECT.
  assert.equal(
    normalizeViewSql('CREATE VIEW [active_widgets] AS\n  SELECT id FROM widgets;'),
    normalizeViewSql('select   id   from widgets'),
  );
  assert.equal(
    normalizeViewSql(
      'select `an5_ci`.`widgets`.`id` AS `id`,`an5_ci`.`widgets`.`sku` AS `sku` from `an5_ci`.`widgets` where ((`an5_ci`.`widgets`.`active` = 1) and (`an5_ci`.`widgets`.`sku` is not null))',
      'an5_ci',
    ),
    normalizeViewSql('SELECT id, sku FROM widgets WHERE active = 1 AND sku IS NOT NULL', 'an5_ci'),
  );
  assert.equal(
    normalizeViewSql(
      'select `an5_ci`.`widgets`.`id` AS `id` from `an5_ci`.`widgets` where (((`an5_ci`.`widgets`.`a` = 1) or (`an5_ci`.`widgets`.`b` = 2)) and (`an5_ci`.`widgets`.`c` = 3))',
      'an5_ci',
    ),
    normalizeViewSql('SELECT id FROM widgets WHERE (a = 1 OR b = 2) AND c = 3', 'an5_ci'),
  );
  assert.notEqual(
    normalizeViewSql('CREATE VIEW [v] AS SELECT id FROM widgets'),
    normalizeViewSql('SELECT id FROM widgets WHERE active = 1'),
  );
  assert.notEqual(
    normalizeViewSql('SELECT id AS widget_id FROM widgets WHERE active = 1', 'an5_ci'),
    normalizeViewSql('SELECT id AS other_id FROM widgets WHERE active = 1', 'an5_ci'),
  );
  assert.notEqual(
    normalizeViewSql("SELECT id FROM widgets WHERE status = 'Active'"),
    normalizeViewSql("SELECT id FROM widgets WHERE status = 'active'"),
  );
  assert.notEqual(
    normalizeViewSql('SELECT id FROM widgets WHERE NOT (active = 1)'),
    normalizeViewSql('SELECT id FROM widgets WHERE NOT active = 1'),
  );
});

// ─── Google Sheets ───────────────────────────────────────────────────────────

test('Google Sheets refuses DDL instead of sending SQL it cannot run', () => {
  const sheets = dialectFor('googlesheets');
  assert.equal(sheets.supportsDdl, false);
  for (const provider of ['mssql', 'postgres', 'mysql', 'sqlite']) {
    assert.equal(dialectFor(provider).supportsDdl, true, provider);
  }
});

// ─── Every provider answers everything push asks of it ───────────────────────

test('every provider implements the whole dialect surface', () => {
  const asked = [
    'quote', 'quoteTable', 'tableExists', 'viewExists', 'viewDefinition', 'columnExists',
    'uniqueConstraintExists', 'indexExists', 'columnDefinition', 'createTable',
    'createView', 'dropView', 'createIndex', 'createUniqueIndex', 'addColumn',
    'addUniqueConstraint',
  ];
  for (const provider of ['mssql', 'postgres', 'mysql', 'sqlite', 'googlesheets']) {
    const dialect = dialectFor(provider);
    for (const name of asked) {
      assert.equal(typeof dialect[name], 'function', `${provider} is missing ${name}`);
    }
    assert.equal(typeof dialect.supportsCreateOrReplaceView, 'boolean', `${provider} is missing supportsCreateOrReplaceView`);
  }
});

// ─── Regressions found while reviewing the dialect layer ─────────────────────

test('an unqualified PostgreSQL table is looked for where CREATE puts it', () => {
  // search_path = "$user", public by default, so an unqualified CREATE lands in the
  // role's schema. Looking only in `public` meant the table was never found and
  // every push re-issued CREATE TABLE, failing with "relation already exists".
  const postgres = dialectFor('postgres');
  assert.match(postgres.tableExists('widgets'), /schemaname = current_schema\(\)/);
  assert.equal(postgres.quoteTable('widgets'), '"widgets"');
  assert.match(postgres.columnExists('widgets', 'email'), /table_schema = current_schema\(\)/);
  assert.match(postgres.indexExists('widgets', 'IX_w_email'), /schemaname = current_schema\(\)/);
  assert.match(postgres.uniqueConstraintExists('widgets', 'UQ_w'), /nspname = current_schema\(\)/);
  // An explicit schema is still honoured.
  assert.match(postgres.tableExists('main.widgets'), /schemaname = 'main'/);
});

test('an unqualified MySQL table is looked for in the connected database', () => {
  const mysql = dialectFor('mysql');
  assert.match(mysql.tableExists('widgets'), /table_schema = DATABASE\(\)/);
  assert.match(mysql.tableExists('app.widgets'), /table_schema = 'app'/);
});

test('the SQLite autoincrement check looks at the whole type, not its base', () => {
  // `INTEGER(8)` has the base name INTEGER but is not an INTEGER PRIMARY KEY to
  // SQLite; letting it through only moved the message to the driver.
  assert.throws(
    () => dialectFor('sqlite').columnDefinition(column({ name: 'id', sqlType: 'INTEGER(8)', isId: true, defaultExpr: 'autoincrement()' })),
    /needs the type INTEGER/,
  );
});

test('SQLite and MySQL drop inline UNIQUE from ADD COLUMN so it is added separately', () => {
  // Verified against SQLite ("Cannot add a UNIQUE column") and MySQL 8.4
  // (syntax error on inline `CONSTRAINT <name> UNIQUE`). Both add the unique
  // separately instead of losing it or failing DDL.
  assert.equal(dialectFor('sqlite').supportsUniqueInlineOnAddColumn, false);
  assert.equal(dialectFor('sqlite').addColumn('[widgets]', column({ isUnique: true })), 'ALTER TABLE [widgets] ADD [email] NVARCHAR(255) NOT NULL');
  assert.equal(dialectFor('mysql').supportsUniqueInlineOnAddColumn, false);
  assert.equal(dialectFor('mysql').addColumn('`widgets`', column({ isUnique: true })), 'ALTER TABLE `widgets` ADD `email` NVARCHAR(255) NOT NULL');
  for (const provider of ['mssql', 'postgres']) {
    assert.equal(dialectFor(provider).supportsUniqueInlineOnAddColumn, true, provider);
    assert.match(dialectFor(provider).addColumn(dialectFor(provider).quoteTable('widgets'), column({ isUnique: true })), /UNIQUE$/, provider);
  }
});

test('a PostgreSQL TIMETZ spelled out is a type it has', () => {
  const { resolveFieldType } = require(path.join(distSrc, 'field-types.js'));
  assert.equal(resolveFieldType('TIME WITH TIME ZONE', 'postgres').ts, 'Date');
  assert.equal(resolveFieldType('TIME WITHOUT TIME ZONE', 'postgres').ts, 'Date');
});

test('the default schema is never forced, on any provider', () => {
  // Forcing `dbo` made SQL Server push miss the table it had created itself, and made
  // SQLite fail with "unknown database [dbo]".
  const { defaultSchemaFor, qualifiedTableName, parsePushSchema } = require(path.join(distSrc, 'push-schema.js'));
  for (const provider of ['mssql', 'postgres', 'mysql', 'sqlite']) {
    assert.equal(defaultSchemaFor(provider), '', provider);
  }
  const { models } = parsePushSchema('model Widget {\n  id VARCHAR(8) @id\n}', 'sqlite');
  assert.equal(qualifiedTableName(models[0]), 'widgets');
  assert.equal(models[0].declaredSchema, undefined);
  // An explicit schema is still used, and a `dbo` one is reported where it cannot work.
  const explicit = parsePushSchema('model Widget {\n  @@schema("main")\n  id VARCHAR(8) @id\n}', 'postgres');
  assert.equal(qualifiedTableName(explicit.models[0]), 'main.widgets');
  const wrong = parsePushSchema('model Widget {\n  @@schema("dbo")\n  id VARCHAR(8) @id\n}', 'sqlite');
  assert.match(wrong.issues[0].message, /schema "dbo" does not exist/);
});

test('a mapped @@unique or @@index is not silently dropped', () => {
  const { parsePushSchema } = require(path.join(distSrc, 'push-schema.js'));
  const { models, issues } = parsePushSchema(
    `model Widget {
       id       VARCHAR(8)  @id
       tenantId VARCHAR(8)
       email    VARCHAR(255)
       age      INT
       @@unique([tenantId, email], map: "UQ_widgets")
       @@index([age], filter: "age > 0")
     }`,
    'mssql',
  );
  assert.deepEqual(issues, []);
  assert.deepEqual(models[0].compoundUniques.map((d) => d.fields), [['tenantId', 'email']]);
  assert.deepEqual(models[0].indexes.map((d) => d.fields), [['age']]);
});

test('db:push and db:migrate name an artifact the same way', () => {
  // If the two invented different names for the same directive, push would create
  // one constraint and the next migration would keep trying to add the other.
  const { parsePushSchema, directiveName } = require(path.join(distSrc, 'push-schema.js'));
  const { parseSchemaText } = require(path.join(__dirname, '..', 'dist', 'migration-core.js'));
  const schema = `model Widget {
     id       VARCHAR(8)  @id
     tenantId VARCHAR(8)
     email    VARCHAR(255)
     age      INT
     @@unique([tenantId, email], map: "UQ_widgets_tenant_email")
     @@index([age], map: "IX_widgets_age")
     @@index([tenantId])
   }`;

  const push = parsePushSchema(schema, 'mssql').models[0];
  const migrate = parseSchemaText(schema, 'mssql')[0];

  assert.deepEqual(
    push.compoundUniques.map((d, i) => directiveName(d, 'widgets', 'compound', i)),
    migrate.compoundUniques.map((c) => c.name),
  );
  // The unnamed index gets the derived name in both, so push's artifact is the one
  // the diff recognises as managed.
  assert.deepEqual(
    push.indexes.map((d, i) => directiveName(d, 'widgets', 'index', i)),
    ['IX_widgets_age', 'IX_widgets_tenantId'],
  );
  assert.equal(migrate.indexes[1].name, undefined, 'unnamed in the schema, derived by both');
});

test('SQL Server push still looks for an unqualified table, as before', () => {
  assert.equal(
    dialectFor('mssql').tableExists('widgets'),
    "SELECT name FROM sys.tables WHERE object_id = OBJECT_ID('widgets')",
  );
  assert.equal(dialectFor('mssql').quoteTable('widgets'), '[widgets]');
});

test('a connection string is read the same way whatever its case', () => {
  const { detectProvider } = require(path.join(distSrc, 'config.js'));
  assert.equal(detectProvider('MySQL://root@localhost/db'), 'mysql');
  assert.equal(detectProvider('SQLITE://./app.db'), 'sqlite');
  assert.equal(detectProvider('./data/app.sqlite3'), 'sqlite');
  assert.equal(dialectFor(detectProvider('./data/app.sqlite3')).provider, 'sqlite');
});

test('SQLite is detected the same way the adapter detects it', () => {
  const { detectProvider } = require(path.join(distSrc, 'config.js'));
  // An in-memory database has no suffix and no path, and `sqlite:name` is the
  // adapter's SQLite prefix even without a `.db` extension. Missing either made
  // the ORM validate the schema against SQL Server while the adapter ran SQLite.
  for (const connection of [':memory:', 'sqlite::memory:', 'sqlite:app', 'sqlite://']) {
    assert.equal(detectProvider(connection), 'sqlite', connection);
  }
});

test('push names an inline unique the way db:migrate expects', () => {
  const { parsePushSchema } = require(path.join(distSrc, 'push-schema.js'));
  const { models, issues } = parsePushSchema(
    `model Widget {
       id    VARCHAR(8)   @id
       email NVARCHAR(255) @unique(map: "UQ_app_widgets_email")
       code  NVARCHAR(8)  @unique
     }`,
    'mssql',
  );
  assert.deepEqual(issues, []);

  const dialect = dialectFor('mssql');
  assert.equal(
    dialect.columnDefinition(models[0].fields[1]),
    '[email] NVARCHAR(255) NOT NULL CONSTRAINT [UQ_app_widgets_email] UNIQUE',
  );
  assert.equal(
    dialect.columnDefinition(models[0].fields[2]),
    '[code] NVARCHAR(8) NOT NULL CONSTRAINT [UQ_widgets_code] UNIQUE',
  );
  assert.equal(
    dialect.addColumn('[widgets]', models[0].fields[2]),
    'ALTER TABLE [widgets] ADD [code] NVARCHAR(8) NOT NULL CONSTRAINT [UQ_widgets_code] UNIQUE',
  );
});

test('MySQL push emits table-level named uniques and separate ADD CONSTRAINT on alter', async () => {
  const { parsePushSchema } = require(path.join(distSrc, 'push-schema.js'));
  const { applySchema } = require(path.join(distSrc, 'push-apply.js'));
  const { models, issues } = parsePushSchema(
    `model Widget {
       id    INT         @id @default(autoincrement())
       email VARCHAR(255) @unique(map: "UQ_widgets_email")
       code  VARCHAR(32)  @unique
     }`,
    'mysql',
  );
  assert.deepEqual(issues, []);

  const mysql = dialectFor('mysql');
  assert.equal(mysql.supportsUniqueInlineOnAddColumn, false);
  assert.doesNotMatch(mysql.columnDefinition(models[0].fields[1]), /CONSTRAINT/);
  assert.doesNotMatch(mysql.addColumn('`widgets`', models[0].fields[2]), /CONSTRAINT|UNIQUE/);

  const executed = [];
  const createRes = await applySchema(models, mysql, {
    query: async () => [],
    execute: async (sql) => { executed.push(sql); },
    log: () => {},
  });
  assert.equal(createRes.tablesCreated, 1);
  assert.match(executed[0], /CREATE TABLE `widgets`/);
  assert.match(executed[0], /CONSTRAINT `UQ_widgets_email` UNIQUE \(`email`\)/);
  assert.match(executed[0], /CONSTRAINT `UQ_widgets_code` UNIQUE \(`code`\)/);
  assert.doesNotMatch(executed[0], /NOT NULL CONSTRAINT/);

  const alterSql = [];
  const alterRes = await applySchema(models, mysql, {
    query: async (sql) => {
      if (/information_schema\.tables/.test(sql)) return [{ table_name: 'widgets' }];
      if (/column_name = 'code'/.test(sql)) return [];
      if (/information_schema\.table_constraints/.test(sql)) return [];
      return [{ ok: 1 }];
    },
    execute: async (sql) => { alterSql.push(sql); },
    log: () => {},
  });
  assert.equal(alterRes.columnsAdded, 1);
  assert.equal(alterRes.uniqueConstraintsAdded, 1);
  assert.equal(alterSql[0], 'ALTER TABLE `widgets` ADD `code` VARCHAR(32) NOT NULL');
  assert.equal(alterSql[1], 'ALTER TABLE `widgets` ADD CONSTRAINT `UQ_widgets_code` UNIQUE (`code`)');
});

test('no provider emits T-SQL syntax it does not own', () => {
  for (const provider of ['postgres', 'mysql', 'sqlite']) {
    const sql = [
      dialectFor(provider).tableExists('widgets'),
      dialectFor(provider).columnExists('widgets', 'email'),
      dialectFor(provider).indexExists('widgets', 'IX_w_email'),
      dialectFor(provider).createTable(dialectFor(provider).quoteTable('widgets'), ['c INTEGER']),
      dialectFor(provider).addColumn(dialectFor(provider).quoteTable('widgets'), column()),
    ].join('\n');
    assert.doesNotMatch(sql, /sys\.|OBJECT_ID|NOLOCK|IDENTITY\(1,1\)|TOP \(/i, provider);
  }
});

test('parsePushOptions handles dry-run, preview, no-snapshot and rejects unknown flags', () => {
  const { parsePushOptions } = require(path.join(distSrc, 'push-apply.js'));
  assert.deepEqual(parsePushOptions([]), { dryRun: false, skipSnapshot: false });
  assert.deepEqual(parsePushOptions(['--dry-run']), { dryRun: true, skipSnapshot: false });
  assert.deepEqual(parsePushOptions(['--preview', '--no-snapshot']), { dryRun: true, skipSnapshot: true });
  assert.throws(
    () => parsePushOptions(['--allow-destructive']),
    /Unknown option "--allow-destructive"/,
  );
});

test('applySchema dry-run does not emit duplicate compound unique ALTER statements on named-constraint dialects', async () => {
  const { parsePushSchema } = require(path.join(distSrc, 'push-schema.js'));
  const { applySchema } = require(path.join(distSrc, 'push-apply.js'));

  const sqlTypeByProvider = {
    mssql: 'NVARCHAR(64)',
    postgres: 'VARCHAR(64)',
    mysql: 'VARCHAR(64)',
    sqlite: 'VARCHAR(64)',
  };

  for (const provider of ['mssql', 'postgres', 'mysql', 'sqlite']) {
    const typeName = sqlTypeByProvider[provider];
    const { models, issues } = parsePushSchema(
      `model Membership {
         id       ${typeName} @id
         tenantId ${typeName}
         email    ${typeName}
         @@map("memberships")
         @@unique([tenantId, email], map: "UQ_memberships_tenant_email")
       }`,
      provider,
    );
    assert.deepEqual(issues, [], provider);

    const executed = [];
    // Simulate --dry-run where execute records DDL without mutating the database,
    // so subsequent catalog queries still see an empty database.
    const res = await applySchema(models, dialectFor(provider), {
      query: async () => [],
      execute: async (sql) => { executed.push(sql); },
      log: () => {},
    });

    assert.equal(res.tablesCreated, 1, provider);
    assert.equal(res.tablesAltered, 0, provider);
    if (provider === 'sqlite') {
      assert.equal(executed.length, 2, provider);
      assert.match(executed[0], /^CREATE TABLE \[memberships\]/);
      assert.match(executed[1], /^CREATE UNIQUE INDEX \[UQ_memberships_tenant_email\]/);
      assert.equal(res.uniqueConstraintsAdded, 1, provider);
    } else {
      assert.equal(executed.length, 1, `${provider} should only emit CREATE TABLE: ${executed.join(' | ')}`);
      assert.match(executed[0], /CREATE TABLE/);
      assert.match(executed[0], /UNIQUE/);
      assert.equal(res.uniqueConstraintsAdded, 0, provider);
    }
  }
});

test('applySchema increments tablesAltered only when an existing table actually changes', async () => {
  const { parsePushSchema } = require(path.join(distSrc, 'push-schema.js'));
  const { applySchema } = require(path.join(distSrc, 'push-apply.js'));
  const { models, issues } = parsePushSchema(
    `model Widget {
       id    INTEGER     @id
       email VARCHAR(64)
     }`,
    'sqlite',
  );
  assert.deepEqual(issues, []);

  const noopRes = await applySchema(models, dialectFor('sqlite'), {
    query: async () => [{ name: 'present' }],
    execute: async () => {
      throw new Error('should not execute DDL when table and columns exist');
    },
    log: () => {},
  });
  assert.equal(noopRes.tablesCreated, 0);
  assert.equal(noopRes.tablesAltered, 0);

  const alteredSql = [];
  const alterRes = await applySchema(models, dialectFor('sqlite'), {
    query: async (sql) => {
      if (/sqlite_master/.test(sql)) return [{ name: 'widgets' }];
      if (/name = 'id'/.test(sql)) return [{ name: 'id' }];
      return [];
    },
    execute: async (sql) => { alteredSql.push(sql); },
    log: () => {},
  });
  assert.equal(alterRes.columnsAdded, 1);
  assert.equal(alterRes.tablesAltered, 1);
  assert.equal(alteredSql.length, 1);
});

test('Postgres db:push preserves dotted quoted identifiers and projects schemaName for views', () => {
  const pg = dialectFor('postgres');
  assert.equal(pg.quoteTable('"my.schema"."events.v2"'), '"my.schema"."events.v2"');
  assert.equal(pg.quoteTable('"events.v2"'), '"events.v2"');
  assert.match(pg.tableExists('"my.schema"."events.v2"'), /schemaname = 'my\.schema' AND tablename = 'events\.v2'/);
  assert.match(pg.columnExists('"my.schema"."events.v2"', 'payload'), /table_schema = 'my\.schema' AND table_name = 'events\.v2'/);
  assert.match(pg.viewDefinition('analytics.active_users'), /SELECT definition, schemaname AS "schemaName" FROM pg_views WHERE schemaname = 'analytics'/);
  assert.equal(pg.extensionExists('vector'), "SELECT extname FROM pg_extension WHERE extname = 'vector'");
  assert.equal(pg.createExtension('vector'), 'CREATE EXTENSION IF NOT EXISTS "vector"');
});

test('applySchema enables pgvector before creating PostgreSQL tables with VECTOR columns and skips when installed', async () => {
  const { parsePushSchema } = require(path.join(distSrc, 'push-schema.js'));
  const { applySchema } = require(path.join(distSrc, 'push-apply.js'));
  const { models, issues } = parsePushSchema(
    `model DocumentChunk {
       id        TEXT         @id @default(uuid())
       embedding VECTOR(1536)
     }`,
    'postgres',
  );
  assert.deepEqual(issues, []);

  const missingExtExecuted = [];
  await applySchema(models, dialectFor('postgres'), {
    query: async () => [],
    execute: async (sql) => { missingExtExecuted.push(sql); },
    log: () => {},
  });
  assert.equal(missingExtExecuted[0], 'CREATE EXTENSION IF NOT EXISTS "vector"');
  assert.match(missingExtExecuted[1], /^CREATE TABLE "documentchunks"/);

  const presentExtExecuted = [];
  await applySchema(models, dialectFor('postgres'), {
    query: async (sql) => (/pg_extension/.test(sql) ? [{ extname: 'vector' }] : []),
    execute: async (sql) => { presentExtExecuted.push(sql); },
    log: () => {},
  });
  assert.equal(presentExtExecuted.length, 1);
  assert.match(presentExtExecuted[0], /^CREATE TABLE "documentchunks"/);
});