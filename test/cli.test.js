const assert = require('assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');

const { loadConfig } = require('../dist/generator/src/config');

const ROOT = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const CLI_PATH = path.join(ROOT, 'dist', 'cli.js');

test('package.json declares runnable CLI binaries', () => {
  assert.ok(pkg.bin, 'package.json must declare bin');
  assert.strictEqual(pkg.bin.an5, './dist/cli.js');
  assert.strictEqual(pkg.bin['an5-orm'], './dist/cli.js');
  assert.strictEqual(pkg.bin.orm, './dist/cli.js');
  assert.ok(fs.existsSync(CLI_PATH), 'dist/cli.js must exist');
});

test('cli --help outputs usage information and commands', () => {
  const output = execFileSync(process.execPath, [CLI_PATH, '--help'], {
    encoding: 'utf8',
  });
  assert.match(output, /Usage:/);
  assert.match(output, /an5 <command>/);
  assert.match(output, /generate/);
  assert.match(output, /db:push/);
  assert.match(output, /db:pull/);
  assert.match(output, /db:migrate/);
  assert.match(output, /--allow-destructive/);
  assert.match(output, /--no-snapshot/);
  assert.match(output, /db:seed/);
  assert.match(output, /db:cleanup/);
  assert.match(output, /db:snapshot/);
  assert.match(output, /db:restore/);
});

test('cli -h and empty args show help', () => {
  const outputH = execFileSync(process.execPath, [CLI_PATH, '-h'], {
    encoding: 'utf8',
  });
  assert.match(outputH, /Usage:/);

  const outputEmpty = execFileSync(process.execPath, [CLI_PATH], {
    encoding: 'utf8',
  });
  assert.match(outputEmpty, /Usage:/);
});

test('cli --version outputs package version', () => {
  const output = execFileSync(process.execPath, [CLI_PATH, '--version'], {
    encoding: 'utf8',
  });
  assert.strictEqual(output.trim(), `@an5/orm v${pkg.version}`);
});

test('cli fails on unknown command with advice', () => {
  let thrown = false;
  try {
    execFileSync(process.execPath, [CLI_PATH, 'nonexistent-command'], {
      encoding: 'utf8',
      stdio: 'pipe',
    });
  } catch (err) {
    thrown = true;
    assert.match(err.stderr || err.stdout, /Unknown command: "nonexistent-command"/);
    assert.match(err.stderr || err.stdout, /Run "an5 --help"/);
  }
  assert.ok(thrown, 'Should exit with non-zero code on unknown command');
});

function cleanSandboxEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  delete env.DATABASE_URL;
  return env;
}

