"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.verifyAppliedMigrations = verifyAppliedMigrations;
exports.isValidMigrationId = isValidMigrationId;
exports.migrationFileName = migrationFileName;
exports.parseSqlType = parseSqlType;
exports.formatDbColumnSqlType = formatDbColumnSqlType;
exports.mapDefault = mapDefault;
exports.safeIdentifierName = safeIdentifierName;
exports.quoteTableName = quoteTableName;
exports.tableIdentityName = tableIdentityName;
exports.buildAlterColumnWarnings = buildAlterColumnWarnings;
exports.buildAlterColumnPreflightSql = buildAlterColumnPreflightSql;
exports.buildAddColumnPreflightSql = buildAddColumnPreflightSql;
exports.buildUniqueConstraintPreflightSql = buildUniqueConstraintPreflightSql;
exports.parseSchemaText = parseSchemaText;
exports.buildCreateTableSql = buildCreateTableSql;
exports.buildCreateViewSql = buildCreateViewSql;
exports.buildIndexDiff = buildIndexDiff;
exports.generateColumnDiff = generateColumnDiff;
exports.generateDiff = generateDiff;
exports.buildMigrationFile = buildMigrationFile;
exports.buildDownMigrationSql = buildDownMigrationSql;
exports.parseMigrationSections = parseMigrationSections;
exports.splitSqlBatches = splitSqlBatches;
exports.splitSqlStatements = splitSqlStatements;
exports.parseRollbackSelection = parseRollbackSelection;
exports.parseDiffCommandOptions = parseDiffCommandOptions;
exports.detectDestructiveSqlStatements = detectDestructiveSqlStatements;
exports.extractDestructiveBackupTables = extractDestructiveBackupTables;
exports.parseMigrationCommandOptions = parseMigrationCommandOptions;
const attributes_1 = require("./generator/src/attributes");
const field_types_1 = require("./generator/src/field-types");
const dialect_1 = require("./generator/src/dialect");
const pull_schema_1 = require("./generator/src/pull-schema");
const view_order_1 = require("./generator/src/view-order");
function advanceSqlLexicalState(line, state) {
    for (let i = 0; i < line.length; i++) {
        const current = line[i];
        const next = line[i + 1];
        if (state.mode === 'line-comment')
            break;
        if (state.mode === 'single-quoted') {
            if (current === "'" && next === "'")
                i++;
            else if (current === "'")
                state.mode = 'normal';
            continue;
        }
        if (state.mode === 'double-quoted') {
            if (current === '"' && next === '"')
                i++;
            else if (current === '"')
                state.mode = 'normal';
            continue;
        }
        if (state.mode === 'backtick-quoted') {
            if (current === '`' && next === '`')
                i++;
            else if (current === '`')
                state.mode = 'normal';
            continue;
        }
        if (state.mode === 'bracketed') {
            if (current === ']' && next === ']')
                i++;
            else if (current === ']')
                state.mode = 'normal';
            continue;
        }
        if (state.mode === 'dollar-quoted') {
            if (state.dollarTag && line.startsWith(state.dollarTag, i)) {
                i += state.dollarTag.length - 1;
                state.mode = 'normal';
                state.dollarTag = null;
            }
            continue;
        }
        if (state.mode === 'block-comment') {
            if (current === '/' && next === '*') {
                state.blockDepth++;
                i++;
            }
            else if (current === '*' && next === '/') {
                state.blockDepth--;
                i++;
                if (state.blockDepth === 0)
                    state.mode = 'normal';
            }
            continue;
        }
        if (current === '-' && next === '-') {
            state.mode = 'line-comment';
            break;
        }
        if (current === '/' && next === '*') {
            state.mode = 'block-comment';
            state.blockDepth = 1;
            i++;
        }
        else if (current === '$') {
            const match = line.slice(i).match(/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/);
            if (match) {
                state.mode = 'dollar-quoted';
                state.dollarTag = match[0];
                i += match[0].length - 1;
            }
        }
        else if (current === "'") {
            state.mode = 'single-quoted';
        }
        else if (current === '"') {
            state.mode = 'double-quoted';
        }
        else if (current === '`') {
            state.mode = 'backtick-quoted';
        }
        else if (current === '[') {
            state.mode = 'bracketed';
        }
    }
    if (state.mode === 'line-comment')
        state.mode = 'normal';
}
/**
 * Compares applied migrations with the files they were applied from.
 *
 * `apply` used to look only at the ids, so editing an applied file was invisible
 * and a fresh database would get different SQL from the one already recorded.
 * Rollback already refuses a changed checksum; this catches it before the next
 * migration is applied, where it can still be fixed without a partial history.
 */
