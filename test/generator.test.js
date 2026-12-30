/**
 * an5Orm Generator Unit Tests
 * Tests for schema parser and code generation.
 * Run: node test/generator.test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

let passed = 0;
let failed = 0;
let skipped = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.log(`  ✗ ${name}`);
    console.log(`    ${err.message}`);
  }
}

function testIf(condition, name, fn) {
  if (condition) {
    test(name, fn);
  } else {
    skipped++;
    console.log(`  - ${name} (skipped: sibling path not present)`);
  }
}

function assertEq(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error(`${msg || 'Assert'}: expected "${expected}", got "${actual}"`);
  }
}

function assertIncludes(str, substr, msg) {
  if (!str || !str.includes(substr)) {
    throw new Error(`${msg || 'Assert'}: "${str}" does not contain "${substr}"`);
  }
}

function assertExists(filePath, msg) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`${msg || 'Assert'}: file not found: ${filePath}`);
  }
}

const hasAn5Schema = fs.existsSync(path.join(__dirname, '..', '..', 'an5Schema'));
const hasAn5Client = fs.existsSync(path.join(__dirname, '..', '..', 'an5Client'));

console.log('\n=== Generator Unit Tests ===\n');

// ─── Schema file tests ───────────────────────────────────────────────────────

console.log('Schema Files:');

testIf(hasAn5Schema, 'test1.an5 exists and is valid', () => {
  const schemaPath = path.join(__dirname, '..', '..', 'an5Schema', 'test1.an5');
  assertExists(schemaPath);
  const content = fs.readFileSync(schemaPath, 'utf8');
  assertIncludes(content, 'model User');
  assertIncludes(content, 'id');
  assertIncludes(content, 'email');
  assertIncludes(content, 'NVARCHAR');
  assertIncludes(content, 'DATETIME2');
});

testIf(hasAn5Schema, 'test2.an5 exists and has Order model', () => {
  const schemaPath = path.join(__dirname, '..', '..', 'an5Schema', 'test2.an5');
  assertExists(schemaPath);
  const content = fs.readFileSync(schemaPath, 'utf8');
  assertIncludes(content, 'model Order');
  assertIncludes(content, 'INT');
});

testIf(hasAn5Schema, 'schema files parse model headers correctly', () => {
  const schemaPath = path.join(__dirname, '..', '..', 'an5Schema', 'test1.an5');
  const content = fs.readFileSync(schemaPath, 'utf8');
  const modelMatch = content.match(/model\s+(\w+)\s*\{/);
  assertEq(modelMatch[1], 'User');
});

testIf(hasAn5Schema, 'schema files use SQL Server types directly', () => {
  const schemaPath = path.join(__dirname, '..', '..', 'an5Schema', 'test1.an5');
  const content = fs.readFileSync(schemaPath, 'utf8');
  assertIncludes(content, 'NVARCHAR(');
  assertIncludes(content, 'DATETIME2');
  assert(!content.includes('String '), 'Should not use generic String type');
  assert(!content.includes('DateTime '), 'Should not use generic DateTime type');
});

// ─── Generator source tests ──────────────────────────────────────────────────

console.log('\nGenerator Source:');

test('parser.ts exists', () => {
  const parserPath = path.join(__dirname, '..', 'generator', 'src', 'parser.ts');
  assertExists(parserPath);
});

test('code-generator.ts exists', () => {
  const genPath = path.join(__dirname, '..', 'generator', 'src', 'code-generator.ts');
  assertExists(genPath);
});

test('metadata-generator.ts exists', () => {
  const metaPath = path.join(__dirname, '..', 'generator', 'src', 'metadata-generator.ts');
  assertExists(metaPath);
});

test('python-generator.ts exists', () => {
  const pyPath = path.join(__dirname, '..', 'generator', 'src', 'python-generator.ts');
  assertExists(pyPath);
});

test('dotnet-generator.ts exists', () => {
  const dotnetPath = path.join(__dirname, '..', 'generator', 'src', 'dotnet-generator.ts');
  assertExists(dotnetPath);
});

test('golang-generator.ts exists', () => {
  const goPath = path.join(__dirname, '..', 'generator', 'src', 'golang-generator.ts');
  assertExists(goPath);
});

test('rust-generator.ts exists', () => {
  const rustPath = path.join(__dirname, '..', 'generator', 'src', 'rust-generator.ts');
  assertExists(rustPath);
});

for (const language of ['java', 'kotlin', 'swift']) {
  test(`${language}-generator.ts exists`, () => {
    assertExists(path.join(__dirname, '..', 'generator', 'src', `${language}-generator.ts`));
  });
}

test('api.ts exposes the generators without running the CLI', () => {
  const apiPath = path.join(__dirname, '..', 'generator', 'src', 'api.ts');
  assertExists(apiPath);
  const content = fs.readFileSync(apiPath, 'utf8');
  for (const exported of [
    'SchemaParser',
    'CodeGenerator',
    'MetadataGenerator',
    'PythonGenerator',
    'DotnetGenerator',
    'GolangGenerator',
    'RustGenerator',
    'JavaGenerator',
    'KotlinGenerator',
    'SwiftGenerator',
  ]) {
    assertIncludes(content, exported);
  }
  assert.ok(
    !content.includes("import './index'"),
    'api.ts must not import ./index, which would run the CLI on import'
  );
});

test('package.json exposes the generator entrypoint', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.ok(pkg.exports, 'expected an exports map');
  assert.strictEqual(pkg.exports['.'].default, './dist/index.js');
  assert.strictEqual(pkg.exports['./generator'].default, './dist/generator/src/api.js');
  assertIncludes(pkg.scripts.build, 'generator/tsconfig.json');
});

test('types.ts exists with Model and Field interfaces', () => {
  const typesPath = path.join(__dirname, '..', 'generator', 'src', 'types.ts');
  assertExists(typesPath);
  const content = fs.readFileSync(typesPath, 'utf8');
  assertIncludes(content, 'Model');
  assertIncludes(content, 'Field');
});

test('generator index.ts has main function', () => {
  const indexPath = path.join(__dirname, '..', 'generator', 'src', 'index.ts');
  assertExists(indexPath);
  const content = fs.readFileSync(indexPath, 'utf8');
  assertIncludes(content, 'SchemaParser');
  assertIncludes(content, 'CodeGenerator');
  assertIncludes(content, 'MetadataGenerator');
  assertIncludes(content, 'GolangGenerator');
  assertIncludes(content, 'RustGenerator');
});

// ─── Generated output tests ──────────────────────────────────────────────────

console.log('\nGenerated Output:');

testIf(hasAn5Client, 'an5Client/typescript/index.ts exists', () => {
  const indexPath = path.join(__dirname, '..', '..', 'an5Client', 'typescript', 'index.ts');
  assertExists(indexPath);
});

testIf(hasAn5Client, 'an5Client/typescript/base.ts exists with An5 namespace', () => {
  const basePath = path.join(__dirname, '..', '..', 'an5Client', 'typescript', 'base.ts');
  assertExists(basePath);
  const content = fs.readFileSync(basePath, 'utf8');
  assertIncludes(content, 'namespace An5');
  assertIncludes(content, 'An5ClientKnownRequestError');
  assertIncludes(content, 'equals?: string');
  assertIncludes(content, 'equals?: number');
  assertIncludes(content, 'multiply?: number');
  assertIncludes(content, 'divide?: number');
  assertIncludes(content, 'AggregateArgs = any');
  assertIncludes(content, 'GroupByArgs = any');
  assertIncludes(content, 'aggregate(args: AggregateArgs)');
  assertIncludes(content, 'groupBy(args: GroupByArgs)');
});

testIf(hasAn5Client, 'an5Client/typescript model where inputs expose logical filters', () => {
  const userPath = path.join(__dirname, '..', '..', 'an5Client', 'typescript', 'User.ts');
  assertExists(userPath);
  const content = fs.readFileSync(userPath, 'utf8');
  assertIncludes(content, 'AND?: UserWhereInput | UserWhereInput[]');
  assertIncludes(content, 'OR?: UserWhereInput[]');
  assertIncludes(content, 'NOT?: UserWhereInput | UserWhereInput[]');
});

test('code generator emits relation selects as part of the public contract', () => {
  const genPath = path.join(__dirname, '..', 'generator', 'src', 'code-generator.ts');
  assertExists(genPath);
  const content = fs.readFileSync(genPath, 'utf8');
  assertIncludes(content, "const selectRels = model.relations.map");
  assertIncludes(content, "?: boolean | ${r.type}FindManyArgs");
  assertIncludes(content, "_count?: boolean | { select?:");
});

testIf(hasAn5Client, 'an5Client/typescript groupBy args are model-aware', () => {
  const orderPath = path.join(__dirname, '..', '..', 'an5Client', 'typescript', 'Order.ts');
  assertExists(orderPath);
  const content = fs.readFileSync(orderPath, 'utf8');
  assertIncludes(content, "export type OrderScalarFieldEnum = 'id' | 'userId' | 'total' | 'createdAt'");
  assertIncludes(content, 'export type OrderAggregateHavingInput = { AND?: OrderAggregateHavingInput | OrderAggregateHavingInput[]');
  assertIncludes(content, '_count?: { _all?: An5.NumberFilter | number');
  assertIncludes(content, 'export type OrderGroupByArgs = { by: OrderScalarFieldEnum | OrderScalarFieldEnum[]');
  assertIncludes(content, 'having?: OrderAggregateHavingInput');
  assertIncludes(content, '_sum?: { total?: true }');
  assertIncludes(content, 'OrderGroupByArgs');
});

testIf(hasAn5Client, 'an5Client/typescript aggregate args are model-aware', () => {
  const orderPath = path.join(__dirname, '..', '..', 'an5Client', 'typescript', 'Order.ts');
  assertExists(orderPath);
  const content = fs.readFileSync(orderPath, 'utf8');
  assertIncludes(content, 'export type OrderAggregateArgs = { where?: OrderWhereInput');
  assertIncludes(content, '_sum?: { total?: true }');
  assertIncludes(content, '_avg?: { total?: true }');
  assertIncludes(content, 'OrderAggregateArgs');
});

testIf(hasAn5Client, 'an5Client/typescript/an5Metadata.ts exists', () => {
  const metaPath = path.join(__dirname, '..', '..', 'an5Client', 'typescript', 'an5Metadata.ts');
  assertExists(metaPath);
  const content = fs.readFileSync(metaPath, 'utf8');
  assertIncludes(content, 'modelToTable');
  assertIncludes(content, 'modelDescriptions');
  assertIncludes(content, 'relationMap');
  assertIncludes(content, 'modelFields');
  assertIncludes(content, 'description:');
});

testIf(hasAn5Client, 'an5Client/python files exist and have An5Client & models', () => {
  const pyDir = path.join(__dirname, '..', '..', 'an5Client', 'python');
  assertExists(path.join(pyDir, 'an5_metadata.py'));
  assertExists(path.join(pyDir, 'an5_models.py'));
  assertExists(path.join(pyDir, 'an5_client.py'));
  assertExists(path.join(pyDir, '__init__.py'));

  const metaContent = fs.readFileSync(path.join(pyDir, 'an5_metadata.py'), 'utf8');
  assertIncludes(metaContent, 'MODEL_TO_TABLE');
  assertIncludes(metaContent, 'MODEL_DESCRIPTIONS');
  assertIncludes(metaContent, 'MODEL_FIELDS');

  // Per-model entity files like dotnet (<Model>.cs)
  assertExists(path.join(pyDir, 'User.py'));
  assertExists(path.join(pyDir, 'Order.py'));
  const userContent = fs.readFileSync(path.join(pyDir, 'User.py'), 'utf8');
  assertIncludes(userContent, '@dataclass');
  assertIncludes(userContent, 'class User:');
  assertIncludes(userContent, 'class UserRow(');

  // an5_models.py stays as backward-compat aggregator
  const modelsContent = fs.readFileSync(path.join(pyDir, 'an5_models.py'), 'utf8');
  assertIncludes(modelsContent, 'from .User import');
  assertIncludes(modelsContent, 'UserRow');

  const clientContent = fs.readFileSync(path.join(pyDir, 'an5_client.py'), 'utf8');
  assertIncludes(clientContent, 'class An5Client:');
  assertIncludes(clientContent, 'def use(self, middleware:');
  assertIncludes(clientContent, 'def on(self, event: str, callback:');
  assertIncludes(clientContent, 'def off(self, event: str, callback:');
  assertIncludes(clientContent, 'self.users: AdapterTableClient');
  assertIncludes(clientContent, 'from an5_adapter import An5Adapter');
  assert.ok(!clientContent.includes('.an5_adapter'), 'Generated client must not reference missing .an5_adapter module (Pylance reportMissingImports)');
});

testIf(hasAn5Client, 'an5Client/dotnet files exist with complete CRUD methods', () => {
  const dotnetDir = path.join(__dirname, '..', '..', 'an5Client', 'dotnet');
  assertExists(path.join(dotnetDir, 'User.cs'));
  assertExists(path.join(dotnetDir, 'Order.cs'));
  assertExists(path.join(dotnetDir, 'An5DbContext.cs'));

  const dbCtxContent = fs.readFileSync(path.join(dotnetDir, 'An5DbContext.cs'), 'utf8');
  assertIncludes(dbCtxContent, 'public int Count(');
  assertIncludes(dbCtxContent, 'public int CreateMany(');
  assertIncludes(dbCtxContent, 'public int UpdateMany(');
  assertIncludes(dbCtxContent, 'public int DeleteMany(');
  assertIncludes(dbCtxContent, 'public T Upsert(');
  assertIncludes(dbCtxContent, 'public interface IVectorStoreProvider');
  assertIncludes(dbCtxContent, 'public sealed class NBaseVectorClient');
  assertIncludes(dbCtxContent, 'public int IndexVectors(');
  assertIncludes(dbCtxContent, 'SearchHybridAsync');
});

testIf(hasAn5Client, 'an5Client/golang files exist with models and generic client', () => {
  const goDir = path.join(__dirname, '..', '..', 'an5Client', 'golang');
  assertExists(path.join(goDir, 'client.go'));
  assertExists(path.join(goDir, 'config.go'));

  // Per-model files like dotnet (<Model>.cs): struct + ORM types each
  assertExists(path.join(goDir, 'User.go'));
  assertExists(path.join(goDir, 'Order.go'));

  const userContent = fs.readFileSync(path.join(goDir, 'User.go'), 'utf8');
  assertIncludes(userContent, 'type User struct {');
  assertIncludes(userContent, 'type UserWhereInput struct');
  assertIncludes(userContent, 'type UserFindManyArgs struct');

  const orderContent = fs.readFileSync(path.join(goDir, 'Order.go'), 'utf8');
  assertIncludes(orderContent, 'type Order struct {');

  const clientContent = fs.readFileSync(path.join(goDir, 'client.go'), 'utf8');
  assertIncludes(clientContent, 'type An5DbContext struct');
  assertIncludes(clientContent, 'type TableClient[T any] struct');
  assertIncludes(clientContent, 'func (c *TableClient[T]) FindMany(');
  assertIncludes(clientContent, 'func (c *TableClient[T]) CreateMany(');
  assertIncludes(clientContent, 'func (c *TableClient[T]) IndexVectors(');
  assertIncludes(clientContent, 'func (c *TableClient[T]) VectorSearch(');
  assertIncludes(clientContent, 'type VectorStoreProvider interface');
  assertIncludes(clientContent, 'type NBaseVectorClient struct');
  assertIncludes(clientContent, 'direction := strings.ToUpper(fv.Elem().String())');
  assert.ok(!clientContent.includes('fv.Pointer()'), 'Go client must not convert reflect pointer to SortOrder');
  assert.ok(!clientContent.includes('type UserWhereInput'), 'Per-model types must live in <Model>.go, not client.go');
});

test('golang generator emits safe SortOrder reflection', () => {
  const generatorPath = path.join(__dirname, '..', 'generator', 'src', 'golang-generator.ts');
  const content = fs.readFileSync(generatorPath, 'utf8');
  assertIncludes(content, 'direction := strings.ToUpper(fv.Elem().String())');
  assert.ok(!content.includes('fv.Pointer()'), 'Go generator must not emit invalid reflect pointer conversion');
});

test('golang generator emits per-model files like dotnet', () => {
  const generatorPath = path.join(__dirname, '..', 'generator', 'src', 'golang-generator.ts');
  const content = fs.readFileSync(generatorPath, 'utf8');
  assertIncludes(content, 'generateModelFile');
  assertIncludes(content, '`${model.name}.go`');
});

testIf(hasAn5Client, 'an5Client/rust crate exists with models and client builders', () => {
  const rustDir = path.join(__dirname, '..', '..', 'an5Client', 'rust');
  assertExists(path.join(rustDir, 'Cargo.toml'));
  assertExists(path.join(rustDir, 'src', 'lib.rs'));
  assertExists(path.join(rustDir, 'src', 'models.rs'));
  assertExists(path.join(rustDir, 'src', 'filters.rs'));
  assertExists(path.join(rustDir, 'src', 'client.rs'));
  assertExists(path.join(rustDir, 'src', 'metadata.rs'));
  assertExists(path.join(rustDir, 'src', 'config.rs'));

  const modelsContent = fs.readFileSync(path.join(rustDir, 'src', 'models.rs'), 'utf8');
  assertIncludes(modelsContent, 'pub struct User');
  assertIncludes(modelsContent, 'UserWhereInput');
  assertIncludes(modelsContent, 'UserFindManyArgs');
  assertIncludes(modelsContent, 'UserAggregateArgs');
  assertIncludes(modelsContent, 'UserUpdateArgs');
  assertIncludes(modelsContent, 'UserUpsertArgs');
  assertIncludes(modelsContent, 'UserVectorSearchArgs');
  assertIncludes(modelsContent, 'UserHybridVectorSearchArgs');

  // Typed, executing handles replace the old SQL-only builders.
  const clientContent = fs.readFileSync(path.join(rustDir, 'src', 'client.rs'), 'utf8');
  assertIncludes(clientContent, 'pub struct An5Client');
  assertIncludes(clientContent, 'cosine_similarity');
  assertIncludes(clientContent, 'use an5_adapters::');
  assertIncludes(clientContent, 'pub fn user(&self) -> UserTable');
  assertIncludes(clientContent, 'pub struct UserTable');
  assertIncludes(clientContent, 'pub async fn find_many(&self, args: &UserFindManyArgs)');
  assertIncludes(clientContent, 'pub async fn vector_search(&self, args: &UserVectorSearchArgs)');
  assertIncludes(clientContent, 'pub async fn vector_search_hybrid(&self, args: &UserHybridVectorSearchArgs)');
  assertIncludes(clientContent, 'pub async fn index_vectors_with_text(&self, args: &IndexVectorsArgs, text_field: Option<&str>)');
  assertIncludes(clientContent, 'pub async fn aggregate(&self, args: &UserAggregateArgs)');
  assertIncludes(clientContent, 'pub async fn create(&self, data: &UserCreateInput)');
  assertIncludes(clientContent, 'pub async fn create_with_projections(');
  assertIncludes(clientContent, 'pub async fn create_many(&self, data: &[UserCreateInput])');
  assertIncludes(clientContent, 'pub async fn create_many_skip_duplicates(&self, data: &[UserCreateInput]) -> Result<u64>');
  assertIncludes(clientContent, 'pub async fn update_many(&self, args: &UserUpdateArgs)');
  assertIncludes(clientContent, 'pub async fn delete(&self, args: &UserFindUniqueArgs) -> Result<Option<User>>');
  assertIncludes(clientContent, 'pub async fn delete_many(&self, args: &UserFindUniqueArgs)');
  assertIncludes(clientContent, 'pub async fn upsert(&self, args: &UserUpsertArgs)');
  assertIncludes(clientContent, 'pub async fn upsert_with_projections(');
  assertIncludes(clientContent, '.table("User")');
  assertIncludes(clientContent, 'pub fn table(&self, name: &str) -> TableClient');

  // Schema defaults make the column optional, matching CreateInput.
  assertIncludes(modelsContent, 'pub created_at: Option<DateTime<Utc>>');

  const cargoContent = fs.readFileSync(path.join(rustDir, 'Cargo.toml'), 'utf8');
  assertIncludes(cargoContent, 'name = "an5-client"');
  assertIncludes(cargoContent, 'serde');
  assertIncludes(cargoContent, 'an5-adapters');
});

test('rust generator emits postgres placeholder and serde derives', () => {
  const generatorPath = path.join(__dirname, '..', 'generator', 'src', 'rust-generator.ts');
  const content = fs.readFileSync(generatorPath, 'utf8');
  assertIncludes(content, 'class RustGenerator');
  assertIncludes(content, 'generateCargoToml');
  assertIncludes(content, 'SortOrder');
});

test('python generator emits per-model files like dotnet', () => {
  const generatorPath = path.join(__dirname, '..', 'generator', 'src', 'python-generator.ts');
  const content = fs.readFileSync(generatorPath, 'utf8');
  assertIncludes(content, 'generateModelFile');
  assertIncludes(content, 'generateModelsIndex');
  assertIncludes(content, '`${model.name}.py`');
});

test('python generator imports adapter from installed package only', () => {
  const generatorPath = path.join(__dirname, '..', 'generator', 'src', 'python-generator.ts');
  const content = fs.readFileSync(generatorPath, 'utf8');
  assertIncludes(content, 'from an5_adapter import An5Adapter');
  assert.ok(!content.includes('.an5_adapter'), 'Template must not emit unresolvable .an5_adapter fallback (Pylance reportMissingImports)');
});

// ─── ORM core file tests ─────────────────────────────────────────────────────

console.log('\nORM Core:');

test('index.ts exists with metadata and adapter exports', () => {
  const indexPath = path.join(__dirname, '..', 'index.ts');
  assertExists(indexPath);
  const content = fs.readFileSync(indexPath, 'utf8');
  assertIncludes(content, 'An5ClientKnownRequestError');
  assertIncludes(content, 'DEFAULT_METADATA');
  assertIncludes(content, 'An5Adapter');
});

test('push.ts exists and applies the schema through the dialect layer', () => {
  const pushPath = path.join(__dirname, '..', 'push.ts');
  assertExists(pushPath);
  const content = fs.readFileSync(pushPath, 'utf8');
  assertIncludes(content, 'async function push');
  // The SQL moved into generator/src/dialect.ts when push became provider aware.
  // Asserting the statement here kept failing long after the code was correct, and
  // this file gates the publish job through `npm run test:full`.
  assertIncludes(content, 'applySchema');
  assertIncludes(content, 'dialectFor');
});

test('the dialect layer is where the table is created', () => {
  const dialectPath = path.join(__dirname, '..', 'generator', 'src', 'dialect.ts');
  assertExists(dialectPath);
  const content = fs.readFileSync(dialectPath, 'utf8');
  assertIncludes(content, 'CREATE TABLE');
  assertIncludes(content, 'CREATE INDEX');
  assertIncludes(content, 'ALTER TABLE');
});

test('pull.ts exists with pull function', () => {
  const pullPath = path.join(__dirname, '..', 'pull.ts');
  assertExists(pullPath);
  const content = fs.readFileSync(pullPath, 'utf8');
  assertIncludes(content, 'async function pull');
  assertIncludes(content, 'sys.tables');
});

test('seed.ts exists', () => {
  const seedPath = path.join(__dirname, '..', 'seed.ts');
  assertExists(seedPath);
});

test('cleanup.ts exists', () => {
  const cleanupPath = path.join(__dirname, '..', 'cleanup.ts');
  assertExists(cleanupPath);
});

// ─── Summary ─────────────────────────────────────────────────────────────────

console.log(`\n=== Results: ${passed} passed, ${failed} failed, ${skipped} skipped ===\n`);
process.exit(failed > 0 ? 1 : 0);
