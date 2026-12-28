/**
 * Core logic for `db:cleanup` across SQL Server, PostgreSQL, MySQL, and SQLite.
 *
 * Kept separate from `cleanup.ts` (the CLI entrypoint) so schema parsing,
 * provider catalog queries, dependency ordering, `--preview` planning, and
 * execution can be tested directly against mocks and real SQLite databases
 * without spawning a full CLI environment.
 */
import { attributeArgs, splitSchemaLines, unquote } from './generator/src/attributes';
import { dialectFor, splitQualifiedParts } from './generator/src/dialect';
import { Provider } from './generator/src/field-types';

export interface CleanupDatabase {
  query<T = Record<string, unknown>>(sql: string): Promise<readonly T[]>;
  execute(sql: string): Promise<void>;
  log(message: string): void;
}

export interface CleanupCommandOptions {
  preview: boolean;
  skipSnapshot?: boolean;
  beforeMutate?: (plan: CleanupPlan) => Promise<void> | void;
}

export interface ForeignKeyEdge {
  constraintName?: string;
  parentTable: string;
  referencedTable: string;
}

export interface CleanupPlan {
  provider: Provider;
  defaultSchema: string;
  validTables: string[];
  validViews: string[];
  viewsToDrop: string[];
  tablesToDrop: string[];
  foreignKeysToDrop: ForeignKeyEdge[];
  statements: string[];
}

export interface CleanupFailure {
  kind: 'view' | 'foreignKey' | 'table';
  target: string;
  error: string;
}

export interface CleanupResult extends CleanupPlan {
  preview: boolean;
  viewsDropped: number;
  foreignKeysDropped: number;
  tablesDropped: number;
  failedDrops: CleanupFailure[];
}

export function parseCleanupOptions(args: readonly string[]): { preview: boolean; skipSnapshot: boolean } {
  let preview = false;
  let skipSnapshot = false;
  for (const arg of args) {
    if (arg === '--preview' || arg === '--dry-run') {
      preview = true;
    } else if (arg === '--no-snapshot') {
      skipSnapshot = true;
    } else {
      throw new Error(`Unknown option "${arg}". Supported options: --preview, --dry-run, --no-snapshot.`);
    }
  }
  return { preview, skipSnapshot };
}

/**
 * Normalizes a possibly schema-qualified object name for schema comparison.
 *
 * Unqualified names and names in the provider's default schema (or `dbo` on
 * SQL Server) share the same bare identity so `@@schema("public")` matches
 * `public.users` and `users` identically.
 */
export function cleanupObjectIdentity(raw: string, defaultSchema?: string): string {
  const cleaned = splitQualifiedParts(raw)
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);

  if (cleaned.length > 1 && cleaned[0] === 'dbo' && (!defaultSchema || defaultSchema.toLowerCase() === 'dbo')) {
    cleaned.shift();
  }
  if (cleaned.length > 1 && defaultSchema && cleaned[0] === defaultSchema.toLowerCase()) {
    cleaned.shift();
  }
  return cleaned.join('.');
}

function bareObjectName(raw: string): string {
  const parts = splitQualifiedParts(raw)
    .map((part) => part.trim())
    .filter(Boolean);
  return (parts[parts.length - 1] ?? raw).toLowerCase();
}

export function isReservedInternalTable(rawTableName: string): boolean {
  const bare = bareObjectName(rawTableName);
  return bare === '_an5_migrations' || bare.startsWith('sqlite_');
}

/**
 * Extracts normalized table and view identities declared in `.an5` schema text.
 */
