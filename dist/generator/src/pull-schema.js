"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.sqlServerTypeForColumn = sqlServerTypeForColumn;
exports.sqliteTypeForColumn = sqliteTypeForColumn;
exports.postgresUserDefinedType = postgresUserDefinedType;
exports.postgresTypeForColumn = postgresTypeForColumn;
exports.mysqlTypeForColumn = mysqlTypeForColumn;
exports.columnTypeForProvider = columnTypeForProvider;
exports.isPostgresSequenceDefault = isPostgresSequenceDefault;
exports.stripPostgresTypeCast = stripPostgresTypeCast;
exports.defaultAttributeForColumn = defaultAttributeForColumn;
exports.blockRange = blockRange;
exports.qualifiedBlockKey = qualifiedBlockKey;
exports.blockNameForObject = blockNameForObject;
exports.buildIndexDirectiveLine = buildIndexDirectiveLine;
exports.buildViewBlock = buildViewBlock;
/**
 * Pure helpers for `db:pull`.
 *
 * Reading the SQL Server, PostgreSQL, MySQL, and SQLite catalogs and writing schema files
 * lives in `pull.ts`, which starts a connection as soon as it is imported. The
 * decisions it makes about the text — which block to replace, how a column maps to
 * a provider field type, how a view becomes a `view` block — are here so they can
 * be tested without a database.
 */
const dialect_1 = require("./dialect");
const field_types_1 = require("./field-types");
/**
 * The schema type of an introspected SQL Server column.
 *
 * `max_length` is bytes: Unicode types (`NVARCHAR`, `NCHAR`) use 2 bytes per
 * UTF-16 code unit, while single-byte character and binary types (`VARCHAR`,
 * `CHAR`, `VARBINARY`, `BINARY`) use 1 byte per unit; `-1` is `MAX`.
 * Tables and views describe their columns the same way, so they share this.
 */
function sqlServerTypeForColumn(col) {
    let sqlType = col.dataType.toUpperCase();
    const dt = col.dataType.toLowerCase();
    if (dt === 'vector') {
        if (col.vectorDimensions && col.vectorDimensions > 0) {
            const baseType = col.vectorBaseType?.toLowerCase();
            if (baseType && baseType !== 'float32') {
                return `VECTOR(${col.vectorDimensions}, ${baseType})`;
            }
            return `VECTOR(${col.vectorDimensions})`;
        }
        return 'VECTOR';
    }
    else if (dt === 'nvarchar' || dt === 'nchar') {
        sqlType = dt === 'nvarchar' && col.maxLength === -1
            ? 'NVARCHAR(MAX)'
            : `${sqlType}(${Math.floor(col.maxLength / 2)})`;
    }
    else if (dt === 'varchar' || dt === 'char') {
        sqlType = dt === 'varchar' && col.maxLength === -1
            ? 'VARCHAR(MAX)'
            : `${sqlType}(${col.maxLength})`;
    }
    else if (dt === 'varbinary' || dt === 'binary') {
        sqlType = dt === 'varbinary' && col.maxLength === -1
            ? 'VARBINARY(MAX)'
            : `${sqlType}(${col.maxLength})`;
    }
    else if (dt === 'decimal' || dt === 'numeric') {
        sqlType = `${sqlType}(${col.precision}, ${col.scale})`;
    }
    else if (dt === 'datetime2' || dt === 'datetimeoffset' || dt === 'time') {
        if (typeof col.scale === 'number' && col.scale >= 0 && col.scale < 7) {
            sqlType = `${sqlType}(${col.scale})`;
        }
    }
    return sqlType;
}
/**
 * The schema type of an introspected SQLite column.
 *
 * Preserves declared types that `PROVIDER_FIELD_TYPES.sqlite` accepts (including
 * parameterized forms like `VARCHAR(255)`), and falls back through SQLite's
 * type-affinity rules for untyped view expressions or driver-specific spellings.
 */
