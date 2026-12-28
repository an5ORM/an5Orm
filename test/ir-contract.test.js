const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  AN5_CONTRACT_VERSION,
  AN5_CONTRACT_MAJOR,
  buildSchemaIr,
  validateSchemaIr,
  parseContractMajor,
  MetadataGenerator,
  PythonGenerator,
} = require('../dist/generator/src/api.js');

const sampleModels = [
  {
    name: 'User',
    schemaName: 'public',
    tableName: 'users',
    provider: 'postgres',
    description: 'Application user',
    fields: [
      { name: 'id', type: 'string', sqlType: 'UUID', isOptional: false, hasDefault: true, isId: true },
      { name: 'email', type: 'string', sqlType: 'TEXT', isOptional: false, hasDefault: false, isId: false },
    ],
    relations: [
      { name: 'orders', type: 'Order', isArray: true, isOptional: false, foreignKey: 'userId', localKey: 'id', relationName: 'UserOrders' },
    ],
  },
];

test('an5-ir.schema.json exists and matches contract major version', () => {
  const schemaPath = path.join(__dirname, '..', 'generator', 'an5-ir.schema.json');
  const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
  assert.equal(schema.type, 'object');
  assert.deepEqual(schema.required, ['schemaVersion', 'provider', 'models']);
  assert.match(AN5_CONTRACT_VERSION, new RegExp(`^${AN5_CONTRACT_MAJOR}\\.`));
  assert.equal(parseContractMajor('1.4.2'), 1);
  assert.equal(parseContractMajor('2.0.0'), 2);
  assert.equal(parseContractMajor('not-semver'), null);
});

test('buildSchemaIr emits valid v1 IR and validateSchemaIr rejects invalid/incompatible contracts', () => {
  const ir = buildSchemaIr(sampleModels, 'postgres');
  assert.equal(ir.schemaVersion, AN5_CONTRACT_VERSION);
  assert.equal(ir.provider, 'postgres');
  assert.equal(ir.models[0].qualifiedTable, 'public.users');
  assert.equal(ir.models[0].fields[0].isId, true);
  assert.deepEqual(validateSchemaIr(ir), { ok: true, errors: [] });

  const majorMismatch = validateSchemaIr({ ...ir, schemaVersion: '2.0.0' });
  assert.equal(majorMismatch.ok, false);
  assert.ok(majorMismatch.errors.some((e) => e.includes('major 2')));

  const badSemver = validateSchemaIr({ ...ir, schemaVersion: 'bad' });
  assert.equal(badSemver.ok, false);

  const missingFields = validateSchemaIr({ schemaVersion: '1.0.0', provider: 'postgres', models: [{ name: 'User' }] });
  assert.equal(missingFields.ok, false);
});

test('MetadataGenerator and PythonGenerator embed matching contract version', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-ir-contract-'));
  try {
    const tsMetaPath = path.join(tmpDir, 'an5Metadata.ts');
    new MetadataGenerator(tsMetaPath).generate(sampleModels);
    const tsMeta = fs.readFileSync(tsMetaPath, 'utf8');
    assert.ok(tsMeta.includes(`export const contractVersion = "${AN5_CONTRACT_VERSION}";`));

    const pyMetaPath = path.join(tmpDir, 'an5_metadata.py');
    new PythonGenerator(pyMetaPath).generate(sampleModels);
    const pyMeta = fs.readFileSync(pyMetaPath, 'utf8');
    const pyClient = fs.readFileSync(path.join(tmpDir, 'an5_client.py'), 'utf8');
    assert.ok(pyMeta.includes(`CONTRACT_VERSION = "${AN5_CONTRACT_VERSION}"`));
    assert.ok(pyClient.includes('"contract_version": CONTRACT_VERSION'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
