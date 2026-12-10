"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.runInit = runInit;
exports.runDev = runDev;
const child_process_1 = require("child_process");
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const config_1 = require("./generator/src/config");
const TEMPLATES = {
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
function parseFlags(args) {
    let template = 'basic';
    let force = false;
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (!arg)
            continue;
        if (arg === '--force' || arg === '-f') {
            force = true;
        }
        else if (arg === '--template' || arg === '-t') {
            const next = args[i + 1];
            if (next && next in TEMPLATES) {
                template = next;
                i++;
            }
            else {
                throw new Error(`Unknown template "${next || ''}". Supported templates: ${Object.keys(TEMPLATES).join(', ')}.`);
            }
        }
        else if (arg.startsWith('--template=')) {
            const val = arg.slice('--template='.length);
            if (val in TEMPLATES) {
                template = val;
            }
            else {
                throw new Error(`Unknown template "${val}". Supported templates: ${Object.keys(TEMPLATES).join(', ')}.`);
            }
        }
        else {
            throw new Error(`Unknown option "${arg}". Supported options: --template <name>, --force.`);
        }
    }
    return { template, force };
}
function writeIfMissing(filePath, content, force, created, rootDir) {
    if (fs_1.default.existsSync(filePath) && !force)
        return;
    fs_1.default.mkdirSync(path_1.default.dirname(filePath), { recursive: true });
    fs_1.default.writeFileSync(filePath, content, 'utf8');
    created.push(path_1.default.relative(rootDir, filePath));
}
function runInit(args, rootDir = process.cwd()) {
    const { template, force } = parseFlags(args);
    const created = [];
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
    const hasConfig = fs_1.default.existsSync(path_1.default.join(rootDir, 'an5Orm.config.js')) || fs_1.default.existsSync(path_1.default.join(rootDir, 'an5Orm.config.cjs'));
    if (!hasConfig || force) {
        writeIfMissing(path_1.default.join(rootDir, 'an5Orm.config.js'), configContent, true, created, rootDir);
    }
    writeIfMissing(path_1.default.join(rootDir, '.env'), 'DATABASE_URL="sqlite:./dev.sqlite"\n', false, created, rootDir);
    const schemaDir = path_1.default.join(rootDir, 'an5Schema');
    const existingSchemas = fs_1.default.existsSync(schemaDir)
        ? fs_1.default.readdirSync(schemaDir).filter(f => f.endsWith('.an5'))
        : [];
    if (existingSchemas.length === 0 || force) {
        for (const [fileName, content] of Object.entries(TEMPLATES[template])) {
            writeIfMissing(path_1.default.join(schemaDir, fileName), content, force, created, rootDir);
        }
    }
    if (created.length === 0) {
        console.log('ℹ️  AN5 project is already initialized. Use --force to overwrite template files.');
    }
    else {
        console.log(`✅ Initialized AN5 sandbox (${template}) with:`);
        for (const file of created)
            console.log(`   - ${file}`);
    }
    return created;
}
function runSubcommand(scriptPath, args, cwd) {
    const isTs = scriptPath.endsWith('.ts');
    const runner = isTs ? (process.platform === 'win32' ? 'npx.cmd' : 'npx') : process.execPath;
    const runnerArgs = isTs ? ['tsx', scriptPath, ...args] : [scriptPath, ...args];
    const result = (0, child_process_1.spawnSync)(runner, runnerArgs, { cwd, stdio: 'inherit', env: process.env });
    if (result.error)
        throw result.error;
    if ((result.status ?? 0) !== 0) {
        process.exit(result.status ?? 1);
    }
}
function runDev(args, rootDir, resolveScript) {
    const hasConfig = fs_1.default.existsSync(path_1.default.join(rootDir, 'an5Orm.config.js')) || fs_1.default.existsSync(path_1.default.join(rootDir, 'an5Orm.config.cjs'));
    if (!hasConfig) {
        runInit(args, rootDir);
    }
    else {
        parseFlags(args);
    }
    console.log('⚡ Syncing local sandbox database and generating client...');
    runSubcommand(resolveScript('push'), [], rootDir);
    runSubcommand(resolveScript('generator'), [], rootDir);
    let clientHint = './generated/an5-client';
    try {
        const rel = path_1.default.relative(rootDir, (0, config_1.loadConfig)(rootDir).outputs.typescriptDir);
        clientHint = rel && !rel.startsWith('..') && !path_1.default.isAbsolute(rel)
            ? `./${rel.split(path_1.default.sep).join('/')}`
            : (0, config_1.loadConfig)(rootDir).outputs.typescriptDir;
    }
    catch {
        // Keep the default hint when the config cannot be read.
    }
    console.log(`🎉 AN5 dev sandbox is ready! Import your generated client from ${clientHint}.`);
}