function sqliteTypeForColumn(col) {
    const normalized = (col.dataType || '')
        .trim()
        .toUpperCase()
        .replace(/\s+/g, ' ')
        .replace(/\(\s*/g, '(')
        .replace(/\s*\)/g, ')')
        .replace(/\s*,\s*/g, ',');
    if (!normalized)
        return 'TEXT';
    const base = normalized.replace(/\(.*\)$/, '').trim();
    if (Object.prototype.hasOwnProperty.call(field_types_1.PROVIDER_FIELD_TYPES.sqlite, base)) {
        return normalized;
    }
    if (base.includes('INT'))
        return 'INTEGER';
    if (base.includes('CHAR') || base.includes('CLOB') || base.includes('TEXT') || base.includes('STR'))
        return 'TEXT';
    if (base.includes('BLOB') || base.includes('BIN') || base.includes('BYTE'))
        return 'BLOB';
    if (base.includes('REAL') || base.includes('FLOA') || base.includes('DOUB'))
        return 'REAL';
    if (base.includes('BOOL'))
        return 'BOOLEAN';
    if (base.includes('DATE') || base.includes('TIME'))
        return 'DATETIME';
    return 'NUMERIC';
}
const POSTGRES_TYPE_ALIASES = {
    integer: 'INTEGER',
    int: 'INTEGER',
    int4: 'INTEGER',
    bigint: 'BIGINT',
    int8: 'BIGINT',
    smallint: 'SMALLINT',
    int2: 'SMALLINT',
    smallserial: 'SMALLSERIAL',
    serial: 'SERIAL',
    bigserial: 'BIGSERIAL',
    real: 'REAL',
    float4: 'REAL',
    'double precision': 'DOUBLE PRECISION',
    float8: 'DOUBLE PRECISION',
    boolean: 'BOOLEAN',
    bool: 'BOOLEAN',
    text: 'TEXT',
    uuid: 'UUID',
    json: 'JSON',
    jsonb: 'JSONB',
    bytea: 'BYTEA',
    date: 'DATE',
    interval: 'INTERVAL',
    inet: 'INET',
    cidr: 'CIDR',
    money: 'MONEY',
    xml: 'XML',
};
/**
 * Resolves PostgreSQL `USER-DEFINED` / extension column types (`pgvector`
 * `VECTOR(n)`, `GEOMETRY`, `GEOGRAPHY`) from `pg_catalog.format_type` and
 * `udt_name`, stripping any schema qualifier such as `extensions.`.
 */
function postgresUserDefinedType(col) {
    const dt = (col.dataType || '').trim().toLowerCase();
    const udt = (col.udtName || '').trim().toLowerCase();
    const formatted = (col.formattedType || '').trim();
    if (dt !== 'user-defined' && udt !== 'vector' && udt !== 'geometry' && udt !== 'geography') {
        return null;
    }
    const normalizedFormatted = formatted
        .replace(/^(?:(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_]*)\.)+/, '')
        .toUpperCase()
        .replace(/\s+/g, ' ')
        .replace(/\(\s*/g, '(')
        .replace(/\s*\)/g, ')')
        .replace(/\s*,\s*/g, ',');
    const formattedBase = normalizedFormatted.replace(/\(.*\)$/, '').trim();
    if (formattedBase && Object.prototype.hasOwnProperty.call(field_types_1.PROVIDER_FIELD_TYPES.postgres, formattedBase)) {
        return normalizedFormatted;
    }
    const udtUpper = udt.toUpperCase();
    if (udtUpper && Object.prototype.hasOwnProperty.call(field_types_1.PROVIDER_FIELD_TYPES.postgres, udtUpper)) {
        return udtUpper;
    }
    return null;
}
/**
 * The schema type of an introspected PostgreSQL column.
 *
 * Maps `information_schema.columns` / `pg_catalog.format_type` descriptors to
 * `PROVIDER_FIELD_TYPES.postgres` names so pulled schemas validate cleanly and
 * match `db:migrate diff` (`NUMERIC(p,s)`, `VARCHAR(n)`, `TIMESTAMPTZ`, `VECTOR(n)`).
 */
