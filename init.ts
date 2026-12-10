import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { loadConfig } from './generator/src/config';

export type StarterTemplate = 'basic' | 'rag-vector' | 'api';

const TEMPLATES: Record<StarterTemplate, Record<string, string>> = {
  basic: {
    'User.an5': `model User {
  id        TEXT     @id @default(uuid())
  email     TEXT     @unique
  name      TEXT?
  posts     Post[]
  createdAt DATETIME @default(now())
}
`,
    'Post.an5': `model Post {
  id        TEXT     @id @default(uuid())
  title     TEXT
  content   TEXT?
  published BOOLEAN  @default(false)
  authorId  TEXT
  author    User     @relation(fields: [authorId], references: [id])
  createdAt DATETIME @default(now())
}
`,
  },
  'rag-vector': {
    'Document.an5': `model Document {
  id        TEXT            @id @default(uuid())
  title     TEXT
  source    TEXT?
  chunks    DocumentChunk[]
  createdAt DATETIME        @default(now())
}
`,
    'DocumentChunk.an5': `model DocumentChunk {
  id         TEXT         @id @default(uuid())
  documentId TEXT
  document   Document     @relation(fields: [documentId], references: [id])
  content    TEXT
  embedding  VECTOR(1536)
  createdAt  DATETIME     @default(now())
}
`,
  },
  api: {
    'User.an5': `model User {
  id        TEXT      @id @default(uuid())
  email     TEXT      @unique
  name      TEXT?
  role      TEXT      @default("member")
  sessions  Session[]
  items     Item[]
  createdAt DATETIME  @default(now())
}
`,
    'Session.an5': `model Session {
  id        TEXT     @id @default(uuid())
  token     TEXT     @unique
  userId    TEXT
  user      User     @relation(fields: [userId], references: [id])
  expiresAt DATETIME
  createdAt DATETIME @default(now())
}
`,
    'Item.an5': `model Item {
  id          TEXT     @id @default(uuid())
  title       TEXT
  description TEXT?
  status      TEXT     @default("draft")
  ownerId     TEXT
  owner       User     @relation(fields: [ownerId], references: [id])
  createdAt   DATETIME @default(now())
}
`,
  },
};

function parseFlags(args: string[]): { template: StarterTemplate; force: boolean } {
  let template: StarterTemplate = 'basic';
  let force = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg) continue;
    if (arg === '--force' || arg === '-f') {
      force = true;
    } else if (arg === '--template' || arg === '-t') {
      const next = args[i + 1];
      if (next && next in TEMPLATES) {
        template = next as StarterTemplate;
        i++;
      } else {
        throw new Error(`Unknown template "${next || ''}". Supported templates: ${Object.keys(TEMPLATES).join(', ')}.`);
      }
    } else if (arg.startsWith('--template=')) {
      const val = arg.slice('--template='.length);
      if (val in TEMPLATES) {
        template = val as StarterTemplate;
      } else {
        throw new Error(`Unknown template "${val}". Supported templates: ${Object.keys(TEMPLATES).join(', ')}.`);
      }
    } else {
      throw new Error(`Unknown option "${arg}". Supported options: --template <name>, --force.`);
    }
  }
  return { template, force };
}

function writeIfMissing(filePath: string, content: string, force: boolean, created: string[], rootDir: string): void {
  if (fs.existsSync(filePath) && !force) return;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
  created.push(path.relative(rootDir, filePath));
}

export function runInit(args: string[], rootDir = process.cwd()): string[] {
  const { template, force } = parseFlags(args);
  const created: string[] = [];

  const configContent = `module.exports = {
  connectionString: process.env.DATABASE_URL || 'sqlite:./dev.sqlite',
  schemaDir: './an5Schema',
  outputs: {
    typescript: {
      outputDir: './generated/an5-client',
      metadataFile: './generated/an5-client/an5Metadata.ts',
    },
  },
};
`;
  const hasConfig = fs.existsSync(path.join(rootDir, 'an5Orm.config.js')) || fs.existsSync(path.join(rootDir, 'an5Orm.config.cjs'));
  if (!hasConfig || force) {
    writeIfMissing(path.join(rootDir, 'an5Orm.config.js'), configContent, true, created, rootDir);
  }

  writeIfMissing(
    path.join(rootDir, '.env'),
    'DATABASE_URL="sqlite:./dev.sqlite"\n',
    false,
    created,
    rootDir,
  );

  const schemaDir = path.join(rootDir, 'an5Schema');
  const existingSchemas = fs.existsSync(schemaDir)
    ? fs.readdirSync(schemaDir).filter(f => f.endsWith('.an5'))
    : [];
  if (existingSchemas.length === 0 || force) {
    for (const [fileName, content] of Object.entries(TEMPLATES[template])) {
      writeIfMissing(path.join(schemaDir, fileName), content, force, created, rootDir);
    }
  }

  if (created.length === 0) {
    console.log('ℹ️  AN5 project is already initialized. Use --force to overwrite template files.');
  } else {
    console.log(`✅ Initialized AN5 sandbox (${template}) with:`);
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
