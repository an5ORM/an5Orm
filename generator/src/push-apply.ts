/**
 * Applying a schema to a database: what `db:push` does once the schema is read.
 *
 * Kept out of `push.ts` so the sequence can be run against a real database in a
 * test — the CLI needs a live server, and a test that re-implements the sequence
 * instead of calling it proves only that the copy works.
 *
 * The database is two functions rather than the adapter, which keeps this testable
 * and keeps the driver out of the decision making.
 */
import { PushDialect, normalizeViewSql } from './dialect';
import {
  PushIndex,
  PushModel,
  PushView,
  directiveName,
  qualifiedTableName,
  qualifiedViewName,
  safeIdentifierName,
} from './push-schema';
import { orderViewsByDependency } from './view-order';

/** The two things this needs from a database connection. */
export interface PushDatabase {
  /** Runs a query and returns its rows; existence checks are `length > 0`. */
  query(sql: string): Promise<readonly unknown[]>;
  /** Runs one statement. */
  execute(sql: string): Promise<void>;
  /** Progress, so the CLI prints what it is doing. */
  log(message: string): void;
}

export interface ApplyResult {
  /** How many tables were created, and how many altered. */
  tablesCreated: number;
  tablesAltered: number;
  columnsAdded: number;
  indexesCreated: number;
  uniqueConstraintsAdded: number;
  /** How many views were created or replaced. */
  viewsApplied: number;
}

export interface PushCommandOptions {
  dryRun: boolean;
  skipSnapshot: boolean;
}

/** Parses CLI flags for `db:push` and rejects unsupported options before connecting. */
export function parsePushOptions(args: readonly string[]): PushCommandOptions {
  let dryRun = false;
  let skipSnapshot = false;
  for (const arg of args) {
    if (arg === '--dry-run' || arg === '--preview') {
      dryRun = true;
    } else if (arg === '--no-snapshot') {
      skipSnapshot = true;
    } else {
      throw new Error(`Unknown option "${arg}". Supported options: --dry-run, --preview, --no-snapshot.`);
    }
  }
  return { dryRun, skipSnapshot };
}

