/**
 * an5Orm Generator Regression Tests
 *
 * Runs the real parser and generators (from `dist/`) against a temporary
 * directory and checks the output — unlike `generator.test.js`, which only reads
 * the sibling project's pre-generated files and is therefore skipped whenever
 * `an5Client` is absent.
 *
 * Each test answers a bug that actually happened:
 *   1. A `python.metadataFile` named anything but `an5_metadata.py` made the
 *      generated client import the wrong module and break at runtime.
 *   2. `@@schema("")` was ignored by the parser so the model kept `dbo`; combined
 *      with `[${schema}].[${table}]` hardcoded in six places, every dialect got
 *      `[dbo]` and SQLite failed with `no such table: dbo.<table>`.
 *   3. `INTEGER`/`BOOLEAN`/`BLOB` were missing from the type table and so were
 *      parsed as a relation to a model named `INTEGER` instead of a column. The
 *      valid types are per provider now: `SQLITE_SCHEMA` is parsed with the
 *      `sqlite` provider, and the same schema under `mssql` has to fail.
 *
 * Run: node test/generator-regressions.test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const distSrc = path.join(__dirname, '..', 'dist', 'generator', 'src');
const { SchemaParser } = require(path.join(distSrc, 'parser.js'));
const { PythonGenerator } = require(path.join(distSrc, 'python-generator.js'));
const { MetadataGenerator } = require(path.join(distSrc, 'metadata-generator.js'));
const { CodeGenerator } = require(path.join(distSrc, 'code-generator.js'));
const { JavaGenerator } = require(path.join(distSrc, 'java-generator.js'));
const { KotlinGenerator } = require(path.join(distSrc, 'kotlin-generator.js'));
const { SwiftGenerator } = require(path.join(distSrc, 'swift-generator.js'));
const { GolangGenerator } = require(path.join(distSrc, 'golang-generator.js'));
const { DotnetGenerator } = require(path.join(distSrc, 'dotnet-generator.js'));
const { RustGenerator } = require(path.join(distSrc, 'rust-generator.js'));
const { bracketedTableName, dottedTableName } = require(path.join(distSrc, 'types.js'));

let passed = 0;
let failed = 0;
const queue = [];

function test(name, fn) {
  queue.push([name, fn]);
}

async function run() {
  for (const [name, fn] of queue) {
    try {
      await fn();
      passed++;
      console.log(`  ✓ ${name}`);
    } catch (err) {
      failed++;
      console.log(`  ✗ ${name}`);
      console.log(`    ${err.message}`);
    }
  }
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-gen-reg-'));

function writeSchema(name, body) {
  const dir = path.join(tmpRoot, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'schema.an5'), body, 'utf8');
  return dir;
}

/** Inserts `@@schema(...)` before every `@@map` — the replace must be global,
 *  a plain string `String.replace` would only patch the first model. */
function withSchema(body, schema) {
  return body.replace(/^ {2}@@map/gm, `  @@schema("${schema}")\n  @@map`);
}

function withEmptySchema(body) {
  return withSchema(body, '');
}

/** The helper defaults to the `sqlite` provider because `SQLITE_SCHEMA` is a
 *  SQLite schema — the allowed types depend on the provider, there is no shared
 *  list any more. */
function parse(name, body, provider = 'sqlite') {
  return new SchemaParser(writeSchema(name, body), provider).parse();
}

const SQLITE_SCHEMA = `
model CatalogType {
  id        NVARCHAR(64)  @id @default(uuid())
  key       NVARCHAR(64)  @unique
  nameVi    NVARCHAR(255)
  @@map("CatalogType")
}

model Catalog {
  id            NVARCHAR(64)  @id @default(uuid())
  catalogTypeId NVARCHAR(64)
  key           NVARCHAR(255)
  position      INTEGER
  enabled       BOOLEAN
  payload       BLOB?
  type          CatalogType   @relation(fields: [catalogTypeId], references: [id])
  @@map("Catalog")
}
`;

/**
 * A schema whose types every provider here accepts, for the table-name assertions —
 * SQLITE_SCHEMA uses INTEGER/BOOLEAN/BLOB, which SQL Server does not have.
 */
const PORTABLE_SCHEMA = `
model CatalogType {
  id   VARCHAR(64)  @id
  name VARCHAR(255)
  @@map("CatalogType")
}
`;

console.log('\n─── Regressions ───');

// ─── 1. Metadata module name follows the configuration ────────────────────────

test("the python client imports the configured metadata file name", async () => {
  const models = await parse('custom-name', SQLITE_SCHEMA);
  const outDir = path.join(tmpRoot, 'custom-name-out');
  new PythonGenerator(path.join(outDir, 'an5Metadata.py')).generate(models);

  const client = fs.readFileSync(path.join(outDir, 'an5_client.py'), 'utf8');
  assert.ok(
    client.includes('from an5Metadata import CONTRACT_VERSION, MODEL_TO_TABLE'),
    `the client must import an5Metadata, got:\n${client.split('\n').slice(0, 20).join('\n')}`
  );
  assert.ok(!/from\s+\.?(an5_metadata)\b/.test(client), 'no reference to an5_metadata may remain');

  // The real file has to exist, otherwise the import breaks anyway.
  assert.ok(fs.existsSync(path.join(outDir, 'an5Metadata.py')), 'must write the file under the configured name');

  const init = fs.readFileSync(path.join(outDir, '__init__.py'), 'utf8');
  assert.ok(init.includes('from .an5Metadata import'), '__init__ must follow the configured name too');
});

test("the default metadata name is still an5_metadata", async () => {
  const models = await parse('default-name', SQLITE_SCHEMA);
  const outDir = path.join(tmpRoot, 'default-name-out');
  new PythonGenerator(path.join(outDir, 'an5_metadata.py')).generate(models);
  const client = fs.readFileSync(path.join(outDir, 'an5_client.py'), 'utf8');
  assert.ok(client.includes('from an5_metadata import'), 'the old behaviour stands when the name is the default');
});

// ─── 2. An empty schema gets no prefix ────────────────────────────────────────

test("@@schema(\"\") generates a table name with no schema prefix", async () => {
  const models = await parse('empty-schema', withEmptySchema(SQLITE_SCHEMA));
  assertEq(models[0].schemaName, '', 'the schema must be empty, not dbo');

  const outDir = path.join(tmpRoot, 'empty-schema-out');
  new PythonGenerator(path.join(outDir, 'an5_metadata.py')).generate(models);
  const meta = fs.readFileSync(path.join(outDir, 'an5_metadata.py'), 'utf8');
  // A SQLite project gets the bare name: the adapters quote it per dialect, and the
  // brackets are SQL Server syntax.
  assertIncludes(meta, '"CatalogType"');
  assert.ok(!meta.includes('[dbo]'), `no [dbo] may remain:\n${meta.split('\n').slice(0, 10).join('\n')}`);
  assert.ok(!meta.includes('[].'), 'must not generate [].[table]');
});

test("@@schema(\"\") drops the prefix on SQL Server too", async () => {
  const models = await parse('empty-schema-mssql', withEmptySchema(PORTABLE_SCHEMA), 'mssql');
  assertEq(models[0].schemaName, '');
  assertEq(bracketedTableName(models[0]), '[CatalogType]');
});

test("the default schema is SQL Server's alone", async () => {
  // An existing SQL Server schema must generate byte-identical output.
  const mssql = await parse('default-schema', PORTABLE_SCHEMA, 'mssql');
  assertEq(mssql[0].schemaName, 'dbo');
  assertEq(mssql[0].tableName, 'CatalogType');
  assertEq(bracketedTableName(mssql[0]), '[dbo].[CatalogType]');
  assertEq(dottedTableName(mssql[0]), 'dbo.CatalogType');

  // SQLite has no schemas, so it never invents one. This was the "no such table:
  // dbo.<table>" that made every SQLite query fail until the adapters learned to
  // strip the prefix.
  const sqlite = await parse('default-schema-sqlite', SQLITE_SCHEMA, 'sqlite');
  assertEq(sqlite[0].schemaName, '');
  assertEq(bracketedTableName(sqlite[0]), 'CatalogType');
  assertEq(dottedTableName(sqlite[0]), 'CatalogType');
});

test("@@schema(\"main\") still keeps the prefix", async () => {
  const mssql = await parse('named-schema', withSchema(PORTABLE_SCHEMA, 'main'), 'mssql');
  assertEq(mssql[0].schemaName, 'main');
  assertEq(bracketedTableName(mssql[0]), '[main].[CatalogType]');
  assertEq(dottedTableName(mssql[0]), 'main.CatalogType');

  // Elsewhere the schema is a plain prefix on the name, which the adapters quote.
  const sqlite = await parse('named-schema-sqlite', withSchema(PORTABLE_SCHEMA, 'main'), 'sqlite');
  assertEq(bracketedTableName(sqlite[0]), 'main.CatalogType');
  assertEq(dottedTableName(sqlite[0]), 'main.CatalogType');
});

test("bracketedTableName/dottedTableName drop the prefix when the schema is empty", async () => {
  const model = { name: 'T', tableName: 'ts', schemaName: '', fields: [], relations: [] };
  assertEq(bracketedTableName(model), '[ts]');
  assertEq(dottedTableName(model), 'ts');
});

test("TypeScript metadata preserves a custom primary key separately from foreign keys", async () => {
  const dir = writeSchema('custom-primary-key', `model Item {
  ownerId TEXT
  key TEXT @id @default(uuid())
  @@schema("")
}`);
  const models = await new SchemaParser(dir, 'sqlite').parse();
  const outFile = path.join(dir, 'metadata.ts');
  new MetadataGenerator(outFile, '').generate(models);
  const content = fs.readFileSync(outFile, 'utf8');
  assert.ok(/key: \{[^}]*isId: true/.test(content), 'custom primary key is identified');
  assert.ok(!/ownerId: \{[^}]*isId: true/.test(content), 'foreign key is not identified as primary');
});

test("the TypeScript metadata has no [dbo] left when the schema is empty", async () => {
  const models = await parse('ts-empty-schema', withEmptySchema(SQLITE_SCHEMA));
  const outFile = path.join(tmpRoot, 'ts-out', 'an5Metadata.ts');
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  new MetadataGenerator(outFile, '').generate(models);
  const meta = fs.readFileSync(outFile, 'utf8');
  assert.ok(!meta.includes('[dbo]'), 'the TS metadata must not keep [dbo]');
  assertIncludes(meta, '"CatalogType"');
});

// ─── 3. SQLite types are not parsed as relations ───────────────────────────────

test("INTEGER/BOOLEAN/BLOB are plain columns, not relations", async () => {
  const models = await parse('sqlite-types', SQLITE_SCHEMA);
  const catalog = models.find((m) => m.name === 'Catalog');

  assertEq(catalog.relations.length, 1, 'only `type` is a relation');
  assertEq(catalog.relations[0].name, 'type');

  const byName = Object.fromEntries(catalog.fields.map((f) => [f.name, f]));
  for (const name of ['position', 'enabled', 'payload']) {
    assert.ok(byName[name], `${name} must be a field, not a relation`);
  }
  assertEq(byName.position.type, 'number');
  assertEq(byName.enabled.type, 'boolean');
  assertEq(byName.payload.type, 'Buffer');
});

test("an upper-case model name is still a relation and is unaffected", async () => {
  const models = await parse('still-relation', SQLITE_SCHEMA);
  const catalog = models.find((m) => m.name === 'Catalog');
  assertEq(catalog.relations[0].type, 'CatalogType');
  assertEq(catalog.relations[0].foreignKey, 'catalogTypeId');
  assertEq(catalog.relations[0].localKey, 'id');
});

test("a type from another provider is reported instead of silently generating code", async () => {
  let error;
  try {
    await parse('wrong-provider', SQLITE_SCHEMA, 'mssql');
  } catch (err) {
    error = err;
  }
  assertEq(error.name, 'FieldTypeError');
  assertEq(error.provider, 'mssql');
  // `position`, `enabled` and `payload` use types that only SQLite has.
  assertEq(error.issues.length, 3, `every bad field must be reported: ${JSON.stringify(error.issues)}`);
  assert.deepStrictEqual(
    error.issues.map((issue) => issue.path),
    ['Catalog.position', 'Catalog.enabled', 'Catalog.payload']
  );
  assertIncludes(error.issues[0].message, 'unknown type "INTEGER" for SQL Server');
});

test("the generated TypeScript model keeps the resolver's type, not `any`", async () => {
  // `normalizeType` is fed `Field.type`, which the parser has already turned into a
  // TypeScript type. Its SQL keyword table lists none of `number[] | string`,
  // `Buffer` or `number | bigint`, so all three used to reach the client as `any`
  // and a vector or byte column lost its type without any warning.
  const outDir = path.join(tmpRoot, 'ts-out');
  const models = await parse(
    'ts-types',
    `
model Asset {
  id        NVARCHAR(64) @id @default(uuid())
  embedding VECTOR(3)
  payload   BLOB
  views     BIGINT
  @@map("assets")
}
`,
  );
  new CodeGenerator(path.join(outDir, 'typescript')).generate(models);
  const generated = fs.readFileSync(path.join(outDir, 'typescript', 'Asset.ts'), 'utf8');
  assertIncludes(generated, 'embedding: number[] | string;');
  assertIncludes(generated, 'payload: Buffer;');
  assertIncludes(generated, 'views: number | bigint;');
  assert.ok(!/^\s*(embedding|payload|views): any/m.test(generated), 'no column may fall back to any');
});