test('cli init creates a valid SQLite config and schema for all templates', () => {
  for (const [template, expectedFiles] of [
    ['basic', ['User.an5', 'Post.an5']],
    ['rag-vector', ['Document.an5', 'DocumentChunk.an5']],
    ['api', ['User.an5', 'Session.an5', 'Item.an5']],
  ]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `an5-init-${template}-`));
    try {
      const output = execFileSync(process.execPath, [CLI_PATH, 'init', '--template', template], {
        cwd: dir,
        encoding: 'utf8',
        env: cleanSandboxEnv(),
      });
      assert.match(output, /Initialized AN5 sandbox/);
      assert.ok(fs.existsSync(path.join(dir, 'an5Orm.config.js')), 'Expected an5Orm.config.js');
      assert.ok(fs.existsSync(path.join(dir, '.env')), 'Expected .env');

      const loaded = loadConfig(dir);
      assert.strictEqual(loaded.outputs.typescriptDir, path.join(fs.realpathSync(dir), 'generated', 'an5-client'));
      assert.strictEqual(
        loaded.outputs.typescriptMetadataFile,
        path.join(fs.realpathSync(dir), 'generated', 'an5-client', 'an5Metadata.ts'),
      );
      assert.deepStrictEqual(loaded.configuredOutputs, ['typescript']);

      for (const file of expectedFiles) {
        assert.ok(fs.existsSync(path.join(dir, 'an5Schema', file)), `Expected ${file}`);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('cli init rejects unknown templates and unknown flags', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-init-err-'));
  try {
    assert.throws(
      () => execFileSync(process.execPath, [CLI_PATH, 'init', '--template', 'nonexistent'], { cwd: dir, stdio: 'pipe' }),
      /Unknown template "nonexistent"/,
    );
    assert.throws(
      () => execFileSync(process.execPath, [CLI_PATH, 'init', '--provider', 'oracle'], { cwd: dir, stdio: 'pipe' }),
      /Unknown provider "oracle"/,
    );
    assert.throws(
      () => execFileSync(process.execPath, [CLI_PATH, 'init', '--bogus'], { cwd: dir, stdio: 'pipe' }),
      /Unknown option "--bogus"/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cli init --provider and --python scaffold valid schemas and generate clients across providers', () => {
  for (const [providerArg, expectedProviderLabel] of [
    ['postgres', 'PostgreSQL (postgres)'],
    ['mysql', 'MySQL (mysql)'],
    ['mssql', 'SQL Server (mssql)'],
  ]) {
    for (const template of ['basic', 'rag-vector', 'api']) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), `an5-init-${providerArg}-${template}-`));
      try {
        const initOut = execFileSync(
          process.execPath,
          [CLI_PATH, 'init', '--provider', providerArg, '--template', template, '--python'],
          { cwd: dir, encoding: 'utf8', env: cleanSandboxEnv() },
        );
        assert.match(initOut, /Initialized AN5 sandbox/);

        const loaded = loadConfig(dir);
        assert.deepStrictEqual(loaded.configuredOutputs, ['typescript', 'python']);

        const genOut = execFileSync(process.execPath, [CLI_PATH, 'generate'], {
          cwd: dir,
          encoding: 'utf8',
          env: cleanSandboxEnv(),
        });
        assert.ok(genOut.includes(expectedProviderLabel), `Expected ${expectedProviderLabel} in:\n${genOut}`);
        assert.ok(fs.existsSync(path.join(dir, 'generated', 'an5-client', 'index.ts')));
        assert.ok(fs.existsSync(path.join(dir, 'generated', 'python', 'an5_client.py')));
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  }
});

test('cli dev initializes, pushes SQLite schema, and generates only the configured TypeScript client', () => {
  for (const [template, expectedTables, expectedModels] of [
    ['basic', ['users', 'posts'], ['User.ts', 'Post.ts']],
    ['rag-vector', ['documents', 'documentchunks'], ['Document.ts', 'DocumentChunk.ts']],
    ['api', ['users', 'sessions', 'items'], ['User.ts', 'Session.ts', 'Item.ts']],
  ]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `an5-dev-${template}-`));
    try {
      const output = execFileSync(process.execPath, [CLI_PATH, 'dev', `--template=${template}`], {
        cwd: dir,
        encoding: 'utf8',
        env: cleanSandboxEnv(),
      });
      assert.match(output, /AN5 dev sandbox is ready! Import your generated client from \.\/generated\/an5-client\./);
      assert.ok(fs.existsSync(path.join(dir, 'dev.sqlite')), 'Expected dev.sqlite database file');

      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(path.join(dir, 'dev.sqlite'));
      try {
        const tables = db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all()
          .map((row) => row.name);
        for (const table of expectedTables) {
          assert.ok(tables.includes(table), `Expected table ${table} in dev.sqlite`);
        }
      } finally {
        db.close();
      }

      const clientDir = path.join(dir, 'generated', 'an5-client');
      assert.ok(fs.existsSync(path.join(clientDir, 'index.ts')), 'Expected generated index.ts');
      assert.ok(fs.existsSync(path.join(clientDir, 'base.ts')), 'Expected generated base.ts');
      assert.ok(fs.existsSync(path.join(clientDir, 'an5Metadata.ts')), 'Expected generated an5Metadata.ts');
      for (const modelFile of expectedModels) {
        assert.ok(fs.existsSync(path.join(clientDir, modelFile)), `Expected generated ${modelFile}`);
      }
      assert.ok(!fs.existsSync(path.join(dir, 'an5Client')), 'Should not generate unconfigured language directories');

      // Re-running dev against an existing config is idempotent.
      const rerunOutput = execFileSync(process.execPath, [CLI_PATH, 'dev'], {
        cwd: dir,
        encoding: 'utf8',
        env: cleanSandboxEnv(),
      });
      assert.match(rerunOutput, /Database push completed/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('cli generate loads .env DATABASE_URL for provider selection', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-gen-dotenv-'));
  try {
    fs.writeFileSync(
      path.join(dir, 'an5Orm.config.js'),
      "module.exports = { schemaDir: './an5Schema', outputs: { typescript: { outputDir: './gen', metadataFile: './gen/an5Metadata.ts' } } };\n",
    );
    fs.writeFileSync(path.join(dir, '.env'), 'DATABASE_URL="sqlite:./app.sqlite"\n');
    fs.mkdirSync(path.join(dir, 'an5Schema'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'an5Schema', 'Note.an5'),
      'model Note {\n  id TEXT @id\n  body TEXT\n}\n',
    );
    const output = execFileSync(process.execPath, [CLI_PATH, 'generate'], {
      cwd: dir,
      encoding: 'utf8',
      env: cleanSandboxEnv(),
    });
    assert.match(output, /Provider: SQLite \(sqlite\)/);
    assert.ok(fs.existsSync(path.join(dir, 'gen', 'Note.ts')), 'Expected generated Note.ts');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
