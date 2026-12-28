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

test('parseContractMajor rejects surrounding whitespace to match an5-ir.schema.json', () => {
  const schemaPath = path.join(__dirname, '..', 'generator', 'an5-ir.schema.json');
  const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
  const pattern = new RegExp(schema.properties.schemaVersion.pattern);

  assert.equal(parseContractMajor(' 1.0.0'), null);
  assert.equal(parseContractMajor('1.0.0 '), null);
  assert.equal(pattern.test(' 1.0.0'), false);
  assert.equal(pattern.test('1.0.0 '), false);
  assert.equal(parseContractMajor('1.2.3-rc.1'), 1);
  assert.equal(pattern.test('1.2.3-rc.1'), true);
});

test('validateSchemaIr enforces provider enum, relationName, optional fields, and duplicate names', () => {
  const schemaPath = path.join(__dirname, '..', 'generator', 'an5-ir.schema.json');
  const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
  assert.ok(schema.properties.provider.enum.includes('googlesheets'));

  const base = buildSchemaIr(sampleModels, 'postgres');

  // Unknown provider rejected
  const badProvider = validateSchemaIr({ ...base, provider: 'oracle' });
  assert.equal(badProvider.ok, false);
  assert.ok(badProvider.errors.some((e) => e.includes('provider must be one of')));

  // Missing or non-string relationName rejected
  const missingRelName = structuredClone(base);
  delete missingRelName.models[0].relations[0].relationName;
  assert.equal(validateSchemaIr(missingRelName).ok, false);
  assert.ok(validateSchemaIr(missingRelName).errors.some((e) => e.includes('relationName must be a string')));

  // Valid compoundUniques accepted and cloned without aliasing input
  const withComposite = [
    {
      ...sampleModels[0],
      compoundUniques: [['email', 'id']],
    },
  ];
  const irComposite = buildSchemaIr(withComposite, 'postgres');
  withComposite[0].compoundUniques[0].push('mutated');
  assert.deepEqual(irComposite.models[0].compoundUniques, [['email', 'id']]);
  assert.deepEqual(validateSchemaIr(irComposite), { ok: true, errors: [] });

  // Malformed compoundUniques, viewSql, and description rejected
  const badOptional = structuredClone(irComposite);
  badOptional.models[0].compoundUniques = [['email', '']];
  badOptional.models[0].viewSql = 123;
  badOptional.models[0].description = false;
  badOptional.models[0].fields[0].description = 42;
  badOptional.models[0].relations[0].description = {};
  const badOptionalRes = validateSchemaIr(badOptional);
  assert.equal(badOptionalRes.ok, false);
  assert.ok(badOptionalRes.errors.some((e) => e.includes('compoundUniques[0][1]')));
  assert.ok(badOptionalRes.errors.some((e) => e.includes('models[0].viewSql')));
  assert.ok(badOptionalRes.errors.some((e) => e.includes('models[0].description')));
  assert.ok(badOptionalRes.errors.some((e) => e.includes('fields[0].description')));
  assert.ok(badOptionalRes.errors.some((e) => e.includes('relations[0].description')));

  // Duplicate model, field, and relation names rejected
  const dupModel = structuredClone(base);
  dupModel.models.push(structuredClone(base.models[0]));
  assert.ok(validateSchemaIr(dupModel).errors.some((e) => e.includes('Duplicate model name "User"')));

  const dupField = structuredClone(base);
  dupField.models[0].fields.push(structuredClone(base.models[0].fields[0]));
  assert.ok(validateSchemaIr(dupField).errors.some((e) => e.includes('Duplicate field name "id"')));

  const dupRel = structuredClone(base);
  dupRel.models[0].relations.push(structuredClone(base.models[0].relations[0]));
  assert.ok(validateSchemaIr(dupRel).errors.some((e) => e.includes('Duplicate relation name "orders"')));
});