function schemaHasVectorColumn(models: readonly PushModel[]): boolean {
  return models.some((model) => model.fields.some((field) => /^VECTOR\s*(\(|$)/i.test(field.sqlType.trim())));
}

/**
 * Creates whatever the schema has and the database does not.
 *
 * The order is deliberate: a table first, then missing columns, then unique
 * constraints and indexes — a unique over a column that does not exist yet fails.
 * Everything is checked before it is created, so running it twice changes nothing.
 */
export async function applySchema(
  models: readonly PushModel[],
  dialect: PushDialect,
  db: PushDatabase,
  views: readonly PushView[] = [],
): Promise<ApplyResult> {
  const result: ApplyResult = {
    tablesCreated: 0,
    tablesAltered: 0,
    columnsAdded: 0,
    indexesCreated: 0,
    uniqueConstraintsAdded: 0,
    viewsApplied: 0,
  };

  if (dialect.provider === 'postgres' && schemaHasVectorColumn(models)) {
    const extRows = dialect.extensionExists ? await db.query(dialect.extensionExists('vector')) : [];
    if (extRows.length === 0 && dialect.createExtension) {
      db.log('Enabling PostgreSQL pgvector extension ("vector")...');
      await db.execute(dialect.createExtension('vector'));
    }
  }

  for (const model of models) {
    const tableName = qualifiedTableName(model);
    const sqlTableName = dialect.quoteTable(tableName);
    const quoteFields = (fields: readonly string[]) => fields.map((field) => dialect.quote(field));
    db.log(`Processing table ${sqlTableName}...`);

    const safeName = safeIdentifierName(model.tableName);
    // SQLite has no named unique constraints — a UNIQUE there becomes an index the
    // engine names itself — so the unique index carries our name instead, and that
    // name is what the existence check can look for.
    const compoundUniques = model.compoundUniques.map((directive, idx) => ({
      name: directiveName(directive, model.tableName, 'compound', idx),
      fields: directive.fields,
      directive,
    }));

    const tableExists = (await db.query(dialect.tableExists(tableName))).length > 0;
    let existingTableChanged = false;

    if (!tableExists) {
      db.log(`Creating table ${sqlTableName}...`);
      const columnDefs = model.fields.map((field) => dialect.columnDefinition(field));
      if (dialect.provider === 'mysql') {
        for (const field of model.fields) {
          if (!field.isUnique || field.isId) continue;
          const uniqueName = field.uniqueName ?? `UQ_${safeName}_${safeIdentifierName(field.name)}`;
          columnDefs.push(`CONSTRAINT ${dialect.quote(uniqueName)} UNIQUE (${dialect.quote(field.name)})`);
        }
      }
      for (const entry of compoundUniques) {
        if (!dialect.supportsNamedUniqueConstraint) continue;
        const fieldsStr = quoteFields(entry.fields).join(', ');
        columnDefs.push(`CONSTRAINT ${dialect.quote(entry.name)} UNIQUE (${fieldsStr})`);
      }
      await db.execute(dialect.createTable(sqlTableName, columnDefs));
      db.log(`✅ Table ${sqlTableName} created.`);
      result.tablesCreated += 1;
    } else {
      for (const field of model.fields) {
        const columnExists = (await db.query(dialect.columnExists(tableName, field.name))).length > 0;
        if (columnExists) continue;
        db.log(`Adding column ${dialect.quote(field.name)} to table ${sqlTableName}...`);
        await db.execute(dialect.addColumn(sqlTableName, field));
        result.columnsAdded += 1;
        existingTableChanged = true;
        // A new `@unique` column needs its unique too, and on SQLite/MySQL that cannot
        // ride along with ADD COLUMN (SQLite refuses ADD ... UNIQUE; MySQL rejects
        // inline `CONSTRAINT <name> UNIQUE`).
        if (field.isUnique && !field.isId && !dialect.supportsUniqueInlineOnAddColumn) {
          // The same name `db:migrate` expects for this column's unique, so the
          // next diff sees push's artifact instead of adding another one.
          const indexName = field.uniqueName ?? `UQ_${safeName}_${safeIdentifierName(field.name)}`;
          const quoted = dialect.quote(indexName);
          if ((await db.query(dialect.uniqueConstraintExists(tableName, indexName))).length === 0) {
            if (dialect.supportsNamedUniqueConstraint) {
              db.log(`Adding unique constraint ${quoted} to table ${sqlTableName}...`);
              await db.execute(dialect.addUniqueConstraint(quoted, sqlTableName, quoteFields([field.name])));
            } else {
              db.log(`Creating unique index ${quoted} on table ${sqlTableName}...`);
              await db.execute(dialect.createUniqueIndex(quoted, sqlTableName, quoteFields([field.name])));
            }
            result.uniqueConstraintsAdded += 1;
          }
        }
      }
    }

    // Compound unique constraints are already embedded inside `CREATE TABLE` when
    // the dialect supports named table constraints; re-checking the catalog here
    // would emit duplicate `ALTER TABLE ... ADD CONSTRAINT` DDL in dry-run mode.
    if (tableExists || !dialect.supportsNamedUniqueConstraint) {
      for (const entry of compoundUniques) {
        if (await hasUniqueConstraint(db, dialect, tableName, entry.name)) continue;
        const quoted = dialect.quote(entry.name);
        if (dialect.supportsNamedUniqueConstraint) {
          db.log(`Adding compound unique constraint ${quoted} to table ${sqlTableName}...`);
          await db.execute(dialect.addUniqueConstraint(quoted, sqlTableName, quoteFields(entry.fields)));
        } else {
          db.log(`Creating unique index ${quoted} on table ${sqlTableName}...`);
          await db.execute(dialect.createUniqueIndex(quoted, sqlTableName, quoteFields(entry.fields)));
          result.indexesCreated += 1;
        }
        result.uniqueConstraintsAdded += 1;
        if (tableExists) existingTableChanged = true;
      }
    }

    for (const [idx, directive] of model.indexes.entries()) {
      const name = directiveName(directive, model.tableName, 'index', idx);
      if ((await db.query(dialect.indexExists(tableName, name))).length > 0) continue;
      const quoted = dialect.quote(name);
      db.log(`Creating index ${quoted} on table ${sqlTableName}...`);
      await db.execute(
        dialect.createIndex(quoted, sqlTableName, quoteFields(directive.fields), {
          includeFields: directive.includeFields ? quoteFields(directive.includeFields) : undefined,
          filter: directive.filter,
          options: directive.options,
        }),
      );
      result.indexesCreated += 1;
      if (tableExists) existingTableChanged = true;
    }

    if (tableExists && existingTableChanged) {
      result.tablesAltered += 1;
    }
  }

  // Views are applied after every table: a view may select from a table this same
  // push created, and SQL Server validates the reference while compiling it.
  // Within the views, a dependent view has to come after the one it reads.
  const orderedViews = orderViewsByDependency(
    views.map((view) => ({
      view,
      names: [qualifiedViewName(view), view.viewName],
      sql: view.sql,
    })),
  );
  if (orderedViews.cyclic) {
    // The definitions cannot all exist at once; the database reports which one
    // is missing, which is more useful than a generic ordering error here.
    db.log('Warning: view definitions reference each other in a cycle; keeping schema order.');
  }

  for (const { view } of orderedViews.ordered) {
    const viewName = qualifiedViewName(view);
    const sqlViewName = dialect.quoteTable(viewName);
    db.log(`Processing view ${sqlViewName}...`);

    const rows = await db.query(dialect.viewDefinition(viewName));
    const existing = rows[0] as { definition?: string | null; schemaName?: string | null } | undefined;
    const viewSchema = existing?.schemaName ?? undefined;
    if (existing && normalizeViewSql(existing.definition, viewSchema) === normalizeViewSql(view.sql, viewSchema)) {
      // The catalog and the schema agree; recreating would just churn dependencies.
      continue;
    }

    if (existing && !dialect.supportsCreateOrReplaceView) {
      db.log(`Dropping view ${sqlViewName} before recreating it...`);
      await db.execute(dialect.dropView(sqlViewName));
    }
    db.log(`Creating view ${sqlViewName}...`);
    await db.execute(dialect.createView(sqlViewName, view.sql));
    result.viewsApplied += 1;
  }

  return result;
}

/**
 * Whether the unique is already there.
 *
 * A compound unique created inside `CREATE TABLE` has no separate object to look
 * for on the providers that keep them, so it is treated as present once the table
 * exists; the per-column uniques inside a column definition are handled with the
 * column above.
 */
async function hasUniqueConstraint(
  db: PushDatabase,
  dialect: PushDialect,
  tableName: string,
  name: string,
): Promise<boolean> {
  return (await db.query(dialect.uniqueConstraintExists(tableName, name))).length > 0;
}