export function declaredCleanupObjects(
  schemaText: string,
  defaultSchema?: string,
): { tables: Set<string>; views: Set<string> } {
  const tables = new Set<string>();
  const views = new Set<string>();
  let current: { kind: 'model' | 'view'; name: string; schema?: string } | null = null;

  const flushCurrent = () => {
    if (!current) return;
    const qualified = current.schema ? `${current.schema}.${current.name}` : current.name;
    const identity = cleanupObjectIdentity(qualified, defaultSchema);
    if (current.kind === 'view') {
      views.add(identity);
    } else {
      tables.add(identity);
    }
    current = null;
  };

  let braceDepth = 0;
  let inBlockComment = false;

  for (const rawLine of splitSchemaLines(schemaText)) {
    let trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('//')) continue;
    if (inBlockComment) {
      const endComment = trimmed.indexOf('*/');
      if (endComment === -1) continue;
      trimmed = trimmed.slice(endComment + 2).trim();
      inBlockComment = false;
      if (!trimmed) continue;
    }
    if (trimmed.startsWith('/*')) {
      const endComment = trimmed.indexOf('*/', 2);
      if (endComment === -1) {
        inBlockComment = true;
        continue;
      }
      trimmed = trimmed.slice(endComment + 2).trim();
      if (!trimmed) continue;
    }

    const start = /^(model|view)\s+(\w+)\s*\{(.*)/.exec(trimmed);
    if (start && braceDepth === 0) {
      flushCurrent();
      const kind = start[1] as 'model' | 'view';
      const blockName = start[2] ?? '';
      current = {
        kind,
        name: blockName.toLowerCase() + 's',
      };
      const remainder = start[3] ?? '';
      const mapArg = unquote(attributeArgs(remainder, '@@map'));
      if (mapArg) current.name = mapArg.trim();
      const schemaArg = unquote(attributeArgs(remainder, '@@schema'));
      if (schemaArg !== undefined) current.schema = schemaArg.trim();
      const { open, close } = countBracesOutsideStrings(trimmed);
      braceDepth = Math.max(0, open - close);
      if (braceDepth === 0) flushCurrent();
      continue;
    }

    if (trimmed.startsWith('@@map')) {
      const mapped = unquote(attributeArgs(trimmed, '@@map'));
      if (mapped) {
        if (current) {
          current.name = mapped.trim();
        } else {
          // Legacy schema files occasionally placed @@map outside a block.
          tables.add(cleanupObjectIdentity(mapped.trim(), defaultSchema));
        }
      }
    } else if (current && trimmed.startsWith('@@schema')) {
      const declared = unquote(attributeArgs(trimmed, '@@schema'));
      if (declared !== undefined) {
        current.schema = declared.trim();
      }
    }

    if (current) {
      const { open, close } = countBracesOutsideStrings(trimmed);
      braceDepth = Math.max(0, braceDepth + open - close);
      if (braceDepth === 0) {
        flushCurrent();
      }
    }
  }

  flushCurrent();
  return { tables, views };
}

function countBracesOutsideStrings(line: string): { open: number; close: number } {
  let open = 0;
  let close = 0;
  let inQuote = false;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inQuote) {
      if (ch === '\\') escaped = true;
      else if (ch === '"') inQuote = false;
      continue;
    }
    if (ch === '/' && line[i + 1] === '/') break;
    if (ch === '"') {
      inQuote = true;
      continue;
    }
    if (ch === '{') open += 1;
    else if (ch === '}') close += 1;
  }
  return { open, close };
}

export async function resolveDefaultSchema(provider: Provider, db: CleanupDatabase): Promise<string> {
  if (provider === 'mssql') return 'dbo';
  if (provider === 'sqlite') return '';
  if (provider === 'postgres') {
    const rows = await db.query<{ name?: string | null }>('SELECT current_schema() AS name');
    return rows[0]?.name || 'public';
  }
  if (provider === 'mysql') {
    const rows = await db.query<{ name?: string | null }>('SELECT DATABASE() AS `name`');
    const dbName = rows[0]?.name;
    if (!dbName) {
      throw new Error('MySQL connection string must select a default database.');
    }
    return dbName;
  }
  return '';
}

