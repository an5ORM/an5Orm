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
export declare function parseCleanupOptions(args: readonly string[]): {
    preview: boolean;
    skipSnapshot: boolean;
};
/**
 * Normalizes a possibly schema-qualified object name for schema comparison.
 *
 * Unqualified names and names in the provider's default schema (or `dbo` on
 * SQL Server) share the same bare identity so `@@schema("public")` matches
 * `public.users` and `users` identically.
 */
export declare function cleanupObjectIdentity(raw: string, defaultSchema?: string): string;
export declare function isReservedInternalTable(rawTableName: string): boolean;
/**
 * Extracts normalized table and view identities declared in `.an5` schema text.
 */
export declare function declaredCleanupObjects(schemaText: string, defaultSchema?: string): {
    tables: Set<string>;
    views: Set<string>;
};
export declare function resolveDefaultSchema(provider: Provider, db: CleanupDatabase): Promise<string>;
export declare function listDatabaseObjects(provider: Provider, db: CleanupDatabase): Promise<{
    tables: string[];
    views: string[];
}>;
export declare function listForeignKeyEdges(provider: Provider, db: CleanupDatabase, tablesToDrop: readonly string[]): Promise<readonly ForeignKeyEdge[]>;
/**
 * Orders tables to drop so child tables holding foreign keys come before the
 * parent tables they reference, breaking any cycle deterministically.
 */
export declare function orderTablesForDrop(tablesToDrop: readonly string[], edges: readonly ForeignKeyEdge[], defaultSchema?: string): string[];
export declare function planCleanup(schemaText: string, provider: Provider, db: CleanupDatabase): Promise<CleanupPlan>;
export declare function executeCleanup(schemaText: string, provider: Provider, db: CleanupDatabase, options?: CleanupCommandOptions): Promise<CleanupResult>;
