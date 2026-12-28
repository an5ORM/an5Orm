import { Provider } from './field-types';
/** One column as catalog introspection describes it. */
export interface PulledColumn {
    columnName: string;
    dataType: string;
    maxLength: number;
    precision: number;
    scale: number;
    isNullable: boolean | number;
    datetimePrecision?: number | null;
    columnType?: string | null;
    extra?: string | null;
    udtName?: string | null;
    formattedType?: string | null;
    vectorDimensions?: number | null;
    vectorBaseType?: string | null;
}
/**
 * The schema type of an introspected SQL Server column.
 *
 * `max_length` is bytes: Unicode types (`NVARCHAR`, `NCHAR`) use 2 bytes per
 * UTF-16 code unit, while single-byte character and binary types (`VARCHAR`,
 * `CHAR`, `VARBINARY`, `BINARY`) use 1 byte per unit; `-1` is `MAX`.
 * Tables and views describe their columns the same way, so they share this.
 */
export declare function sqlServerTypeForColumn(col: PulledColumn): string;
/**
 * The schema type of an introspected SQLite column.
 *
 * Preserves declared types that `PROVIDER_FIELD_TYPES.sqlite` accepts (including
 * parameterized forms like `VARCHAR(255)`), and falls back through SQLite's
 * type-affinity rules for untyped view expressions or driver-specific spellings.
 */
export declare function sqliteTypeForColumn(col: Pick<PulledColumn, 'dataType'>): string;
/**
 * Resolves PostgreSQL `USER-DEFINED` / extension column types (`pgvector`
 * `VECTOR(n)`, `GEOMETRY`, `GEOGRAPHY`) from `pg_catalog.format_type` and
 * `udt_name`, stripping any schema qualifier such as `extensions.`.
 */
export declare function postgresUserDefinedType(col: Pick<PulledColumn, 'dataType' | 'udtName' | 'formattedType'>): string | null;
/**
 * The schema type of an introspected PostgreSQL column.
 *
 * Maps `information_schema.columns` / `pg_catalog.format_type` descriptors to
 * `PROVIDER_FIELD_TYPES.postgres` names so pulled schemas validate cleanly and
 * match `db:migrate diff` (`NUMERIC(p,s)`, `VARCHAR(n)`, `TIMESTAMPTZ`, `VECTOR(n)`).
 */
export declare function postgresTypeForColumn(col: Pick<PulledColumn, 'dataType' | 'maxLength' | 'precision' | 'scale' | 'datetimePrecision' | 'udtName' | 'formattedType'>): string;
/**
 * The schema type of an introspected MySQL / MariaDB column.
 *
 * Maps `information_schema.columns` descriptors (`DATA_TYPE`, `COLUMN_TYPE`,
 * lengths, precision, scale, and `DATETIME_PRECISION`) to
 * `PROVIDER_FIELD_TYPES.mysql` names so pulled schemas validate cleanly and
 * match `db:migrate diff` (`BOOLEAN` for `tinyint(1)`, `DECIMAL(p,s)`,
 * `DATETIME(n)`, `ENUM(...)` / `SET(...)`).
 */
export declare function mysqlTypeForColumn(col: Pick<PulledColumn, 'dataType' | 'columnType' | 'maxLength' | 'precision' | 'scale' | 'datetimePrecision'>): string;
/** Maps a pulled column descriptor to the schema type for the given provider. */
export declare function columnTypeForProvider(col: PulledColumn, provider?: Provider): string;
/** True when a PostgreSQL default is a `nextval(...)` sequence for an integer column (`SERIAL`). */
export declare function isPostgresSequenceDefault(defaultValue: string | null | undefined, dataType: string): boolean;
/** Strips matched outer parentheses and trailing PostgreSQL `::type` casts outside string literals. */
export declare function stripPostgresTypeCast(raw: string): string;
/** Formats the `@default(...)` attribute for an introspected column. */
export declare function defaultAttributeForColumn(input: {
    defaultValue: string | null | undefined;
    dataType: string;
    isIdentity?: boolean;
    provider?: Provider;
    columnType?: string | null;
    extra?: string | null;
}): {
    isAutoIncrement: boolean;
    attribute: string;
};
/**
 * Where `keyword Name { ... }` starts and ends in a schema file.
 *
 * The closing brace is the one on its own line, not the first `}` anywhere: a
 * view's SQL may contain one (`WHERE name <> '}'`) and a regex that stops there
 * would truncate the block.
 */
export declare function blockRange(text: string, keyword: 'model' | 'view', name: string): {
    start: number;
    end: number;
} | null;
/** The additional key a schema block is known by, e.g. `reporting.active_users`. */
export declare function qualifiedBlockKey(name: string, schemaName: string | undefined, defaultSchema?: string): string;
/**
 * A likely block name for an introspected object.
 *
 * `db:pull` names a new block after the table or view, dropping the plural `s`
 * so `users` becomes `User`. A word that already ends in `s` but is singular
 * (`status`, `address`, `analysis`) must keep it: stripping the character turns
 * it into `Statu`, which reads like a typo in every generated client. Existing
 * blocks keep their own name, so this only decides what a newly pulled object is
 * called.
 */
export declare function blockNameForObject(objectName: string): string;
/** Formats an `@@index(...)` model directive, preserving optional map, include, and filter metadata. */
export declare function buildIndexDirectiveLine(input: {
    name: string;
    columns: readonly string[];
    includeColumns?: readonly string[];
    filter?: string | null;
    safeTable: string;
    safeIndexIdent: string;
    supportsNamedConstraints: boolean;
}): string;
/**
 * A `view` block for a catalog view.
 *
 * `@@sql` gets the body, not the `CREATE VIEW` statement the catalog returns:
 * push and migrate add the `CREATE VIEW` themselves, so storing the header would
 * produce `CREATE OR REPLACE VIEW x AS CREATE VIEW ...`.
 */
export declare function buildViewBlock(input: {
    modelName: string;
    viewName: string;
    schemaName: string;
    columns: readonly PulledColumn[];
    definition: string | null | undefined;
    provider?: Provider;
    defaultSchema?: string;
}): string | null;