export async function listDatabaseObjects(
  provider: Provider,
  db: CleanupDatabase,
): Promise<{ tables: string[]; views: string[] }> {
  if (provider === 'sqlite') {
    const tableRows = await db.query<{ name: string }>(`
      SELECT name
      FROM sqlite_master
      WHERE type = 'table'
        AND name NOT LIKE 'sqlite_%'
        AND name <> '_an5_migrations'
      ORDER BY name
    `);
    const viewRows = await db.query<{ name: string }>(`
      SELECT name
      FROM sqlite_master
      WHERE type = 'view'
      ORDER BY name
    `);
    return {
      tables: tableRows.map((row) => row.name),
      views: viewRows.map((row) => row.name),
    };
  }

  if (provider === 'postgres') {
    const tableRows = await db.query<{ name: string }>(`
      SELECT
        CASE
          WHEN schemaname = current_schema() THEN quote_ident(tablename)
          ELSE quote_ident(schemaname) || '.' || quote_ident(tablename)
        END AS name
      FROM pg_tables
      WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
        AND schemaname NOT LIKE 'pg_toast%'
        AND schemaname NOT LIKE 'pg_temp_%'
        AND tablename <> '_an5_migrations'
      ORDER BY schemaname, tablename
    `);
    const viewRows = await db.query<{ name: string }>(`
      SELECT
        CASE
          WHEN schemaname = current_schema() THEN quote_ident(viewname)
          ELSE quote_ident(schemaname) || '.' || quote_ident(viewname)
        END AS name
      FROM pg_views
      WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
        AND schemaname NOT LIKE 'pg_toast%'
        AND schemaname NOT LIKE 'pg_temp_%'
      ORDER BY schemaname, viewname
    `);
    return {
      tables: tableRows.map((row) => row.name),
      views: viewRows.map((row) => row.name),
    };
  }

  if (provider === 'mysql') {
    const tableRows = await db.query<{ name: string }>(`
      SELECT table_name AS \`name\`
      FROM information_schema.tables
      WHERE table_schema = DATABASE()
        AND table_type = 'BASE TABLE'
        AND table_name <> '_an5_migrations'
      ORDER BY table_name
    `);
    const viewRows = await db.query<{ name: string }>(`
      SELECT table_name AS \`name\`
      FROM information_schema.views
      WHERE table_schema = DATABASE()
      ORDER BY table_name
    `);
    return {
      tables: tableRows.map((row) => row.name),
      views: viewRows.map((row) => row.name),
    };
  }

  const tableRows = await db.query<{ name: string }>(`
    SELECT
      CASE
        WHEN SCHEMA_NAME(schema_id) = 'dbo' THEN name
        ELSE SCHEMA_NAME(schema_id) + '.' + name
      END AS name
    FROM sys.tables
    WHERE is_ms_shipped = 0
      AND name <> '_an5_migrations'
    ORDER BY SCHEMA_NAME(schema_id), name
  `);
  const viewRows = await db.query<{ name: string }>(`
    SELECT
      CASE
        WHEN SCHEMA_NAME(schema_id) = 'dbo' THEN name
        ELSE SCHEMA_NAME(schema_id) + '.' + name
      END AS name
    FROM sys.views
    WHERE is_ms_shipped = 0
    ORDER BY SCHEMA_NAME(schema_id), name
  `);
  return {
    tables: tableRows.map((row) => row.name),
    views: viewRows.map((row) => row.name),
  };
}

