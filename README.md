# @an5/orm

The Schema, Code Generator, and Migration Toolkit for the AN5 ecosystem.

## Overview

`@an5/orm` provides core schema parsing, **versioned schema IR output (`an5-ir.json` / `generator/an5-ir.schema.json`)**, code generation, database introspection (`pull`), schema deployment (`push`), and automated database migrations.

> **Package roles (npm & PyPI):**
> - **`@an5/orm` (npm)** owns the `.an5` parser, IR contract (`schemaVersion: "1.0.0"`), generators, and `db:*` CLI commands.
> - **`an5-orm` (PyPI, ~5 KB)** is intentionally a thin Python shim package that depends on **`an5-adapters`**. All Python query execution, connection pooling, transactions, and drivers live in `an5-adapters` — it is not a standalone ORM runtime.
> - **Tier 1 focus:** **PostgreSQL (with pgvector)** on **TypeScript** and **Python**. Other SQL dialects (`SQL Server`, `MySQL`, `SQLite`), other languages (`Go`, `C#`, `Rust`, `Java`, `Kotlin`, `Swift`), `Google Sheets`, and external vector backends (`NBase`, `Qdrant`, `Chroma`, `Pinecone`, `Weaviate`, `Milvus`) are secondary or experimental.

Runtime database connections, query building, transactions, and drivers are powered by **[@an5/adapters](https://github.com/an5ORM/an5Adapters)**.

### Escape Hatch (Avoid Lock-in)

Keep application code decoupled from AN5 behind a thin repository interface, and generate plain SQL migrations you can run or audit without AN5:

- Run `npx @an5/orm db:migrate diff` / `db:migrate generate` to emit plain SQL files under your migrations folder.
- Wrap model calls (`db.user.findMany(...)`) inside repository modules so switching to raw SQL (`pg`/`psycopg`) or another ORM touches only the repository layer.

## Features

- **Schema Definition:** Define models and relationships using concise `.an5` syntax with native database types.
- **Multi-Language Generator:** Generate typed clients and entity models for TypeScript, Python, .NET (C#), Golang, Rust, Java, Kotlin, and Swift.
- **Typed Query Surface:** Generated clients include relation filters (`some`/`none`/`every`, `is`/`isNot`), case-insensitive `mode`, `groupBy` HAVING filters, per-field `_count`, eager `include` pagination, and read-only view clients.
- **Database Introspection (`db:pull`):** Inspect an existing database schema and generate matching `.an5` models.
- **Direct Schema Push (`db:push`):** Synchronize `.an5` schema definitions directly to the database.
- **Automated Migrations (`db:migrate`):** Diff schema against database, generate up/down migration SQL scripts, apply, rollback, and check migration status.
- **Seeding & Cleanup:** Generic runner for project seed scripts (`seed.ts`/`seed.js`) and database cleanup.
- **Seamless Adapter Integration:** Built-in connection support via `@an5/adapters`.

## Quick Start

### Installation

```bash
npm install @an5/orm @an5/adapters
```

### Configuration

Create `an5Orm.config.js` in your project root:

```javascript
module.exports = {
  // Schema directory (default: 'an5Schema')
  schemaDir: 'an5Schema',

  // Generated client outputs
  outputs: {
    typescript: {
      outputDir: 'an5Client/typescript',
      metadataFile: 'an5Client/typescript/an5Metadata.ts',
    },
    python: {
      metadataFile: 'an5Client/python/an5_metadata.py',
    },
    dotnet: {
      outputDir: 'an5Client/dotnet',
    },
    golang: {
      outputDir: 'an5Client/golang',
    },
  },

  // Database pull options
  pull: {
    exclude: ['^__', '^sys\\.', '^migrations'],
    preserveRelations: true,
  },
};
```

Configure your environment variables in `.env`:

```env
DATABASE_URL=sqlserver://localhost:1433;database=mydb;user=sa;password=Secret123!;encrypt=false
```

### CLI Commands

You can run AN5 commands directly using `npx @an5/orm` (or `npx an5`):

```bash
# Initialize a zero-config SQLite sandbox (templates: basic, rag-vector, api)
npx @an5/orm init --template basic

# Initialize if needed, push schema to SQLite, and generate client
npx @an5/orm dev

# Generate client code from .an5 schemas
npx @an5/orm generate
# or: npx an5 generate

# Push schema directly to database (or preview DDL with --dry-run / --preview)
npx @an5/orm db:push
npx @an5/orm db:push --dry-run
npx @an5/orm db:push --no-snapshot

# Pull database schema into .an5 files
npx @an5/orm db:pull

# Check schema diff
npx @an5/orm db:migrate diff

# Generate new migration script
npx @an5/orm db:migrate generate

# Apply pending migrations (pass --no-snapshot to skip backup, --yes/-y to skip confirmation)
npx @an5/orm db:migrate apply
npx @an5/orm db:migrate apply --preview
npx @an5/orm db:migrate apply --no-snapshot
npx @an5/orm db:migrate apply --yes

# Rollback last migration (pass --no-snapshot to skip backup, --yes/-y to skip confirmation)
npx @an5/orm db:migrate rollback
npx @an5/orm db:migrate rollback --preview
npx @an5/orm db:migrate rollback --no-snapshot
npx @an5/orm db:migrate rollback --yes

# View migration status
npx @an5/orm db:migrate status

# Run database seed script
npx @an5/orm db:seed

# Clean up extra tables and views (SQL Server, PostgreSQL, MySQL, SQLite)
npx @an5/orm db:cleanup
npx @an5/orm db:cleanup --no-snapshot

# Preview cleanup DDL without modifying the database
npx @an5/orm db:cleanup --preview

# Manage and safely restore SQLite (.bak) or non-SQLite logical JSON snapshots in .an5/snapshots/
npx @an5/orm db:snapshot list
npx @an5/orm db:snapshot create
npx @an5/orm db:snapshot create --tables users,orders --page-size 500
npx @an5/orm db:restore --preview
npx @an5/orm db:restore --yes
```

You can also add these commands to your project's `package.json` scripts:

```json
{
  "scripts": {
    "generate": "an5 generate",
    "db:push": "an5 db:push",
    "db:pull": "an5 db:pull",
    "db:migrate": "an5 db:migrate",
    "db:seed": "an5 db:seed",
    "db:cleanup": "an5 db:cleanup",
    "db:snapshot": "an5 db:snapshot",
    "db:restore": "an5 db:restore"
  }
}
```

Then run them with `npm run generate`, `npm run db:push`, etc.

### Migration safety and provider support

`db:pull` supports SQL Server, PostgreSQL, MySQL, and SQLite: it reads their catalog metadata
and writes `.an5` tables, indexes, defaults and views (preserving `map:` constraint/index
names and non-default `@@schema(...)` blocks on named-constraint providers, mapping
MySQL `tinyint(1)` booleans, `ENUM`/`SET`, and precision/default metadata, and restoring
declared types on SQLite or falling back to SQLite's type-affinity rules). Other
providers are refused by name before any catalog query runs.

`db:migrate` supports SQL Server, PostgreSQL, MySQL, and SQLite. Google Sheets is
rejected explicitly because it has no relational DDL or migration lock semantics.
`apply --preview` and `rollback --preview` display the SQL under a migration
lock; they do not create the migration history table or execute migration SQL.

SQL Server uses an exclusive application lock, PostgreSQL uses a transaction-scoped
advisory lock, MySQL uses a database-scoped session lock (`GET_LOCK` / `RELEASE_LOCK`),
and SQLite serializes writes through its database transaction (automatically generating
table-rebuild DDL for `ALTER COLUMN` changes with reversible rollback SQL and verifying
`PRAGMA foreign_key_check` before commit when foreign keys are enabled). On file-backed
SQLite databases, `db:push`, `db:migrate apply`, `db:migrate rollback`, and `db:cleanup`
also checkpoint WAL state and save a pre-mutation backup copy in `.an5/snapshots/`
(retaining the 5 most recent snapshots per database file) unless `--preview`/`--dry-run`
or `--no-snapshot` is passed. Use `db:snapshot list`, `db:snapshot create`, and
`db:restore [<file>] [--preview] [--no-snapshot]` to inspect, take, or safely restore
snapshots while clearing stale `-wal`/`-shm`/`-journal` sidecars. All four
re-read migration history while holding the lock and commit each
migration's history/checksum update with its SQL (note: MySQL DDL statements
implicitly commit in the engine, while `_an5_migrations` still records only
completed migrations).
If another process changes rollback history after a rollback is selected, the
command stops and asks you to inspect status and retry rather than rolling back a
different migration.

Applied migration files are immutable: editing, renaming, or deleting one is
reported as history drift. Migration IDs must be plain `.sql` filenames. New
migrations are created exclusively, with a suffix if a timestamped filename
already exists, so generation never overwrites an existing file. `GO` is treated
as a batch separator only when it is on a line by itself outside SQL strings,
quoted identifiers, block comments, and PostgreSQL dollar-quoted bodies.

Generated destructive drop operations (`DROP COLUMN`, `DROP TABLE`, `DROP VIEW`,
`DROP INDEX`, `DROP CONSTRAINT`) remain commented out by default; review generated
SQL before applying, or pass `--allow-destructive` to `db:migrate diff` /
`db:migrate generate` to emit executable `DROP` statements with risk warnings and
explicit non-automatic rollback markers. Before executing destructive `apply` or
`rollback` SQL (`DROP`, `TRUNCATE`, `ALTER COLUMN` / `MODIFY COLUMN`), `db:migrate`
lists affected statements, prompts for confirmation in interactive terminals unless
`--yes` / `-y` is passed, and — on non-SQLite providers (`mssql`, `postgres`, `mysql`)
when `--no-snapshot` is omitted — saves bounded pre-mutation JSON row backups (up to
1,000 rows per affected table, 5 newest files retained) in `.an5/snapshots/`.

## Runtime Database Usage (via `@an5/adapters`)

To connect to your database and perform queries, use `@an5/adapters`:

```typescript
import { createAn5Adapter } from '@an5/adapters';

const db = createAn5Adapter({
  connectionString: process.env.DATABASE_URL!,
});

// Connect to database
await db.$connect();

// Model operations
const users = await db.user.findMany({
  where: { email: { contains: '@example.com' } },
  orderBy: { createdAt: 'desc' },
  take: 10,
});

// Create record
const newUser = await db.user.create({
  data: {
    email: 'alex@example.com',
    name: 'Alex',
  },
});

// Transactions
await db.$transaction(async (tx) => {
  await tx.exec('UPDATE Users SET active = 1 WHERE id = @p_0', { p_0: 'u1' });
});

// Disconnect
await db.$disconnect();
```

## Schema Definition (`.an5`)

Field types are validated against the database you are generating for. The provider
comes from the connection string (`DATABASE_URL` first, then `connectionString` in
`an5Orm.config.js`): `sqlserver://` (and the fallback) is SQL Server, `postgres://`
PostgreSQL, `mysql://` MySQL, `sqlite://` SQLite, `googlesheets://` Google Sheets.
A type the provider does not have stops generation with every offending field
listed at once — see `PROVIDER_FIELD_TYPES` in `generator/src/field-types.ts`.

```an5
model User {
  id        NVARCHAR(1000) @id @default(uuid())
  email     NVARCHAR(255)  @unique
  name      NVARCHAR(255)?
  createdAt DATETIME2      @default(now())
  orders    Order[]

  @@map("users")
}

model Order {
  id        NVARCHAR(1000) @id @default(uuid())
  userId    NVARCHAR(1000)
  total     INT            @default(0)
  user      User           @relation(fields: [userId], references: [id])

  @@map("orders")
}
```

Views are declared with the same field syntax, so generated clients can type their
rows, plus the `SELECT` that defines them. A view is read-only: writes are not
generated, and `db:push`/`db:migrate` create the view after the tables it reads —
and after any view it reads. `db:pull` writes a database view back as a `view`
block, with its columns and the SQL body from the catalog. `db:cleanup` drops
views and tables that are no longer in the schema across SQL Server, PostgreSQL,
MySQL, and SQLite (views before the tables they might read, child tables before
referenced parents, and blocking foreign-key constraints), preserves
`_an5_migrations`, and supports `--preview` / `--dry-run`.

`@@sql` holds the `SELECT` body; a full `CREATE VIEW ... AS ...` statement pasted
from a catalog is reduced to that body, so its header and object name are not
repeated in the generated DDL.

Generated clients expose a view through a read-only client — `ViewClient` in
TypeScript, Python, .NET, Java and Kotlin, `ViewModelClient` in Swift, and
`ViewClient[T]` in Go and Rust. Those types have the read methods only, so a write
to a view is rejected at compile time rather than by the database.

```an5
view ActiveUser {
  id    NVARCHAR(1000)
  email NVARCHAR(255)

  @@map("active_users")
  @@sql("SELECT id, email FROM users WHERE active = 1")
}
```

A longer query can be written over several lines with triple quotes; the indentation
shared by the SQL lines is removed before it reaches the database:

```an5
view ActiveUser {
  id    NVARCHAR(1000)
  email NVARCHAR(255)

  @@map("active_users")
  @@sql("""
    SELECT id, email
    FROM users
    WHERE active = 1
  """)
}
```

## License

MIT

## Schema-grounded code requests

The `@an5/orm/generator` export `prepareCodeRequest({ request, projectRoot, schemaPath, language: 'auto' })` returns `context_ready` with schema models and real generated API references for the caller's AI model. It generates reference files in temporary storage and cleans them afterward. `detectCodeLanguage` reads language manifests in the selected project directory and rejects ambiguous or missing markers. This API does not call an LLM, execute queries, or write application code.
