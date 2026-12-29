import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { loadConfig } from './generator/src/config';

export type StarterTemplate = 'basic' | 'rag-vector' | 'api';
export type StarterProvider = 'sqlite' | 'postgres' | 'mysql' | 'mssql';

interface TypeMap {
  id: string;
  text: string;
  shortText: string;
  boolean: string;
  datetime: string;
  vector: string;
}

const PROVIDER_TYPE_MAPS: Record<StarterProvider, TypeMap> = {
  sqlite: {
    id: 'TEXT',
    text: 'TEXT',
    shortText: 'TEXT',
    boolean: 'BOOLEAN',
    datetime: 'DATETIME',
    vector: 'VECTOR(1536)',
  },
  postgres: {
    id: 'TEXT',
    text: 'TEXT',
    shortText: 'TEXT',
    boolean: 'BOOLEAN',
    datetime: 'TIMESTAMPTZ',
    vector: 'VECTOR(1536)',
  },
  mysql: {
    id: 'VARCHAR(64)',
    text: 'TEXT',
    shortText: 'VARCHAR(255)',
    boolean: 'BOOLEAN',
    datetime: 'DATETIME',
    vector: 'JSON',
  },
  mssql: {
    id: 'NVARCHAR(64)',
    text: 'NVARCHAR(MAX)',
    shortText: 'NVARCHAR(255)',
    boolean: 'BIT',
    datetime: 'DATETIME2',
    vector: 'VECTOR(1536)',
  },
};

const DEFAULT_CONNECTION_STRINGS: Record<StarterProvider, string> = {
  sqlite: 'sqlite:./dev.sqlite',
  postgres: 'postgres://postgres@localhost:5432/app',
  mysql: 'mysql://root@localhost:3306/app',
  mssql: 'Server=localhost;Database=app;Trusted_Connection=True;TrustServerCertificate=True;',
};

function buildTemplates(provider: StarterProvider): Record<StarterTemplate, Record<string, string>> {
  const t = PROVIDER_TYPE_MAPS[provider];
  return {
    basic: {
      'User.an5': `model User {
  id        ${t.id} @id @default(uuid())
  email     ${t.shortText} @unique
  name      ${t.shortText}?
  posts     Post[]
  createdAt ${t.datetime} @default(now())
}
`,
      'Post.an5': `model Post {
  id        ${t.id} @id @default(uuid())
  title     ${t.shortText}
  content   ${t.text}?
  published ${t.boolean} @default(false)
  authorId  ${t.id}
  author    User @relation(fields: [authorId], references: [id])
  createdAt ${t.datetime} @default(now())
}
`,
    },
    'rag-vector': {
      'Document.an5': `model Document {
  id        ${t.id} @id @default(uuid())
  title     ${t.shortText}
  source    ${t.shortText}?
  chunks    DocumentChunk[]
  createdAt ${t.datetime} @default(now())
}
`,
      'DocumentChunk.an5': `model DocumentChunk {
  id         ${t.id} @id @default(uuid())
  documentId ${t.id}
  document   Document @relation(fields: [documentId], references: [id])
  content    ${t.text}
  embedding  ${t.vector}
  createdAt  ${t.datetime} @default(now())
}
`,
    },
    api: {
      'User.an5': `model User {
  id        ${t.id} @id @default(uuid())
  email     ${t.shortText} @unique
  name      ${t.shortText}?
  role      ${t.shortText} @default("member")
  sessions  Session[]
  items     Item[]
  createdAt ${t.datetime} @default(now())
}
`,
      'Session.an5': `model Session {
  id        ${t.id} @id @default(uuid())
  token     ${t.shortText} @unique
  userId    ${t.id}
  user      User @relation(fields: [userId], references: [id])
  expiresAt ${t.datetime}
  createdAt ${t.datetime} @default(now())
}
`,
      'Item.an5': `model Item {
  id          ${t.id} @id @default(uuid())
  title       ${t.shortText}
  description ${t.text}?
  status      ${t.shortText} @default("draft")
  ownerId     ${t.id}
  owner       User @relation(fields: [ownerId], references: [id])
  createdAt   ${t.datetime} @default(now())
}
`,
    },
  };
}

const VALID_TEMPLATES = new Set<StarterTemplate>(['basic', 'rag-vector', 'api']);

function normalizeProvider(raw: string): StarterProvider {
  const lower = raw.trim().toLowerCase();
  if (lower === 'postgresql' || lower === 'pg') return 'postgres';
  if (lower === 'sqlserver') return 'mssql';
  if (lower === 'sqlite' || lower === 'postgres' || lower === 'mysql' || lower === 'mssql') {
    return lower;
  }
  throw new Error(`Unknown provider "${raw}". Supported providers: sqlite, postgres, mysql, mssql.`);
}