export async function listForeignKeyEdges(
  provider: Provider,
  db: CleanupDatabase,
  tablesToDrop: readonly string[],
): Promise<readonly ForeignKeyEdge[]> {
  if (tablesToDrop.length === 0) return [];

  if (provider === 'sqlite') {
    const dialect = dialectFor('sqlite');
    const edges: ForeignKeyEdge[] = [];
    for (const table of tablesToDrop) {
      const rows = await db.query<{ table?: string }>(
        `PRAGMA foreign_key_list(${dialect.quoteTable(table)})`,
      );
      for (const row of rows) {
        if (row.table) {
          edges.push({ parentTable: table, referencedTable: row.table });
        }
      }
    }
    return edges;
  }

  if (provider === 'postgres') {
    return db.query<ForeignKeyEdge>(`
      SELECT
        con.conname AS "constraintName",
        CASE
          WHEN pn.nspname = current_schema() THEN quote_ident(pt.relname)
          ELSE quote_ident(pn.nspname) || '.' || quote_ident(pt.relname)
        END AS "parentTable",
        CASE
          WHEN rn.nspname = current_schema() THEN quote_ident(rt.relname)
          ELSE quote_ident(rn.nspname) || '.' || quote_ident(rt.relname)
        END AS "referencedTable"
      FROM pg_constraint con
      JOIN pg_class pt ON pt.oid = con.conrelid
      JOIN pg_namespace pn ON pn.oid = pt.relnamespace
      JOIN pg_class rt ON rt.oid = con.confrelid
      JOIN pg_namespace rn ON rn.oid = rt.relnamespace
      WHERE con.contype = 'f'
        AND pn.nspname NOT IN ('pg_catalog', 'information_schema')
      ORDER BY pn.nspname, pt.relname, con.conname
    `);
  }

  if (provider === 'mysql') {
    return db.query<ForeignKeyEdge>(`
      SELECT DISTINCT
        kcu.CONSTRAINT_NAME AS \`constraintName\`,
        kcu.TABLE_NAME AS \`parentTable\`,
        kcu.REFERENCED_TABLE_NAME AS \`referencedTable\`
      FROM information_schema.KEY_COLUMN_USAGE kcu
      WHERE kcu.TABLE_SCHEMA = DATABASE()
        AND kcu.REFERENCED_TABLE_SCHEMA = DATABASE()
        AND kcu.REFERENCED_TABLE_NAME IS NOT NULL
      ORDER BY kcu.TABLE_NAME, kcu.CONSTRAINT_NAME
    `);
  }

  return db.query<ForeignKeyEdge>(`
    SELECT
      fk.name AS constraintName,
      CASE
        WHEN SCHEMA_NAME(pt.schema_id) = 'dbo' THEN pt.name
        ELSE SCHEMA_NAME(pt.schema_id) + '.' + pt.name
      END AS parentTable,
      CASE
        WHEN SCHEMA_NAME(rt.schema_id) = 'dbo' THEN rt.name
        ELSE SCHEMA_NAME(rt.schema_id) + '.' + rt.name
      END AS referencedTable
    FROM sys.foreign_keys AS fk
    JOIN sys.tables AS pt ON fk.parent_object_id = pt.object_id
    JOIN sys.tables AS rt ON fk.referenced_object_id = rt.object_id
    WHERE pt.is_ms_shipped = 0
      AND rt.is_ms_shipped = 0
    ORDER BY pt.name, fk.name
  `);
}

/**
 * Orders tables to drop so child tables holding foreign keys come before the
 * parent tables they reference, breaking any cycle deterministically.
 */
export function orderTablesForDrop(
  tablesToDrop: readonly string[],
  edges: readonly ForeignKeyEdge[],
  defaultSchema?: string,
): string[] {
  if (tablesToDrop.length <= 1) return [...tablesToDrop];

  const byIdentity = new Map<string, string>();
  for (const table of tablesToDrop) {
    byIdentity.set(cleanupObjectIdentity(table, defaultSchema), table);
  }

  const dependents = new Map<string, Set<string>>();
  for (const table of tablesToDrop) {
    dependents.set(table, new Set());
  }

  for (const edge of edges) {
    const child = byIdentity.get(cleanupObjectIdentity(edge.parentTable, defaultSchema));
    const parent = byIdentity.get(cleanupObjectIdentity(edge.referencedTable, defaultSchema));
    if (child && parent && child !== parent) {
      dependents.get(child)?.add(parent);
    }
  }

  const ordered: string[] = [];
  const visiting = new Set<string>();
  const visited = new Set<string>();

  const visit = (table: string) => {
    if (visited.has(table)) return;
    if (visiting.has(table)) return;
    visiting.add(table);
    for (const parent of dependents.get(table) ?? []) {
      visit(parent);
    }
    visiting.delete(table);
    visited.add(table);
    ordered.push(table);
  };

  for (const table of tablesToDrop) {
    visit(table);
  }

  // `visit` pushes dependencies (parents) before dependents (children), so
  // reversing yields children before parents.
  return ordered.reverse();
}