function postgresTypeForColumn(col) {
    const userDefined = postgresUserDefinedType(col);
    if (userDefined)
        return userDefined;
    const dt = (col.dataType || '').trim().toLowerCase();
    const udt = (col.udtName || '').trim().toLowerCase();
    if (dt === 'character varying' || dt === 'varchar') {
        return col.maxLength != null && col.maxLength > 0 ? `VARCHAR(${col.maxLength})` : 'VARCHAR';
    }
    if (dt === 'character' || dt === 'char' || dt === 'bpchar') {
        return col.maxLength != null && col.maxLength > 0 ? `CHAR(${col.maxLength})` : 'CHAR';
    }
    if (dt === 'timestamp with time zone' || dt === 'timestamptz') {
        return col.datetimePrecision != null && col.datetimePrecision !== 6
            ? `TIMESTAMPTZ(${col.datetimePrecision})`
            : 'TIMESTAMPTZ';
    }
    if (dt === 'timestamp without time zone' || dt === 'timestamp') {
        return col.datetimePrecision != null && col.datetimePrecision !== 6
            ? `TIMESTAMP(${col.datetimePrecision})`
            : 'TIMESTAMP';
    }
    if (dt === 'time with time zone' || dt === 'timetz') {
        return col.datetimePrecision != null && col.datetimePrecision !== 6
            ? `TIMETZ(${col.datetimePrecision})`
            : 'TIMETZ';
    }
    if (dt === 'time without time zone' || dt === 'time') {
        return col.datetimePrecision != null && col.datetimePrecision !== 6
            ? `TIME(${col.datetimePrecision})`
            : 'TIME';
    }
    if (dt === 'numeric' || dt === 'decimal') {
        const prefix = dt === 'decimal' ? 'DECIMAL' : 'NUMERIC';
        return col.precision != null && col.precision > 0 && col.scale != null
            ? `${prefix}(${col.precision},${col.scale})`
            : prefix;
    }
    if (POSTGRES_TYPE_ALIASES[dt])
        return POSTGRES_TYPE_ALIASES[dt];
    if (POSTGRES_TYPE_ALIASES[udt])
        return POSTGRES_TYPE_ALIASES[udt];
    const dtUpper = dt.toUpperCase();
    if (dtUpper && Object.prototype.hasOwnProperty.call(field_types_1.PROVIDER_FIELD_TYPES.postgres, dtUpper)) {
        return dtUpper;
    }
    const udtUpper = udt.toUpperCase();
    if (udtUpper && Object.prototype.hasOwnProperty.call(field_types_1.PROVIDER_FIELD_TYPES.postgres, udtUpper)) {
        return udtUpper;
    }
    return 'TEXT';
}
/**
 * The schema type of an introspected MySQL / MariaDB column.
 *
 * Maps `information_schema.columns` descriptors (`DATA_TYPE`, `COLUMN_TYPE`,
 * lengths, precision, scale, and `DATETIME_PRECISION`) to
 * `PROVIDER_FIELD_TYPES.mysql` names so pulled schemas validate cleanly and
 * match `db:migrate diff` (`BOOLEAN` for `tinyint(1)`, `DECIMAL(p,s)`,
 * `DATETIME(n)`, `ENUM(...)` / `SET(...)`).
 */