function parseFlags(args: string[]): {
  template: StarterTemplate;
  provider: StarterProvider;
  includePython: boolean;
  force: boolean;
} {
  let template: StarterTemplate = 'basic';
  let provider: StarterProvider = 'sqlite';
  let includePython = false;
  let force = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg) continue;
    if (arg === '--force' || arg === '-f') {
      force = true;
    } else if (arg === '--python') {
      includePython = true;
    } else if (arg === '--template' || arg === '-t') {
      const next = args[i + 1];
      if (next && VALID_TEMPLATES.has(next as StarterTemplate)) {
        template = next as StarterTemplate;
        i++;
      } else {
        throw new Error(`Unknown template "${next || ''}". Supported templates: basic, rag-vector, api.`);
      }
    } else if (arg.startsWith('--template=')) {
      const val = arg.slice('--template='.length);
      if (VALID_TEMPLATES.has(val as StarterTemplate)) {
        template = val as StarterTemplate;
      } else {
        throw new Error(`Unknown template "${val}". Supported templates: basic, rag-vector, api.`);
      }
    } else if (arg === '--provider' || arg === '-p') {
      const next = args[i + 1];
      if (!next) {
        throw new Error('Missing value for "--provider". Supported providers: sqlite, postgres, mysql, mssql.');
      }
      provider = normalizeProvider(next);
      i++;
    } else if (arg.startsWith('--provider=')) {
      provider = normalizeProvider(arg.slice('--provider='.length));
    } else {
      throw new Error(
        `Unknown option "${arg}". Supported options: --template <name>, --provider <sqlite|postgres|mysql|mssql>, --python, --force.`,
      );
    }
  }
  return { template, provider, includePython, force };
}

function writeIfMissing(filePath: string, content: string, force: boolean, created: string[], rootDir: string): void {
  if (fs.existsSync(filePath) && !force) return;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
  created.push(path.relative(rootDir, filePath));
}

export function runInit(args: string[], rootDir = process.cwd()): string[] {
  const { template, provider, includePython, force } = parseFlags(args);
  const created: string[] = [];
  const defaultConnStr = DEFAULT_CONNECTION_STRINGS[provider];
  const templates = buildTemplates(provider);
  const pythonBlock = includePython
    ? `\n    python: {\n      metadataFile: './generated/python/an5_metadata.py',\n    },`
    : '';

  const configContent = `module.exports = {
  connectionString: process.env.DATABASE_URL || '${defaultConnStr}',
  schemaDir: './an5Schema',
  outputs: {
    typescript: {
      outputDir: './generated/an5-client',
      metadataFile: './generated/an5-client/an5Metadata.ts',
    },${pythonBlock}
  },
};
`;
  const hasConfig = fs.existsSync(path.join(rootDir, 'an5Orm.config.js')) || fs.existsSync(path.join(rootDir, 'an5Orm.config.cjs'));
  if (!hasConfig || force) {
    writeIfMissing(path.join(rootDir, 'an5Orm.config.js'), configContent, true, created, rootDir);
  }

  writeIfMissing(
    path.join(rootDir, '.env'),
    `DATABASE_URL="${defaultConnStr}"\n`,
    force,
    created,
    rootDir,
  );

  const schemaDir = path.join(rootDir, 'an5Schema');
  const existingSchemas = fs.existsSync(schemaDir)
    ? fs.readdirSync(schemaDir).filter(f => f.endsWith('.an5'))
    : [];
  if (existingSchemas.length === 0 || force) {
    for (const [fileName, content] of Object.entries(templates[template])) {
      writeIfMissing(path.join(schemaDir, fileName), content, force, created, rootDir);
    }
  }

  if (created.length === 0) {
    console.log('ℹ️  AN5 project is already initialized. Use --force to overwrite template files.');
  } else {
    console.log(`✅ Initialized AN5 sandbox (${template}, ${provider}) with:`);
    for (const file of created) console.log(`   - ${file}`);
  }
  return created;
}

function runSubcommand(scriptPath: string, args: string[], cwd: string): void {
  const isTs = scriptPath.endsWith('.ts');
  const runner = isTs ? (process.platform === 'win32' ? 'npx.cmd' : 'npx') : process.execPath;
  const runnerArgs = isTs ? ['tsx', scriptPath, ...args] : [scriptPath, ...args];
  const result = spawnSync(runner, runnerArgs, { cwd, stdio: 'inherit', env: process.env });
  if (result.error) throw result.error;
  if ((result.status ?? 0) !== 0) {
    process.exit(result.status ?? 1);
  }
}

export function runDev(args: string[], rootDir: string, resolveScript: (name: string) => string): void {
  const hasConfig = fs.existsSync(path.join(rootDir, 'an5Orm.config.js')) || fs.existsSync(path.join(rootDir, 'an5Orm.config.cjs'));
  if (!hasConfig) {
    runInit(args, rootDir);
  } else {
    parseFlags(args);
  }
  console.log('⚡ Syncing local sandbox database and generating client...');
  runSubcommand(resolveScript('push'), [], rootDir);
  runSubcommand(resolveScript('generator'), [], rootDir);
  let clientHint = './generated/an5-client';
  try {
    const rel = path.relative(rootDir, loadConfig(rootDir).outputs.typescriptDir);
    clientHint = rel && !rel.startsWith('..') && !path.isAbsolute(rel)
      ? `./${rel.split(path.sep).join('/')}`
      : loadConfig(rootDir).outputs.typescriptDir;
  } catch {
    // Keep the default hint when the config cannot be read.
  }
  console.log(`🎉 AN5 dev sandbox is ready! Import your generated client from ${clientHint}.`);
}