function buildDropForeignKeySql(provider: Provider, edge: ForeignKeyEdge): string | null {
  if (!edge.constraintName || provider === 'sqlite') return null;
  const dialect = dialectFor(provider);
  const quotedTable = dialect.quoteTable(edge.parentTable);
  const quotedConstraint = dialect.quote(edge.constraintName);
  if (provider === 'mysql') {
    return `ALTER TABLE ${quotedTable} DROP FOREIGN KEY ${quotedConstraint}`;
  }
  if (provider === 'postgres') {
    return `ALTER TABLE ${quotedTable} DROP CONSTRAINT IF EXISTS ${quotedConstraint}`;
  }
  return `ALTER TABLE ${quotedTable} DROP CONSTRAINT ${quotedConstraint}`;
}

export async function planCleanup(
  schemaText: string,
  provider: Provider,
  db: CleanupDatabase,
): Promise<CleanupPlan> {
  const defaultSchema = await resolveDefaultSchema(provider, db);
  const { tables: validTableSet, views: validViewSet } = declaredCleanupObjects(schemaText, defaultSchema);
  const { tables: dbTables, views: dbViews } = await listDatabaseObjects(provider, db);

  const viewsToDrop = dbViews.filter(
    (view) => !validViewSet.has(cleanupObjectIdentity(view, defaultSchema)),
  );
  const rawTablesToDrop = dbTables.filter(
    (table) =>
      !isReservedInternalTable(table) &&
      !validTableSet.has(cleanupObjectIdentity(table, defaultSchema)),
  );

  const edges = await listForeignKeyEdges(provider, db, rawTablesToDrop);
  const tablesToDrop = orderTablesForDrop(rawTablesToDrop, edges, defaultSchema);

  const dropOrder = new Map<string, number>();
  tablesToDrop.forEach((table, idx) => {
    dropOrder.set(cleanupObjectIdentity(table, defaultSchema), idx);
  });

  const foreignKeysToDrop: ForeignKeyEdge[] = [];
  const seenFk = new Set<string>();
  if (provider !== 'sqlite') {
    for (const edge of edges) {
      if (!edge.constraintName) continue;
      const refIdx = dropOrder.get(cleanupObjectIdentity(edge.referencedTable, defaultSchema));
      if (refIdx === undefined) continue;
      const parentId = cleanupObjectIdentity(edge.parentTable, defaultSchema);
      const parentIdx = dropOrder.get(parentId);
      // Drop FKs from kept tables pointing into an orphan table, or cyclic FKs
      // where the child table is dropped after the referenced parent.
      if (parentIdx === undefined || parentIdx > refIdx) {
        const key = `${parentId}::${edge.constraintName.toLowerCase()}`;
        if (!seenFk.has(key)) {
          seenFk.add(key);
          foreignKeysToDrop.push(edge);
        }
      }
    }
  }

  const dialect = dialectFor(provider);
  const statements: string[] = [];
  for (const view of viewsToDrop) {
    statements.push(dialect.dropView(dialect.quoteTable(view)));
  }
  for (const fk of foreignKeysToDrop) {
    const sql = buildDropForeignKeySql(provider, fk);
    if (sql) statements.push(sql);
  }
  for (const table of tablesToDrop) {
    statements.push(`DROP TABLE IF EXISTS ${dialect.quoteTable(table)}`);
  }

  return {
    provider,
    defaultSchema,
    validTables: Array.from(validTableSet).sort(),
    validViews: Array.from(validViewSet).sort(),
    viewsToDrop,
    tablesToDrop,
    foreignKeysToDrop,
    statements,
  };
}