function verifyAppliedMigrations(applied, readMigration, checksum) {
    const drift = { changed: [], missing: [] };
    for (const migration of applied) {
        if (!migration.checksum)
            continue;
        const content = readMigration(migration.id);
        if (content === null) {
            drift.missing.push(migration.id);
            continue;
        }
        if (checksum(content) !== migration.checksum)
            drift.changed.push(migration.id);
    }
    return drift;
}
function isValidMigrationId(id) {
    if (typeof id !== 'string')
        return false;
    const stem = id.toLowerCase().replace(/\.sql$/, '');
    return id.length > 0 &&
        id.length <= 255 &&
        id !== '.' &&
        id !== '..' &&
        id === id.trim() &&
        id.toLowerCase().endsWith('.sql') &&
        !/[\\/:*?"<>|\x00-\x1f\x7f]/.test(id) &&
        !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/.test(stem);
}
function migrationFileName(timestamp, attempt) {
    if (!Number.isSafeInteger(attempt) || attempt < 0) {
        throw new Error('Migration filename attempt must be a non-negative integer.');
    }
    const suffix = attempt === 0 ? '' : `_${String(attempt).padStart(3, '0')}`;
    return `${timestamp}_migration${suffix}.sql`;
}
function parseSqlType(raw) {
    const match = raw.match(/^(\w+)/);
    return match?.[1]?.toUpperCase() ?? raw.toUpperCase();
}
function formatDbColumnSqlType(column, provider = column.provider ?? field_types_1.DEFAULT_PROVIDER) {
    const rawType = (column.dataType || '').trim().toUpperCase();
    if (provider === 'sqlite') {
        return rawType
            .replace(/\s+/g, ' ')
            .replace(/\(\s*/g, '(')
            .replace(/\s*\)/g, ')')
            .replace(/\s*,\s*/g, ',');
    }
    if (provider === 'postgres') {
        const userDefined = (0, pull_schema_1.postgresUserDefinedType)(column);
        if (userDefined)
            return normalizePostgresType(userDefined);
        const base = normalizePostgresType(rawType);
        if ((base === 'VARCHAR' || base === 'CHAR') && typeof column.maxLength === 'number') {
            return `${base}(${column.maxLength})`;
        }
        if ((base === 'DECIMAL' || base === 'NUMERIC') && typeof column.precision === 'number' && typeof column.scale === 'number') {
            return `${base}(${column.precision},${column.scale})`;
        }
        if (['TIME', 'TIMETZ', 'TIMESTAMP', 'TIMESTAMPTZ'].includes(base) && typeof column.datetimePrecision === 'number' && column.datetimePrecision !== 6) {
            return `${base}(${column.datetimePrecision})`;
        }
        return base;
    }
    if (provider === 'mysql') {
        const rawColumnType = (column.columnType || '').trim().toUpperCase().replace(/\s*,\s*/g, ',');
        const base = normalizeMysqlType(rawType);
        if (base === 'TINYINT' && rawColumnType.startsWith('TINYINT(1)')) {
            return 'BOOLEAN';
        }
        if (base === 'BIT') {
            return rawColumnType && rawColumnType !== 'BIT(1)' ? rawColumnType : 'BIT';
        }
        if ((base === 'ENUM' || base === 'SET') && rawColumnType.startsWith(`${base}(`)) {
            return rawColumnType;
        }
        if ((base === 'VARCHAR' || base === 'CHAR' || base === 'VARBINARY' || base === 'BINARY') && typeof column.maxLength === 'number') {
            return `${base}(${column.maxLength})`;
        }
        if (base === 'DECIMAL' && typeof column.precision === 'number' && typeof column.scale === 'number') {
            return `${base}(${column.precision},${column.scale})`;
        }
        if ((base === 'DATETIME' || base === 'TIMESTAMP' || base === 'TIME') && typeof column.datetimePrecision === 'number' && column.datetimePrecision > 0) {
            return `${base}(${column.datetimePrecision})`;
        }
        return base;
    }
    const base = parseSqlType(column.dataType || '');
    if (base === 'VECTOR') {
        if (column.vectorDimensions && column.vectorDimensions > 0) {
            const baseType = column.vectorBaseType?.trim().toLowerCase();
            if (baseType && baseType !== 'float32') {
                return `VECTOR(${column.vectorDimensions},${baseType.toUpperCase()})`;
            }
            return `VECTOR(${column.vectorDimensions})`;
        }
        return 'VECTOR';
    }
    if ((base === 'NVARCHAR' || base === 'NCHAR') && typeof column.maxLength === 'number') {
        return `${base}(${column.maxLength < 0 ? 'MAX' : Math.floor(column.maxLength / 2)})`;
    }
    if ((base === 'VARCHAR' || base === 'CHAR' || base === 'VARBINARY' || base === 'BINARY') && typeof column.maxLength === 'number') {
        return `${base}(${column.maxLength < 0 ? 'MAX' : column.maxLength})`;
    }
    if ((base === 'DECIMAL' || base === 'NUMERIC') && typeof column.precision === 'number' && typeof column.scale === 'number') {
        return `${base}(${column.precision},${column.scale})`;
    }
    if ((base === 'DATETIME2' || base === 'TIME' || base === 'DATETIMEOFFSET') && typeof column.scale === 'number') {
        return `${base}(${column.scale})`;
    }
    return base;
}
function normalizePostgresType(rawType) {
    return rawType
        .trim()
        .toUpperCase()
        .replace(/\s+/g, ' ')
        .replace(/\(\s*/g, '(')
        .replace(/\s*\)/g, ')')
        .replace(/\s*,\s*/g, ',')
        .replace(/^CHARACTER VARYING(?=\s|\(|$)/, 'VARCHAR')
        .replace(/^CHARACTER(?=\s|\(|$)/, 'CHAR')
        .replace(/^BPCHAR(?=\s|\(|$)/, 'CHAR')
        .replace(/^DECIMAL(?=\s|\(|$)/, 'NUMERIC')
        .replace(/^INT4(?=\s|\(|$)/, 'INTEGER')
        .replace(/^INT(?=\s|\(|$)/, 'INTEGER')
        .replace(/^INT8(?=\s|\(|$)/, 'BIGINT')
        .replace(/^INT2(?=\s|\(|$)/, 'SMALLINT')
        .replace(/^FLOAT4(?=\s|\(|$)/, 'REAL')
        .replace(/^FLOAT8(?=\s|\(|$)/, 'DOUBLE PRECISION')
        .replace(/^BOOL(?=\s|\(|$)/, 'BOOLEAN')
        .replace(/^TIMESTAMP WITH TIME ZONE(?=\s|\(|$)/, 'TIMESTAMPTZ')
        .replace(/^TIMESTAMP WITHOUT TIME ZONE(?=\s|\(|$)/, 'TIMESTAMP')
        .replace(/^TIME WITH TIME ZONE(?=\s|\(|$)/, 'TIMETZ')
        .replace(/^TIME WITHOUT TIME ZONE(?=\s|\(|$)/, 'TIME')
        .replace(/^BIGSERIAL(?=\s|\(|$)/, 'BIGINT')
        .replace(/^SMALLSERIAL(?=\s|\(|$)/, 'SMALLINT')
        .replace(/^SERIAL(?=\s|\(|$)/, 'INTEGER')
        .replace(/^(TIME|TIMETZ|TIMESTAMP|TIMESTAMPTZ)\(6\)$/, '$1');
}
function normalizeMysqlType(rawType) {
    return rawType
        .trim()
        .toUpperCase()
        .replace(/\s+/g, ' ')
        .replace(/\(\s*/g, '(')
        .replace(/\s*\)/g, ')')
        .replace(/\s*,\s*/g, ',')
        .replace(/^NVARCHAR(?=\(|$)/, 'VARCHAR')
        .replace(/^NCHAR(?=\(|$)/, 'CHAR')
        .replace(/^INTEGER(?=\(|$)/, 'INT')
        .replace(/^(TINYINT)\(1\)$/, 'BOOLEAN')
        .replace(/^BOOL(?:EAN)?$/, 'BOOLEAN')
        .replace(/^BIT\(1\)$/, 'BIT')
        .replace(/^(?:TINYINT|SMALLINT|MEDIUMINT|INT|BIGINT)\(\d+\)$/, (m) => m.replace(/\(\d+\)$/, ''))
        .replace(/^(?:NUMERIC|FIXED)(?=\(|$)/, 'DECIMAL')
        .replace(/^(?:DOUBLE PRECISION|REAL)$/, 'DOUBLE')
        .replace(/^(DATETIME|TIMESTAMP|TIME)\(0\)$/, '$1');
}
function normalizeMssqlType(rawType) {
    return rawType
        .trim()
        .toUpperCase()
        .replace(/\s+/g, ' ')
        .replace(/\(\s*/g, '(')
        .replace(/\s*\)/g, ')')
        .replace(/\s*,\s*/g, ',')
        .replace(/^VECTOR\((\d+),FLOAT32\)$/, 'VECTOR($1)')
        .replace(/^(DATETIME2|TIME|DATETIMEOFFSET)\(7\)$/, '$1');
}
function mapDefault(val) {
    if (val === 'uuid()')
        return 'DEFAULT NEWID()';
    if (val === 'cuid()')
        return 'DEFAULT NEWID()';
    if (val === 'now()')
        return 'DEFAULT CURRENT_TIMESTAMP';
    if (val === 'autoincrement()')
        return 'IDENTITY(1,1)';
    if (val === 'true')
        return 'DEFAULT 1';
    if (val === 'false')
        return 'DEFAULT 0';
    if (/^".*"$/.test(val))
        return `DEFAULT '${val.slice(1, -1).replace(/'/g, "''")}'`;
    return `DEFAULT ${val}`;
}
function safeIdentifierName(raw) {
    return raw.replace(/[^A-Za-z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
}
function fieldUniqueConstraintName(model, field) {
    return `UQ_${safeIdentifierName(model.tableName)}_${safeIdentifierName(field.name)}`;
}
function compoundUniqueConstraintName(model, idx) {
    return `UQ_${safeIdentifierName(model.tableName)}_compound_${idx}`;
}
function indexName(model, fields) {
    return `IX_${safeIdentifierName(model.tableName)}_${safeIdentifierName(fields.join('_'))}`;
}
function schemaIndexFields(definition) {
    return Array.isArray(definition) ? definition : definition.fields;
}
function schemaIndexName(definition, fallback) {
    if (!Array.isArray(definition) && definition.name)
        return definition.name;
    return fallback(schemaIndexFields(definition));
}
function parseMappedIndex(line, directive) {
    const parsed = (0, attributes_1.parseIndexDirective)((0, attributes_1.attributeArgs)(line, directive));
    if (!parsed)
        return null;
    const definition = { fields: parsed.fields };
    if (parsed.name)
        definition.name = parsed.name;
    if (parsed.includeFields && parsed.includeFields.length > 0)
        definition.includeFields = parsed.includeFields;
    if (parsed.filter !== undefined)
        definition.filter = parsed.filter;
    if (parsed.options !== undefined)
        definition.options = parsed.options;
    return definition;
}
function quoteTableName(raw, provider = field_types_1.DEFAULT_PROVIDER) {
    if (provider === 'mssql') {
        const parts = (0, dialect_1.splitQualifiedParts)(raw);
        const normalized = parts.length > 0 ? parts : [raw.trim()].filter(Boolean);
        return normalized.map(part => `[${part.replace(/]/g, ']]')}]`).join('.');
    }
    return (0, dialect_1.dialectFor)(provider).quoteTable(raw);
}
function tableIdentityName(raw, defaultSchema) {
    const cleaned = (0, dialect_1.splitQualifiedParts)(raw)
        .map(part => part.trim().toLowerCase())
        .filter(Boolean);
    if (cleaned.length > 1 && cleaned[0] === 'dbo' && (!defaultSchema || defaultSchema.toLowerCase() === 'dbo')) {
        cleaned.shift();
    }
    if (cleaned.length > 1 && defaultSchema && cleaned[0] === defaultSchema.toLowerCase()) {
        cleaned.shift();
    }
    return cleaned.join('.');
}
function tableSchemaPrefix(rawTable) {
    const parts = [];
    const partPattern = new RegExp(SQL_IDENT_PART, 'g');
    let match;
    while ((match = partPattern.exec(rawTable)) !== null) {
        const token = normalizeSqlIdentifierToken(match[0]);
        if (token)
            parts.push(token);
    }
    return parts.length >= 2 ? parts[parts.length - 2] : undefined;
}
function dropIndexSql(tableName, indexName, provider) {
    const dialect = (0, dialect_1.dialectFor)(provider);
    if (provider === 'postgres') {
        const schema = tableSchemaPrefix(tableName);
        const qualifiedIndex = schema
            ? `${dialect.quote(schema)}.${dialect.quote(indexName)}`
            : dialect.quote(indexName);
        return `DROP INDEX ${qualifiedIndex}`;
    }
    if (provider === 'sqlite') {
        return `DROP INDEX ${dialect.quote(indexName)}`;
    }
    return `DROP INDEX ${dialect.quote(indexName)} ON ${quoteTableName(tableName, provider)}`;
}
function matchCaptured(sql, pattern) {
    if (!sql)
        return null;
    const match = sql.match(pattern);
    return match?.slice(1).find((capture) => capture !== undefined) ?? null;
}
function extractQuotedIdentifier(sql, pattern) {
    if (!sql)
        return null;
    const match = sql.match(pattern);
    if (!match)
        return null;
    if (match[1] !== undefined)
        return match[1].replace(/\]\]/g, ']');
    if (match[2] !== undefined)
        return match[2].replace(/""/g, '"');
    if (match[3] !== undefined)
        return match[3].replace(/``/g, '`');
    return null;
}
function parseTypeArgs(sqlType) {
    const match = sqlType.match(/^(\w+)(?:\(([^)]+)\))?/);
    const typeArgs = match?.[2];
    return {
        base: match?.[1]?.toUpperCase() ?? parseSqlType(sqlType),
        args: typeArgs ? typeArgs.split(',').map(arg => arg.trim().toUpperCase()) : [],
    };
}
function numericArg(value) {
    if (!value)
        return undefined;
    if (value === 'MAX')
        return 'MAX';
    const n = Number.parseInt(value, 10);
    return Number.isFinite(n) ? n : undefined;
}
function quoteColumnName(raw, provider = field_types_1.DEFAULT_PROVIDER) {
    return (0, dialect_1.dialectFor)(provider).quote(raw);
}
function escapeSqlString(raw) {
    return raw.replace(/'/g, "''");
}
function buildAlterColumnWarnings(previousSqlType, nextSqlType, previousNullable, nextNullable) {
    const warnings = [];
    const previous = parseTypeArgs(previousSqlType);
    const next = parseTypeArgs(nextSqlType);
    if (previous.base !== next.base) {
        warnings.push(`Column type family changes from ${previous.base} to ${next.base}; verify existing data can convert.`);
    }
    const previousSize = numericArg(previous.args[0]);
    const nextSize = numericArg(next.args[0]);
    const sizedTypes = new Set(['NVARCHAR', 'NCHAR', 'VARCHAR', 'CHAR', 'VARBINARY', 'BINARY']);
    if (previous.base === next.base && sizedTypes.has(previous.base)) {
        if (previousSize === 'MAX' && typeof nextSize === 'number') {
            warnings.push(`Column size changes from ${previousSqlType} to ${nextSqlType}; existing values may be truncated or block migration.`);
        }
        else if (typeof previousSize === 'number' && typeof nextSize === 'number' && nextSize < previousSize) {
            warnings.push(`Column size shrinks from ${previousSqlType} to ${nextSqlType}; existing values may be truncated or block migration.`);
        }
    }
    const precisionTypes = new Set(['DECIMAL', 'NUMERIC']);
    if (previous.base === next.base && precisionTypes.has(previous.base)) {
        const previousPrecision = numericArg(previous.args[0]);
        const nextPrecision = numericArg(next.args[0]);
        const previousScale = numericArg(previous.args[1]);
        const nextScale = numericArg(next.args[1]);
        if (typeof previousPrecision === 'number' &&
            typeof nextPrecision === 'number' &&
            nextPrecision < previousPrecision) {
            warnings.push(`Column precision shrinks from ${previousSqlType} to ${nextSqlType}; existing numeric values may not fit.`);
        }
        if (typeof previousScale === 'number' && typeof nextScale === 'number' && nextScale < previousScale) {
            warnings.push(`Column scale shrinks from ${previousSqlType} to ${nextSqlType}; existing numeric values may lose fractional precision.`);
        }
    }
    if (previousNullable && !nextNullable) {
        warnings.push('Column changes from NULL to NOT NULL; existing NULL values must be cleaned before applying.');
    }
    return warnings;
}
function buildPreflightGuardSql(provider, condition, message) {
    if (provider === 'mssql') {
        return `IF ${condition}\n  THROW 51000, 'an5 migration preflight failed: ${escapeSqlString(message)}', 1`;
    }
    if (provider === 'mysql') {
        const safeComment = message.replace(/\*\//g, '* /');
        return [
            'SELECT (',
            '  SELECT _an5_fail.x',
            '  FROM (SELECT 1 AS x UNION ALL SELECT 2 AS x) AS _an5_fail',
            `  WHERE ${condition}`,
            `) /* an5 migration preflight failed: ${safeComment} */`,
        ].join('\n');
    }
    return `DO $$ BEGIN IF ${condition} THEN RAISE EXCEPTION 'an5 migration preflight failed: ${escapeSqlString(message)}'; END IF; END $$`;
}
function buildAlterColumnPreflightSql(tableName, columnName, previousSqlType, nextSqlType, previousNullable, nextNullable, provider = field_types_1.DEFAULT_PROVIDER) {
    const checks = [];
    if (provider === 'sqlite')
        return checks;
    const table = quoteTableName(tableName, provider);
    const col = quoteColumnName(columnName, provider);
    const label = `${tableName}.${columnName}`;
    const previous = parseTypeArgs(previousSqlType);
    const next = parseTypeArgs(nextSqlType);
    const guardedCheck = (condition, message) => buildPreflightGuardSql(provider, condition, message);
    if (previousNullable && !nextNullable) {
        checks.push(guardedCheck(`EXISTS (SELECT 1 FROM ${table} WHERE ${col} IS NULL)`, `${label} contains NULL values.`));
    }
    const previousSize = numericArg(previous.args[0]);
    const nextSize = numericArg(next.args[0]);
    const stringTypes = new Set(['NVARCHAR', 'NCHAR', 'VARCHAR', 'CHAR']);
    const unboundedTextTypes = new Set(['TEXT', 'TINYTEXT', 'MEDIUMTEXT', 'LONGTEXT']);
    const binaryTypes = new Set(['VARBINARY', 'BINARY']);
    const lengthFn = provider === 'postgres' || provider === 'mysql' ? `char_length(${col})` : `LEN(${col})`;
    const narrowsString = (previous.base === next.base && stringTypes.has(previous.base) &&
        ((previousSize === 'MAX' && typeof nextSize === 'number') || (typeof previousSize === 'number' && typeof nextSize === 'number' && nextSize < previousSize)))
        || ((provider === 'mysql' || provider === 'postgres') && unboundedTextTypes.has(previous.base) && stringTypes.has(next.base) && typeof nextSize === 'number');
    if (narrowsString && typeof nextSize === 'number') {
        checks.push(guardedCheck(`EXISTS (SELECT 1 FROM ${table} WHERE ${col} IS NOT NULL AND ${lengthFn} > ${nextSize})`, `${label} has values longer than ${nextSize}.`));
    }
    if (previous.base === next.base && binaryTypes.has(previous.base)) {
        if ((previousSize === 'MAX' && typeof nextSize === 'number') || (typeof previousSize === 'number' && typeof nextSize === 'number' && nextSize < previousSize)) {
            const length = provider === 'postgres' || provider === 'mysql' ? `octet_length(${col})` : `DATALENGTH(${col})`;
            checks.push(guardedCheck(`EXISTS (SELECT 1 FROM ${table} WHERE ${col} IS NOT NULL AND ${length} > ${nextSize})`, `${label} has binary values longer than ${nextSize} bytes.`));
        }
    }
    const precisionTypes = new Set(['DECIMAL', 'NUMERIC']);
    const previousPrecision = numericArg(previous.args[0]);
    const nextPrecision = numericArg(next.args[0]);
    const previousScale = numericArg(previous.args[1]);
    const nextScale = numericArg(next.args[1]);
    const precisionShrinks = previous.base === next.base &&
        precisionTypes.has(previous.base) &&
        ((typeof previousPrecision === 'number' && typeof nextPrecision === 'number' && nextPrecision < previousPrecision) ||
            (typeof previousScale === 'number' && typeof nextScale === 'number' && nextScale < previousScale));
    if (provider === 'mssql' && (previous.base !== next.base || precisionShrinks)) {
        checks.push(guardedCheck(`EXISTS (SELECT 1 FROM ${table} WHERE ${col} IS NOT NULL AND TRY_CONVERT(${nextSqlType}, ${col}) IS NULL)`, `${label} contains values that cannot convert to ${nextSqlType}.`));
    }
    return checks;
}
function buildAddColumnPreflightSql(tableName, field, provider = field_types_1.DEFAULT_PROVIDER) {
    const checks = [];
    if (provider === 'sqlite')
        return checks;
    const table = quoteTableName(tableName, provider);
    const label = `${tableName}.${field.name}`;
    if (!field.isOptional && !field.defaultValue && !field.isId) {
        checks.push(buildPreflightGuardSql(provider, `EXISTS (SELECT 1 FROM ${table})`, `${label} is NOT NULL without a default on a non-empty table.`));
    }
    if (provider === 'mssql' && field.isUnique && !field.isId) {
        const count = 'COUNT_BIG(*)';
        checks.push(buildPreflightGuardSql(provider, `(SELECT ${count} FROM ${table}) > 1`, `${label} is a new UNIQUE column; existing rows would receive duplicate NULL values.`));
    }
    return checks;
}
function buildUniqueConstraintPreflightSql(tableName, fields, provider = field_types_1.DEFAULT_PROVIDER) {
    if (fields.length === 0 || provider === 'sqlite')
        return [];
    const table = quoteTableName(tableName, provider);
    const columns = fields.map(field => quoteColumnName(field, provider));
    const columnsSql = columns.join(', ');
    const label = `${tableName}.${fields.join(',')}`;
    const where = provider === 'postgres' || provider === 'mysql'
        ? `WHERE ${columns.map(column => `${column} IS NOT NULL`).join(' AND ')}`
        : '';
    const countExpr = provider === 'mssql' ? 'COUNT_BIG(*)' : 'COUNT(*)';
    const condition = `EXISTS (
  SELECT 1
  FROM ${table}
  ${where}
  GROUP BY ${columnsSql}
  HAVING ${countExpr} > 1
)`;
    return [buildPreflightGuardSql(provider, condition, `${label} has duplicate values for a UNIQUE constraint.`)];
}
/**
 * Reads a `.an5` schema into models to compare against the database.
 *
 * `provider` decides what counts as a column and what counts as a relation; it
 * defaults to SQL Server. A type the provider does not have is reported rather
 * than skipped — skipping it means the migration silently never mentions that
 * column. A token matching a model in the schema is a relation, so that
 * comparison waits until the whole schema has been read.
 */
function parseSchemaText(text, provider = field_types_1.DEFAULT_PROVIDER) {
    const models = [];
    const typeIssues = [];
    const modelRefs = [];
    const viewRefs = [];
    /** `@@schema` per model, applied after the model is read rather than mid-loop. */
    const schemas = new Map();
    const lines = (0, attributes_1.splitSchemaLines)(text);
    let current = null;
    for (let line of lines) {
        line = line.trim();
        if (!line || line.startsWith('//'))
            continue;
        const modelMatch = line.match(/^model\s+(\w+)\s*\{/);
        if (modelMatch) {
            const modelName = modelMatch[1] ?? 'Model';
            current = {
                name: modelName,
                tableName: modelName.toLowerCase() + 's',
                fields: [],
                compoundUniques: [],
                indexes: [],
            };
            models.push(current);
            continue;
        }
        const viewMatch = line.match(/^view\s+(\w+)\s*\{/);
        if (viewMatch) {
            const viewName = viewMatch[1] ?? 'View';
            current = {
                name: viewName,
                tableName: viewName.toLowerCase() + 's',
                fields: [],
                compoundUniques: [],
                indexes: [],
                isView: true,
            };
            models.push(current);
            continue;
        }
        if (line === '}') {
            current = null;
            continue;
        }
        if (!current)
            continue;
        if (line.startsWith('@@sql') || line.startsWith('@@definition')) {
            if (current.isView) {
                const attribute = line.startsWith('@@sql') ? '@@sql' : '@@definition';
                const sql = (0, attributes_1.unquote)((0, attributes_1.attributeArgs)(line, attribute));
                if (sql !== undefined)
                    current.viewSql = sql.trim();
            }
            continue;
        }
        if (line.startsWith('@@map')) {
            // Just the table name. A schema comes from `@@schema` alone, because a mapped
            // name may legitimately contain a dot: `@@map("reports.daily")` is one table
            // whose name has a dot in it, not a table called `daily` in a schema called
            // `reports`.
            const mapped = (0, attributes_1.unquote)((0, attributes_1.attributeArgs)(line, '@@map'));
            if (mapped)
                current.tableName = mapped;
            continue;
        }
        if (line.startsWith('@@schema')) {
            // The directive used to be dropped here while `db:push` and the generators
            // honoured it, so a migration created the table in the connection's default
            // schema and the client then read the one the schema file named. Composed in
            // once the whole model has been read, below.
            const declared = (0, attributes_1.unquote)((0, attributes_1.attributeArgs)(line, '@@schema'));
            if (declared !== undefined)
                schemas.set(current, declared.trim());
            continue;
        }
        if (line.startsWith('@@unique')) {
            if (current.isView)
                continue;
            const parsed = parseMappedIndex(line, '@@unique');
            if (parsed)
                current.compoundUniques.push(parsed);
            continue;
        }
        if (line.startsWith('@@index')) {
            if (current.isView)
                continue;
            const parsed = parseMappedIndex(line, '@@index');
            if (parsed)
                current.indexes.push(parsed);
            continue;
        }
        if (line.startsWith('@@'))
            continue;
        const head = (0, field_types_1.readFieldLineHead)(line);
        if (!head)
            continue;
        if (!(0, field_types_1.resolveFieldType)(head.type, provider)) {
            if (current.isView) {
                viewRefs.push({ view: current.name, field: head.name, type: head.type });
            }
            else {
                modelRefs.push({ model: current.name, field: head.name, type: head.type });
            }
            continue;
        }
        const uniqueArgs = (0, attributes_1.attributeArgs)(line, '@unique');
        current.fields.push({
            name: head.name,
            sqlType: head.type.toUpperCase(),
            isOptional: head.isOptional,
            isId: (0, attributes_1.hasAttribute)(line, '@id'),
            isUnique: (0, attributes_1.hasAttribute)(line, '@unique'),
            uniqueName: uniqueArgs ? (0, attributes_1.stringOption)(uniqueArgs, 'map') : undefined,
            // `@updatedAt` is `now()` under another name, and db:push treats it as such.
            // Without this here a stamp column looked like it had no default and every
            // diff wanted to add one.
            defaultValue: (0, attributes_1.attributeArgs)(line, '@default')
                ?? ((0, attributes_1.hasAttribute)(line, '@updatedAt') ? 'now()' : undefined),
        });
    }
    // SQL Server's default `dbo` stays implicit. Other providers keep the schema
    // exactly as declared because their default schema is connection-specific.
    for (const model of models) {
        const schema = schemas.get(model) ?? '';
        if (schema && (provider !== 'mssql' || schema !== 'dbo')) {
            const dialect = (0, dialect_1.dialectFor)(provider);
            model.tableName = schema.includes('.') || model.tableName.includes('.')
                ? `${dialect.quote(schema)}.${dialect.quote(model.tableName)}`
                : `${schema}.${model.tableName}`;
        }
    }
    const modelNames = models.map((model) => model.name);
    const tableNames = models.filter((model) => !model.isView).map((model) => model.name);
    const viewNames = new Set(models.filter((model) => model.isView).map((model) => model.name));
    for (const ref of modelRefs) {
        if (viewNames.has(ref.type)) {
            typeIssues.push({
                path: `${ref.model}.${ref.field}`,
                message: `"${ref.type}" is a view and cannot be the target of a relation; select from it directly instead`,
            });
            continue;
        }
        if (!tableNames.includes(ref.type)) {
            typeIssues.push({
                path: `${ref.model}.${ref.field}`,
                message: (0, field_types_1.unknownFieldTypeMessage)(ref.type, provider, tableNames),
            });
        }
    }
    for (const ref of viewRefs) {
        typeIssues.push({
            path: `${ref.view}.${ref.field}`,
            message: (0, field_types_1.unknownFieldTypeMessage)(ref.type, provider, modelNames),
        });
    }
    for (const model of models) {
        if (model.isView && !model.viewSql?.trim()) {
            typeIssues.push({ path: model.name, message: 'a view needs @@sql("SELECT ...")' });
        }
    }
    if (typeIssues.length > 0)
        throw new field_types_1.FieldTypeError(provider, typeIssues);
    return models;
}
function buildCreateTableSql(model, provider = field_types_1.DEFAULT_PROVIDER) {
    const dialect = (0, dialect_1.dialectFor)(provider);
    const colDefs = model.fields.map(f => dialect.columnDefinition({
        name: f.name,
        sqlType: f.sqlType,
        isId: f.isId,
        isUnique: f.isUnique && !f.isId,
        isOptional: f.isOptional,
        uniqueName: f.uniqueName ?? (f.isUnique && !f.isId ? fieldUniqueConstraintName(model, f) : undefined),
        defaultExpr: f.defaultValue,
    }));
    if (provider === 'mysql') {
        for (const f of model.fields) {
            if (!f.isUnique || f.isId)
                continue;
            const constraintName = f.uniqueName ?? fieldUniqueConstraintName(model, f);
            colDefs.push(`CONSTRAINT ${dialect.quote(constraintName)} UNIQUE (${dialect.quote(f.name)})`);
        }
    }
    for (let idx = 0; idx < model.compoundUniques.length; idx++) {
        const definition = model.compoundUniques[idx];
        if (definition === undefined)
            continue;
        const fields = schemaIndexFields(definition);
        const constraintName = schemaIndexName(definition, () => compoundUniqueConstraintName(model, idx));
        const quotedFields = fields.map(field => dialect.quote(field));
        if (dialect.supportsNamedUniqueConstraint) {
            colDefs.push(`CONSTRAINT ${dialect.quote(constraintName)} UNIQUE (${quotedFields.join(', ')})`);
        }
        else {
            colDefs.push(`UNIQUE (${quotedFields.join(', ')})`);
        }
    }
    return dialect.createTable(quoteTableName(model.tableName, provider), colDefs);
}
/**
 * The migration DDL for a view.
 *
 * The body is expected to be a single `SELECT` (`@@sql`); the provider dialect
 * supplies the view statement that migration files can execute.
 */
function buildCreateViewSql(model, provider = field_types_1.DEFAULT_PROVIDER) {
    if (!model.viewSql?.trim()) {
        throw new Error(`View "${model.name}" has no @@sql("SELECT ...") definition.`);
    }
    // A pasted catalog definition keeps its `CREATE VIEW` header; the header this
    // function writes is the one that names the migrated object.
    const dialect = (0, dialect_1.dialectFor)(provider);
    return dialect.createView(quoteTableName(model.tableName, provider), (0, dialect_1.viewSqlBody)(model.viewSql));
}
function buildIndexDiff(model, artifacts, ops, provider = field_types_1.DEFAULT_PROVIDER, allowDestructive = false, addedColumns = new Set()) {
    const dialect = (0, dialect_1.dialectFor)(provider);
    const existingIndexes = new Set((artifacts.indexes || []).map(name => name.toLowerCase()));
    const existingUniques = new Set((artifacts.uniqueConstraints || []).map(name => name.toLowerCase()));
    const existingUniqueColumnSets = new Set((artifacts.uniqueColumnSets || []).map(cols => cols.map(col => col.toLowerCase()).join(',')));
    const expectedIndexes = new Set();
    const expectedUniques = new Set();
    for (const field of model.fields) {
        if (!field.isUnique || field.isId)
            continue;
        const constraintName = field.uniqueName || fieldUniqueConstraintName(model, field);
        expectedUniques.add(constraintName.toLowerCase());
        const hasInlineUnique = !dialect.supportsNamedUniqueConstraint && existingUniqueColumnSets.has(field.name.toLowerCase());
        if (!existingUniques.has(constraintName.toLowerCase()) && !hasInlineUnique) {
            const quotedTable = quoteTableName(model.tableName, provider);
            const quotedName = dialect.quote(constraintName);
            const quotedField = dialect.quote(field.name);
            ops.push({
                type: 'ADD_UNIQUE',
                table: model.tableName,
                column: field.name,
                details: field.name,
                sql: dialect.supportsNamedUniqueConstraint
                    ? dialect.addUniqueConstraint(quotedName, quotedTable, [quotedField])
                    : dialect.createUniqueIndex(quotedName, quotedTable, [quotedField]),
                preflightSql: addedColumns.has(field.name.toLowerCase())
                    ? []
                    : buildUniqueConstraintPreflightSql(model.tableName, [field.name], provider),
            });
        }
    }
    for (let idx = 0; idx < model.compoundUniques.length; idx++) {
        const definition = model.compoundUniques[idx];
        if (definition === undefined)
            continue;
        const fields = schemaIndexFields(definition);
        const constraintName = schemaIndexName(definition, () => compoundUniqueConstraintName(model, idx));
        expectedUniques.add(constraintName.toLowerCase());
        const hasInlineUnique = !dialect.supportsNamedUniqueConstraint
            && existingUniqueColumnSets.has(fields.map(field => field.toLowerCase()).join(','));
        if (!existingUniques.has(constraintName.toLowerCase()) && !hasInlineUnique) {
            const quotedTable = quoteTableName(model.tableName, provider);
            const quotedName = dialect.quote(constraintName);
            const quotedFields = fields.map(field => dialect.quote(field));
            ops.push({
                type: 'ADD_UNIQUE',
                table: model.tableName,
                details: fields.join(', '),
                sql: dialect.supportsNamedUniqueConstraint
                    ? dialect.addUniqueConstraint(quotedName, quotedTable, quotedFields)
                    : dialect.createUniqueIndex(quotedName, quotedTable, quotedFields),
                preflightSql: fields.some(field => addedColumns.has(field.toLowerCase()))
                    ? []
                    : buildUniqueConstraintPreflightSql(model.tableName, fields, provider),
            });
        }
    }
    for (const definition of model.indexes) {
        const fields = schemaIndexFields(definition);
        const name = schemaIndexName(definition, fields => indexName(model, fields));
        expectedIndexes.add(name.toLowerCase());
        if (!existingIndexes.has(name.toLowerCase())) {
            const includeFields = Array.isArray(definition) ? [] : definition.includeFields || [];
            const filter = Array.isArray(definition) ? undefined : definition.filter;
            const options = Array.isArray(definition) ? undefined : definition.options;
            ops.push({
                type: 'ADD_INDEX',
                table: model.tableName,
                details: [
                    fields.join(', '),
                    includeFields.length > 0 ? `include ${includeFields.join(', ')}` : '',
                    filter ? `filter ${filter}` : '',
                    options ? `options ${options}` : '',
                ].filter(Boolean).join(' '),
                sql: dialect.createIndex(dialect.quote(name), quoteTableName(model.tableName, provider), fields.map(field => dialect.quote(field)), {
                    includeFields: includeFields.map(field => dialect.quote(field)),
                    filter,
                    options,
                }),
            });
        }
    }
    const managedIndexPrefix = `ix_${safeIdentifierName(model.tableName).toLowerCase()}_`;
    for (const name of artifacts.indexes || []) {
        const normalized = name.toLowerCase();
        if (normalized.startsWith(managedIndexPrefix) && !expectedIndexes.has(normalized)) {
            const statement = dropIndexSql(model.tableName, name, provider);
            ops.push({
                type: 'DROP_INDEX',
                table: model.tableName,
                details: 'Index not in schema',
                sql: allowDestructive ? statement : `-- ${statement}`,
                ...(allowDestructive
                    ? { riskWarnings: [`Dropping index ${name} on ${model.tableName} may affect query performance.`] }
                    : {}),
            });
        }
    }
    const managedUniquePrefix = `uq_${safeIdentifierName(model.tableName).toLowerCase()}_`;
    for (const name of artifacts.uniqueConstraints || []) {
        const normalized = name.toLowerCase();
        if (normalized.startsWith(managedUniquePrefix) && !expectedUniques.has(normalized)) {
            const statement = provider === 'sqlite'
                ? `DROP INDEX ${dialect.quote(name)}`
                : provider === 'mysql'
                    ? `ALTER TABLE ${quoteTableName(model.tableName, provider)} DROP INDEX ${dialect.quote(name)}`
                    : `ALTER TABLE ${quoteTableName(model.tableName, provider)} DROP CONSTRAINT ${dialect.quote(name)}`;
            ops.push({
                type: 'DROP_UNIQUE',
                table: model.tableName,
                details: 'Unique constraint not in schema',
                sql: allowDestructive ? statement : `-- ${statement}`,
                ...(allowDestructive
                    ? { riskWarnings: [`Dropping unique constraint ${name} on ${model.tableName} removes uniqueness enforcement.`] }
                    : {}),
            });
        }
    }
}
function sqliteTempTableName(tableName, existingTableNames) {
    const base = `_an5_new_${safeIdentifierName(tableName)}`;
    const used = new Set(Array.from(existingTableNames ?? [], name => name.toLowerCase()));
    used.add(tableName.toLowerCase());
    if (!used.has(base.toLowerCase()))
        return base;
    let suffix = 1;
    while (used.has(`${base}_${suffix}`.toLowerCase())) {
        suffix++;
    }
    return `${base}_${suffix}`;
}
function sqliteUniqueKey(cols) {
    return cols.map(col => col.toLowerCase()).join(',');
}
function formatSqliteColumnFromDb(col, inlineUnique, primaryKeyInline) {
    const dialect = (0, dialect_1.dialectFor)('sqlite');
    const type = (col.dataType || 'TEXT').trim().toUpperCase() || 'TEXT';
    const parts = [`${dialect.quote(col.columnName)} ${type}`];
    if (primaryKeyInline && col.isPrimaryKey) {
        parts.push('PRIMARY KEY');
        if (col.isIdentity && type === 'INTEGER')
            parts.push('AUTOINCREMENT');
    }
    else if (!col.isNullable) {
        parts.push('NOT NULL');
    }
    if (col.defaultValue !== undefined && col.defaultValue.trim() !== '') {
        parts.push(`DEFAULT ${col.defaultValue.trim()}`);
    }
    if (inlineUnique && !col.isPrimaryKey) {
        parts.push('UNIQUE');
    }
    return parts.join(' ');
}
function expectedSqliteArtifactNames(model) {
    const indexes = new Set();
    const uniques = new Set();
    for (const field of model.fields) {
        if (!field.isUnique || field.isId)
            continue;
        uniques.add((field.uniqueName || fieldUniqueConstraintName(model, field)).toLowerCase());
    }
    for (let idx = 0; idx < model.compoundUniques.length; idx++) {
        const definition = model.compoundUniques[idx];
        if (definition === undefined)
            continue;
        uniques.add(schemaIndexName(definition, () => compoundUniqueConstraintName(model, idx)).toLowerCase());
    }
    for (const definition of model.indexes) {
        indexes.add(schemaIndexName(definition, fields => indexName(model, fields)).toLowerCase());
    }
    return { indexes, uniques };
}
function sqliteRecreateIndexStatements(model, artifacts, allowDestructive = false) {
    if (!artifacts)
        return [];
    if (artifacts.indexDefinitions) {
        const expected = allowDestructive ? expectedSqliteArtifactNames(model) : null;
        const managedIndexPrefix = `ix_${safeIdentifierName(model.tableName).toLowerCase()}_`;
        const managedUniquePrefix = `uq_${safeIdentifierName(model.tableName).toLowerCase()}_`;
        return artifacts.indexDefinitions
            .filter((def) => {
            if (!expected)
                return true;
            const normalized = def.name.toLowerCase();
            if (normalized.startsWith(managedIndexPrefix))
                return expected.indexes.has(normalized);
            if (normalized.startsWith(managedUniquePrefix))
                return expected.uniques.has(normalized);
            return true;
        })
            .map(def => def.sql.trim().replace(/;+\s*$/, ''))
            .filter(Boolean);
    }
    const dialect = (0, dialect_1.dialectFor)('sqlite');
    const quotedTable = quoteTableName(model.tableName, 'sqlite');
    const existingIndexes = new Set((artifacts.indexes ?? []).map(name => name.toLowerCase()));
    const existingUniques = new Set((artifacts.uniqueConstraints ?? []).map(name => name.toLowerCase()));
    const statements = [];
    for (const field of model.fields) {
        if (!field.isUnique || field.isId)
            continue;
        const constraintName = field.uniqueName || fieldUniqueConstraintName(model, field);
        if (existingUniques.has(constraintName.toLowerCase())) {
            statements.push(dialect.createUniqueIndex(dialect.quote(constraintName), quotedTable, [dialect.quote(field.name)]));
        }
    }
    for (let idx = 0; idx < model.compoundUniques.length; idx++) {
        const definition = model.compoundUniques[idx];
        if (definition === undefined)
            continue;
        const fields = schemaIndexFields(definition);
        const constraintName = schemaIndexName(definition, () => compoundUniqueConstraintName(model, idx));
        if (existingUniques.has(constraintName.toLowerCase())) {
            statements.push(dialect.createUniqueIndex(dialect.quote(constraintName), quotedTable, fields.map(field => dialect.quote(field))));
        }
    }
    for (const definition of model.indexes) {
        const fields = schemaIndexFields(definition);
        const name = schemaIndexName(definition, flds => indexName(model, flds));
        if (existingIndexes.has(name.toLowerCase())) {
            const includeFields = Array.isArray(definition) ? [] : definition.includeFields || [];
            const filter = Array.isArray(definition) ? undefined : definition.filter;
            const options = Array.isArray(definition) ? undefined : definition.options;
            statements.push(dialect.createIndex(dialect.quote(name), quotedTable, fields.map(field => dialect.quote(field)), {
                includeFields: includeFields.map(field => dialect.quote(field)),
                filter,
                options,
            }));
        }
    }
    return statements;
}
function buildSqliteTableRebuildSql(tableName, columnDefs, copyColumns, recreateIndexes, existingTableNames) {
    const dialect = (0, dialect_1.dialectFor)('sqlite');
    const quotedTable = quoteTableName(tableName, 'sqlite');
    const tempName = sqliteTempTableName(tableName, existingTableNames);
    const quotedTemp = quoteTableName(tempName, 'sqlite');
    const quotedCols = copyColumns.map(col => dialect.quote(col)).join(', ');
    const statements = [
        'PRAGMA defer_foreign_keys = ON',
        'PRAGMA foreign_keys = OFF',
        dialect.createTable(quotedTemp, columnDefs),
        ...(copyColumns.length > 0
            ? [`INSERT INTO ${quotedTemp} (${quotedCols}) SELECT ${quotedCols} FROM ${quotedTable}`]
            : []),
        `DROP TABLE ${quotedTable}`,
        `ALTER TABLE ${quotedTemp} RENAME TO ${quotedTable}`,
        ...recreateIndexes,
        'PRAGMA foreign_keys = ON',
        'PRAGMA defer_foreign_keys = OFF',
    ];
    return statements.join(';\n');
}
function buildSqliteAlterColumnOp(model, dbColumns, altered, context, droppedColumns = []) {
    const dialect = (0, dialect_1.dialectFor)(providerFromRebuild());
    function providerFromRebuild() {
        return 'sqlite';
    }
    const allowDestructive = Boolean(context?.allowDestructive);
    const artifacts = context?.artifacts;
    const schemaFieldMap = new Map(model.fields.map(f => [f.name.toLowerCase(), f]));
    const droppedNames = new Set(droppedColumns.map(c => c.columnName.toLowerCase()));
    const upRecreateIndexes = sqliteRecreateIndexStatements(model, artifacts, allowDestructive);
    const downRecreateIndexes = sqliteRecreateIndexStatements(model, artifacts, false);
    const namedUniqueNames = new Set((artifacts?.uniqueConstraints ?? []).map(n => n.toLowerCase()));
    const explicitInlineKeys = artifacts?.inlineUniqueColumnSets
        ? new Set(artifacts.inlineUniqueColumnSets.map(sqliteUniqueKey))
        : null;
    const allUniqueKeys = artifacts?.uniqueColumnSets
        ? new Set(artifacts.uniqueColumnSets.map(sqliteUniqueKey))
        : null;
    const isInlineUniqueKey = (key, constraintName) => {
        if (explicitInlineKeys)
            return explicitInlineKeys.has(key);
        if (allUniqueKeys) {
            if (!allUniqueKeys.has(key))
                return false;
            return !constraintName || !namedUniqueNames.has(constraintName.toLowerCase());
        }
        return true;
    };
    const keptDbColumns = allowDestructive && droppedNames.size > 0
        ? dbColumns.filter(c => !droppedNames.has(c.columnName.toLowerCase()))
        : dbColumns;
    const hasSchemaId = model.fields.some(f => f.isId);
    const unmappedPks = keptDbColumns.filter(c => !schemaFieldMap.has(c.columnName.toLowerCase()) && c.isPrimaryKey);
    const upColDefs = keptDbColumns.map(dbCol => {
        const f = schemaFieldMap.get(dbCol.columnName.toLowerCase());
        if (f) {
            const constraintName = f.uniqueName ?? fieldUniqueConstraintName(model, f);
            const keepInlineUnique = f.isUnique && !f.isId && isInlineUniqueKey(f.name.toLowerCase(), constraintName);
            return dialect.columnDefinition({
                name: f.name,
                sqlType: f.sqlType,
                isId: f.isId,
                isUnique: keepInlineUnique,
                isOptional: f.isOptional,
                uniqueName: keepInlineUnique ? (f.uniqueName ?? constraintName) : undefined,
                defaultExpr: f.defaultValue,
            });
        }
        const inlineUnique = isInlineUniqueKey(dbCol.columnName.toLowerCase());
        return formatSqliteColumnFromDb(dbCol, inlineUnique, !hasSchemaId && unmappedPks.length === 1);
    });
    if (!hasSchemaId && unmappedPks.length > 1) {
        upColDefs.push(`PRIMARY KEY (${unmappedPks.map(c => dialect.quote(c.columnName)).join(', ')})`);
    }
    for (let idx = 0; idx < model.compoundUniques.length; idx++) {
        const definition = model.compoundUniques[idx];
        if (definition === undefined)
            continue;
        const fields = schemaIndexFields(definition);
        const constraintName = schemaIndexName(definition, () => compoundUniqueConstraintName(model, idx));
        if (isInlineUniqueKey(sqliteUniqueKey(fields), constraintName)) {
            upColDefs.push(`UNIQUE (${fields.map(field => dialect.quote(field)).join(', ')})`);
        }
    }
    const dbPkColumns = dbColumns.filter(c => c.isPrimaryKey);
    const downColDefs = dbColumns.map(dbCol => {
        const f = schemaFieldMap.get(dbCol.columnName.toLowerCase());
        const constraintName = f ? (f.uniqueName ?? fieldUniqueConstraintName(model, f)) : undefined;
        const inlineUnique = artifacts
            ? isInlineUniqueKey(dbCol.columnName.toLowerCase(), constraintName)
            : Boolean(f?.isUnique && !f.isId);
        return formatSqliteColumnFromDb(dbCol, inlineUnique, dbPkColumns.length === 1);
    });
    if (dbPkColumns.length > 1) {
        downColDefs.push(`PRIMARY KEY (${dbPkColumns.map(c => dialect.quote(c.columnName)).join(', ')})`);
    }
    if (explicitInlineKeys) {
        for (const cols of artifacts?.inlineUniqueColumnSets ?? []) {
            if (cols.length > 1) {
                downColDefs.push(`UNIQUE (${cols.map(c => dialect.quote(c)).join(', ')})`);
            }
        }
    }
    else if (artifacts) {
        for (let idx = 0; idx < model.compoundUniques.length; idx++) {
            const definition = model.compoundUniques[idx];
            if (definition === undefined)
                continue;
            const fields = schemaIndexFields(definition);
            const constraintName = schemaIndexName(definition, () => compoundUniqueConstraintName(model, idx));
            if (isInlineUniqueKey(sqliteUniqueKey(fields), constraintName)) {
                downColDefs.push(`UNIQUE (${fields.map(field => dialect.quote(field)).join(', ')})`);
            }
        }
    }
    else {
        for (const definition of model.compoundUniques) {
            const fields = schemaIndexFields(definition);
            downColDefs.push(`UNIQUE (${fields.map(field => dialect.quote(field)).join(', ')})`);
        }
    }
    const upCopyColumns = keptDbColumns.map(col => col.columnName);
    const downCopyColumns = dbColumns.map(col => col.columnName);
    const riskWarnings = [
        ...altered.flatMap(a => buildAlterColumnWarnings(a.dbType, a.schemaType, a.dbNullable, a.schemaNullable)),
        ...(allowDestructive
            ? droppedColumns.map(c => `Dropping column ${model.tableName}.${c.columnName} permanently removes its data.`)
            : []),
    ];
    const isDropOnlyRebuild = altered.length === 0 && droppedColumns.length > 0;
    return {
        type: isDropOnlyRebuild ? 'DROP_COLUMN' : 'ALTER_COLUMN',
        table: model.tableName,
        column: isDropOnlyRebuild
            ? droppedColumns.map(c => c.columnName).join(', ')
            : altered.length === 1
                ? altered[0].field.name
                : altered.map(a => a.field.name).join(', '),
        details: isDropOnlyRebuild
            ? `Rebuild table to drop column(s): ${droppedColumns.map(c => c.columnName).join(', ')}`
            : altered.length === 1
                ? altered[0].detail
                : altered.map(a => `${a.field.name}: ${a.detail}`).join('; '),
        sql: buildSqliteTableRebuildSql(model.tableName, upColDefs, upCopyColumns, upRecreateIndexes, context?.existingTableNames),
        ...(allowDestructive && droppedColumns.length > 0
            ? {}
            : {
                rollbackSql: buildSqliteTableRebuildSql(model.tableName, downColDefs, downCopyColumns, downRecreateIndexes, context?.existingTableNames),
            }),
        ...(altered.length === 1
            ? {
                previousSqlType: altered[0].dbType,
                previousNullable: altered[0].dbNullable,
            }
            : {}),
        riskWarnings,
        preflightSql: [],
    };
}
function generateColumnDiff(model, dbColumns, ops, provider = field_types_1.DEFAULT_PROVIDER, context) {
    const dialect = (0, dialect_1.dialectFor)(provider);
    const dbColumnMap = new Map(dbColumns.map(c => [c.columnName.toLowerCase(), c]));
    const schemaFields = model.fields;
    const sqliteAltered = [];
    for (const f of schemaFields) {
        const existing = dbColumnMap.get(f.name.toLowerCase());
        if (!existing) {
            const column = {
                name: f.name,
                sqlType: f.sqlType,
                isId: f.isId,
                isUnique: f.isUnique && !f.isId,
                isOptional: f.isOptional,
                uniqueName: f.uniqueName ?? (f.isUnique && !f.isId ? fieldUniqueConstraintName(model, f) : undefined),
                defaultExpr: f.defaultValue,
            };
            ops.push({
                type: 'ADD_COLUMN',
                table: model.tableName,
                column: f.name,
                sql: dialect.addColumn(quoteTableName(model.tableName, provider), column),
                preflightSql: buildAddColumnPreflightSql(model.tableName, f, provider),
            });
            continue;
        }
        const schemaType = provider === 'postgres'
            ? normalizePostgresType(f.sqlType.toUpperCase())
            : provider === 'mysql'
                ? normalizeMysqlType(f.sqlType)
                : provider === 'sqlite'
                    ? (/^VECTOR\s*(\(|$)/i.test(f.sqlType)
                        ? 'BLOB'
                        : f.sqlType.trim().toUpperCase().replace(/\s+/g, ' ').replace(/\(\s*/g, '(').replace(/\s*\)/g, ')').replace(/\s*,\s*/g, ','))
                    : normalizeMssqlType(f.sqlType);
        const dbType = formatDbColumnSqlType(existing, provider);
        const normalizedDbType = provider === 'mssql' ? normalizeMssqlType(dbType) : dbType;
        const schemaNullable = f.isOptional;
        const dbNullable = Boolean(existing.isNullable);
        const typeChanged = schemaType !== normalizedDbType;
        const nullableChanged = schemaNullable !== dbNullable;
        if (typeChanged || nullableChanged) {
            const detail = typeChanged
                ? `type ${dbType} -> ${schemaType}${nullableChanged ? `, nullable ${dbNullable} -> ${schemaNullable}` : ''}`
                : `nullable ${dbNullable} -> ${schemaNullable}`;
            if (provider === 'sqlite') {
                sqliteAltered.push({
                    field: f,
                    dbType,
                    schemaType,
                    dbNullable,
                    schemaNullable,
                    detail,
                });
                continue;
            }
            const riskWarnings = buildAlterColumnWarnings(dbType, schemaType, dbNullable, schemaNullable);
            const preflightSql = buildAlterColumnPreflightSql(model.tableName, f.name, dbType, schemaType, dbNullable, schemaNullable, provider);
            const table = quoteTableName(model.tableName, provider);
            const column = dialect.quote(f.name);
            const statements = [];
            if (provider === 'mssql') {
                statements.push(`ALTER TABLE ${table} ALTER COLUMN ${column} ${f.sqlType}${schemaNullable ? ' NULL' : ' NOT NULL'}`);
            }
            else if (provider === 'mysql') {
                const defaultPart = f.defaultValue === 'autoincrement()'
                    ? ' AUTO_INCREMENT'
                    : (() => {
                        const clause = (0, dialect_1.defaultClause)(f.defaultValue, 'mysql');
                        return clause ? ` ${clause}` : '';
                    })();
                statements.push(`ALTER TABLE ${table} MODIFY COLUMN ${column} ${f.sqlType}${schemaNullable ? ' NULL' : ' NOT NULL'}${defaultPart}`);
            }
            else {
                if (typeChanged)
                    statements.push(`ALTER TABLE ${table} ALTER COLUMN ${column} TYPE ${f.sqlType}`);
                if (nullableChanged) {
                    statements.push(`ALTER TABLE ${table} ALTER COLUMN ${column} ${schemaNullable ? 'DROP NOT NULL' : 'SET NOT NULL'}`);
                }
            }
            ops.push({
                type: 'ALTER_COLUMN',
                table: model.tableName,
                column: f.name,
                details: detail,
                sql: statements.join(';\n'),
                previousSqlType: dbType,
                previousNullable: dbNullable,
                riskWarnings,
                preflightSql,
            });
        }
    }
    const allowDestructive = Boolean(context?.allowDestructive);
    const schemaColumnNames = new Set(schemaFields.map(f => f.name.toLowerCase()));
    const droppedColumns = dbColumns.filter(c => !schemaColumnNames.has(c.columnName.toLowerCase()));
    const inlineUniqueDropped = provider === 'sqlite' && allowDestructive && droppedColumns.some(c => {
        if (c.isPrimaryKey)
            return true;
        const colLower = c.columnName.toLowerCase();
        return (context?.artifacts?.inlineUniqueColumnSets ?? []).some(cols => cols.some(col => col.toLowerCase() === colLower));
    });
    if (provider === 'sqlite' && (sqliteAltered.length > 0 || inlineUniqueDropped)) {
        // Emit the SQLite table rebuild before any ADD_COLUMN operations on this table so
        // ADD_COLUMN runs against the rebuilt table and rollback drops added columns first.
        const firstTableOpIndex = ops.findIndex(op => op.table.toLowerCase() === model.tableName.toLowerCase() && op.type === 'ADD_COLUMN');
        const rebuildOp = buildSqliteAlterColumnOp(model, dbColumns, sqliteAltered, context, allowDestructive ? droppedColumns : []);
        if (firstTableOpIndex >= 0) {
            ops.splice(firstTableOpIndex, 0, rebuildOp);
        }
        else {
            ops.push(rebuildOp);
        }
    }
    for (const c of droppedColumns) {
        if (provider === 'sqlite' && allowDestructive && (sqliteAltered.length > 0 || inlineUniqueDropped)) {
            if (sqliteAltered.length > 0) {
                ops.push({
                    type: 'DROP_COLUMN',
                    table: model.tableName,
                    column: c.columnName,
                    details: 'Dropped during SQLite table rebuild',
                    sql: `-- Dropped during SQLite table rebuild: ${dialect.quote(c.columnName)}`,
                });
            }
            continue;
        }
        const quotedTable = quoteTableName(model.tableName, provider);
        const dropStatement = `ALTER TABLE ${quotedTable} DROP COLUMN ${dialect.quote(c.columnName)}`;
        let sql = `-- ${dropStatement}`;
        if (allowDestructive) {
            if (provider === 'mssql' && c.defaultValue !== undefined && c.defaultValue.trim() !== '') {
                const tableIdLiteral = escapeSqlString(model.tableName.replace(/[\[\]"]/g, ''));
                const colLiteral = escapeSqlString(c.columnName);
                sql = [
                    'DECLARE @an5_df NVARCHAR(256);',
                    'SELECT @an5_df = dc.name',
                    'FROM sys.default_constraints dc',
                    'JOIN sys.columns col ON dc.parent_object_id = col.object_id AND dc.parent_column_id = col.column_id',
                    `WHERE dc.parent_object_id = OBJECT_ID(N'${tableIdLiteral}') AND col.name = N'${colLiteral}';`,
                    'IF @an5_df IS NOT NULL',
                    `  EXEC(N'ALTER TABLE ${escapeSqlString(quotedTable)} DROP CONSTRAINT ' + QUOTENAME(@an5_df));`,
                    dropStatement,
                ].join('\n');
            }
            else {
                sql = dropStatement;
            }
        }
        ops.push({
            type: 'DROP_COLUMN',
            table: model.tableName,
            column: c.columnName,
            details: 'Column not in schema',
            sql,
            ...(allowDestructive
                ? { riskWarnings: [`Dropping column ${model.tableName}.${c.columnName} permanently removes its data.`] }
                : {}),
        });
    }
}
function isReservedMigrationTable(rawTableName) {
    const parts = (0, dialect_1.splitQualifiedParts)(rawTableName);
    const bare = (parts[parts.length - 1] ?? rawTableName).toLowerCase();
    return bare === '_an5_migrations' || bare.startsWith('sqlite_');
}
function isVectorSqlType(sqlType) {
    return /^VECTOR\s*(\(|$)/i.test(sqlType.trim());
}
function opsNeedPostgresVectorExtension(schemaModels, ops) {
    const modelsByTable = new Map();
    for (const model of schemaModels) {
        modelsByTable.set(model.tableName, model);
    }
    return ops.some((op) => {
        const model = modelsByTable.get(op.table);
        if (!model)
            return false;
        if (op.type === 'CREATE_TABLE') {
            return model.fields.some((field) => isVectorSqlType(field.sqlType));
        }
        if (op.type === 'ADD_COLUMN' && op.column) {
            const field = model.fields.find((item) => item.name === op.column);
            return field ? isVectorSqlType(field.sqlType) : false;
        }
        if (op.type === 'ALTER_COLUMN' && op.column && op.sql && /\bTYPE\b/i.test(op.sql)) {
            const field = model.fields.find((item) => item.name === op.column);
            return field ? isVectorSqlType(field.sqlType) : false;
        }
        return false;
    });
}
async function generateDiff(schemaModels, dbTables, introspectTable, introspectArtifacts, dbViews = [], introspectViewDefinition, provider = field_types_1.DEFAULT_PROVIDER, defaultSchema, options = {}) {
    const dialect = (0, dialect_1.dialectFor)(provider);
    const allowDestructive = Boolean(options.allowDestructive);
    const identityName = (raw) => tableIdentityName(raw, provider === 'postgres' || provider === 'mysql' ? defaultSchema : undefined);
    const ops = [];
    const tableModels = schemaModels.filter(model => !model.isView);
    // A view may read another view. The migration applies its operations in
    // order, so the referenced view has to be created first.
    const viewModels = (0, view_order_1.orderViewsByDependency)(schemaModels.filter(model => model.isView).map(model => ({
        model,
        names: [model.tableName, model.name],
        sql: model.viewSql ?? '',
    }))).ordered.map(entry => entry.model);
    const dbTableIdentities = new Set(dbTables.map(identityName));
    const schemaTableNames = new Set(tableModels.map(m => identityName(m.tableName)));
    for (const model of tableModels) {
        if (!dbTableIdentities.has(identityName(model.tableName))) {
            ops.push({ type: 'CREATE_TABLE', table: model.tableName, sql: buildCreateTableSql(model, provider) });
            buildIndexDiff(model, {
                indexes: [],
                uniqueConstraints: [
                    ...model.fields.filter(field => field.isUnique && !field.isId).map(field => field.uniqueName || fieldUniqueConstraintName(model, field)),
                    ...model.compoundUniques.map((definition, idx) => schemaIndexName(definition, () => compoundUniqueConstraintName(model, idx))),
                ],
            }, ops, provider);
        }
    }
    for (const model of tableModels) {
        if (dbTableIdentities.has(identityName(model.tableName))) {
            const dbColumns = await introspectTable(model.tableName);
            const artifacts = introspectArtifacts ? await introspectArtifacts(model.tableName) : undefined;
            const tableOps = [];
            generateColumnDiff(model, dbColumns, tableOps, provider, {
                ...(artifacts !== undefined ? { artifacts } : {}),
                existingTableNames: dbTableIdentities,
                ...(allowDestructive ? { allowDestructive: true } : {}),
            });
            if (artifacts) {
                // A new `@unique` column already carries its UNIQUE in the ADD COLUMN
                // statement. Without this, buildIndexDiff saw the constraint missing from
                // the catalog and emitted a second, identically named one, failing on apply.
                const existingColumns = new Set(dbColumns.map(column => column.columnName.toLowerCase()));
                const addedUniqueNames = !dialect.supportsUniqueInlineOnAddColumn
                    ? []
                    : model.fields
                        .filter(field => field.isUnique && !field.isId && !existingColumns.has(field.name.toLowerCase()))
                        .map(field => field.uniqueName ?? fieldUniqueConstraintName(model, field));
                const addedColumns = new Set(tableOps
                    .filter(op => op.type === 'ADD_COLUMN' && op.column)
                    .map(op => op.column.toLowerCase()));
                buildIndexDiff(model, {
                    indexes: artifacts.indexes ?? [],
                    uniqueConstraints: [...(artifacts.uniqueConstraints ?? []), ...addedUniqueNames],
                    ...(artifacts.uniqueColumnSets !== undefined ? { uniqueColumnSets: artifacts.uniqueColumnSets } : {}),
                }, tableOps, provider, allowDestructive, addedColumns);
            }
            if (allowDestructive) {
                // Drop stale indexes and unique constraints before altering or dropping columns that back them.
                const dropConstraintOps = tableOps.filter(op => op.type === 'DROP_INDEX' || op.type === 'DROP_UNIQUE');
                const remainingTableOps = tableOps.filter(op => op.type !== 'DROP_INDEX' && op.type !== 'DROP_UNIQUE');
                ops.push(...dropConstraintOps, ...remainingTableOps);
            }
            else {
                ops.push(...tableOps);
            }
        }
    }
    const dropTableOps = [];
    for (const tableName of dbTables) {
        if (isReservedMigrationTable(tableName))
            continue;
        if (!schemaTableNames.has(identityName(tableName))) {
            const statement = `DROP TABLE ${quoteTableName(tableName, provider)}`;
            dropTableOps.push({
                type: 'DROP_TABLE',
                table: tableName,
                details: 'Table not in schema',
                sql: allowDestructive ? statement : `-- ${statement}`,
                ...(allowDestructive
                    ? { riskWarnings: [`Dropping table ${tableName} permanently removes the table and all its rows.`] }
                    : {}),
            });
        }
    }
    // Views are compared by their SQL body rather than by name alone: a view whose
    // query changed has to be replaced, and a catalog that reformats whitespace must
    // not make every diff think it did.
    const dbViewIdentities = new Map(dbViews.map(name => [identityName(name), name]));
    const schemaViewNames = new Set(viewModels.map(view => identityName(view.tableName)));
    const createViewOps = [];
    for (const view of viewModels) {
        const existingName = dbViewIdentities.get(identityName(view.tableName));
        const existingDefinition = existingName !== undefined && introspectViewDefinition
            ? await introspectViewDefinition(existingName)
            : null;
        if (existingName !== undefined &&
            (0, dialect_1.normalizeViewSql)(existingDefinition, defaultSchema) === (0, dialect_1.normalizeViewSql)(view.viewSql, defaultSchema)) {
            continue;
        }
        const quotedView = quoteTableName(view.tableName, provider);
        const replaceOnSqlite = existingName !== undefined && !dialect.supportsCreateOrReplaceView;
        const previousSql = existingDefinition
            ? (replaceOnSqlite
                ? `${dialect.dropView(quotedView)};\n${dialect.createView(quotedView, existingDefinition)}`
                : dialect.createView(quotedView, existingDefinition))
            : undefined;
        const createViewSql = replaceOnSqlite
            ? `${dialect.dropView(quotedView)};\n${buildCreateViewSql(view, provider)}`
            : buildCreateViewSql(view, provider);
        createViewOps.push({
            type: 'CREATE_VIEW',
            table: view.tableName,
            details: existingName !== undefined ? 'View definition changed' : 'View not in database',
            sql: createViewSql,
            ...(previousSql !== undefined ? { previousSql } : {}),
        });
    }
    const dropViewOps = [];
    for (const viewName of dbViews) {
        if (!schemaViewNames.has(identityName(viewName))) {
            const quotedView = quoteTableName(viewName, provider);
            const dropSql = provider === 'mssql' ? `DROP VIEW ${quotedView}` : dialect.dropView(quotedView);
            dropViewOps.push({
                type: 'DROP_VIEW',
                table: viewName,
                details: 'View not in schema',
                sql: allowDestructive ? dropSql : `-- DROP VIEW ${quotedView}`,
                ...(allowDestructive
                    ? { riskWarnings: [`Dropping view ${viewName} removes the database view.`] }
                    : {}),
            });
        }
    }
    if (allowDestructive) {
        // Drop orphan views before dropping tables they may depend on, and create/update schema views last.
        ops.push(...dropViewOps, ...dropTableOps, ...createViewOps);
    }
    else {
        ops.push(...dropTableOps, ...createViewOps, ...dropViewOps);
    }
    if (provider === 'postgres' && opsNeedPostgresVectorExtension(tableModels, ops)) {
        const installed = new Set((options.existingExtensions ?? []).map((name) => name.trim().toLowerCase()));
        if (!installed.has('vector')) {
            ops.unshift({
                type: 'CREATE_EXTENSION',
                table: 'vector',
                details: 'Enable pgvector extension required by VECTOR columns',
                sql: dialect.createExtension ? dialect.createExtension('vector') : 'CREATE EXTENSION IF NOT EXISTS "vector"',
            });
        }
    }
    return ops;
}
function buildMigrationFile(timestamp, ops, provider = field_types_1.DEFAULT_PROVIDER) {
    const preflightSql = ops.flatMap(op => op.preflightSql || []);
    const lines = [
        `-- Migration: ${timestamp}`,
        '-- Generated by an5Orm migrate',
        '',
    ];
    if (preflightSql.length > 0) {
        lines.push('-- migrate:preflight');
        lines.push('');
        for (const sql of preflightSql) {
            lines.push((provider === 'postgres' || provider === 'mysql' || provider === 'sqlite') && !sql.trimEnd().endsWith(';') ? `${sql};` : sql);
            if (provider === 'mssql')
                lines.push('GO');
        }
        lines.push('');
    }
    lines.push('-- migrate:up');
    lines.push('');
    for (const op of ops) {
        // `CREATE VIEW` has to be the first statement in a T-SQL batch, so it is fenced
        // with GO. Without this, a migration that creates a table and then a view fails
        // with "'CREATE VIEW' must be the first statement in a query batch".
        const lastMeaningfulLine = [...lines].reverse().find(line => line.trim() !== '');
        if (provider === 'mssql' && op.type === 'CREATE_VIEW' && lastMeaningfulLine !== 'GO')
            lines.push('GO');
        lines.push(`-- ${op.type}: ${op.table}`);
        for (const warning of op.riskWarnings || []) {
            lines.push(`-- WARNING: ${warning}`);
        }
        if (op.sql) {
            const needsSemicolon = (provider === 'postgres' || provider === 'mysql' || provider === 'sqlite')
                && !op.sql.trimStart().startsWith('--')
                && !op.sql.trimEnd().endsWith(';');
            lines.push(needsSemicolon ? `${op.sql};` : op.sql);
        }
        if (provider === 'mssql' && op.type === 'CREATE_VIEW')
            lines.push('GO');
        lines.push('');
    }
    lines.push('-- migrate:down');
    const downSql = buildDownMigrationSql(ops, provider);
    if (downSql.trim()) {
        lines.push(downSql);
    }
    else {
        lines.push('-- Add rollback SQL here. Leave empty to make rollback explicit and non-destructive.');
    }
    lines.push('');
    return lines.join('\n');
}
function buildDownMigrationSql(ops, provider = field_types_1.DEFAULT_PROVIDER) {
    const lines = [];
    const dialect = (0, dialect_1.dialectFor)(provider);
    for (const op of [...ops].reverse()) {
        const table = quoteTableName(op.table, provider);
        if (op.type === 'CREATE_EXTENSION') {
            continue;
        }
        if (op.type === 'CREATE_TABLE') {
            lines.push(`DROP TABLE ${table}`);
            continue;
        }
        if (op.type === 'CREATE_VIEW') {
            // A replaced view is restored to its old definition; a newly created one is
            // simply dropped.
            lines.push(op.previousSql ? op.previousSql.trim() : provider === 'mssql' ? `DROP VIEW ${table}` : dialect.dropView(table));
            continue;
        }
        if (op.type === 'DROP_VIEW') {
            if (op.sql && !op.sql.trim().startsWith('--')) {
                lines.push(`-- Manual rollback required for ${op.type}: ${op.table}`);
            }
            continue;
        }
        if (op.type === 'ADD_COLUMN' && op.column) {
            lines.push(`ALTER TABLE ${table} DROP COLUMN ${dialect.quote(op.column)}`);
            continue;
        }
        if (op.type === 'ADD_INDEX') {
            const indexName = extractQuotedIdentifier(op.sql, /CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:\[([^\]]+)]|"((?:""|[^"])*)"|`((?:``|[^`])*)`)/i);
            if (indexName) {
                lines.push(dropIndexSql(op.table, indexName, provider));
            }
            continue;
        }
        if (op.type === 'ADD_UNIQUE') {
            if (provider === 'sqlite') {
                const indexName = matchCaptured(op.sql, /CREATE\s+UNIQUE\s+INDEX\s+(?:\[([^\]]+)]|"((?:""|[^"])*)"|`((?:``|[^`])*)`)/i);
                if (indexName)
                    lines.push(`DROP INDEX ${dialect.quote(indexName.replace(/""/g, '"'))}`);
            }
            else if (provider === 'mysql') {
                const constraintName = matchCaptured(op.sql, /ADD\s+CONSTRAINT\s+(?:\[([^\]]+)]|"((?:""|[^"])*)"|`((?:``|[^`])*)`)/i);
                if (constraintName)
                    lines.push(`ALTER TABLE ${table} DROP INDEX ${dialect.quote(constraintName.replace(/``/g, '`'))}`);
            }
            else {
                const constraintName = matchCaptured(op.sql, /ADD\s+CONSTRAINT\s+(?:\[([^\]]+)]|"((?:""|[^"])*)"|`((?:``|[^`])*)`)/i);
                if (constraintName)
                    lines.push(`ALTER TABLE ${table} DROP CONSTRAINT ${dialect.quote(constraintName.replace(/""/g, '"'))}`);
            }
            continue;
        }
        if (op.rollbackSql && op.rollbackSql.trim()) {
            lines.push(op.rollbackSql.trim());
            continue;
        }
        if (op.sql && !op.sql.trim().startsWith('--')) {
            if (op.type === 'ALTER_COLUMN' && op.column && op.previousSqlType && typeof op.previousNullable === 'boolean') {
                const column = dialect.quote(op.column);
                if (provider === 'postgres') {
                    const hasTypeClause = /\bALTER\s+COLUMN\s+(?:"(?:[^"]|"")+"|\[[^\]]+\]|`(?:[^`]|``)+`|\S+)\s+TYPE\b/i.test(op.sql);
                    const hasNullableClause = /\bALTER\s+COLUMN\s+(?:"(?:[^"]|"")+"|\[[^\]]+\]|`(?:[^`]|``)+`|\S+)\s+(?:SET|DROP)\s+NOT\s+NULL\b/i.test(op.sql);
                    const emitType = hasTypeClause || !hasNullableClause;
                    const emitNullable = hasNullableClause || !hasTypeClause;
                    if (emitType) {
                        lines.push(`ALTER TABLE ${table} ALTER COLUMN ${column} TYPE ${op.previousSqlType}`);
                    }
                    if (emitNullable) {
                        lines.push(`ALTER TABLE ${table} ALTER COLUMN ${column} ${op.previousNullable ? 'DROP NOT NULL' : 'SET NOT NULL'}`);
                    }
                }
                else if (provider === 'mysql') {
                    lines.push(`ALTER TABLE ${table} MODIFY COLUMN ${column} ${op.previousSqlType}${op.previousNullable ? ' NULL' : ' NOT NULL'}`);
                }
                else {
                    lines.push(`ALTER TABLE ${table} ALTER COLUMN ${column} ${op.previousSqlType}${op.previousNullable ? ' NULL' : ' NOT NULL'}`);
                }
                continue;
            }
            lines.push(`-- Manual rollback required for ${op.type}: ${op.table}${op.column ? `.${op.column}` : ''}`);
        }
    }
    return lines.join(provider === 'mssql' ? '\nGO\n' : ';\n');
}
function parseMigrationSections(sql) {
    const markerPattern = /^\s*--\s*migrate:(preflight|up|down)\s*$/gim;
    const markers = [];
    const state = { mode: 'normal', blockDepth: 0, dollarTag: null };
    let offset = 0;
    for (const line of sql.match(/[^\r\n]*(?:\r\n|\n|\r|$)/g) ?? []) {
        if (!line)
            continue;
        const content = line.replace(/(?:\r\n|\n|\r)$/, '');
        if (state.mode === 'normal') {
            markerPattern.lastIndex = 0;
            const match = markerPattern.exec(content);
            if (match) {
                markers.push({
                    name: (match[1] ?? 'up').toLowerCase(),
                    index: offset,
                    end: offset + line.length,
                });
                offset += line.length;
                continue;
            }
        }
        advanceSqlLexicalState(content, state);
        offset += line.length;
    }
    if (markers.length === 0) {
        return { preflight: '', up: sql.trim(), down: '', hasDown: false };
    }
    const names = markers.map(marker => marker.name);
    if (new Set(names).size !== names.length) {
        throw new Error('Migration file contains duplicate section markers.');
    }
    const upIndex = names.indexOf('up');
    const preflightIndex = names.indexOf('preflight');
    const downIndex = names.indexOf('down');
    if (upIndex < 0 || (preflightIndex >= 0 && preflightIndex > upIndex) || (downIndex >= 0 && downIndex < upIndex)) {
        throw new Error('Migration sections must be ordered as preflight, up, then down; up is required.');
    }
    const section = (name) => {
        const markerIndex = markers.findIndex(marker => marker.name === name);
        if (markerIndex < 0)
            return '';
        const marker = markers[markerIndex];
        if (!marker)
            return '';
        const start = marker.end;
        const end = markers[markerIndex + 1]?.index ?? sql.length;
        return sql.slice(start, end).trim();
    };
    return {
        preflight: section('preflight'),
        up: section('up'),
        down: section('down'),
        hasDown: markers.some(marker => marker.name === 'down'),
    };
}
function splitSqlBatches(sql) {
    const batches = [];
    const state = { mode: 'normal', blockDepth: 0, dollarTag: null };
    let current = [];
    for (const line of sql.match(/[^\r\n]*(?:\r\n|\n|\r|$)/g) ?? []) {
        if (!line)
            continue;
        const content = line.replace(/(?:\r\n|\n|\r)$/, '');
        if (state.mode === 'normal' && /^\s*GO\s*;?\s*$/i.test(content)) {
            batches.push(current.join(''));
            current = [];
            continue;
        }
        current.push(line);
        advanceSqlLexicalState(content, state);
    }
    batches.push(current.join(''));
    return batches
        .map(batch => batch.trim())
        .filter(batch => {
        if (!batch)
            return false;
        const nonCommentLines = batch
            .split(/\r?\n/)
            .map(line => line.trim())
            .filter(line => line && !line.startsWith('--'));
        return nonCommentLines.length > 0;
    });
}
/**
 * Splits a SQL script into individual semicolon-delimited statements for drivers
 * (such as SQLite `prepare().run()`) that execute one statement per call.
 */
function splitSqlStatements(sql) {
    const statements = [];
    let current = '';
    let mode = 'normal';
    let dollarTag = null;
    for (let i = 0; i < sql.length; i++) {
        const ch = sql[i];
        const next = sql[i + 1] ?? '';
        if (mode === 'line-comment') {
            current += ch;
            if (ch === '\n')
                mode = 'normal';
            continue;
        }
        if (mode === 'block-comment') {
            current += ch;
            if (ch === '*' && next === '/') {
                current += next;
                i++;
                mode = 'normal';
            }
            continue;
        }
        if (mode === 'dollar') {
            if (dollarTag && sql.startsWith(dollarTag, i)) {
                current += dollarTag;
                i += dollarTag.length - 1;
                dollarTag = null;
                mode = 'normal';
                continue;
            }
            current += ch;
            continue;
        }
        if (mode === 'single') {
            current += ch;
            if (ch === "'") {
                if (next === "'") {
                    current += next;
                    i++;
                }
                else
                    mode = 'normal';
            }
            continue;
        }
        if (mode === 'double') {
            current += ch;
            if (ch === '"') {
                if (next === '"') {
                    current += next;
                    i++;
                }
                else
                    mode = 'normal';
            }
            continue;
        }
        if (mode === 'backtick') {
            current += ch;
            if (ch === '`') {
                if (next === '`') {
                    current += next;
                    i++;
                }
                else
                    mode = 'normal';
            }
            continue;
        }
        if (mode === 'bracket') {
            current += ch;
            if (ch === ']') {
                if (next === ']') {
                    current += next;
                    i++;
                }
                else
                    mode = 'normal';
            }
            continue;
        }
        if (ch === '-' && next === '-') {
            current += ch + next;
            i++;
            mode = 'line-comment';
            continue;
        }
        if (ch === '/' && next === '*') {
            current += ch + next;
            i++;
            mode = 'block-comment';
            continue;
        }
        if (ch === '$') {
            const match = sql.slice(i).match(/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/);
            if (match) {
                dollarTag = match[0];
                current += dollarTag;
                i += dollarTag.length - 1;
                mode = 'dollar';
                continue;
            }
        }
        if (ch === "'") {
            current += ch;
            mode = 'single';
            continue;
        }
        if (ch === '"') {
            current += ch;
            mode = 'double';
            continue;
        }
        if (ch === '`') {
            current += ch;
            mode = 'backtick';
            continue;
        }
        if (ch === '[') {
            current += ch;
            mode = 'bracket';
            continue;
        }
        if (ch === ';') {
            const trimmed = current.trim();
            if (trimmed && trimmed.split(/\r?\n/).some(line => { const t = line.trim(); return t !== '' && !t.startsWith('--'); })) {
                statements.push(trimmed);
            }
            current = '';
            continue;
        }
        current += ch;
    }
    const tail = current.trim();
    if (tail && tail.split(/\r?\n/).some(line => { const t = line.trim(); return t !== '' && !t.startsWith('--'); })) {
        statements.push(tail);
    }
    return statements;
}
function parseRollbackSelection(args, applied) {
    if (args.length === 0)
        return { count: 1, label: 'latest migration' };
    if (args[0] === '--to') {
        if (args.length !== 2)
            throw new Error('Use --to <migration-file> with exactly one target.');
        const target = args[1];
        if (!target)
            throw new Error('Rollback target is required after --to.');
        const index = applied.findIndex(row => row.id === target);
        if (index < 0)
            throw new Error(`Rollback target is not applied: ${target}`);
        return { count: applied.length - index, label: `through ${target}` };
    }
    if (args.length !== 1 || !/^[0-9]+$/.test(args[0] ?? '')) {
        throw new Error('Rollback steps must be a positive integer, or use --to <migration-file>.');
    }
    const count = Number(args[0]);
    if (!Number.isSafeInteger(count) || count < 1) {
        throw new Error('Rollback steps must be a positive integer, or use --to <migration-file>.');
    }
    if (count > applied.length) {
        const available = applied.length === 1 ? 'migration is' : 'migrations are';
        throw new Error(`Requested ${count} rollback steps, but only ${applied.length} ${available} applied.`);
    }
    return { count, label: `${count} migration${count === 1 ? '' : 's'}` };
}
function parseDiffCommandOptions(args) {
    let allowDestructive = false;
    for (const arg of args) {
        if (arg === '--allow-destructive') {
            allowDestructive = true;
        }
        else {
            throw new Error(`Unknown migration option: ${arg}; use --allow-destructive to emit executable DROP SQL`);
        }
    }
    return { allowDestructive };
}
function stripSqlCommentsAndStrings(sql) {
    let out = '';
    let mode = 'normal';
    let dollarTag = null;
    for (let i = 0; i < sql.length; i++) {
        const ch = sql[i];
        const next = sql[i + 1] ?? '';
        if (mode === 'line-comment') {
            if (ch === '\n') {
                out += ch;
                mode = 'normal';
            }
            continue;
        }
        if (mode === 'block-comment') {
            if (ch === '*' && next === '/') {
                out += ' ';
                i++;
                mode = 'normal';
            }
            continue;
        }
        if (mode === 'single') {
            if (ch === "'" && next === "'") {
                i++;
            }
            else if (ch === "'") {
                out += "''";
                mode = 'normal';
            }
            continue;
        }
        if (mode === 'dollar') {
            if (dollarTag && sql.startsWith(dollarTag, i)) {
                out += "''";
                i += dollarTag.length - 1;
                dollarTag = null;
                mode = 'normal';
            }
            continue;
        }
        if (mode === 'double') {
            out += ch;
            if (ch === '"' && next === '"') {
                out += next;
                i++;
            }
            else if (ch === '"')
                mode = 'normal';
            continue;
        }
        if (mode === 'backtick') {
            out += ch;
            if (ch === '`' && next === '`') {
                out += next;
                i++;
            }
            else if (ch === '`')
                mode = 'normal';
            continue;
        }
        if (mode === 'bracket') {
            out += ch;
            if (ch === ']' && next === ']') {
                out += next;
                i++;
            }
            else if (ch === ']')
                mode = 'normal';
            continue;
        }
        if (ch === '-' && next === '-') {
            i++;
            mode = 'line-comment';
            continue;
        }
        if (ch === '/' && next === '*') {
            i++;
            mode = 'block-comment';
            continue;
        }
        if (ch === '$') {
            const match = sql.slice(i).match(/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/);
            if (match) {
                dollarTag = match[0];
                i += match[0].length - 1;
                mode = 'dollar';
                continue;
            }
        }
        if (ch === "'") {
            mode = 'single';
            continue;
        }
        if (ch === '"') {
            out += ch;
            mode = 'double';
            continue;
        }
        if (ch === '`') {
            out += ch;
            mode = 'backtick';
            continue;
        }
        if (ch === '[') {
            out += ch;
            mode = 'bracket';
            continue;
        }
        out += ch;
    }
    return out;
}
const SQL_IDENT_PART = '(?:\\[(?:[^\\]]|\\]\\])+\\]|"(?:[^"]|"")+"|`(?:[^`]|``)+`|[A-Za-z_@#][A-Za-z0-9_@$#-]*)';
const SQL_QUALIFIED_IDENT = `(${SQL_IDENT_PART}(?:\\s*\\.\\s*${SQL_IDENT_PART})?)`;
function normalizeSqlIdentifierToken(raw) {
    if (!raw)
        return undefined;
    const parts = [];
    const partPattern = new RegExp(SQL_IDENT_PART, 'g');
    let match;
    while ((match = partPattern.exec(raw)) !== null) {
        let token = match[0].trim();
        if (token.startsWith('[') && token.endsWith(']')) {
            token = token.slice(1, -1).replace(/\]\]/g, ']');
        }
        else if (token.startsWith('"') && token.endsWith('"')) {
            token = token.slice(1, -1).replace(/""/g, '"');
        }
        else if (token.startsWith('`') && token.endsWith('`')) {
            token = token.slice(1, -1).replace(/``/g, '`');
        }
        if (token)
            parts.push(token);
    }
    return parts.length > 0 ? parts.join('.') : undefined;
}
/**
 * Inspects executable migration SQL and classifies potentially destructive DDL
 * (`DROP`, `TRUNCATE`, `ALTER COLUMN` / `MODIFY COLUMN`) while ignoring comments
 * and string literals.
 */
function detectDestructiveSqlStatements(sql, _provider = field_types_1.DEFAULT_PROVIDER) {
    const findings = [];
    const dropTableRe = new RegExp(`^DROP\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?${SQL_QUALIFIED_IDENT}`, 'i');
    const dropViewRe = new RegExp(`^DROP\\s+VIEW\\s+(?:IF\\s+EXISTS\\s+)?${SQL_QUALIFIED_IDENT}`, 'i');
    const truncateRe = new RegExp(`^TRUNCATE\\s+TABLE\\s+${SQL_QUALIFIED_IDENT}`, 'i');
    const dropIndexRe = new RegExp(`^DROP\\s+INDEX\\s+(?:CONCURRENTLY\\s+)?(?:IF\\s+EXISTS\\s+)?${SQL_QUALIFIED_IDENT}(?:\\s+ON\\s+${SQL_QUALIFIED_IDENT})?`, 'i');
    const alterTableRe = new RegExp(`^ALTER\\s+TABLE\\s+${SQL_QUALIFIED_IDENT}\\s+([\\s\\S]+)$`, 'i');
    const dropColRe = new RegExp(`\\bDROP\\s+COLUMN\\s+(?:IF\\s+EXISTS\\s+)?(${SQL_IDENT_PART})`, 'gi');
    const dropConstraintRe = new RegExp(`\\bDROP\\s+(?:CONSTRAINT|FOREIGN\\s+KEY)\\s+(?:IF\\s+EXISTS\\s+)?(${SQL_IDENT_PART})|\\bDROP\\s+PRIMARY\\s+KEY\\b`, 'gi');
    const alterDropIndexRe = new RegExp(`\\bDROP\\s+(?:INDEX|KEY)\\s+(?:IF\\s+EXISTS\\s+)?(${SQL_IDENT_PART})`, 'gi');
    const alterColRe = new RegExp(`\\b(?:ALTER\\s+COLUMN|MODIFY(?:\\s+COLUMN)?)\\s+(${SQL_IDENT_PART})(?=\\s|[,;]|$)`, 'gi');
    for (const batch of splitSqlBatches(sql)) {
        for (const statement of splitSqlStatements(batch)) {
            const cleaned = stripSqlCommentsAndStrings(statement).replace(/\s+/g, ' ').trim();
            if (!cleaned)
                continue;
            let m = cleaned.match(dropTableRe);
            if (m) {
                const table = normalizeSqlIdentifierToken(m[1]);
                findings.push({
                    kind: 'DROP_TABLE',
                    ...(table !== undefined ? { table } : {}),
                    sql: statement,
                    summary: table ? `DROP TABLE ${table}` : 'DROP TABLE',
                });
                continue;
            }
            m = cleaned.match(dropViewRe);
            if (m) {
                const table = normalizeSqlIdentifierToken(m[1]);
                findings.push({
                    kind: 'DROP_VIEW',
                    ...(table !== undefined ? { table } : {}),
                    sql: statement,
                    summary: table ? `DROP VIEW ${table}` : 'DROP VIEW',
                });
                continue;
            }
            m = cleaned.match(truncateRe);
            if (m) {
                const table = normalizeSqlIdentifierToken(m[1]);
                findings.push({
                    kind: 'TRUNCATE_TABLE',
                    ...(table !== undefined ? { table } : {}),
                    sql: statement,
                    summary: table ? `TRUNCATE TABLE ${table}` : 'TRUNCATE TABLE',
                });
                continue;
            }
            m = cleaned.match(dropIndexRe);
            if (m) {
                const indexName = normalizeSqlIdentifierToken(m[1]);
                const table = normalizeSqlIdentifierToken(m[2]);
                findings.push({
                    kind: 'DROP_INDEX',
                    ...(table !== undefined ? { table } : {}),
                    sql: statement,
                    summary: indexName
                        ? `DROP INDEX ${indexName}${table ? ` ON ${table}` : ''}`
                        : 'DROP INDEX',
                });
                continue;
            }
            const alterMatch = cleaned.match(alterTableRe);
            if (alterMatch) {
                const table = normalizeSqlIdentifierToken(alterMatch[1]);
                const body = alterMatch[2] ?? '';
                const tableLabel = table ?? '<table?>';
                // Match clauses inside ALTER TABLE while skipping DROP [COLUMN] ambiguous bare `DROP <col>` only when not keyworded:
                let clauseMatch;
                while ((clauseMatch = dropColRe.exec(body)) !== null) {
                    const column = normalizeSqlIdentifierToken(clauseMatch[1]);
                    findings.push({
                        kind: 'DROP_COLUMN',
                        ...(table !== undefined ? { table } : {}),
                        ...(column !== undefined ? { column } : {}),
                        sql: statement,
                        summary: `ALTER TABLE ${tableLabel} DROP COLUMN ${column ?? ''}`.trim(),
                    });
                }
                while ((clauseMatch = dropConstraintRe.exec(body)) !== null) {
                    const name = normalizeSqlIdentifierToken(clauseMatch[1]);
                    findings.push({
                        kind: 'DROP_CONSTRAINT',
                        ...(table !== undefined ? { table } : {}),
                        sql: statement,
                        summary: name ? `ALTER TABLE ${tableLabel} DROP CONSTRAINT ${name}` : `ALTER TABLE ${tableLabel} DROP PRIMARY KEY`,
                    });
                }
                while ((clauseMatch = alterDropIndexRe.exec(body)) !== null) {
                    const name = normalizeSqlIdentifierToken(clauseMatch[1]);
                    findings.push({
                        kind: 'DROP_INDEX',
                        ...(table !== undefined ? { table } : {}),
                        sql: statement,
                        summary: `ALTER TABLE ${tableLabel} DROP INDEX ${name ?? ''}`.trim(),
                    });
                }
                while ((clauseMatch = alterColRe.exec(body)) !== null) {
                    const column = normalizeSqlIdentifierToken(clauseMatch[1]);
                    // Guard against "ALTER TABLE t ALTER COLUMN" false matches where keyword follows MODIFY without column:
                    findings.push({
                        kind: 'ALTER_COLUMN',
                        ...(table !== undefined ? { table } : {}),
                        ...(column !== undefined ? { column } : {}),
                        sql: statement,
                        summary: `ALTER TABLE ${tableLabel} ALTER/MODIFY COLUMN ${column ?? ''}`.trim(),
                    });
                }
            }
        }
    }
    return findings;
}
/**
 * Extracts unique non-reserved table names whose rows may be truncated or lost
 * when applying destructive table/column statements.
 */
function extractDestructiveBackupTables(findings) {
    const seen = new Set();
    const tables = [];
    for (const finding of findings) {
        if (finding.kind !== 'DROP_TABLE' &&
            finding.kind !== 'DROP_COLUMN' &&
            finding.kind !== 'TRUNCATE_TABLE' &&
            finding.kind !== 'ALTER_COLUMN') {
            continue;
        }
        if (!finding.table || isReservedMigrationTable(finding.table))
            continue;
        const key = finding.table.toLowerCase();
        if (seen.has(key))
            continue;
        seen.add(key);
        tables.push(finding.table);
    }
    return tables;
}
function parseMigrationCommandOptions(args) {
    const rest = [];
    let preview = false;
    let skipSnapshot = false;
    let yes = false;
    for (const arg of args) {
        if (arg === '--preview') {
            preview = true;
        }
        else if (arg === '--no-snapshot') {
            skipSnapshot = true;
        }
        else if (arg === '--yes' || arg === '-y') {
            yes = true;
        }
        else {
            if (arg.startsWith('-') && arg !== '--to') {
                throw new Error(`Unknown migration option: ${arg}; use --preview, --no-snapshot, or --yes`);
            }
            rest.push(arg);
        }
    }
    return { preview, skipSnapshot, ...(yes ? { yes: true } : {}), rest };
}