test("a view block generates read-only TypeScript types and metadata", async () => {
  const outDir = path.join(tmpRoot, 'ts-view');
  const models = await parse('view-ts', `
model Widget {
  id   NVARCHAR(64) @id
  name NVARCHAR(80)
  @@map("widgets")
}

view WidgetLabel {
  id   NVARCHAR(64)
  name NVARCHAR(80)
  @@map("widget_labels")
  @@sql("SELECT id, name FROM widgets")
}
`);

  const view = models.find((model) => model.name === 'WidgetLabel');
  assertEq(view.isView, true);
  assertEq(view.viewSql, 'SELECT id, name FROM widgets');
  assertEq(view.relations.length, 0);

  new CodeGenerator(path.join(outDir, 'typescript')).generate(models);
  const generated = fs.readFileSync(path.join(outDir, 'typescript', 'WidgetLabel.ts'), 'utf8');
  assertIncludes(generated, 'WidgetLabelViewClient = ViewClient<');
  assert.ok(!generated.includes('CreateInput'), 'a view must not expose a create input');
  assert.ok(!generated.includes('UpdateInput'), 'a view must not expose an update input');
  assert.ok(!generated.includes('TableClient'), 'a view must not be typed as a writable table');

  const index = fs.readFileSync(path.join(outDir, 'typescript', 'index.ts'), 'utf8');
  assertIncludes(index, 'WidgetLabel!: WidgetLabelTypes.WidgetLabelViewClient;');

  const metaFile = path.join(outDir, 'view-metadata.ts');
  new MetadataGenerator(metaFile, '').generate(models);
  const meta = fs.readFileSync(metaFile, 'utf8');
  assertIncludes(meta, 'WidgetLabel: "widget_labels"');
});

test("a view without @@sql is rejected by the generator parser", async () => {
  let error;
  try {
    await parse('view-missing-sql', 'view Broken {\n  id NVARCHAR(64)\n}');
  } catch (err) {
    error = err;
  }
  assert.ok(error, 'the parser must reject a view without @@sql');
  assertIncludes(error.message, '@@sql');
});

test("the generated Python client reads a view through its ViewClient", async () => {
  const outDir = path.join(tmpRoot, 'py-view');
  const models = await parse('py-view', `
model Widget {
  id   NVARCHAR(64) @id
  name NVARCHAR(80)
  @@map("widgets")
}

view WidgetLabel {
  id   NVARCHAR(64)
  name NVARCHAR(80)
  @@map("widget_labels")
  @@sql("SELECT id, name FROM widgets")
}
`);

  new PythonGenerator(path.join(outDir, 'an5_metadata.py')).generate(models);
  const client = fs.readFileSync(path.join(outDir, 'an5_client.py'), 'utf8');
  assertIncludes(client, 'ViewClient');
  assertIncludes(client, 'self.adapter.view("WidgetLabel")');
  assert.ok(
    !client.includes('AdapterTableClient(self.adapter, "WidgetLabel")'),
    'a view must not be wired to the writable table client',
  );
  const viewInit = fs.readFileSync(path.join(outDir, '__init__.py'), 'utf8');
  assert.ok(
    !viewInit.includes('WidgetLabelCreateInput'),
    'a view must not import missing CreateInput from an5_orm_types',
  );
  assertIncludes(viewInit, 'WidgetLabelAggregateHavingInput, WidgetLabelGroupByArgs');

  const types = fs.readFileSync(path.join(outDir, 'an5_orm_types.py'), 'utf8');
  assert.ok(!types.includes('class WidgetLabelCreateInput'), 'a view must not expose a create input');
  assert.ok(!types.includes('class WidgetLabelUpdateInput'), 'a view must not expose an update input');
  assertIncludes(types, 'class WidgetLabelWhereInput');
});

test("the generated .NET client reads a view through its ViewClient", async () => {
  const outDir = path.join(tmpRoot, 'dotnet-view');
  const models = await parse('dotnet-view', `
model Widget {
  id   NVARCHAR(64) @id
  name NVARCHAR(80)
  @@map("widgets")
}

view WidgetLabel {
  id   NVARCHAR(64)
  name NVARCHAR(80)
  @@map("widget_labels")
  @@sql("SELECT id, name FROM widgets")
}
`, 'mssql');

  new DotnetGenerator(outDir).generate(models);

  const context = fs.readFileSync(path.join(outDir, 'An5DbContext.cs'), 'utf8');
  assertIncludes(context, 'public ViewClient<WidgetLabel> WidgetLabels => new ViewClient<WidgetLabel>');
  assertIncludes(context, 'public class ViewClient<T> where T : new()');
  // The read methods are delegated, not reimplemented.
  assertIncludes(context, '=> _table.FindMany(whereClause, parameters);');
  assertIncludes(context, '=> _table.Count(whereClause, parameters);');
  assertIncludes(context, '=> _table.VectorSearch(vector, take, whereClause, parameters, vectorField, distanceMetric);');

  const types = fs.readFileSync(path.join(outDir, 'An5OrmTypes.cs'), 'utf8');
  assert.ok(!types.includes('class WidgetLabelCreateInput'), 'a view must not expose a create input');
  assert.ok(!types.includes('class WidgetLabelUpdateInput'), 'a view must not expose an update input');
  assert.ok(!types.includes('class WidgetLabelDeleteManyArgs'), 'a view must not expose a delete input');
  assertIncludes(types, 'class WidgetLabelWhereInput');
  assertIncludes(types, 'class WidgetLabelAggregateHavingInput');
  assertIncludes(types, 'class WidgetLabelGroupByArgs');
  assertIncludes(context, '=> _table.GroupBy(args);');

  // ...but the view still has a table entity, because the rows are mapped to it.
  assertIncludes(context, 'new TableClient<Widget>');
  assert.ok(!context.includes('new TableClient<WidgetLabel>'), 'a view must not be wired to the writable table client');
});