async function withSqliteForeignKeysSuspended<T>(
  provider: Provider,
  db: CleanupDatabase,
  enabled: boolean,
  operation: () => Promise<T>,
): Promise<T> {
  if (!enabled || provider !== 'sqlite') {
    return operation();
  }
  const rows = await db.query<{ foreign_keys?: number }>('PRAGMA foreign_keys');
  const wasEnabled = Number(rows[0]?.foreign_keys ?? 0) === 1;
  if (!wasEnabled) {
    return operation();
  }
  await db.execute('PRAGMA foreign_keys = OFF');
  try {
    return await operation();
  } finally {
    await db.execute('PRAGMA foreign_keys = ON').catch(() => undefined);
  }
}

export async function executeCleanup(
  schemaText: string,
  provider: Provider,
  db: CleanupDatabase,
  options: CleanupCommandOptions = { preview: false },
): Promise<CleanupResult> {
  const plan = await planCleanup(schemaText, provider, db);
  const result: CleanupResult = {
    ...plan,
    preview: options.preview,
    viewsDropped: 0,
    foreignKeysDropped: 0,
    tablesDropped: 0,
    failedDrops: [],
  };

  if (options.preview) {
    for (const sql of plan.statements) {
      db.log(`[preview] ${sql}`);
    }
    return result;
  }

  const hasDrops = plan.viewsToDrop.length > 0 || plan.foreignKeysToDrop.length > 0 || plan.tablesToDrop.length > 0;
  if (hasDrops && options.beforeMutate) {
    await options.beforeMutate(plan);
  }

  const dialect = dialectFor(provider);

  for (const view of plan.viewsToDrop) {
    const sql = dialect.dropView(dialect.quoteTable(view));
    db.log(`Dropping view ${dialect.quoteTable(view)}...`);
    try {
      await db.execute(sql);
      db.log(`✅ Dropped view ${dialect.quoteTable(view)}`);
      result.viewsDropped += 1;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      db.log(`❌ Failed to drop view ${dialect.quoteTable(view)}: ${msg}`);
      result.failedDrops.push({ kind: 'view', target: view, error: msg });
    }
  }

  for (const fk of plan.foreignKeysToDrop) {
    const sql = buildDropForeignKeySql(provider, fk);
    if (!sql) continue;
    db.log(`Dropping foreign key ${dialect.quote(fk.constraintName!)} on ${dialect.quoteTable(fk.parentTable)}...`);
    try {
      await db.execute(sql);
      result.foreignKeysDropped += 1;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      db.log(`❌ Failed to drop foreign key ${dialect.quote(fk.constraintName!)}: ${msg}`);
      result.failedDrops.push({ kind: 'foreignKey', target: `${fk.parentTable}.${fk.constraintName}`, error: msg });
    }
  }

  await withSqliteForeignKeysSuspended(provider, db, plan.tablesToDrop.length > 0, async () => {
    for (const table of plan.tablesToDrop) {
      const sql = `DROP TABLE IF EXISTS ${dialect.quoteTable(table)}`;
      db.log(`Dropping table ${dialect.quoteTable(table)}...`);
      try {
        await db.execute(sql);
        db.log(`✅ Dropped table ${dialect.quoteTable(table)}`);
        result.tablesDropped += 1;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        db.log(`❌ Failed to drop table ${dialect.quoteTable(table)}: ${msg}`);
        result.failedDrops.push({ kind: 'table', target: table, error: msg });
      }
    }
  });

  return result;
}