function mysqlTypeForColumn(col) {
    const dt = (col.dataType || '').trim().toLowerCase();
    const rawColumnType = (col.columnType || '').trim();
    const normalizedColumnType = rawColumnType.replace(/\s*,\s*/g, ',');
    if (dt === 'tinyint') {
        return /^tinyint\(1\)(?:\b|$)/i.test(rawColumnType) ? 'BOOLEAN' : 'TINYINT';
    }
    if (dt === 'bit') {
        const upperBit = normalizedColumnType.toUpperCase();
        return /^BIT\(\d+\)$/.test(upperBit) && upperBit !== 'BIT(1)' ? upperBit : 'BIT';
    }
    if (dt === 'enum' || dt === 'set') {
        const prefix = dt.toUpperCase();
        if (/^(?:enum|set)\s*\(/i.test(normalizedColumnType)) {
            return normalizedColumnType.replace(/^(?:enum|set)\s*\(/i, `${prefix}(`);
        }
        return prefix;
    }
    if (dt === 'varchar' ||
        dt === 'char' ||
        dt === 'nvarchar' ||
        dt === 'nchar' ||
        dt === 'varbinary' ||
        dt === 'binary') {
        const prefix = dt.toUpperCase();
        return col.maxLength != null && col.maxLength > 0 ? `${prefix}(${col.maxLength})` : prefix;
    }
    if (dt === 'decimal' || dt === 'numeric' || dt === 'fixed') {
        const prefix = dt.toUpperCase();
        return col.precision != null && col.precision > 0 && col.scale != null
            ? `${prefix}(${col.precision},${col.scale})`
            : prefix;
    }
    if (dt === 'datetime' || dt === 'timestamp' || dt === 'time') {
        const prefix = dt.toUpperCase();
        return col.datetimePrecision != null && col.datetimePrecision > 0
            ? `${prefix}(${col.datetimePrecision})`
            : prefix;
    }
    const dtUpper = dt.toUpperCase().replace(/\s+/g, ' ');
    if (dtUpper && Object.prototype.hasOwnProperty.call(field_types_1.PROVIDER_FIELD_TYPES.mysql, dtUpper)) {
        return dtUpper;
    }
    return 'TEXT';
}
/** Maps a pulled column descriptor to the schema type for the given provider. */
function columnTypeForProvider(col, provider = 'mssql') {
    if (provider === 'sqlite')
        return sqliteTypeForColumn(col);
    if (provider === 'postgres')
        return postgresTypeForColumn(col);
    if (provider === 'mysql')
        return mysqlTypeForColumn(col);
    return sqlServerTypeForColumn(col);
}
const POSTGRES_SEQUENCE_TYPES = new Set([
    'integer',
    'int',
    'int4',
    'bigint',
    'int8',
    'smallint',
    'int2',
    'serial',
    'bigserial',
    'smallserial',
]);
/** True when a PostgreSQL default is a `nextval(...)` sequence for an integer column (`SERIAL`). */
function isPostgresSequenceDefault(defaultValue, dataType) {
    if (!defaultValue)
        return false;
    const baseDt = dataType.toLowerCase().replace(/\(.*\)$/, '').trim();
    return POSTGRES_SEQUENCE_TYPES.has(baseDt) && /^nextval\s*\(/i.test(defaultValue.trim());
}
function hasClosedSingleQuotes(text) {
    let inQuotes = false;
    for (let i = 0; i < text.length; i++) {
        if (text[i] === "'") {
            if (inQuotes && text[i + 1] === "'") {
                i++;
            }
            else {
                inQuotes = !inQuotes;
            }
        }
    }
    return !inQuotes;
}
function unwrapOuterParens(text) {
    const trimmed = text.trim();
    if (!trimmed.startsWith('(') || !trimmed.endsWith(')'))
        return trimmed;
    let depth = 0;
    let inQuotes = false;
    for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i];
        if (ch === "'") {
            if (inQuotes && trimmed[i + 1] === "'") {
                i++;
            }
            else {
                inQuotes = !inQuotes;
            }
            continue;
        }
        if (inQuotes)
            continue;
        if (ch === '(') {
            depth++;
        }
        else if (ch === ')') {
            depth--;
            if (depth === 0 && i < trimmed.length - 1) {
                return trimmed;
            }
        }
    }
    return depth === 0 ? trimmed.slice(1, -1).trim() : trimmed;
}
/** Strips matched outer parentheses and trailing PostgreSQL `::type` casts outside string literals. */
function stripPostgresTypeCast(raw) {
    let current = raw.trim();
    while (true) {
        const unwrapped = unwrapOuterParens(current);
        if (unwrapped !== current) {
            current = unwrapped;
            continue;
        }
        const castMatch = current.match(/^(.*)::(?:[A-Za-z_][A-Za-z0-9_]*\.)*[A-Za-z_][A-Za-z0-9_ ]*(?:\([^)]*\))?(?:\[\])?$/);
        if (!castMatch)
            break;
        const prefix = castMatch[1].trim();
        if (!hasClosedSingleQuotes(prefix))
            break;
        current = prefix;
    }
    return current;
}
const NUMERIC_DEFAULT_TYPES = new Set([
    'int',
    'integer',
    'int2',
    'int4',
    'int8',
    'mediumint',
    'float',
    'real',
    'double',
    'double precision',
    'bigint',
    'smallint',
    'tinyint',
    'decimal',
    'numeric',
    'fixed',
    'year',
    'smallserial',
    'serial',
    'bigserial',
]);
const STRING_DEFAULT_TYPES = new Set([
    'nvarchar',
    'varchar',
    'character varying',
    'tinytext',
    'text',
    'mediumtext',
    'longtext',
    'char',
    'character',
    'nchar',
    'bpchar',
    'enum',
    'set',
]);
function stripMysqlDefaultExpression(raw) {
    let current = raw.trim();
    while (current.startsWith('(') && current.endsWith(')')) {
        current = current.slice(1, -1).trim();
    }
    return current.replace(/^_[A-Za-z0-9_]+(?=')/, '');
}
/** Formats the `@default(...)` attribute for an introspected column. */
function defaultAttributeForColumn(input) {
    const provider = input.provider ?? 'mssql';
    if (input.isIdentity || (provider === 'postgres' && isPostgresSequenceDefault(input.defaultValue, input.dataType))) {
        return { isAutoIncrement: true, attribute: '@default(autoincrement())' };
    }
    if (input.defaultValue === null || input.defaultValue === undefined || (provider !== 'mysql' && input.defaultValue === '')) {
        return { isAutoIncrement: false, attribute: '' };
    }
    const lowerDefault = String(input.defaultValue).toLowerCase();
    if (lowerDefault.includes('newid()') ||
        lowerDefault.includes('gen_random_uuid()') ||
        lowerDefault.includes('uuid_generate_v4()') ||
        (provider === 'mysql' && /(?:^|\W)uuid\s*\(\)/.test(lowerDefault))) {
        return { isAutoIncrement: false, attribute: '@default(uuid())' };
    }
    if (lowerDefault.includes('getdate()') ||
        lowerDefault.includes('sysdatetime()') ||
        lowerDefault.includes('current_timestamp') ||
        lowerDefault.includes('strftime(') ||
        /(?:^|\W)now\s*\(\)/.test(lowerDefault)) {
        return { isAutoIncrement: false, attribute: '@default(now())' };
    }
    const cleaned = provider === 'postgres'
        ? stripPostgresTypeCast(String(input.defaultValue))
        : provider === 'mysql'
            ? stripMysqlDefaultExpression(String(input.defaultValue))
            : String(input.defaultValue).trim().replace(/^\(+(.*?)\)+$/, '$1').trim();
    const baseDt = input.dataType.toLowerCase().replace(/\(.*\)$/, '').trim();
    const isMysqlBoolean = provider === 'mysql' && baseDt === 'tinyint' && /^tinyint\(1\)(?:\b|$)/i.test((input.columnType ?? '').trim());
    if (baseDt === 'bit' || baseDt === 'boolean' || baseDt === 'bool' || isMysqlBoolean) {
        if (cleaned === '1' || cleaned.toLowerCase() === 'true' || (provider === 'mysql' && /^b'1'$/i.test(cleaned))) {
            return { isAutoIncrement: false, attribute: '@default(true)' };
        }
        if (cleaned === '0' || cleaned.toLowerCase() === 'false' || (provider === 'mysql' && /^b'0'$/i.test(cleaned))) {
            return { isAutoIncrement: false, attribute: '@default(false)' };
        }
    }
    else if (NUMERIC_DEFAULT_TYPES.has(baseDt)) {
        if (cleaned !== '' && !isNaN(Number(cleaned))) {
            return { isAutoIncrement: false, attribute: `@default(${cleaned})` };
        }
    }
    else if (STRING_DEFAULT_TYPES.has(baseDt)) {
        if (provider === 'mysql') {
            const isGeneratedExpr = /\bdefault_generated\b/i.test(input.extra ?? '');
            if (isGeneratedExpr) {
                if (cleaned.startsWith("'") && cleaned.endsWith("'")) {
                    const val = cleaned.slice(1, -1).replace(/''/g, "'").replace(/\\'/g, "'").replace(/"/g, '\\"');
                    return { isAutoIncrement: false, attribute: `@default("${val}")` };
                }
                return { isAutoIncrement: false, attribute: '' };
            }
            // MySQL information_schema stores plain string defaults unquoted (including '' for DEFAULT '').
            const val = String(input.defaultValue).replace(/"/g, '\\"');
            return { isAutoIncrement: false, attribute: `@default("${val}")` };
        }
        if (cleaned.startsWith("'") && cleaned.endsWith("'")) {
            const val = cleaned.slice(1, -1).replace(/''/g, "'").replace(/"/g, '\\"');
            return { isAutoIncrement: false, attribute: `@default("${val}")` };
        }
    }
    return { isAutoIncrement: false, attribute: '' };
}
/**
 * Where `keyword Name { ... }` starts and ends in a schema file.
 *
 * The closing brace is the one on its own line, not the first `}` anywhere: a
 * view's SQL may contain one (`WHERE name <> '}'`) and a regex that stops there
 * would truncate the block.
 */
function blockRange(text, keyword, name) {
    const safeName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const header = new RegExp(`(?:^|(\\r?\\n))[ \\t]*${keyword}\\s+${safeName}\\s*\\{`);
    const match = header.exec(text);
    if (!match)
        return null;
    const start = match.index + (match[1]?.length ?? 0);
    const bodyStart = match.index + match[0].length;
    const close = /(?:^|\r?\n)[ \t]*\}[ \t]*(?=\r?\n|$)/.exec(text.slice(bodyStart));
    if (!close)
        return null;
    return { start, end: bodyStart + close.index + close[0].length };
}
/** The additional key a schema block is known by, e.g. `reporting.active_users`. */
function qualifiedBlockKey(name, schemaName, defaultSchema = 'dbo') {
    return !schemaName || (defaultSchema && schemaName.toLowerCase() === defaultSchema.toLowerCase())
        ? name
        : `${schemaName}.${name}`;
}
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
function blockNameForObject(objectName) {
    // `active_users` becomes `ActiveUser`, not `Active_user`: the block name is a
    // generated type in every client, so it follows the schema's own casing.
    const words = objectName.split(/[^A-Za-z0-9]+/).filter(Boolean);
    const capitalized = (words.length > 0 ? words : [objectName])
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join('');
    // `addresses`/`classes` lose `es`; `status`/`address`/`analysis` are singular
    // and keep the `s`.
    if (/sses$/i.test(capitalized))
        return capitalized.slice(0, -2);
    if (/(?:ss|us|is)$/i.test(capitalized))
        return capitalized;
    if (/s$/i.test(capitalized))
        return capitalized.slice(0, -1);
    return capitalized;
}
/** Formats an `@@index(...)` model directive, preserving optional map, include, and filter metadata. */
function buildIndexDirectiveLine(input) {
    const defaultIdxName = `IX_${input.safeTable}_${input.safeIndexIdent}`;
    const options = [];
    if (input.supportsNamedConstraints && input.name.toLowerCase() !== defaultIdxName.toLowerCase()) {
        options.push(`map: "${input.name}"`);
    }
    if (input.includeColumns && input.includeColumns.length > 0) {
        options.push(`include: [${input.includeColumns.join(', ')}]`);
    }
    if (input.filter) {
        const escaped = input.filter.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        options.push(`filter: "${escaped}"`);
    }
    const suffix = options.length > 0 ? `, ${options.join(', ')}` : '';
    return `@@index([${input.columns.join(', ')}]${suffix})`;
}
/**
 * A `view` block for a catalog view.
 *
 * `@@sql` gets the body, not the `CREATE VIEW` statement the catalog returns:
 * push and migrate add the `CREATE VIEW` themselves, so storing the header would
 * produce `CREATE OR REPLACE VIEW x AS CREATE VIEW ...`.
 */
function buildViewBlock(input) {
    const body = (0, dialect_1.viewSqlBody)(input.definition);
    if (!body)
        return null;
    const provider = input.provider ?? 'mssql';
    const defaultSchema = input.defaultSchema ?? (provider === 'postgres' ? 'public' : provider === 'mssql' ? 'dbo' : '');
    const lines = [`view ${input.modelName} {`];
    for (const col of input.columns) {
        const colType = columnTypeForProvider(col, provider);
        lines.push(`  ${col.columnName} ${colType}${col.isNullable ? '?' : ''}`);
    }
    if (input.viewName !== input.modelName.toLowerCase() + 's') {
        lines.push('', `  @@map("${input.viewName}")`);
    }
    if (input.schemaName && (!defaultSchema || input.schemaName.toLowerCase() !== defaultSchema.toLowerCase())) {
        lines.push(`  @@schema("${input.schemaName}")`);
    }
    lines.push('', '  @@sql("""');
    for (const line of body.split(/\r?\n/))
        lines.push(`    ${line}`);
    lines.push('  """)', '}');
    return lines.join('\n');
}