test("the Go, Rust, Java, Kotlin and Swift clients read a view through a read-only client", async () => {
  const models = await parse('all-view-clients', `
model Widget {
  id   NVARCHAR(64) @id
  name NVARCHAR(80)
  @@map("widgets")
}

view WidgetLabel {
  id   NVARCHAR(64)
  name NVARCHAR(80)
  @@map("widget_labels")
  @@sql("SELECT id, name FROM widgets")
}
`, 'mssql');

  // Go: a distinct ViewClient with no write methods.
  const goDir = path.join(tmpRoot, 'go-view');
  new GolangGenerator(goDir).generate(models);
  const goClient = fs.readFileSync(path.join(goDir, 'client.go'), 'utf8');
  assertIncludes(goClient, 'WidgetLabels *ViewClient[WidgetLabel]');
  assertIncludes(goClient, 'NewViewClient[WidgetLabel](db, "dbo.widget_labels"');
  assertIncludes(goClient, 'type ViewClient[T any] struct');
  assert.ok(!goClient.includes('func (c *ViewClient[T]) Create'), 'a view client must not offer a write');
  const goModel = fs.readFileSync(path.join(goDir, 'WidgetLabel.go'), 'utf8');
  assert.ok(!goModel.includes('type WidgetLabelCreateInput'));
  assert.ok(!goModel.includes('type WidgetLabelDeleteManyArgs'));
  assertIncludes(goModel, 'type WidgetLabelWhereInput');
  assertIncludes(goModel, 'type WidgetLabelAggregateHavingInput');
  assertIncludes(goModel, 'type WidgetLabelGroupByArgs');

  // Rust: reads go through the runtime ViewClient; write methods and inputs stay out.
  const rustDir = path.join(tmpRoot, 'rust-view');
  new RustGenerator(rustDir).generate(models);
  const rustClient = fs.readFileSync(path.join(rustDir, 'src', 'client.rs'), 'utf8');
  assertIncludes(rustClient, 'self.db.adapter().view("WidgetLabel")');
  assertEq((rustClient.match(/pub async fn aggregate\(/g) || []).length, 2, 'both table and view get aggregate()');
  assertEq((rustClient.match(/pub async fn create\(/g) || []).length, 1, 'only the table gets create()');
  assertEq((rustClient.match(/pub async fn create_with_projections\(/g) || []).length, 1, 'only the table gets create_with_projections()');
  assertEq((rustClient.match(/pub async fn create_many\(/g) || []).length, 1, 'only the table gets create_many()');
  assertEq((rustClient.match(/pub async fn create_many_skip_duplicates\(/g) || []).length, 1, 'only the table gets create_many_skip_duplicates()');
  assertEq((rustClient.match(/pub async fn update\(/g) || []).length, 1, 'only the table gets update()');
  assertEq((rustClient.match(/pub async fn update_many\(/g) || []).length, 1, 'only the table gets update_many()');
  assertEq((rustClient.match(/pub async fn delete\(/g) || []).length, 1, 'only the table gets delete()');
  assertEq((rustClient.match(/pub async fn delete_many\(/g) || []).length, 1, 'only the table gets delete_many()');
  assertEq((rustClient.match(/pub async fn upsert\(/g) || []).length, 1, 'only the table gets upsert()');
  assertEq((rustClient.match(/pub async fn upsert_with_projections\(/g) || []).length, 1, 'only the table gets upsert_with_projections()');
  const rustModels = fs.readFileSync(path.join(rustDir, 'src', 'models.rs'), 'utf8');
  assert.ok(!rustModels.includes('pub struct WidgetLabelCreateInput'));
  assert.ok(!rustModels.includes('pub struct WidgetLabelUpdateInput'));
  assert.ok(!rustModels.includes('pub struct WidgetLabelUpdateArgs'));
  assert.ok(!rustModels.includes('pub struct WidgetLabelUpsertArgs'));
  assertIncludes(rustModels, 'pub struct WidgetLabelAggregateArgs');
  assertIncludes(rustModels, 'pub struct WidgetLabelAggregateHavingInput');
  assertIncludes(rustModels, 'pub struct WidgetLabelGroupByArgs');

  // Java: a separate typed ViewClient.
  const javaDir = path.join(tmpRoot, 'java-view');
  new JavaGenerator(javaDir).generate(models);
  const javaContext = fs.readFileSync(path.join(javaDir, 'An5DbContext.java'), 'utf8');
  assertIncludes(javaContext, 'private final ViewClient<WidgetLabel> widgetLabelClient;');
  assertIncludes(javaContext, 'this.widgetLabelClient = new ViewClient<WidgetLabel>(');
  assertIncludes(javaContext, 'adapter.view("WidgetLabel"), WidgetLabel::fromRow');
  assert.ok(!javaContext.includes('ModelClient<WidgetLabel>'), 'a view must not use the writable client');
  const javaView = fs.readFileSync(path.join(javaDir, 'ViewClient.java'), 'utf8');
  assert.ok(!javaView.includes('public T create('), 'a view client must not offer create');
  assertIncludes(javaView, 'public List<Map<String, Object>> groupBy(An5OrmTypes.GroupByBuilder group)');
  const javaViewTypes = fs.readFileSync(path.join(javaDir, 'An5OrmTypes.java'), 'utf8');
  assertIncludes(javaViewTypes, 'public static final class WidgetLabelAggregateHaving implements HavingBuilder');
  assertIncludes(javaViewTypes, 'public static final class WidgetLabelGroupBy implements GroupByBuilder');

  // Kotlin: the generated ViewClient wraps the runtime one.
  const kotlinDir = path.join(tmpRoot, 'kotlin-view');
  new KotlinGenerator(kotlinDir).generate(models);
  const kotlinDb = fs.readFileSync(path.join(kotlinDir, 'An5Db.kt'), 'utf8');
  assertIncludes(kotlinDb, 'val widgetLabel: ViewClient<WidgetLabel> =');
  assertIncludes(kotlinDb, 'ViewClient(an5.view("WidgetLabel"), WidgetLabel::fromRow)');
  assert.ok(!kotlinDb.includes('ModelClient(an5.table("WidgetLabel")'));
  assertIncludes(kotlinDb, 'fun groupBy(builder: An5Orm.GroupByBuilder): List<Row> = delegate.groupBy(builder.build())');
  const kotlinViewTypes = fs.readFileSync(path.join(kotlinDir, 'An5OrmTypes.kt'), 'utf8');
  assertIncludes(kotlinViewTypes, 'data class WidgetLabelAggregateHaving(');
  assertIncludes(kotlinViewTypes, 'class WidgetLabelGroupBy : GroupByBuilder');

  // Swift: SwiftPM sees the runtime's ViewClient, so the typed wrapper has another name.
  const swiftDir = path.join(tmpRoot, 'swift-view');
  new SwiftGenerator(swiftDir).generate(models);
  const swiftDb = fs.readFileSync(path.join(swiftDir, 'Sources', 'An5Client', 'An5Db.swift'), 'utf8');
  assertIncludes(swiftDb, 'public let widgetLabel: ViewModelClient<WidgetLabel>');
  assertIncludes(swiftDb, 'ViewModelClient(\n            view: adapter.view("WidgetLabel")');
  assert.ok(!swiftDb.includes('ModelClient(\n            table: adapter.table("WidgetLabel")'));
  assertIncludes(swiftDb, 'public func groupBy(_ builder: An5Orm.GroupByBuilder) throws -> [Row] { try client.groupBy(builder.build()) }');
  const swiftViewTypes = fs.readFileSync(path.join(swiftDir, 'Sources', 'An5Client', 'An5OrmTypes.swift'), 'utf8');
  assertIncludes(swiftViewTypes, 'public struct WidgetLabelAggregateHaving: HavingBuilder');
  assertIncludes(swiftViewTypes, 'public struct WidgetLabelGroupBy: GroupByBuilder');
});

test("a view cannot be the target of a relation", async () => {
  let error;
  try {
    await parse('view-relation', `
model User {
  id    NVARCHAR(64) @id
  label WidgetLabel
}

view WidgetLabel {
  id NVARCHAR(64)
  @@sql("SELECT id FROM widgets")
}
`);
  } catch (err) {
    error = err;
  }
  assert.ok(error, 'a relation to a view must be rejected');
  assertIncludes(error.issues?.[0]?.message ?? error.message, 'is a view and cannot be the target of a relation');
});

test("a view's SQL may span several lines in a triple-quoted string", async () => {
  const models = await parse('view-multiline', `
view WidgetLabel {
  id   NVARCHAR(64)
  name NVARCHAR(80)
  @@map("widget_labels")
  @@sql("""
    SELECT id, name
    FROM widgets
    WHERE name <> 'a)b'
  """)
}
`);

  const view = models.find((model) => model.name === 'WidgetLabel');
  assertEq(view.viewSql, "SELECT id, name\nFROM widgets\nWHERE name <> 'a)b'");
});

test("every generated client reads a VECTOR(n) column through its runtime codec", async () => {
  // A `VECTOR(n)` column stores float32 bytes on SQLite, so reading it means calling
  // the runtime's codec. Each of these generators once went its own way instead, and
  // each failure was invisible until a schema actually had a vector column:
  //   Java    re-parsed `[0.1, 0.2]` text, which a BLOB never matches
  //   Kotlin  had no vector case and read the column as a String
  //   Swift   called `An5Values.vector`, a symbol that exists in no runtime
  const outDir = path.join(tmpRoot, 'vector-read');
  const schema = `
model Asset {
  id        NVARCHAR(64) @id @default(uuid())
  embedding VECTOR(3)
  @@map("assets")
}
`;
  const models = await parse('vector-read', schema);

  const java = path.join(outDir, 'java');
  new JavaGenerator(java).generate(models);
  const javaValues = fs.readFileSync(path.join(java, 'An5Values.java'), 'utf8');
  assertIncludes(javaValues, 'SqliteVectors.decodeVector(value, 0)');

  const kotlin = path.join(outDir, 'kotlin');
  new KotlinGenerator(kotlin).generate(models);
  assertIncludes(fs.readFileSync(path.join(kotlin, 'Asset.kt'), 'utf8'), 'row.vectorOrNull("embedding")');

  const swift = path.join(outDir, 'swift');
  new SwiftGenerator(swift).generate(models);
  const swiftAsset = fs.readFileSync(path.join(swift, 'Sources', 'An5Client', 'Asset.swift'), 'utf8');
  assertIncludes(swiftAsset, 'row.vector("embedding")');
  // A nullable column whose property is non-optional generates `= nil` defaults for a
  // non-optional type, which does not compile.
  assertIncludes(swiftAsset, 'embedding: [Double]?');
  assertIncludes(swiftAsset, 'embedding: [Double]? = nil');
  assert.ok(!/embedding: \[Double\] = nil/.test(swiftAsset), 'an optional vector must stay optional');
  assert.ok(!/An5Values/.test(swiftAsset), 'no symbol from outside the runtime may be referenced');
});

test("the generated Go client stores a vector column as float32 bytes", async () => {
  // `database/sql` binds only a fixed set of types, so a `*[]float32` field reached
  // the driver as `unsupported type []float32`, and on the way back the column's bytes
  // were scanned straight into the slice. Both directions need the codec, and the
  // fallback scorer needs it too because the field is nullable and sits behind a pointer.
  const outDir = path.join(tmpRoot, 'go-vector');
  const models = await parse(
    'go-vector',
    `
model Asset {
  id        NVARCHAR(64) @id @default(uuid())
  embedding VECTOR(3)?
  @@map("assets")
}
`,
  );
  new GolangGenerator(outDir).generate(models);
  const client = fs.readFileSync(path.join(outDir, 'client.go'), 'utf8');

  // Written through the codec in both statements that bind a field value.
  assertEq((client.match(/encodeVectorArg\(fieldVal\.Interface\(\)\)/g) || []).length, 2, 'create and update');
  // Read back out of the bytes the column stores.
  assertIncludes(client, 'isVectorGoType(fieldVal.Type())');
  assertIncludes(client, 'setVectorField(fieldVal, decoded)');
  // Scored in memory when the database has no vector operator.
  assertIncludes(client, 'rowVec := vectorComponents(fieldVal)');
  // A pointer is how a nullable column is spelled, so the codec must unwrap it.
  assertIncludes(client, 'func vectorSliceType(t reflect.Type) reflect.Type');
  assertIncludes(client, 'for field.Kind() == reflect.Ptr {');

  const asset = fs.readFileSync(path.join(outDir, 'Asset.go'), 'utf8');
  assertIncludes(asset, 'Embedding *[]float32');
});

test("Python generator emits typed filter unions, BoolFilter.not_, relations, and updated docstrings", async () => {
  const outDir = path.join(tmpRoot, 'python-typed-filters');
  const models = await parse('python-typed-filters', `
model Author {
  id        NVARCHAR(64) @id @default(uuid())
  email     NVARCHAR(255) @unique
  isActive  BIT @default(true)
  createdAt DATETIME2 @default(now())
  posts     Post[]
  @@map("authors")
}

model Post {
  id        NVARCHAR(64) @id @default(uuid())
  authorId  NVARCHAR(64)
  title     NVARCHAR(255)
  author    Author @relation(fields: [authorId], references: [id])
  @@map("posts")
}
`, 'mssql');

  new PythonGenerator(path.join(outDir, 'an5_metadata.py')).generate(models);

  const types = fs.readFileSync(path.join(outDir, 'an5_orm_types.py'), 'utf8');
  assertIncludes(types, 'from typing import Dict, List, Optional, Any, Union');
  assertIncludes(types, 'class BoolFilter:');
  assertIncludes(types, '    mode: Optional[str] = None');
  assertIncludes(types, '    not_: Optional[bool] = None');
  assertIncludes(types, '    NOT: Optional[Union[\'AuthorWhereInput\', List[\'AuthorWhereInput\']]] = None');
  assertIncludes(types, '    email: Optional[Union[str, StringFilter]] = None');
  assertIncludes(types, '    is_active: Optional[Union[bool, BoolFilter]] = None');
  assertIncludes(types, '    created_at: Optional[Union[datetime, str, DateTimeFilter]] = None');
  assertIncludes(types, '    posts: Optional[Dict[str, Any]] = None');
  assertIncludes(types, 'class AuthorAggregateHavingInput:');
  assertIncludes(types, 'class AuthorGroupByArgs:');
  assertIncludes(types, 'class AuthorInclude:');
  assertIncludes(types, '    _an5_include: ClassVar[bool] = True');
  assertIncludes(types, "    posts: Optional[Union[bool, 'PostFindManyArgs', 'PostInclude', Dict[str, Any]]] = None");
  assertIncludes(types, 'class AuthorFindUniqueArgs:');
  assertIncludes(types, '    select: Optional[Union[List[str], Dict[str, Any]]] = None');
  assertIncludes(types, "    include: Optional[Union['AuthorInclude', Dict[str, Any]]] = None");
  assertIncludes(types, 'UserWhereInput(name=StringFilter(contains="John"))');

  const initPy = fs.readFileSync(path.join(outDir, '__init__.py'), 'utf8');
  assertIncludes(initPy, 'AuthorAggregateHavingInput, AuthorGroupByArgs');
  assertIncludes(initPy, 'AuthorInclude, AuthorFindManyArgs, AuthorFindFirstArgs, AuthorFindUniqueArgs');

  const client = fs.readFileSync(path.join(outDir, 'an5_client.py'), 'utf8');
  assertIncludes(client, 'snake_case aliases');
  assertIncludes(client, 'an5_orm_types');
});

test("Rust generator emits ListRelationFilter, RelationFilter, relation_map, and rename=in on in_list", async () => {
  const outDir = path.join(tmpRoot, 'rust-relations');
  const models = await parse('rust-relations', `
model Author {
  id    NVARCHAR(64) @id @default(uuid())
  email NVARCHAR(255) @unique
  posts Post[]
  @@map("authors")
}

model Post {
  id       NVARCHAR(64) @id @default(uuid())
  authorId NVARCHAR(64)
  title    NVARCHAR(255)
  author   Author @relation(fields: [authorId], references: [id])
  @@map("posts")
}
`, 'sqlite');

  new RustGenerator(outDir).generate(models);

  const filters = fs.readFileSync(path.join(outDir, 'src', 'filters.rs'), 'utf8');
  assertIncludes(filters, '#[serde(default, rename = "in", skip_serializing_if = "Vec::is_empty")]');
  assertIncludes(filters, 'pub mode: Option<String>,');
  assertIncludes(filters, 'pub not: Option<bool>,');
  assertIncludes(filters, 'pub in_list: Vec<DateTime<Utc>>,');
  assertIncludes(filters, 'pub not_in: Vec<DateTime<Utc>>,');
  assertIncludes(filters, 'pub struct ListRelationFilter<T>');
  assertIncludes(filters, 'pub struct RelationFilter<T>');

  const modelSrc = fs.readFileSync(path.join(outDir, 'src', 'models.rs'), 'utf8');
  assertIncludes(modelSrc, 'use std::collections::BTreeMap;');
  assertIncludes(modelSrc, 'pub count: Option<BTreeMap<String, i64>>,');
  assertIncludes(modelSrc, 'pub posts: Option<ListRelationFilter<PostWhereInput>>');
  assertIncludes(modelSrc, 'pub author: Option<RelationFilter<AuthorWhereInput>>');
  assertIncludes(modelSrc, 'pub include: Option<serde_json::Value>,');
  assertIncludes(modelSrc, 'pub struct AuthorFindUniqueArgs {\n    #[serde(default, skip_serializing_if = "Option::is_none")]\n    pub where_: Option<AuthorWhereInput>,\n    #[serde(default, skip_serializing_if = "Option::is_none")]\n    pub select: Option<Vec<String>>,\n    #[serde(default, skip_serializing_if = "Option::is_none")]\n    pub include: Option<serde_json::Value>,\n}');
  assertIncludes(modelSrc, 'pub struct AuthorAggregateArgs');
  assertIncludes(modelSrc, 'pub struct AuthorUpsertArgs');
  assertIncludes(modelSrc, 'pub struct AuthorCountAggregateFilter');
  assertIncludes(modelSrc, 'pub struct AuthorAggregateHavingInput');
  assertIncludes(modelSrc, 'pub struct AuthorGroupByArgs');

  const meta = fs.readFileSync(path.join(outDir, 'src', 'metadata.rs'), 'utf8');
  assertIncludes(meta, 'pub fn relation_map()');
  assertIncludes(meta, '("posts", "post", "many", "author_id", "id")');
  assertIncludes(meta, '("author", "author", "one", "author_id", "id")');

  const client = fs.readFileSync(path.join(outDir, 'src', 'client.rs'), 'utf8');
  assertIncludes(client, 'relation_map: relations');
  assertIncludes(client, 'DeleteArgs, DeleteManyArgs');
  assertIncludes(client, 'pub async fn aggregate(&self, args: &AuthorAggregateArgs)');
  assertIncludes(client, 'pub async fn create_with_projections(');
  assertIncludes(client, 'pub async fn create_many(&self, data: &[AuthorCreateInput])');
  assertIncludes(client, 'pub async fn create_many_skip_duplicates(&self, data: &[AuthorCreateInput]) -> Result<u64>');
  assertIncludes(client, 'pub async fn update_many(&self, args: &AuthorUpdateArgs)');
  assertIncludes(client, 'pub async fn delete(&self, args: &AuthorFindUniqueArgs) -> Result<Option<Author>>');
  assertIncludes(client, '.delete(&DeleteArgs {');
  assertIncludes(client, 'pub async fn delete_many(&self, args: &AuthorFindUniqueArgs)');
  assertIncludes(client, 'pub async fn upsert(&self, args: &AuthorUpsertArgs)');
  assertIncludes(client, 'pub async fn upsert_with_projections(');
  assertIncludes(client, 'pub async fn group_by(&self, args: &AuthorGroupByArgs)');
});

test("Swift generator emits ListRelationFilter, RelationFilter, relationType metadata, and NSNull equality", async () => {
  const outDir = path.join(tmpRoot, 'swift-relations');
  const models = await parse('swift-relations', `
model Author {
  id    NVARCHAR(64) @id @default(uuid())
  email NVARCHAR(255) @unique
  posts Post[]
  @@map("authors")
}

model Post {
  id       NVARCHAR(64) @id @default(uuid())
  authorId NVARCHAR(64)
  title    NVARCHAR(255)
  author   Author @relation(fields: [authorId], references: [id])
  @@map("posts")
}
`, 'sqlite');

  new SwiftGenerator(outDir).generate(models);

  const types = fs.readFileSync(path.join(outDir, 'Sources', 'An5Client', 'An5OrmTypes.swift'), 'utf8');
  assertIncludes(types, 'public protocol WhereBuilder');
  assertIncludes(types, 'public protocol HavingBuilder');
  assertIncludes(types, 'public protocol GroupByBuilder');
  assertIncludes(types, 'public struct StringFilter {\n        private var operators: Where = [:]\n\n        public init() {}');
  assertIncludes(types, 'public struct NumberFilter {\n        private var operators: Where = [:]\n\n        public init() {}');
  assertIncludes(types, 'public struct BoolFilter {\n        private var operators: Where = [:]\n\n        public init() {}');
  assertIncludes(types, 'public struct DateFilter {\n        private var operators: Where = [:]\n\n        public init() {}');
  assertIncludes(types, 'public static func inList(_ values: [String]) -> StringFilter');
  assertIncludes(types, 'public static func notInList(_ values: [String]) -> StringFilter');
  assertIncludes(types, 'public static func inList(_ values: [Double]) -> NumberFilter');
  assertIncludes(types, 'public static func notInList(_ values: [Double]) -> NumberFilter');
  assertIncludes(types, 'public func insensitive() -> StringFilter');
  assertIncludes(types, 'public struct ListRelationFilter<Target: WhereBuilder>');
  assertIncludes(types, 'public struct RelationFilter<Target: WhereBuilder>');
  assertIncludes(types, 'public struct AuthorWhere: WhereBuilder');
  assertIncludes(types, 'public var posts: ListRelationFilter<PostWhere>?');
  assertIncludes(types, 'public var author: RelationFilter<AuthorWhere>?');
  assertIncludes(types, 'public struct AuthorCountAggregateFilter');
  assertIncludes(types, 'public struct AuthorNumericAggregateFilter');
  assertIncludes(types, 'public struct AuthorScalarAggregateFilter');
  assertIncludes(types, 'public struct AuthorAggregateHaving: HavingBuilder');
  assertIncludes(types, 'public struct AuthorGroupBy: GroupByBuilder');
  assertIncludes(types, 'filter.operators["equals"] = value.map { $0 as Any } ?? NSNull()');

  const authorSwift = fs.readFileSync(path.join(outDir, 'Sources', 'An5Client', 'Author.swift'), 'utf8');
  assertIncludes(authorSwift, 'public var count: [String: Int]? = nil');
  assertIncludes(authorSwift, 'self.count = row.relationCounts');

  const dbSwift = fs.readFileSync(path.join(outDir, 'Sources', 'An5Client', 'An5Db.swift'), 'utf8');
  assertIncludes(dbSwift, 'public func groupBy(_ builder: An5Orm.GroupByBuilder) throws -> [Row] { try table.groupBy(builder.build()) }');
  assertIncludes(dbSwift, 'public func findUnique(_ query: Query) throws -> T? { try table.findUnique(query).map { read($0) } }');
  assertIncludes(dbSwift, 'public func findUnique(filter: Where, _ query: Query) throws -> T? { try table.findUnique(filter: filter, query).map { read($0) } }');
  assertIncludes(dbSwift, 'public func update(filter: Where, data: T, query: Query) throws -> T? { try table.update(filter: filter, data: write(data), query: query).map { read($0) } }');
  assertIncludes(dbSwift, 'public func findFirst(_ query: Query = Query()) throws -> T? { try client.findFirst(query).map { read($0) } }');
  assertIncludes(dbSwift, 'public func findUnique(_ query: Query) throws -> T? { try client.findUnique(query).map { read($0) } }');

  const meta = fs.readFileSync(path.join(outDir, 'Sources', 'An5Client', 'An5Metadata.swift'), 'utf8');
  assertIncludes(meta, '"posts": ["modelName": "Post", "relationType": "many", "foreignKey": "authorId", "localKey": "id"]');
  assertIncludes(meta, '"author": ["modelName": "Author", "relationType": "one", "foreignKey": "authorId", "localKey": "id"]');
});

test("Java and Kotlin generators emit ListRelationFilter, RelationFilter, and relationType metadata", async () => {
  const models = await parse('jvm-relations', `
model Author {
  id    NVARCHAR(64) @id @default(uuid())
  email NVARCHAR(255) @unique
  posts Post[]
  @@map("authors")
}

model Post {
  id       NVARCHAR(64) @id @default(uuid())
  authorId NVARCHAR(64)
  title    NVARCHAR(255)
  author   Author @relation(fields: [authorId], references: [id])
  @@map("posts")
}
`, 'sqlite');

  const javaDir = path.join(tmpRoot, 'java-relations');
  new JavaGenerator(javaDir).generate(models);
  const javaTypes = fs.readFileSync(path.join(javaDir, 'An5OrmTypes.java'), 'utf8');
  assertIncludes(javaTypes, 'public interface WhereBuilder');
  assertIncludes(javaTypes, 'public interface HavingBuilder');
  assertIncludes(javaTypes, 'public interface GroupByBuilder');
  assertIncludes(javaTypes, 'public static Map<String, Object> insensitive(Map<String, Object> filter)');
  assertIncludes(javaTypes, 'public String mode;');
  assertIncludes(javaTypes, 'public static final class ListRelationFilter<T extends WhereBuilder>');
  assertIncludes(javaTypes, 'public static final class RelationFilter<T extends WhereBuilder>');
  assertIncludes(javaTypes, 'public static final class AuthorWhere implements WhereBuilder');
  assertIncludes(javaTypes, 'public ListRelationFilter<PostWhere> Posts;');
  assertIncludes(javaTypes, 'public RelationFilter<AuthorWhere> Author;');
  assertIncludes(javaTypes, 'public static final class AuthorCountAggregateFilter');
  assertIncludes(javaTypes, 'public static final class AuthorNumericAggregateFilter');
  assertIncludes(javaTypes, 'public static final class AuthorScalarAggregateFilter');
  assertIncludes(javaTypes, 'public static final class AuthorAggregateHaving implements HavingBuilder');
  assertIncludes(javaTypes, 'public static final class AuthorGroupBy implements GroupByBuilder');
  const javaAuthor = fs.readFileSync(path.join(javaDir, 'Author.java'), 'utf8');
  assertIncludes(javaAuthor, 'private Map<String, Integer> count;');
  assertIncludes(javaAuthor, 'public Map<String, Integer> getCount()');
  assertIncludes(javaAuthor, 'if (row.get("_count") instanceof Map)');

  const javaModelClient = fs.readFileSync(path.join(javaDir, 'ModelClient.java'), 'utf8');
  assertIncludes(javaModelClient, 'public List<T> findMany(Map<String, Object> where) throws SQLException');
  assertIncludes(javaModelClient, 'public T findFirst() throws SQLException');
  assertIncludes(javaModelClient, 'public T findUnique(An5Query query) throws SQLException');
  assertIncludes(javaModelClient, 'public long count() throws SQLException');
  assertIncludes(javaModelClient, 'public int createMany(List<T> values) throws SQLException');
  assertIncludes(javaModelClient, 'public int deleteMany() throws SQLException');
  assertIncludes(javaModelClient, 'public List<Map<String, Object>> groupBy(An5OrmTypes.GroupByBuilder group)');
  const javaViewClient = fs.readFileSync(path.join(javaDir, 'ViewClient.java'), 'utf8');
  assertIncludes(javaViewClient, 'public List<T> findMany(Map<String, Object> where) throws SQLException');
  assertIncludes(javaViewClient, 'public T findFirst() throws SQLException');
  assertIncludes(javaViewClient, 'public T findUnique(An5Query query) throws SQLException');
  assertIncludes(javaViewClient, 'public long count() throws SQLException');
  const javaMeta = fs.readFileSync(path.join(javaDir, 'An5Metadata.java'), 'utf8');
  assertIncludes(javaMeta, 'relation("Post", "many", "authorId", "id")');
  assertIncludes(javaMeta, 'relation("Author", "one", "authorId", "id")');

  const kotlinDir = path.join(tmpRoot, 'kotlin-relations');
  new KotlinGenerator(kotlinDir).generate(models);
  const kotlinTypes = fs.readFileSync(path.join(kotlinDir, 'An5OrmTypes.kt'), 'utf8');
  assertIncludes(kotlinTypes, 'interface WhereBuilder');
  assertIncludes(kotlinTypes, 'interface HavingBuilder');
  assertIncludes(kotlinTypes, 'interface GroupByBuilder');
  assertIncludes(kotlinTypes, 'val mode: String? = null');
  assertIncludes(kotlinTypes, 'fun insensitive() = copy(mode = "insensitive")');
  assertIncludes(kotlinTypes, 'class ListRelationFilter<T : WhereBuilder>');
  assertIncludes(kotlinTypes, 'class RelationFilter<T : WhereBuilder>');
  assertIncludes(kotlinTypes, 'val posts: ListRelationFilter<PostWhere>? = null');
  assertIncludes(kotlinTypes, 'val author: RelationFilter<AuthorWhere>? = null');
  assertIncludes(kotlinTypes, 'data class AuthorCountAggregateFilter(');
  assertIncludes(kotlinTypes, 'class AuthorNumericAggregateFilter');
  assertIncludes(kotlinTypes, 'data class AuthorScalarAggregateFilter(');
  assertIncludes(kotlinTypes, 'data class AuthorAggregateHaving(');
  assertIncludes(kotlinTypes, 'class AuthorGroupBy : GroupByBuilder');
  const kotlinAuthor = fs.readFileSync(path.join(kotlinDir, 'Author.kt'), 'utf8');
  assertIncludes(kotlinAuthor, 'import an5.adapters.relationCounts');
  assertIncludes(kotlinAuthor, 'val count: Map<String, Int>? = null');
  assertIncludes(kotlinAuthor, 'count = row.relationCounts(),');
  const kotlinDb = fs.readFileSync(path.join(kotlinDir, 'An5Db.kt'), 'utf8');
  assertIncludes(kotlinDb, 'fun findUnique(block: QueryBuilder.() -> Unit): T? = delegate.findUnique(block)?.let(read)');
  assertIncludes(kotlinDb, 'fun update(filter: Where, value: T, block: QueryBuilder.() -> Unit): T? = delegate.update(filter, write(value), block)?.let(read)');
  assertIncludes(kotlinDb, 'fun findFirst(block: QueryBuilder.() -> Unit = {}): T? = delegate.findFirst(block)?.let(read)');
  assertIncludes(kotlinDb, 'fun groupBy(builder: An5Orm.GroupByBuilder): List<Row> = delegate.groupBy(builder.build())');
  const kotlinMeta = fs.readFileSync(path.join(kotlinDir, 'An5Metadata.kt'), 'utf8');
  assertIncludes(kotlinMeta, '"posts" to relation("Post", "many", "authorId", "id")');
  assertIncludes(kotlinMeta, '"author" to relation("Author", "one", "authorId", "id")');
});

test("Java, Kotlin, and Swift generators avoid _count property collision when model declares count", async () => {
  const models = await parse('count-collision', `
model Metric {
  id    NVARCHAR(64) @id @default(uuid())
  count INT
  items MetricItem[]
}

model MetricItem {
  id       NVARCHAR(64) @id @default(uuid())
  metricId NVARCHAR(64)
  metric   Metric @relation(fields: [metricId], references: [id])
}
`, 'sqlite');

  const javaDir = path.join(tmpRoot, 'java-collision');
  new JavaGenerator(javaDir).generate(models);
  const javaMetric = fs.readFileSync(path.join(javaDir, 'Metric.java'), 'utf8');
  assertIncludes(javaMetric, 'private Integer count;');
  assertIncludes(javaMetric, 'private Map<String, Integer> relationCounts;');
  assertIncludes(javaMetric, 'public Map<String, Integer> getRelationCounts()');
  assertIncludes(javaMetric, 'value.relationCounts = counts;');

  const kotlinDir = path.join(tmpRoot, 'kotlin-collision');
  new KotlinGenerator(kotlinDir).generate(models);
  const kotlinMetric = fs.readFileSync(path.join(kotlinDir, 'Metric.kt'), 'utf8');
  assertIncludes(kotlinMetric, 'val count: Int? = null,');
  assertIncludes(kotlinMetric, 'val relationCounts: Map<String, Int>? = null');
  assertIncludes(kotlinMetric, 'relationCounts = row.relationCounts(),');

  const swiftDir = path.join(tmpRoot, 'swift-collision');
  new SwiftGenerator(swiftDir).generate(models);
  const swiftMetric = fs.readFileSync(path.join(swiftDir, 'Sources', 'An5Client', 'Metric.swift'), 'utf8');
  assertIncludes(swiftMetric, 'public let count: Int?');
  assertIncludes(swiftMetric, 'public var relationCounts: [String: Int]? = nil');
  assertIncludes(swiftMetric, 'self.relationCounts = row.relationCounts');

  const rustDir = path.join(tmpRoot, 'rust-collision');
  new RustGenerator(rustDir).generate(models);
  const rustModels = fs.readFileSync(path.join(rustDir, 'src', 'models.rs'), 'utf8');
  assertIncludes(rustModels, 'pub count: i32,');
  assertIncludes(rustModels, '#[serde(default, rename = "_count", skip_serializing_if = "Option::is_none")]\n    pub relation_counts: Option<BTreeMap<String, i64>>,');
});

test("Go generator emits ListRelationFilter, RelationFilter, BoolFilter.Not, and RelationMap metadata", async () => {
  const models = await parse('go-relations', `
model Author {
  id       NVARCHAR(64) @id @default(uuid())
  email    NVARCHAR(255) @unique
  isActive BOOLEAN @default(true)
  posts    Post[]
  @@map("authors")
}

model Post {
  id       NVARCHAR(64) @id @default(uuid())
  authorId NVARCHAR(64)
  title    NVARCHAR(255)
  author   Author @relation(fields: [authorId], references: [id])
  @@map("posts")
}
`, 'sqlite');

  const goDir = path.join(tmpRoot, 'go-relations');
  new GolangGenerator(goDir).generate(models);

  const clientGo = fs.readFileSync(path.join(goDir, 'client.go'), 'utf8');
  assertIncludes(clientGo, 'type ListRelationFilter[T any] struct');
  assertIncludes(clientGo, 'type RelationFilter[T any] struct');
  assertIncludes(clientGo, 'type BoolFilter struct {\n\tEquals *bool\n\tNot    *bool\n}');
  assertIncludes(clientGo, 'Mode       string // "default" or "insensitive"');
  assertIncludes(clientGo, 'buildWhereFromStructWithContext');
  assertIncludes(clientGo, 'buildWhereFromMapWithContext');
  assertIncludes(clientGo, 'buildHavingFromStruct');
  assertIncludes(clientGo, 'resolveModelRelation(modelName, name)');
  assertIncludes(clientGo, 'type IncludeOptions struct');
  assertIncludes(clientGo, 'type CountIncludeOptions struct');
  assertIncludes(clientGo, 'var ModelTypes = map[string]reflect.Type');
  assertIncludes(clientGo, 'func (c *TableClient[T]) parseIncludeSpec(');
  assertIncludes(clientGo, 'func (c *TableClient[T]) hydrateIncludes(');

  const authorGo = fs.readFileSync(path.join(goDir, 'Author.go'), 'utf8');
  assertIncludes(authorGo, 'Count map[string]int `json:"_count,omitempty"`');
  assertIncludes(authorGo, 'type AuthorInclude struct');
  assertIncludes(authorGo, 'Posts interface{}');
  assertIncludes(authorGo, 'type AuthorFindManyArgs struct {\n\tWhere   *AuthorWhereInput\n\tOrderBy *AuthorOrderByInput\n\tTake    *int\n\tSkip    *int\n\tSelect  []string\n\tInclude interface{}\n}');
  assertIncludes(authorGo, 'type AuthorFindFirstArgs struct {\n\tWhere   *AuthorWhereInput\n\tOrderBy *AuthorOrderByInput\n\tSelect  []string\n\tInclude interface{}\n}');
  assertIncludes(authorGo, 'type AuthorFindUniqueArgs struct {\n\tWhere   *AuthorWhereInput\n\tSelect  []string\n\tInclude interface{}\n}');
  assertIncludes(authorGo, 'Posts *ListRelationFilter[PostWhereInput]');
  assertIncludes(authorGo, 'IsActive *BoolFilter');
  assertIncludes(authorGo, 'type AuthorCountAggregateFilter struct');
  assertIncludes(authorGo, 'type AuthorAggregateHavingInput struct');
  assertIncludes(authorGo, 'type AuthorGroupByArgs struct');
  assertIncludes(authorGo, 'func (AuthorInclude) isAn5Include()');

  const postGo = fs.readFileSync(path.join(goDir, 'Post.go'), 'utf8');
  assertIncludes(postGo, 'Author *RelationFilter[AuthorWhereInput]');
  assertIncludes(postGo, 'type PostInclude struct');
  assertIncludes(postGo, 'Author interface{}');

  const metaGo = fs.readFileSync(path.join(goDir, 'metadata.go'), 'utf8');
  assertIncludes(metaGo, 'var RelationMap = map[string]map[string]RelationDef');
  assertIncludes(metaGo, 'var ModelFields = map[string]map[string]bool');
  assertIncludes(metaGo, '"posts": {ModelName: "Post", RelationType: "many", ForeignKey: "author_id", LocalKey: "id"}');
  assertIncludes(metaGo, '"author": {ModelName: "Author", RelationType: "one", ForeignKey: "author_id", LocalKey: "id"}');
});

test(".NET generator emits ListRelationFilter, RelationFilter, BoolFilter.Not, An5ClientMetadata, and An5WhereBuilder", async () => {
  const models = await parse('dotnet-relations', `
model Author {
  id       NVARCHAR(64) @id @default(uuid())
  email    NVARCHAR(255) @unique
  isActive BOOLEAN @default(true)
  posts    Post[]
  @@map("authors")
}

model Post {
  id       NVARCHAR(64) @id @default(uuid())
  authorId NVARCHAR(64)
  title    NVARCHAR(255)
  author   Author @relation(fields: [authorId], references: [id])
  @@map("posts")
}
`, 'sqlite');

  const dotnetDir = path.join(tmpRoot, 'dotnet-relations');
  new DotnetGenerator(dotnetDir).generate(models);

  const typesCs = fs.readFileSync(path.join(dotnetDir, 'An5OrmTypes.cs'), 'utf8');
  assertIncludes(typesCs, 'public class ListRelationFilter<T> : IListRelationFilter');
  assertIncludes(typesCs, 'public class RelationFilter<T> : IRelationFilter');
  assertIncludes(typesCs, 'public class BoolFilter\n    {\n        public new bool? Equals { get; set; }\n        public bool? Not { get; set; }\n    }');

  const dbCtxCs = fs.readFileSync(path.join(dotnetDir, 'An5DbContext.cs'), 'utf8');
  assertIncludes(dbCtxCs, 'public static string NormalizePostgres(string connectionString)');
  assertIncludes(dbCtxCs, 'public static string NormalizeMysql(string connectionString)');
  assertIncludes(dbCtxCs, 'public static string NormalizeMssql(string connectionString)');
  assertIncludes(dbCtxCs, 'private static bool IsSqliteDataSource(string cs)');
  assertIncludes(dbCtxCs, '|| IsSqliteDataSource(cs)');
  assertIncludes(dbCtxCs, 'if (cs.Contains("port=5432") || cs.Contains("host="))');
  assertIncludes(dbCtxCs, 'new Npgsql.NpgsqlConnection(NormalizePostgres(connectionString))');
  assertIncludes(dbCtxCs, 'new MySqlConnector.MySqlConnection(NormalizeMysql(connectionString))');
  assertIncludes(dbCtxCs, 'new Microsoft.Data.SqlClient.SqlConnection(NormalizeMssql(connectionString))');
  assertIncludes(dbCtxCs, 'LIMIT 18446744073709551615');
  assertIncludes(dbCtxCs, 'INSERT INTO {quotedTable}');
  assertIncludes(dbCtxCs, 'UPDATE {quotedTable} SET');
  assertIncludes(dbCtxCs, 'DELETE FROM {quotedTable} WHERE {quotedIdCol} = @id');
  assertIncludes(typesCs, 'public ListRelationFilter<PostWhereInput> Posts { get; set; }');
  assertIncludes(typesCs, 'public RelationFilter<AuthorWhereInput> Author { get; set; }');
  assertIncludes(typesCs, 'public class AuthorCountAggregateFilter');
  assertIncludes(typesCs, 'public class AuthorNumericAggregateFilter');
  assertIncludes(typesCs, 'public class AuthorScalarAggregateFilter');
  assertIncludes(typesCs, 'public class AuthorAggregateHavingInput : IAn5HavingInput');
  assertIncludes(typesCs, 'public class AuthorGroupByArgs : IAn5GroupByArgs');
  assertIncludes(typesCs, 'internal interface IAn5Include { }');
  assertIncludes(typesCs, 'public class AuthorInclude : IAn5Include');
  assertIncludes(typesCs, 'public object Posts { get; set; }');
  assertIncludes(typesCs, 'public class PostInclude : IAn5Include');
  assertIncludes(typesCs, 'public object Author { get; set; }');
  assertIncludes(typesCs, 'public object _count { get; set; }');
  assertIncludes(typesCs, 'public object Include { get; set; }');

  const authorCs = fs.readFileSync(path.join(dotnetDir, 'Author.cs'), 'utf8');
  assertIncludes(authorCs, 'public List<Post> Posts { get; set; } = new List<Post>();');
  assertIncludes(authorCs, 'public Dictionary<string, int> _count { get; set; }');

  const ctxCs = fs.readFileSync(path.join(dotnetDir, 'An5DbContext.cs'), 'utf8');
  assertIncludes(ctxCs, 'public static class An5ClientMetadata');
  assertIncludes(ctxCs, 'public static readonly Dictionary<string, Dictionary<string, An5RelationDef>> RelationMap');
  assertIncludes(ctxCs, '{ "posts", new An5RelationDef { ModelName = "Post", RelationType = "many", ForeignKey = "authorId", LocalKey = "id" } }');
  assertIncludes(ctxCs, '{ "author", new An5RelationDef { ModelName = "Author", RelationType = "one", ForeignKey = "authorId", LocalKey = "id" } }');
  assertIncludes(ctxCs, 'internal static class An5WhereBuilder');
  assertIncludes(ctxCs, 'internal static An5IncludeSpec ParseIncludeSpec(');
  assertIncludes(ctxCs, 'internal interface IAn5RelationTableClient');
  assertIncludes(ctxCs, 'private void ResolveIncludes(List<T> rows, An5IncludeSpec spec)');
  assertIncludes(ctxCs, 'public static string BuildHaving(');
  assertIncludes(ctxCs, 'public List<T> FindMany(object args)');
  assertIncludes(ctxCs, 'public List<Dictionary<string, object>> GroupBy(object args)');
});

test("TypeScript generator emits QueryMode, StringFilter.mode, ListRelationFilter, and RelationFilter", async () => {
  const models = await parse('ts-relations', `
model Author {
  id    NVARCHAR(64) @id @default(uuid())
  email NVARCHAR(255) @unique
  name  NVARCHAR(255)?
  posts Post[]
  @@map("authors")
}

model Post {
  id       NVARCHAR(64) @id @default(uuid())
  authorId NVARCHAR(64)
  title    NVARCHAR(255)
  author   Author @relation(fields: [authorId], references: [id])
  @@map("posts")
}
`, 'sqlite');

  const tsDir = path.join(tmpRoot, 'ts-relations');
  new CodeGenerator(tsDir).generate(models);

  const baseTs = fs.readFileSync(path.join(tsDir, 'base.ts'), 'utf8');
  assertIncludes(baseTs, "export type QueryMode = 'default' | 'insensitive';");
  assertIncludes(baseTs, 'mode?: QueryMode;');
  assertIncludes(baseTs, 'export type ListRelationFilter<T> = { some?: T; none?: T; every?: T; };');
  assertIncludes(baseTs, 'export type RelationFilter<T> = { is?: T | null; isNot?: T | null; };');

  const authorTs = fs.readFileSync(path.join(tsDir, 'Author.ts'), 'utf8');
  assertIncludes(authorTs, 'posts?: An5.ListRelationFilter<PostWhereInput>;');
  assertIncludes(authorTs, '_count?: boolean | { select?: { posts?: boolean | { where?: PostWhereInput } } } | { posts?: boolean | { where?: PostWhereInput } };');

  const postTs = fs.readFileSync(path.join(tsDir, 'Post.ts'), 'utf8');
  assertIncludes(postTs, 'author?: An5.RelationFilter<AuthorWhereInput>;');

  const indexTs = fs.readFileSync(path.join(tsDir, 'index.ts'), 'utf8');
  assertIncludes(indexTs, 'export type QueryMode = BaseAn5.QueryMode;');
  assertIncludes(indexTs, 'export type ListRelationFilter<T> = BaseAn5.ListRelationFilter<T>;');
  assertIncludes(indexTs, 'export type RelationFilter<T> = BaseAn5.RelationFilter<T>;');
  assertIncludes(authorTs, 'export type AuthorAggregateHavingInput = { AND?: AuthorAggregateHavingInput | AuthorAggregateHavingInput[]; OR?: AuthorAggregateHavingInput[]; NOT?: AuthorAggregateHavingInput | AuthorAggregateHavingInput[];');
  assertIncludes(postTs, 'authorId?: string | An5.StringFilter;');
});

test('GolangGenerator emits URI/DSN normalization helpers and MySQL dialect support', async () => {
  const models = await parse('go-dsn', `
model User {
  id    NVARCHAR(64) @id @default(uuid())
  email NVARCHAR(255) @unique
  @@map("users")
}
`, 'mssql');

  const goDir = path.join(tmpRoot, 'go-dsn');
  new GolangGenerator(goDir).generate(models);

  const clientGo = fs.readFileSync(path.join(goDir, 'client.go'), 'utf8');
  assertIncludes(clientGo, 'DialectMysql    Dialect = "mysql"');
  assertIncludes(clientGo, 'func NormalizeDsn(connStr string) (string, Dialect)');
  assertIncludes(clientGo, 'func NormalizeMssqlDsn(connStr string) string');
  assertIncludes(clientGo, 'func NormalizePostgresDsn(connStr string) string');
  assertIncludes(clientGo, 'func NormalizeMysqlDsn(connStr string) string');
  assertIncludes(clientGo, 'func NormalizeSqliteDsn(connStr string) string');
  assertIncludes(clientGo, 'c.Dialect == DialectMysql');
  assertIncludes(clientGo, 'LIMIT 18446744073709551615');
  assertIncludes(clientGo, 'return fmt.Sprintf("@p%d", n)');
});

test('GolangGenerator emits DB-generated PK retrieval, default inserts, and keyed Upsert', async () => {
  const models = await parse('go-pk-create', `
model Counter {
  seq   INTEGER @id @default(autoincrement())
  label TEXT?
  @@map("counters")
}

model Session {
  token TEXT @id @default(uuid())
  note  TEXT?
  @@map("sessions")
}
`, 'postgres');

  const goDir = path.join(tmpRoot, 'go-pk-create');
  new GolangGenerator(goDir).generate(models);

  const counterGo = fs.readFileSync(path.join(goDir, 'Counter.go'), 'utf8');
  assertIncludes(counterGo, 'db:"seq" pk:"true"');

  const metaGo = fs.readFileSync(path.join(goDir, 'metadata.go'), 'utf8');
  assertIncludes(metaGo, 'ModelPrimaryKeys');
  assertIncludes(metaGo, '"Counter": "seq"');
  assertIncludes(metaGo, 'var ModelPrimaryKeyIsString = map[string]bool');
  assertIncludes(metaGo, '"Counter": false');
  assertIncludes(metaGo, '"Session": true');

  const clientGo = fs.readFileSync(path.join(goDir, 'client.go'), 'utf8');
  assertIncludes(clientGo, 'func generateAn5UUID() string');
  assertIncludes(clientGo, 'func (c *TableClient[T]) resolvePrimaryKeyIndex(typ reflect.Type)');
  assertIncludes(clientGo, 'func (c *TableClient[T]) findInsertedRow(');
  assertIncludes(clientGo, 'INSERT INTO %s DEFAULT VALUES');
  assertIncludes(clientGo, 'INSERT INTO %s () VALUES ()');
  assertIncludes(clientGo, 'baseInsertSQL+" RETURNING *"');
  assertIncludes(clientGo, 'INSERT INTO %s (%s) OUTPUT INSERTED.* VALUES (%s)');
  assertIncludes(clientGo, 'INSERT INTO %s OUTPUT INSERTED.* DEFAULT VALUES');
  assertIncludes(clientGo, 'output clause without an into clause');
  assertIncludes(clientGo, 'res.LastInsertId()');
  assertIncludes(clientGo, 'c.findInsertedRow(ctx, []string{fmt.Sprintf("%s = %s", c.quoteName(idCol), c.ph(1))}, []interface{}{rawId}, "")');
});

test('DotnetGenerator emits ModelPrimaryKeys, ModelPrimaryKeyIsString, DB-generated PK Create, and keyed Upsert', async () => {
  const models = await parse('dotnet-pk-create', `
model Counter {
  seq   INTEGER @id @default(autoincrement())
  label TEXT?
  @@map("counters")
}

model Session {
  token TEXT @id @default(uuid())
  note  TEXT?
  @@map("sessions")
}
`, 'sqlite');

  const dotnetDir = path.join(tmpRoot, 'dotnet-pk-create');
  new DotnetGenerator(dotnetDir).generate(models);

  const dbCtxCs = fs.readFileSync(path.join(dotnetDir, 'An5DbContext.cs'), 'utf8');
  assertIncludes(dbCtxCs, 'public static readonly Dictionary<string, string> ModelPrimaryKeys');
  assertIncludes(dbCtxCs, '{ "Counter", "seq" }');
  assertIncludes(dbCtxCs, 'public static readonly Dictionary<string, bool> ModelPrimaryKeyIsString');
  assertIncludes(dbCtxCs, '{ "Counter", false }');
  assertIncludes(dbCtxCs, '{ "Session", true }');
  assertIncludes(dbCtxCs, 'private static bool IsUnsetNonStringId(object val)');
  assertIncludes(dbCtxCs, 'private long? ExecuteInsert(string query, Dictionary<string, object> parameters)');
  assertIncludes(dbCtxCs, 'INSERT INTO {quotedTable} () VALUES ()');
  assertIncludes(dbCtxCs, 'INSERT INTO {quotedTable} DEFAULT VALUES');
  assertIncludes(dbCtxCs, 'QueryRaw($"{baseInsertSql} RETURNING *", sqlParams)');
  assertIncludes(dbCtxCs, 'OUTPUT INSERTED.* DEFAULT VALUES');
  assertIncludes(dbCtxCs, 'OUTPUT clause without an INTO clause');
  assertIncludes(dbCtxCs, 'LastInsertedId');
  assertIncludes(dbCtxCs, 'public T Upsert(T entity, string idColumnName = null)');
});

test('GolangGenerator, RustGenerator, and SwiftGenerator align ADO and URI connection parity', async () => {
  const models = await parse('multi-dialect-parity', `
model Item {
  id   INTEGER @id @default(autoincrement())
  name TEXT
  @@map("items")
}
`, 'sqlite');

  const goDir = path.join(tmpRoot, 'parity-go');
  const rustDir = path.join(tmpRoot, 'parity-rust');
  const swiftDir = path.join(tmpRoot, 'parity-swift');

  new GolangGenerator(goDir).generate(models);
  new RustGenerator(rustDir).generate(models);
  new SwiftGenerator(swiftDir).generate(models);

  const clientGo = fs.readFileSync(path.join(goDir, 'client.go'), 'utf8');
  assertIncludes(clientGo, 'func hasSqliteAdoDataSource(lower string) bool');
  assertIncludes(clientGo, 'strings.HasPrefix(l, "mssql://") || strings.HasPrefix(l, "sqlserver://")');
  assertIncludes(clientGo, 'if key == "datasource"');

  const filtersRs = fs.readFileSync(path.join(rustDir, 'src', 'filters.rs'), 'utf8');
  assertIncludes(filtersRs, 'fn has_sqlite_ado_data_source(lower: &str) -> bool');
  assertIncludes(filtersRs, 'l.starts_with("mssql://") || l.starts_with("sqlserver://")');
  assertIncludes(filtersRs, 'l.contains("allowpublickeyretrieval=")');

  const dbSwift = fs.readFileSync(path.join(swiftDir, 'Sources', 'An5Client', 'An5Db.swift'), 'utf8');
  assertIncludes(dbSwift, 'if key == "datasource"');
  assertIncludes(dbSwift, 'if bare.lowercased() == "/:memory:" || bare.lowercased() == ":memory:"');
});

test('JavaGenerator, KotlinGenerator, and SwiftGenerator emit delete and upsert projection overloads', async () => {
  const models = await parse('jvm-swift-projections', `
model User {
  id     TEXT    @id
  email  TEXT
  orders Order[]
  @@map("users")
}

model Order {
  id     TEXT   @id
  userId TEXT
  user   User   @relation(fields: [userId], references: [id])
  @@map("orders")
}
`, 'sqlite');

  const javaDir = path.join(tmpRoot, 'proj-java');
  const kotlinDir = path.join(tmpRoot, 'proj-kotlin');
  const swiftDir = path.join(tmpRoot, 'proj-swift');

  new JavaGenerator(javaDir).generate(models);
  new KotlinGenerator(kotlinDir).generate(models);
  new SwiftGenerator(swiftDir).generate(models);

  const javaModelClient = fs.readFileSync(path.join(javaDir, 'ModelClient.java'), 'utf8');
  assertIncludes(javaModelClient, 'public T delete(Map<String, Object> where, An5Query query)');
  assertIncludes(javaModelClient, 'public T delete(An5Query query)');
  assertIncludes(javaModelClient, 'public T upsert(Map<String, Object> where, T create, T update, An5Query query)');

  const kotlinDb = fs.readFileSync(path.join(kotlinDir, 'An5Db.kt'), 'utf8');
  assertIncludes(kotlinDb, 'fun delete(filter: Where, block: QueryBuilder.() -> Unit): T?');
  assertIncludes(kotlinDb, 'fun upsert(filter: Where, create: T, update: T, block: QueryBuilder.() -> Unit): T');

  const swiftDb = fs.readFileSync(path.join(swiftDir, 'Sources', 'An5Client', 'An5Db.swift'), 'utf8');
  assertIncludes(swiftDb, 'public func delete(filter: Where, query: Query) throws -> T?');
  assertIncludes(swiftDb, 'public func upsert(filter: Where, create: T, update: T, query: Query) throws -> T');
});

test('all 6 adapter-aligned and TS generators emit external VectorStore parity', async () => {
  const models = await parse('vector-parity', `
model Document {
  id        TEXT @id
  title     TEXT
  embedding VECTOR(3)?
  @@map("documents")
}

view ActiveDocument {
  id        TEXT @id
  title     TEXT
  embedding VECTOR(3)?
  @@sql("SELECT id, title, embedding FROM documents")
  @@map("active_documents")
}
`, 'sqlite');

  const tsDir = path.join(tmpRoot, 'vec-ts');
  const pyDir = path.join(tmpRoot, 'vec-py');
  const rustDir = path.join(tmpRoot, 'vec-rust');
  const javaDir = path.join(tmpRoot, 'vec-java');
  const kotlinDir = path.join(tmpRoot, 'vec-kotlin');
  const swiftDir = path.join(tmpRoot, 'vec-swift');

  new CodeGenerator(tsDir).generate(models);
  new PythonGenerator(path.join(pyDir, 'an5_metadata.py')).generate(models);
  new RustGenerator(rustDir).generate(models);
  new JavaGenerator(javaDir).generate(models);
  new KotlinGenerator(kotlinDir).generate(models);
  new SwiftGenerator(swiftDir).generate(models);

  const tsBase = fs.readFileSync(path.join(tsDir, 'base.ts'), 'utf8');
  const tsIndex = fs.readFileSync(path.join(tsDir, 'index.ts'), 'utf8');
  assertIncludes(tsBase, 'collection?: string;');
  assertIncludes(tsBase, 'namespace?: string;');
  assertIncludes(tsBase, 'indexVectors(args?:');
  assertIncludes(tsIndex, '$vectorHealth()');
  assertIncludes(tsIndex, '$listVectorCollections()');

  const pyClient = fs.readFileSync(path.join(pyDir, 'an5_client.py'), 'utf8');
  assertIncludes(pyClient, 'from an5_adapter import An5Adapter, AdapterTableClient, ViewClient, create_an5_adapter, set_adapter_metadata');
  assertIncludes(pyClient, 'pool_min: int = 1,');
  assertIncludes(pyClient, 'pool_max: int = 10,');
  assertIncludes(pyClient, 'connection_timeout: Optional[int] = None,');
  assertIncludes(pyClient, 'vector_strategy: Optional[str] = None,');
  assertIncludes(pyClient, 'self.adapter: An5Adapter = create_an5_adapter(conn_str, **adapter_kwargs)');
  assertIncludes(pyClient, 'def view(self, name: str) -> ViewClient:');
  assertIncludes(pyClient, 'def close(self) -> None:');
  assertIncludes(pyClient, "def __enter__(self) -> 'An5Client':");
  assertIncludes(pyClient, 'def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:');
  assertIncludes(pyClient, 'def vector_store_only(self) -> bool:');
  assertIncludes(pyClient, 'def vector_health(self) -> Dict[str, Any]:');
  assertIncludes(pyClient, 'def list_vector_collections(self) -> List[str]:');

  const pyNoViewsDir = path.join(tmpRoot, 'vec-py-noviews');
  new PythonGenerator(path.join(pyNoViewsDir, 'an5_metadata.py')).generate(models.filter((m) => !m.isView));
  const pyNoViewsClient = fs.readFileSync(path.join(pyNoViewsDir, 'an5_client.py'), 'utf8');
  assertIncludes(pyNoViewsClient, 'from an5_adapter import An5Adapter, AdapterTableClient, ViewClient, create_an5_adapter, set_adapter_metadata');
  assertIncludes(pyNoViewsClient, 'self.adapter: An5Adapter = create_an5_adapter(conn_str, **adapter_kwargs)');
  assertIncludes(pyNoViewsClient, 'def view(self, name: str) -> ViewClient:');
  assertIncludes(pyNoViewsClient, 'def close(self) -> None:');

  const rustModels = fs.readFileSync(path.join(rustDir, 'src', 'models.rs'), 'utf8');
  const rustClient = fs.readFileSync(path.join(rustDir, 'src', 'client.rs'), 'utf8');
  assertIncludes(rustModels, 'pub collection: Option<String>');
  assertIncludes(rustModels, 'pub namespace: Option<String>');
  assertIncludes(rustClient, 'pub fn connect_vector(');
  assertIncludes(rustClient, 'pub fn from_vector_store(');
  assertIncludes(rustClient, 'pub fn with_vector_store(');
  assertIncludes(rustClient, 'pub async fn vector_health(');
  assertIncludes(rustClient, 'pub async fn list_vector_collections(');
  assertIncludes(rustClient, '.vector_search_with_scope(');
  assertIncludes(rustClient, 'pub async fn index_vectors(&self, args: &IndexVectorsArgs)');

  const javaModel = fs.readFileSync(path.join(javaDir, 'ModelClient.java'), 'utf8');
  const javaView = fs.readFileSync(path.join(javaDir, 'ViewClient.java'), 'utf8');
  const javaDb = fs.readFileSync(path.join(javaDir, 'An5DbContext.java'), 'utf8');
  assertIncludes(javaModel, 'public int indexVectors(');
  assertIncludes(javaModel, 'String collection,\n      String namespace)');
  assertIncludes(javaView, 'String collection,\n      String namespace)');
  assert(!javaView.includes('indexVectors('), 'Java ViewClient must stay read-only without indexVectors');
  assertIncludes(javaDb, 'public static An5DbContext createVector(');
  assertIncludes(javaDb, 'public An5DbContext withVectorStore(');
  assertIncludes(javaDb, 'public Map<String, Object> vectorHealth()');
  assertIncludes(javaDb, 'public List<String> listVectorCollections() throws IOException, InterruptedException');

  const kotlinDb = fs.readFileSync(path.join(kotlinDir, 'An5Db.kt'), 'utf8');
  assertIncludes(kotlinDb, 'fun indexVectors(');
  assertIncludes(kotlinDb, 'collection: String? = null,\n        namespace: String? = null');
  assertIncludes(kotlinDb, 'fun withVectorStore(');
  assertIncludes(kotlinDb, 'fun vectorHealth()');
  assertIncludes(kotlinDb, 'fun listVectorCollections(): List<String>');

  const swiftDb = fs.readFileSync(path.join(swiftDir, 'Sources', 'An5Client', 'An5Db.swift'), 'utf8');
  assertIncludes(swiftDb, 'public func indexVectors(');
  assertIncludes(swiftDb, 'collection: String? = nil,\n        namespace: String? = nil');
  assertIncludes(swiftDb, 'HttpVectorStoreClient.isVectorConnectionString(connectionString)');
  assertIncludes(swiftDb, 'public func withVectorStore(');
  assertIncludes(swiftDb, 'public func vectorHealth()');
  assertIncludes(swiftDb, 'public func listVectorCollections() throws -> [String]');

  const goDir = path.join(tmpRoot, 'vec-go');
  new GolangGenerator(goDir).generate(models);
  const goClient = fs.readFileSync(path.join(goDir, 'client.go'), 'utf8');
  assertIncludes(goClient, 'func NewAn5DbContextVector(');
  assertIncludes(goClient, 'func (c *TableClient[T]) IndexVectors(');
  assertIncludes(goClient, 'type VectorCollectionLister interface');
  assertIncludes(goClient, 'func (c *An5DbContext) ListVectorCollections(ctx context.Context) ([]string, error)');
  assertIncludes(goClient, 'func (c *NBaseVectorClient) ListVectorCollections(ctx context.Context) ([]string, error)');
  assertIncludes(goClient, 'type NBaseVectorClient struct');
  assertIncludes(goClient, 'type HttpVectorStoreClient struct');
  assertIncludes(goClient, 'func NewHttpVectorStore(');
  assertIncludes(goClient, 'SearchHybrid(');

  const dotnetDir = path.join(tmpRoot, 'vec-dotnet');
  new DotnetGenerator(dotnetDir).generate(models);
  const dotnetCtx = fs.readFileSync(path.join(dotnetDir, 'An5DbContext.cs'), 'utf8');
  assertIncludes(dotnetCtx, 'public interface IVectorCollectionLister');
  assertIncludes(dotnetCtx, 'public sealed class NBaseVectorClient');
  assertIncludes(dotnetCtx, 'public sealed class HttpVectorStoreClient');
  assertIncludes(dotnetCtx, 'public static IVectorStoreProvider CreateVectorStore(');
  assertIncludes(dotnetCtx, 'public async Task<List<string>> ListVectorCollectionsAsync(');
  assertIncludes(dotnetCtx, 'public List<string> ListVectorCollections()');
  assertIncludes(dotnetCtx, 'public int IndexVectors(');
  assertIncludes(dotnetCtx, 'public List<T> VectorSearch(VectorSearchArgs args)');
  assertIncludes(dotnetCtx, 'SearchHybridAsync(');
});

test('TypeScript and Python generators emit distinct on FindManyArgs and FindFirstArgs', async () => {
  const outTs = path.join(tmpRoot, 'ts-distinct');
  const outPy = path.join(tmpRoot, 'py-distinct', 'an5_metadata.py');
  const models = await parse('distinct-gen', `
model Article {
  id       VARCHAR(64) @id
  category VARCHAR(64)
  score    INTEGER
  @@map("articles")
}
`, 'postgres');

  new CodeGenerator(outTs).generate(models);
  const articleTs = fs.readFileSync(path.join(outTs, 'Article.ts'), 'utf8');
  assertIncludes(articleTs, 'distinct?: ArticleScalarFieldEnum | ArticleScalarFieldEnum[];');
  assertIncludes(articleTs, "export type ArticleFindManyArgs = { where?: ArticleWhereInput; orderBy?: ArticleOrderByInput | ArticleOrderByInput[]; cursor?: ArticleWhereInput; take?: number; skip?: number; distinct?: ArticleScalarFieldEnum | ArticleScalarFieldEnum[];");
  assertIncludes(articleTs, "export type ArticleFindFirstArgs = { where?: ArticleWhereInput; orderBy?: ArticleOrderByInput | ArticleOrderByInput[]; cursor?: ArticleWhereInput; skip?: number; distinct?: ArticleScalarFieldEnum | ArticleScalarFieldEnum[];");

  new PythonGenerator(outPy).generate(models);
  const typesPy = fs.readFileSync(path.join(path.dirname(outPy), 'an5_orm_types.py'), 'utf8');
  assertIncludes(typesPy, '    distinct: Optional[Union[str, List[str]]] = None\n    select:');
});

test('TypeScript and Python generators emit Omit types and omit options on query/write args', async () => {
  const outTs = path.join(tmpRoot, 'ts-omit');
  const outPy = path.join(tmpRoot, 'py-omit', 'an5_metadata.py');
  const models = await parse('omit-gen', `
model Credential {
  id           VARCHAR(64) @id
  label        VARCHAR(128)
  secretToken  TEXT
  @@map("credentials")
}
`, 'postgres');

  new CodeGenerator(outTs).generate(models);
  const credTs = fs.readFileSync(path.join(outTs, 'Credential.ts'), 'utf8');
  const indexTs = fs.readFileSync(path.join(outTs, 'index.ts'), 'utf8');
  assertIncludes(credTs, 'export type CredentialOmit = { id?: boolean; label?: boolean; secretToken?: boolean; };');
  assertIncludes(credTs, 'omit?: CredentialOmit; };');
  assertIncludes(credTs, 'export type CredentialCreateArgs = { data: CredentialCreateInput; include?: CredentialInclude; select?: CredentialSelect; omit?: CredentialOmit; };');
  assertIncludes(indexTs, 'export type CredentialOmit = CredentialTypes.CredentialOmit;');

  new PythonGenerator(outPy).generate(models);
  const pyDir = path.dirname(outPy);
  const typesPy = fs.readFileSync(path.join(pyDir, 'an5_orm_types.py'), 'utf8');
  const initPy = fs.readFileSync(path.join(pyDir, '__init__.py'), 'utf8');
  assertIncludes(typesPy, 'class CredentialOmit:\n    """Type-safe scalar field exclusion for Credential queries."""\n    id: Optional[bool] = None\n    label: Optional[bool] = None\n    secret_token: Optional[bool] = None');
  assertIncludes(typesPy, "omit: Optional[Union['CredentialOmit', Dict[str, Any]]] = None");
  assertIncludes(initPy, 'CredentialOmit,');
  assertIncludes(initPy, '"CredentialOmit"');

  const baseTs = fs.readFileSync(path.join(outTs, 'base.ts'), 'utf8');
  const clientPy = fs.readFileSync(path.join(pyDir, 'an5_client.py'), 'utf8');
  assertIncludes(baseTs, 'findFirstOrThrow(args?: FindFirstArgs): Promise<T>;');
  assertIncludes(baseTs, 'findUniqueOrThrow(args: FindUniqueArgs): Promise<T>;');
  assertIncludes(clientPy, 'An5NotFoundError');
  assertIncludes(initPy, '"An5NotFoundError"');
  assertIncludes(credTs, 'cursor?: CredentialWhereInput; take?: number; skip?: number;');
  assertIncludes(credTs, 'cursor?: CredentialWhereInput; skip?: number;');
  assertIncludes(credTs, 'export type CredentialCreateManyArgs = { data: CredentialCreateInput[]; skipDuplicates?: boolean; };');
  assertIncludes(credTs, 'export type CredentialCreateManyAndReturnArgs = { data: CredentialCreateInput[]; skipDuplicates?: boolean; include?: CredentialInclude; select?: CredentialSelect; omit?: CredentialOmit; };');
  assertIncludes(credTs, 'export type CredentialUpdateManyArgs = { where?: CredentialWhereInput; data: CredentialUpdateInput; };');
  assertIncludes(credTs, 'export type CredentialUpdateManyAndReturnArgs = { where?: CredentialWhereInput; data: CredentialUpdateInput; include?: CredentialInclude; select?: CredentialSelect; omit?: CredentialOmit; };');
  assertIncludes(indexTs, 'export type CredentialCreateManyAndReturnArgs = CredentialTypes.CredentialCreateManyAndReturnArgs;');
  assertIncludes(indexTs, 'export type CredentialUpdateManyAndReturnArgs = CredentialTypes.CredentialUpdateManyAndReturnArgs;');
  assertIncludes(baseTs, 'createManyAndReturn(args: CreateManyAndReturnArgs): Promise<T[]>;');
  assertIncludes(baseTs, 'updateManyAndReturn(args: UpdateManyAndReturnArgs): Promise<T[]>;');
  assertIncludes(typesPy, '    cursor: Optional[CredentialWhereInput] = None');
  assertIncludes(typesPy, 'class CredentialCreateManyAndReturnArgs:');
  assertIncludes(typesPy, 'class CredentialUpdateManyAndReturnArgs:');
  assertIncludes(initPy, 'CredentialCreateManyAndReturnArgs, CredentialUpdateManyAndReturnArgs,');
  assertIncludes(initPy, '"CredentialCreateManyAndReturnArgs", "CredentialUpdateManyAndReturnArgs",');
});

test('TypeScript and Python generators emit nested relation write options on CreateInput and UpdateInput', async () => {
  const outTs = path.join(tmpRoot, 'ts-rel-writes');
  const outPy = path.join(tmpRoot, 'py-rel-writes', 'an5_metadata.py');
  const models = await parse('rel-writes-gen', `
model Author {
  id    VARCHAR(64) @id
  name  VARCHAR(128)
  books Book[]
}

model Book {
  id       VARCHAR(64) @id
  title    VARCHAR(128)
  authorId VARCHAR(64)?
  author   Author? @relation(fields: [authorId], references: [id])
}
`, 'postgres');

  new CodeGenerator(outTs).generate(models);
  const authorTs = fs.readFileSync(path.join(outTs, 'Author.ts'), 'utf8');
  const bookTs = fs.readFileSync(path.join(outTs, 'Book.ts'), 'utf8');
  assertIncludes(authorTs, 'books?: { create?: BookCreateInput | BookCreateInput[]; connect?: BookWhereInput | BookWhereInput[]; connectOrCreate?:');
  assertIncludes(authorTs, 'disconnect?: boolean | BookWhereInput | BookWhereInput[]; delete?: boolean | BookWhereInput | BookWhereInput[]; deleteMany?: BookWhereInput | BookWhereInput[];');
  assertIncludes(bookTs, 'author?: { create?: AuthorCreateInput | AuthorCreateInput[]; connect?: AuthorWhereInput | AuthorWhereInput[]; connectOrCreate?:');

  new PythonGenerator(outPy).generate(models);
  const typesPy = fs.readFileSync(path.join(path.dirname(outPy), 'an5_orm_types.py'), 'utf8');
  assertIncludes(typesPy, 'class AuthorCreateInput:\n    """Typed data for creating a new Author record."""\n    name: str\n    books: Optional[Dict[str, Any]] = None');
  assertIncludes(typesPy, 'class BookCreateInput:\n    """Typed data for creating a new Book record."""\n    title: str\n    author_id: Optional[str] = None\n    author: Optional[Dict[str, Any]] = None');
});

test("generated TS and Python clients expose transaction isolationLevel and timeout options", async () => {
  const outTs = path.join(tmpRoot, 'tx-opts-ts');
  const outPy = path.join(tmpRoot, 'tx-opts-py', 'an5_metadata.py');
  const models = await parse('tx-opts', `
model Item {
  id   VARCHAR(64) @id
  name VARCHAR(80)
}
`, 'postgres');

  new CodeGenerator(outTs).generate(models);
  const baseTs = fs.readFileSync(path.join(outTs, 'base.ts'), 'utf8');
  const indexTs = fs.readFileSync(path.join(outTs, 'index.ts'), 'utf8');
  assertIncludes(baseTs, "export type TransactionIsolationLevel = 'ReadUncommitted' | 'ReadCommitted' | 'RepeatableRead' | 'Serializable' | 'Snapshot';");
  assertIncludes(baseTs, 'export type TransactionOptions = { isolationLevel?: TransactionIsolationLevel; timeout?: number; };');
  assertIncludes(indexTs, 'export type TransactionIsolationLevel = BaseAn5.TransactionIsolationLevel;');
  assertIncludes(indexTs, 'export type TransactionOptions = BaseAn5.TransactionOptions;');
  assertIncludes(indexTs, '$transaction<R>(fn: (tx: An5Client) => Promise<R>, options?: An5.TransactionOptions): Promise<R>;');
  assertIncludes(indexTs, '$begin(_options?: An5.TransactionOptions): Promise<An5Client>');

  new PythonGenerator(outPy).generate(models);
  const clientPy = fs.readFileSync(path.join(path.dirname(outPy), 'an5_client.py'), 'utf8');
  const initPy = fs.readFileSync(path.join(path.dirname(outPy), '__init__.py'), 'utf8');
  assertIncludes(clientPy, 'An5DatabaseError, An5NotFoundError');
  assertIncludes(clientPy, 'isolation_level: Optional[str] = None');
  assertIncludes(clientPy, 'timeout: Optional[float] = None');
  assertIncludes(clientPy, 'return self.adapter.transaction(fn, isolation_level=isolation_level, timeout=timeout)');
  assertIncludes(initPy, 'from .an5_client import An5Client, An5DatabaseError, An5NotFoundError');
  assertIncludes(initPy, '"An5DatabaseError",');
});

test("generated TS and Python clients expose $use/$on/$off middleware and telemetry hooks", async () => {
  const outTs = path.join(tmpRoot, 'mw-events-ts');
  const outPy = path.join(tmpRoot, 'mw-events-py', 'an5_metadata.py');
  const models = await parse('mw-events', `
model EventItem {
  id   VARCHAR(64) @id
  name VARCHAR(80)
}
`, 'postgres');

  new CodeGenerator(outTs).generate(models);
  const baseTs = fs.readFileSync(path.join(outTs, 'base.ts'), 'utf8');
  const indexTs = fs.readFileSync(path.join(outTs, 'index.ts'), 'utf8');
  assertIncludes(baseTs, 'export type An5MiddlewareParams = { model?: string; action: string; args: any; run: (args?: any) => Promise<any>; };');
  assertIncludes(baseTs, 'export type An5Middleware = (params: An5MiddlewareParams) => Promise<any>;');
  assertIncludes(baseTs, 'export type An5QueryEvent = { timestamp: Date; query: string; params?: Record<string, any>; duration: number; dialect: string; };');
  assertIncludes(baseTs, 'export type An5ErrorEvent = { timestamp: Date; query: string; params?: Record<string, any>; duration: number; dialect: string; error: Error; message: string; };');
  assertIncludes(indexTs, 'export type An5Middleware = BaseAn5.An5Middleware;');
  assertIncludes(indexTs, 'export type An5QueryEvent = BaseAn5.An5QueryEvent;');
  assertIncludes(indexTs, "$on(event: 'query', callback: (event: An5.An5QueryEvent) => void): this;");
  assertIncludes(indexTs, "$on(event: 'error', callback: (event: An5.An5ErrorEvent) => void): this;");
  assertIncludes(indexTs, "$off(event: 'query', callback: (event: An5.An5QueryEvent) => void): this;");
  assertIncludes(indexTs, '$use(_middleware: An5.An5Middleware): this { return this; }');

  new PythonGenerator(outPy).generate(models);
  const clientPy = fs.readFileSync(path.join(path.dirname(outPy), 'an5_client.py'), 'utf8');
  assertIncludes(clientPy, "def use(self, middleware: Callable[[Dict[str, Any]], Any]) -> 'An5Client':");
  assertIncludes(clientPy, 'self.adapter.use(middleware)');
  assertIncludes(clientPy, "def on(self, event: str, callback: Callable[..., Any]) -> 'An5Client':");
  assertIncludes(clientPy, 'self.adapter.on(event, callback)');
  assertIncludes(clientPy, "def off(self, event: str, callback: Callable[..., Any]) -> 'An5Client':");
  assertIncludes(clientPy, 'self.adapter.off(event, callback)');
  assertIncludes(clientPy, 'def emit(self, event: str, *args: Any) -> None:');
  assertIncludes(clientPy, 'self.adapter.emit(event, *args)');
});

test('TypeScript and Python generators emit NullsOrder and SortOrderInput for orderBy', async () => {
  const outTs = path.join(tmpRoot, 'ts-sort-nulls');
  const outPy = path.join(tmpRoot, 'py-sort-nulls', 'an5_metadata.py');
  const models = await parse('sort-nulls-gen', `
model Leaderboard {
  id    VARCHAR(64) @id
  score INTEGER?
  @@map("leaderboards")
}
`, 'postgres');

  new CodeGenerator(outTs).generate(models);
  const baseTs = fs.readFileSync(path.join(outTs, 'base.ts'), 'utf8');
  const modelTs = fs.readFileSync(path.join(outTs, 'Leaderboard.ts'), 'utf8');
  const indexTs = fs.readFileSync(path.join(outTs, 'index.ts'), 'utf8');
  assertIncludes(baseTs, "export type NullsOrder = 'first' | 'last';");
  assertIncludes(baseTs, 'export type SortOrderInput = { sort: SortOrder; nulls?: NullsOrder; };');
  assertIncludes(modelTs, 'export type LeaderboardOrderByInput = { id?: An5.SortOrder; score?: An5.SortOrder | An5.SortOrderInput };');
  assertIncludes(indexTs, 'export type NullsOrder = BaseAn5.NullsOrder;');
  assertIncludes(indexTs, 'export type SortOrderInput = BaseAn5.SortOrderInput;');

  new PythonGenerator(outPy).generate(models);
  const pyDir = path.dirname(outPy);
  const typesPy = fs.readFileSync(path.join(pyDir, 'an5_orm_types.py'), 'utf8');
  const initPy = fs.readFileSync(path.join(pyDir, '__init__.py'), 'utf8');
  assertIncludes(typesPy, 'class SortOrderInput:\n    """Type-safe sort direction with optional NULLS placement (\'first\' or \'last\')."""\n    sort: str = "asc"\n    nulls: Optional[str] = None');
  assertIncludes(typesPy, '    score: Optional[Union[str, SortOrderInput, Dict[str, Any]]] = None');
  assertIncludes(initPy, 'SortOrderInput,');
  assertIncludes(initPy, '"SortOrderInput"');
  assertIncludes(modelTs, 'export type LeaderboardOrderByWithAggregationInput = LeaderboardOrderByInput & { _count?:');
  assertIncludes(modelTs, 'orderBy?: LeaderboardOrderByWithAggregationInput | LeaderboardOrderByWithAggregationInput[];');
  assertIncludes(indexTs, 'export type LeaderboardOrderByWithAggregationInput = LeaderboardTypes.LeaderboardOrderByWithAggregationInput;');
  assertIncludes(typesPy, 'class LeaderboardOrderByWithAggregationInput:');
  assertIncludes(typesPy, '    _sum: Optional[Dict[str, Union[str, SortOrderInput]]] = None');
  assertIncludes(typesPy, '    in_: Optional[List[Optional[str]]] = None');
  assertIncludes(typesPy, '    not_in: Optional[List[Optional[str]]] = None');
  assertIncludes(initPy, 'LeaderboardOrderByWithAggregationInput,');
  assertIncludes(initPy, '"LeaderboardOrderByWithAggregationInput"');
});

test('TypeScript and Python generators emit typed compound unique filters on WhereInput', async () => {
  const outTs = path.join(tmpRoot, 'ts-compound-uniq');
  const outPy = path.join(tmpRoot, 'py-compound-uniq', 'an5_metadata.py');
  const models = await parse('compound-uniq-gen', `
model Membership {
  id        VARCHAR(64) @id
  tenantId  VARCHAR(64)
  email     VARCHAR(255)
  expiresAt TIMESTAMP?
  @@unique([tenantId, email])
  @@unique([tenantId, expiresAt])
  @@map("memberships")
}
`, 'postgres');

  new CodeGenerator(outTs).generate(models);
  const modelTs = fs.readFileSync(path.join(outTs, 'Membership.ts'), 'utf8');
  assertIncludes(modelTs, 'tenantId_email?: { tenantId: string; email: string };');
  assertIncludes(modelTs, 'tenantId_expiresAt?: { tenantId: string; expiresAt: Date | string | null };');

  new PythonGenerator(outPy).generate(models);
  const pyDir = path.dirname(outPy);
  const typesPy = fs.readFileSync(path.join(pyDir, 'an5_orm_types.py'), 'utf8');
  const initPy = fs.readFileSync(path.join(pyDir, '__init__.py'), 'utf8');
  assertIncludes(typesPy, 'class MembershipTenantIdEmailCompoundUniqueInput:');
  assertIncludes(typesPy, '    tenant_id: Optional[str] = None');
  assertIncludes(typesPy, '    expires_at: Optional[Union[datetime, str]] = None');
  assertIncludes(typesPy, "tenant_id_email: Optional[Union['MembershipTenantIdEmailCompoundUniqueInput', Dict[str, Any]]] = None");
  assertIncludes(initPy, 'MembershipTenantIdEmailCompoundUniqueInput,');
  assertIncludes(initPy, '"MembershipTenantIdEmailCompoundUniqueInput"');
});

test('TypeScript AggregateArgs and GroupByArgs accept string, array, and boolean-map selectors', async () => {
  const outTs = path.join(tmpRoot, 'ts-agg-selectors');
  const models = await parse('agg-selectors-gen', `
model Metric {
  id     VARCHAR(64) @id
  status VARCHAR(32)
  amount INTEGER
  note   VARCHAR(255)?
  @@map("metrics")
}
`, 'postgres');

  new CodeGenerator(outTs).generate(models);
  const modelTs = fs.readFileSync(path.join(outTs, 'Metric.ts'), 'utf8');
  assertIncludes(
    modelTs,
    "_count?: true | '_all' | { _all?: true; id?: true; status?: true; amount?: true; note?: true } | MetricScalarFieldEnum | ('_all' | MetricScalarFieldEnum)[];",
  );
  assertIncludes(modelTs, "_sum?: { amount?: true } | 'amount' | ('amount')[];");
  assertIncludes(modelTs, "_avg?: { amount?: true } | 'amount' | ('amount')[];");
  assertIncludes(modelTs, '_min?: { id?: true; status?: true; amount?: true; note?: true } | MetricScalarFieldEnum | MetricScalarFieldEnum[];');
  assertIncludes(modelTs, '_max?: { id?: true; status?: true; amount?: true; note?: true } | MetricScalarFieldEnum | MetricScalarFieldEnum[];');
});

test('Rust, Go, and .NET generators emit take=0, LIKE escaping, ILIKE, and NULL-safe IN/NOT IN guards', async () => {
  const models = await parse('sql-parity-guards', `
model Item {
  id    NVARCHAR(64) @id @default(uuid())
  code  NVARCHAR(255)
  group NVARCHAR(64)
  @@map("items")
}
`, 'sqlite');

  const rustDir = path.join(tmpRoot, 'sql-parity-rust');
  new RustGenerator(rustDir).generate(models);
  const rustClient = fs.readFileSync(path.join(rustDir, 'src', 'client.rs'), 'utf8');
  assertIncludes(rustClient, 'if args.take == Some(0) { return Ok(Vec::new()); }');

  const goDir = path.join(tmpRoot, 'sql-parity-go');
  new GolangGenerator(goDir).generate(models);
  const goClient = fs.readFileSync(path.join(goDir, 'client.go'), 'utf8');
  assertIncludes(goClient, 'func escapeLikePattern(raw string, dialect Dialect) (string, bool)');
  assertIncludes(goClient, `escapeClause = " ESCAPE '!'"`);
  assertIncludes(goClient, 'func (c *TableClient[T]) formatOrderExpr(colExpr string, dir string, nulls string) string');
  assertIncludes(goClient, 'func parseSortOrderSpec(raw interface{}, strict bool) (string, string, error)');
  assertIncludes(goClient, 'return colExpr + " " + dir + " NULLS " + nulls');

  const dotnetDir = path.join(tmpRoot, 'sql-parity-dotnet');
  new DotnetGenerator(dotnetDir).generate(models);
  const dotnetCtx = fs.readFileSync(path.join(dotnetDir, 'An5DbContext.cs'), 'utf8');
  assertIncludes(dotnetCtx, 'private static string BuildLikeCondition(');
  assertIncludes(dotnetCtx, `var escapeClause = needsEscape ? " ESCAPE '!'" : string.Empty;`);
  assertIncludes(dotnetCtx, `if (dialect == An5Dialect.Postgres) return $"{col} ILIKE {p}{escapeClause}";`);
  assertIncludes(dotnetCtx, `parts.Add(opSql == "IN" ? $"{col} IS NULL" : $"{col} IS NOT NULL");`);
  assertIncludes(dotnetCtx, `outList.Add(op == "in" ? $"({listExpr} OR {col} IS NULL)" : $"({listExpr} AND {col} IS NOT NULL)");`);
  assertIncludes(dotnetCtx, 'private static string FormatOrderExpr(string col, object rawSpec, An5Dialect dialect)');
  assertIncludes(dotnetCtx, 'return $"{col} {dirStr} NULLS {nulls}";');
});

// ─── Summary ──────────────────────────────────────────────────────────────────

run()
  .then(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`);
    process.exit(failed > 0 ? 1 : 0);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });

function assertEq(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error(`${msg || 'Assert'}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function assertIncludes(haystack, needle) {
  if (!haystack.includes(needle)) {
    throw new Error(`expected output to include ${JSON.stringify(needle)}`);
  }
}
