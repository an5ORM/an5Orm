"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
require("dotenv/config");
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const adapters_1 = require("@an5/adapters");
const attributes_1 = require("./generator/src/attributes");
const config_1 = require("./generator/src/config");
const dialect_1 = require("./generator/src/dialect");
const pull_schema_1 = require("./generator/src/pull-schema");
const provider_support_1 = require("./provider-support");
const rootDir = process.cwd();
const { config, outputs } = (0, config_1.loadConfig)();
const schemaDir = outputs.schemaDir;
let _adapter = null;
async function getDb() {
    if (!_adapter) {
        _adapter = new adapters_1.An5Adapter({ connectionString: (0, config_1.resolveConnectionString)(config, process.env, "db:pull") });
        await _adapter.$connect();
    }
    return _adapter;
}
/**
 * Prints why a command cannot run against this provider and exits.
 *
 * The decision and the wording live in `./provider-support`, which stays free of Node
 * globals so it can be imported and tested anywhere; only the command files, which
 * are Node programs, do the exiting.
 */
function refuseUnsupportedPullProvider(provider, command) {
    const message = (0, provider_support_1.pullProviderError)(provider, command);
    if (message === null)
        return;
    console.error(message);
    process.exit(1);
}
/**
 * The block name `db:pull` used before it split snake_case and protected singular
 * words (`Order_item`, `User_statu`). Kept only to match a schema that already
 * contains those blocks.
 */
function legacyBlockName(objectName) {
    return objectName.charAt(0).toUpperCase() + objectName.slice(1).replace(/s$/, "");
}
async function pull() {
    var _a;
    const provider = (0, config_1.providerFromConfig)(config, process.env);
    refuseUnsupportedPullProvider(provider, "db:pull");
    console.log("🔍 Pulling schema from database...");
    const db = await getDb();
    const isSqlite = provider === "sqlite";
    const isPostgres = provider === "postgres";
    const isMysql = provider === "mysql";
    const dialect = (0, dialect_1.dialectFor)(provider);
    const sqliteDialect = (0, dialect_1.dialectFor)("sqlite");
    let defaultSchema = provider === "mssql" ? "dbo" : "";
    if (isPostgres) {
        const pgSchemaRows = await db.$queryRawUnsafe("SELECT current_schema() AS name");
        defaultSchema = pgSchemaRows[0]?.name || "public";
    }
    else if (isMysql) {
        const mysqlDbRows = await db.$queryRawUnsafe("SELECT DATABASE() AS `name`");
        const dbName = mysqlDbRows[0]?.name;
        if (!dbName) {
            throw new Error("MySQL connection string must select a default database.");
        }
        defaultSchema = dbName;
    }
    // Safely detect if the SQL Server catalog supports native VECTOR metadata columns
    let hasVectorCatalog = false;
    if (!isSqlite && !isPostgres && !isMysql) {
        try {
            const vecCheck = await db.$queryRawUnsafe(`SELECT COL_LENGTH('sys.columns', 'vector_dimensions') AS hasVec`);
            hasVectorCatalog = !!(vecCheck?.[0]?.hasVec);
        }
        catch {
            hasVectorCatalog = false;
        }
    }
    const vectorColumnSelect = hasVectorCatalog
        ? ",\n          c.vector_dimensions AS vectorDimensions,\n          c.vector_base_type_desc AS vectorBaseType"
        : "";
    const normalizeMysqlColumn = (row) => ({
        ...row,
        maxLength: row.maxLength !== null && row.maxLength !== undefined ? Number(row.maxLength) : 0,
        precision: row.precision !== null && row.precision !== undefined ? Number(row.precision) : 0,
        scale: row.scale !== null && row.scale !== undefined ? Number(row.scale) : 0,
        datetimePrecision: row.datetimePrecision !== null && row.datetimePrecision !== undefined ? Number(row.datetimePrecision) : null,
        isNullable: Number(row.isNullable) === 1 || row.isNullable === true,
        isPrimaryKey: Number(row.isPrimaryKey) === 1 || row.isPrimaryKey === true,
        isIdentity: Number(row.isIdentity) === 1 || row.isIdentity === true,
    });
    const tables = isSqlite
        ? (await db.$queryRawUnsafe(`
        SELECT name AS tableName, sql AS tableSql
        FROM sqlite_master
        WHERE type = 'table'
          AND name NOT LIKE 'sqlite_%'
          AND name <> '_an5_migrations'
        ORDER BY name
      `)).map((row) => ({ schemaName: "", tableName: row.tableName, tableSql: row.tableSql }))
        : isPostgres
            ? await db.$queryRawUnsafe(`
          SELECT
            t.schemaname AS "schemaName",
            t.tablename AS "tableName"
          FROM pg_tables t
          WHERE t.schemaname NOT IN ('pg_catalog', 'information_schema')
            AND t.schemaname NOT LIKE 'pg_toast%'
            AND t.schemaname NOT LIKE 'pg_temp_%'
            AND t.tablename <> '_an5_migrations'
          ORDER BY (t.schemaname = current_schema()) DESC, t.schemaname, t.tablename
        `)
            : isMysql
                ? await db.$queryRawUnsafe(`
            SELECT
              table_schema AS \`schemaName\`,
              table_name AS \`tableName\`
            FROM information_schema.tables
            WHERE table_schema = DATABASE()
              AND table_type = 'BASE TABLE'
              AND table_name <> '_an5_migrations'
            ORDER BY table_name
          `)
                : await db.$queryRawUnsafe(`
            SELECT s.name AS schemaName, t.name AS tableName
            FROM sys.tables t
            JOIN sys.schemas s ON t.schema_id = s.schema_id
            WHERE t.is_ms_shipped = 0
              AND t.name <> '_an5_migrations'
            ORDER BY t.name
          `);
    // Load existing schema files
    const fileContents = {};
    const modelToFileMap = {}; // modelName -> fileName
    const tableToFileMap = {}; // tableName -> fileName
    const viewToFileMap = {}; // view name (bare and qualified) -> fileName
    const existingViewNames = {}; // view key -> block name
    if (fs_1.default.existsSync(schemaDir)) {
        const files = fs_1.default.readdirSync(schemaDir).filter(f => f.endsWith(".an5")).sort();
        for (const file of files) {
            const fullPath = path_1.default.join(schemaDir, file);
            const text = fs_1.default.readFileSync(fullPath, "utf8");
            fileContents[file] = text;
            // Extract model definitions and table mappings using blockRange so `}`
            // inside `@default("{}")` or `@description("...")` cannot truncate models.
            const modelHeaderRegex = /(?:^|\r?\n)[ \t]*model\s+(\w+)\s*\{/g;
            let match;
            while ((match = modelHeaderRegex.exec(text)) !== null) {
                const modelName = match[1];
                const range = (0, pull_schema_1.blockRange)(text, "model", modelName);
                const block = range ? text.slice(range.start, range.end) : "";
                modelToFileMap[modelName] = file;
                // Try to find @@map
                const mapMatch = block.match(/@@map\("([^"]+)"\)/);
                if (mapMatch) {
                    const tableName = mapMatch[1];
                    tableToFileMap[tableName] = file;
                }
                else {
                    // Default pluralization mapping
                    const defaultTableName = modelName.toLowerCase() + "s";
                    tableToFileMap[defaultTableName] = file;
                }
            }
            // Views are tracked separately: a model and a view may share a name, and a
            // view without @@map is identified by its block name.
            const viewHeaderRegex = /(?:^|\r?\n)[ \t]*view\s+(\w+)\s*\{/g;
            while ((match = viewHeaderRegex.exec(text)) !== null) {
                const blockName = match[1];
                const range = (0, pull_schema_1.blockRange)(text, "view", blockName);
                const block = range ? text.slice(range.start, range.end) : "";
                const mapMatch = block.match(/@@map\("([^"]+)"\)/);
                const objectName = mapMatch ? mapMatch[1] : blockName.toLowerCase() + "s";
                const schemaMatch = block.match(/@@schema\("(.*)"\)/);
                for (const key of new Set([
                    blockName,
                    objectName,
                    (0, pull_schema_1.qualifiedBlockKey)(blockName, schemaMatch?.[1], defaultSchema),
                    (0, pull_schema_1.qualifiedBlockKey)(objectName, schemaMatch?.[1], defaultSchema),
                ])) {
                    viewToFileMap[key] = file;
                    existingViewNames[key] = blockName;
                }
            }
        }
    }
    else {
        fs_1.default.mkdirSync(schemaDir, { recursive: true });
    }
    // Ensure default core.an5 exists in fileContents
    const defaultFile = "core.an5";
    if (!fileContents[defaultFile]) {
        fileContents[defaultFile] = "";
    }
    const existingModelNames = new Set(Object.keys(modelToFileMap));
    const generatedModels = {};
    for (const table of tables) {
        const { tableName, schemaName, tableSql } = table;
        const tableKey = (0, pull_schema_1.qualifiedBlockKey)(tableName, schemaName, defaultSchema);
        const mssqlObjectName = schemaName ? `${schemaName}.${tableName}` : tableName;
        console.log(`Introspecting table [${tableKey}]...`);
        // Get columns
        const columns = isSqlite
            ? (await db.$queryRawUnsafe(`PRAGMA table_info(${sqliteDialect.quoteTable(tableName)})`)).map((row) => {
                const trimmedType = (row.type ?? "").trim();
                const isAutoIncrement = row.pk === 1 &&
                    /^INTEGER$/i.test(trimmedType) &&
                    /\bAUTOINCREMENT\b/i.test(tableSql ?? "");
                return {
                    columnName: row.name,
                    dataType: trimmedType || "TEXT",
                    maxLength: 0,
                    precision: 0,
                    scale: 0,
                    isNullable: row.notnull === 0 && row.pk === 0,
                    isIdentity: isAutoIncrement,
                    isPrimaryKey: row.pk > 0,
                    defaultValue: row.dflt_value,
                };
            })
            : isPostgres
                ? await db.$queryRawUnsafe(`
            SELECT
              c.column_name AS "columnName",
              c.data_type AS "dataType",
              c.udt_name AS "udtName",
              pg_catalog.format_type(a.atttypid, a.atttypmod) AS "formattedType",
              c.character_maximum_length AS "maxLength",
              c.numeric_precision AS "precision",
              c.numeric_scale AS "scale",
              c.datetime_precision AS "datetimePrecision",
              (c.is_nullable = 'YES') AS "isNullable",
              EXISTS (
                SELECT 1
                FROM pg_index pi
                WHERE pi.indrelid = t.oid
                  AND pi.indisprimary
                  AND a.attnum = ANY(pi.indkey)
              ) AS "isPrimaryKey",
              (a.attidentity <> '') AS "isIdentity",
              pg_get_expr(d.adbin, d.adrelid) AS "defaultValue"
            FROM information_schema.columns c
            JOIN pg_namespace n ON n.nspname = c.table_schema
            JOIN pg_class t ON t.relnamespace = n.oid AND t.relname = c.table_name
            JOIN pg_attribute a ON a.attrelid = t.oid AND a.attname = c.column_name AND a.attnum > 0 AND NOT a.attisdropped
            LEFT JOIN pg_attrdef d ON d.adrelid = t.oid AND d.adnum = a.attnum
            WHERE c.table_schema = @p_0 AND c.table_name = @p_1
            ORDER BY c.ordinal_position
          `, schemaName, tableName)
                : isMysql
                    ? (await db.$queryRawUnsafe(`
              SELECT
                c.COLUMN_NAME AS \`columnName\`,
                c.DATA_TYPE AS \`dataType\`,
                c.COLUMN_TYPE AS \`columnType\`,
                c.CHARACTER_MAXIMUM_LENGTH AS \`maxLength\`,
                c.NUMERIC_PRECISION AS \`precision\`,
                c.NUMERIC_SCALE AS \`scale\`,
                c.DATETIME_PRECISION AS \`datetimePrecision\`,
                (c.IS_NULLABLE = 'YES') AS \`isNullable\`,
                (c.COLUMN_KEY = 'PRI') AS \`isPrimaryKey\`,
                (LOWER(c.EXTRA) LIKE '%auto_increment%') AS \`isIdentity\`,
                c.COLUMN_DEFAULT AS \`defaultValue\`,
                c.EXTRA AS \`extra\`
              FROM information_schema.columns c
              WHERE c.table_schema = @p_0 AND c.table_name = @p_1
              ORDER BY c.ORDINAL_POSITION
            `, schemaName, tableName)).map(normalizeMysqlColumn)
                    : await db.$queryRawUnsafe(`
              SELECT
                  c.name AS columnName,
                  ty.name AS dataType,
                  c.max_length AS maxLength,
                  c.precision AS precision,
                  c.scale AS scale,
                  c.is_nullable AS isNullable,
                  c.is_identity AS isIdentity,
                  pk.is_primary_key AS isPrimaryKey,
                  d.definition AS defaultValue${vectorColumnSelect}
              FROM sys.columns c
              JOIN sys.types ty ON c.user_type_id = ty.user_type_id
              LEFT JOIN (
                  SELECT ic.object_id, ic.column_id, i.is_primary_key
                  FROM sys.index_columns ic
                  JOIN sys.indexes i ON ic.object_id = i.object_id AND ic.index_id = i.index_id
                  WHERE i.is_primary_key = 1
              ) pk ON c.object_id = pk.object_id AND c.column_id = pk.column_id
              LEFT JOIN sys.default_constraints d ON c.default_object_id = d.object_id
              WHERE c.object_id = OBJECT_ID(@p_0)
              ORDER BY c.column_id
            `, mssqlObjectName);
        // Get indexes
        const indexGroups = {};
        if (isSqlite) {
            const pragmaIndexes = await db.$queryRawUnsafe(`PRAGMA index_list(${sqliteDialect.quoteTable(tableName)})`);
            for (const idx of pragmaIndexes) {
                if (idx.origin === "pk")
                    continue;
                const infoRows = await db.$queryRawUnsafe(`PRAGMA index_info(${sqliteDialect.quote(idx.name)})`);
                const cols = infoRows
                    .filter((r) => typeof r.name === "string")
                    .sort((a, b) => a.seqno - b.seqno)
                    .map((r) => r.name);
                if (cols.length > 0) {
                    indexGroups[idx.name] = {
                        isUnique: idx.unique === 1,
                        isPrimaryKey: false,
                        columns: cols,
                    };
                }
            }
        }
        else if (isPostgres) {
            const indexes = await db.$queryRawUnsafe(`
        SELECT
          COALESCE(con.conname, idx.relname) AS "indexName",
          pi.indisunique AS "isUnique",
          pi.indisprimary AS "isPrimaryKey",
          a.attname AS "columnName",
          k.ord AS "keyOrdinal"
        FROM pg_class tbl
        JOIN pg_namespace n ON n.oid = tbl.relnamespace
        JOIN pg_index pi ON pi.indrelid = tbl.oid
        JOIN pg_class idx ON idx.oid = pi.indexrelid
        LEFT JOIN pg_constraint con ON con.conindid = idx.oid AND con.contype = 'u'
        JOIN LATERAL unnest(pi.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
          ON k.ord <= CASE WHEN pi.indnkeyatts > 0 THEN pi.indnkeyatts ELSE array_length(pi.indkey::int2[], 1) END
        JOIN pg_attribute a ON a.attrelid = tbl.oid AND a.attnum = k.attnum
        WHERE n.nspname = @p_0
          AND tbl.relname = @p_1
          AND pi.indisvalid
          AND k.attnum > 0
        ORDER BY COALESCE(con.conname, idx.relname), k.ord
      `, schemaName, tableName);
            for (const idx of indexes) {
                if (!indexGroups[idx.indexName]) {
                    indexGroups[idx.indexName] = {
                        isUnique: idx.isUnique === 1 || idx.isUnique === true,
                        isPrimaryKey: idx.isPrimaryKey === 1 || idx.isPrimaryKey === true,
                        columns: [],
                    };
                }
                indexGroups[idx.indexName].columns.push(idx.columnName);
            }
        }
        else if (isMysql) {
            const indexes = await db.$queryRawUnsafe(`
        SELECT
          s.INDEX_NAME AS \`indexName\`,
          (s.NON_UNIQUE = 0) AS \`isUnique\`,
          (s.INDEX_NAME = 'PRIMARY') AS \`isPrimaryKey\`,
          s.COLUMN_NAME AS \`columnName\`,
          s.SEQ_IN_INDEX AS \`keyOrdinal\`
        FROM information_schema.statistics s
        WHERE s.table_schema = @p_0
          AND s.table_name = @p_1
          AND s.COLUMN_NAME IS NOT NULL
        ORDER BY s.INDEX_NAME, s.SEQ_IN_INDEX
      `, schemaName, tableName);
            for (const idx of indexes) {
                if (!indexGroups[idx.indexName]) {
                    indexGroups[idx.indexName] = {
                        isUnique: Number(idx.isUnique) === 1 || idx.isUnique === true,
                        isPrimaryKey: Number(idx.isPrimaryKey) === 1 || idx.isPrimaryKey === true,
                        columns: [],
                    };
                }
                indexGroups[idx.indexName].columns.push(idx.columnName);
            }
        }
        else {
            const indexes = await db.$queryRawUnsafe(`
        SELECT
            i.name AS indexName,
            i.is_unique AS isUnique,
            i.is_primary_key AS isPrimaryKey,
            c.name AS columnName,
            ic.key_ordinal AS keyOrdinal,
            ic.is_included_column AS isIncludedColumn,
            i.filter_definition AS filterDefinition
        FROM sys.indexes i
        JOIN sys.index_columns ic ON i.object_id = ic.object_id AND i.index_id = ic.index_id
        JOIN sys.columns c ON ic.object_id = c.object_id AND ic.column_id = c.column_id
        WHERE i.object_id = OBJECT_ID(@p_0) AND i.is_hypothetical = 0 AND i.name IS NOT NULL
        ORDER BY i.name, ic.is_included_column, ic.key_ordinal, ic.index_column_id
      `, mssqlObjectName);
            for (const idx of indexes) {
                if (!indexGroups[idx.indexName]) {
                    indexGroups[idx.indexName] = {
                        isUnique: idx.isUnique === 1 || idx.isUnique === true,
                        isPrimaryKey: idx.isPrimaryKey === 1 || idx.isPrimaryKey === true,
                        columns: [],
                        ...(idx.filterDefinition ? { filter: String(idx.filterDefinition) } : {}),
                    };
                }
                if (idx.isIncludedColumn === 1 || idx.isIncludedColumn === true) {
                    (_a = indexGroups[idx.indexName]).includeColumns ?? (_a.includeColumns = []);
                    indexGroups[idx.indexName].includeColumns.push(idx.columnName);
                }
                else {
                    indexGroups[idx.indexName].columns.push(idx.columnName);
                }
            }
        }
        const uniqueColumns = new Map();
        const compoundUniques = [];
        const modelIndexes = [];
        for (const [name, info] of Object.entries(indexGroups)) {
            if (info.isPrimaryKey)
                continue;
            if (info.isUnique) {
                if (info.columns.length === 1) {
                    uniqueColumns.set(info.columns[0], name);
                }
                else {
                    compoundUniques.push({ name, columns: info.columns });
                }
            }
            else {
                modelIndexes.push({
                    name,
                    columns: info.columns,
                    ...(info.includeColumns?.length ? { includeColumns: info.includeColumns } : {}),
                    ...(info.filter ? { filter: info.filter } : {}),
                });
            }
        }
        const expectedSchema = schemaName && (!defaultSchema || schemaName.toLowerCase() !== defaultSchema.toLowerCase())
            ? schemaName.toLowerCase()
            : "";
        let modelName = "";
        for (const [mName, file] of Object.entries(modelToFileMap)) {
            const text = fileContents[file];
            const range = (0, pull_schema_1.blockRange)(text, "model", mName);
            if (!range)
                continue;
            const block = text.slice(range.start, range.end);
            const mapMatch = block.match(/@@map\("([^"]+)"\)/);
            const blockTable = mapMatch ? mapMatch[1] : mName.toLowerCase() + "s";
            const schemaMatch = block.match(/@@schema\("(.*)"\)/);
            const blockSchema = (schemaMatch?.[1] ?? "").trim().toLowerCase();
            const normalizedBlockSchema = defaultSchema && blockSchema === defaultSchema.toLowerCase() ? "" : blockSchema;
            if (blockTable === tableName && normalizedBlockSchema === expectedSchema) {
                modelName = mName;
                break;
            }
        }
        if (!modelName) {
            // A schema pulled before `blockNameForObject` learned to split snake_case
            // has a block named `Order_item`; keep matching it rather than adding a
            // second block for the same table.
            const legacy = legacyBlockName(tableName);
            modelName = modelToFileMap[legacy] && !expectedSchema ? legacy : (0, pull_schema_1.blockNameForObject)(tableName);
            if (generatedModels[modelName] && expectedSchema) {
                modelName = (0, pull_schema_1.blockNameForObject)(`${schemaName}_${tableName}`);
            }
        }
        // Parse existing model fields from file for merging
        const existingFields = {};
        const targetFile = modelToFileMap[modelName] || defaultFile;
        const fileContent = fileContents[targetFile];
        if (fileContent) {
            const range = (0, pull_schema_1.blockRange)(fileContent, "model", modelName);
            if (range) {
                const block = fileContent.slice(range.start, range.end);
                const lines = block.split(/\r?\n/);
                for (let line of lines) {
                    line = line.trim();
                    if (!line || line.startsWith("//") || line.startsWith("@@") || line.startsWith("model ") || line === "}")
                        continue;
                    const parts = line.split(/\s+/);
                    const name = parts[0];
                    const type = parts[1];
                    if (!name || !type)
                        continue;
                    const cleanType = type.replace("[]", "").replace("?", "");
                    const isRelation = existingModelNames.has(cleanType) || type.endsWith("[]");
                    existingFields[name.toLowerCase()] = {
                        line,
                        isRelation,
                        name
                    };
                }
            }
        }
        let modelStr = `model ${modelName} {\n`;
        const safeTable = tableKey.replace(/[^A-Za-z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
        const safeIdent = (raw) => raw.replace(/[^A-Za-z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
        for (const col of columns) {
            const { columnName, dataType, isNullable, isPrimaryKey, isIdentity, defaultValue } = col;
            const sqlType = (0, pull_schema_1.columnTypeForProvider)(col, provider);
            const { isAutoIncrement, attribute: defaultAttr } = (0, pull_schema_1.defaultAttributeForColumn)({
                defaultValue,
                dataType,
                isIdentity: Boolean(isIdentity),
                provider,
                columnType: col.columnType,
                extra: col.extra,
            });
            const optional = isNullable ? "?" : "";
            let attributes = "";
            if (isPrimaryKey)
                attributes += " @id";
            if (isAutoIncrement)
                attributes += " @default(autoincrement())";
            const uniqueName = uniqueColumns.get(columnName);
            if (uniqueName !== undefined && !isPrimaryKey) {
                const defaultUniqueName = `UQ_${safeTable}_${safeIdent(columnName)}`;
                attributes += dialect.supportsNamedUniqueConstraint && uniqueName.toLowerCase() !== defaultUniqueName.toLowerCase()
                    ? ` @unique(map: "${uniqueName}")`
                    : " @unique";
            }
            if (!isAutoIncrement && defaultAttr)
                attributes += ` ${defaultAttr}`;
            let fieldLine = `${columnName} ${sqlType}${optional}${attributes}`;
            // Merge decorators/attributes from existing schema
            const existing = existingFields[columnName.toLowerCase()];
            if (existing) {
                const existingDefault = (0, attributes_1.attributeArgs)(existing.line, "@default");
                if (existingDefault !== undefined && !fieldLine.includes("@default")) {
                    fieldLine += ` @default(${existingDefault})`;
                }
                if ((0, attributes_1.hasAttribute)(existing.line, "@updatedAt") && !fieldLine.includes("@updatedAt")) {
                    fieldLine += " @updatedAt";
                }
            }
            modelStr += `  ${fieldLine}\n`;
        }
        // Append preserved relations
        for (const [lowerName, fieldInfo] of Object.entries(existingFields)) {
            if (fieldInfo.isRelation) {
                modelStr += `  ${fieldInfo.line}\n`;
            }
        }
        const uniqueStrings = new Set();
        compoundUniques.forEach(({ name, columns: cols }, idx) => {
            const defaultCompoundName = `UQ_${safeTable}_compound_${idx}`;
            const mapOption = dialect.supportsNamedUniqueConstraint && name.toLowerCase() !== defaultCompoundName.toLowerCase()
                ? `, map: "${name}"`
                : "";
            uniqueStrings.add(`@@unique([${cols.join(", ")}]${mapOption})`);
        });
        for (const key of uniqueStrings) {
            modelStr += `  ${key}\n`;
        }
        const indexStrings = new Set();
        for (const { name, columns: cols, includeColumns, filter } of modelIndexes) {
            indexStrings.add((0, pull_schema_1.buildIndexDirectiveLine)({
                name,
                columns: cols,
                includeColumns,
                filter,
                safeTable,
                safeIndexIdent: safeIdent(cols.join("_")),
                supportsNamedConstraints: dialect.supportsNamedUniqueConstraint,
            }));
        }
        for (const key of indexStrings) {
            modelStr += `  ${key}\n`;
        }
        if (tableName !== modelName.toLowerCase() + "s") {
            modelStr += `\n  @@map("${tableName}")\n`;
        }
        // A table outside the provider's default schema (`dbo` on SQL Server,
        // `current_schema()` on PostgreSQL) needs `@@schema(...)` so `db:push` and
        // `db:migrate` target the same schema.
        if (schemaName && (!defaultSchema || schemaName.toLowerCase() !== defaultSchema.toLowerCase())) {
            modelStr += `${tableName === modelName.toLowerCase() + "s" ? "\n" : ""}  @@schema("${schemaName}")\n`;
        }
        modelStr += "}";
        generatedModels[modelName] = modelStr;
    }
    // Views are pulled after the tables, for the same reason push creates them
    // after the tables: they may read a table this schema declares.
    const views = isSqlite
        ? (await db.$queryRawUnsafe(`
        SELECT name AS viewName, sql AS definition
        FROM sqlite_master
        WHERE type = 'view'
        ORDER BY name
      `)).map((row) => ({ schemaName: "", viewName: row.viewName, definition: row.definition }))
        : isPostgres
            ? await db.$queryRawUnsafe(`
          SELECT
            v.schemaname AS "schemaName",
            v.viewname AS "viewName",
            v.definition AS "definition"
          FROM pg_views v
          WHERE v.schemaname NOT IN ('pg_catalog', 'information_schema')
            AND v.schemaname NOT LIKE 'pg_toast%'
            AND v.schemaname NOT LIKE 'pg_temp_%'
          ORDER BY (v.schemaname = current_schema()) DESC, v.schemaname, v.viewname
        `)
            : isMysql
                ? await db.$queryRawUnsafe(`
            SELECT
              v.TABLE_SCHEMA AS \`schemaName\`,
              v.TABLE_NAME AS \`viewName\`,
              v.VIEW_DEFINITION AS \`definition\`
            FROM information_schema.views v
            WHERE v.table_schema = DATABASE()
            ORDER BY v.TABLE_NAME
          `)
                : await db.$queryRawUnsafe(`
            SELECT s.name AS schemaName, v.name AS viewName, OBJECT_DEFINITION(v.object_id) AS definition
            FROM sys.views v
            JOIN sys.schemas s ON v.schema_id = s.schema_id
            WHERE v.is_ms_shipped = 0
            ORDER BY s.name, v.name
          `);
    const generatedViews = {};
    for (const view of views) {
        const { viewName, schemaName, definition } = view;
        const key = (0, pull_schema_1.qualifiedBlockKey)(viewName, schemaName, defaultSchema);
        // The name a previous pull would have chosen, kept so the block is updated
        // in place instead of a duplicate appearing beside it.
        const legacy = legacyBlockName(viewName);
        const modelName = existingViewNames[key] ?? existingViewNames[viewName]
            ?? (existingViewNames[legacy] ? legacy : (0, pull_schema_1.blockNameForObject)(viewName));
        const targetFile = viewToFileMap[modelName] ?? viewToFileMap[key] ?? viewToFileMap[viewName] ?? defaultFile;
        console.log(`Introspecting view [${key}]...`);
        const columns = isSqlite
            ? (await db.$queryRawUnsafe(`PRAGMA table_info(${sqliteDialect.quoteTable(viewName)})`)).map((row) => ({
                columnName: row.name,
                dataType: (row.type ?? "").trim() || "TEXT",
                maxLength: 0,
                precision: 0,
                scale: 0,
                isNullable: row.notnull === 0,
            }))
            : isPostgres
                ? await db.$queryRawUnsafe(`
            SELECT
              c.column_name AS "columnName",
              c.data_type AS "dataType",
              c.udt_name AS "udtName",
              pg_catalog.format_type(a.atttypid, a.atttypmod) AS "formattedType",
              c.character_maximum_length AS "maxLength",
              c.numeric_precision AS "precision",
              c.numeric_scale AS "scale",
              c.datetime_precision AS "datetimePrecision",
              (c.is_nullable = 'YES') AS "isNullable"
            FROM information_schema.columns c
            JOIN pg_namespace n ON n.nspname = c.table_schema
            JOIN pg_class t ON t.relnamespace = n.oid AND t.relname = c.table_name
            JOIN pg_attribute a ON a.attrelid = t.oid AND a.attname = c.column_name AND a.attnum > 0 AND NOT a.attisdropped
            WHERE c.table_schema = @p_0 AND c.table_name = @p_1
            ORDER BY c.ordinal_position
          `, schemaName, viewName)
                : isMysql
                    ? (await db.$queryRawUnsafe(`
              SELECT
                c.COLUMN_NAME AS \`columnName\`,
                c.DATA_TYPE AS \`dataType\`,
                c.COLUMN_TYPE AS \`columnType\`,
                c.CHARACTER_MAXIMUM_LENGTH AS \`maxLength\`,
                c.NUMERIC_PRECISION AS \`precision\`,
                c.NUMERIC_SCALE AS \`scale\`,
                c.DATETIME_PRECISION AS \`datetimePrecision\`,
                (c.IS_NULLABLE = 'YES') AS \`isNullable\`
              FROM information_schema.columns c
              WHERE c.table_schema = @p_0 AND c.table_name = @p_1
              ORDER BY c.ORDINAL_POSITION
            `, schemaName, viewName)).map(normalizeMysqlColumn)
                    : await db.$queryRawUnsafe(`
              SELECT
                  c.name AS columnName,
                  ty.name AS dataType,
                  c.max_length AS maxLength,
                  c.precision AS precision,
                  c.scale AS scale,
                  c.is_nullable AS isNullable${vectorColumnSelect}
              FROM sys.columns c
              JOIN sys.types ty ON c.user_type_id = ty.user_type_id
              WHERE c.object_id = OBJECT_ID(@p_0)
              ORDER BY c.column_id
            `, schemaName ? `${schemaName}.${viewName}` : viewName);
        const block = (0, pull_schema_1.buildViewBlock)({ modelName, viewName, schemaName, columns, definition, provider, defaultSchema });
        if (block === null) {
            // Without a definition there is nothing to put in `@@sql`, and a view block
            // without one is rejected by push and migrate. Keep the database object and
            // tell the user why it is the only one not in the schema.
            console.warn(`⚠️ Skipped view [${key}]: its definition could not be read (VIEW DEFINITION permission?).`);
            continue;
        }
        generatedViews[modelName] = { block, file: targetFile };
    }
    for (const [modelName, modelStr] of Object.entries(generatedModels)) {
        const targetFile = modelToFileMap[modelName] || defaultFile;
        const fileContent = fileContents[targetFile];
        const range = (0, pull_schema_1.blockRange)(fileContent, "model", modelName);
        if (range) {
            fileContents[targetFile] = fileContent.slice(0, range.start) + modelStr + fileContent.slice(range.end);
            console.log(`✏️ Updated model [${modelName}] in file [${targetFile}]`);
        }
        else {
            fileContents[targetFile] = fileContent.trim() + "\n\n" + modelStr + "\n";
            console.log(`➕ Added model [${modelName}] to file [${targetFile}]`);
        }
    }
    for (const [viewName, entry] of Object.entries(generatedViews)) {
        const fileContent = fileContents[entry.file];
        const range = (0, pull_schema_1.blockRange)(fileContent, "view", viewName);
        if (range) {
            fileContents[entry.file] = fileContent.slice(0, range.start) + entry.block + fileContent.slice(range.end);
            console.log(`✏️ Updated view [${viewName}] in file [${entry.file}]`);
        }
        else {
            fileContents[entry.file] = fileContent.trim() + "\n\n" + entry.block + "\n";
            console.log(`➕ Added view [${viewName}] to file [${entry.file}]`);
        }
    }
    for (const [file, content] of Object.entries(fileContents)) {
        const fullPath = path_1.default.join(schemaDir, file);
        fs_1.default.writeFileSync(fullPath, content.trim() + "\n");
        console.log(`💾 Saved updates to [${fullPath}]`);
    }
    // Index schema into vector store for RAG
    console.log("\n📚 Indexing schema into vector store for RAG...");
    try {
        const { indexSchema, indexQuerySamples } = require(path_1.default.join(rootDir, "an5Agent", "dist", "rag", "indexer.js"));
        await indexSchema(schemaDir);
        await indexQuerySamples();
        console.log("✅ Schema indexed for RAG.");
    }
    catch (err) {
        console.warn(`⚠️ RAG indexing skipped: ${err.message || err}`);
        console.warn(`   Run 'npm --prefix an5Agent run rag:index' manually to build vector store.`);
    }
    console.log("✅ Database schema pulling completed successfully.");
}
pull()
    .finally(async () => {
    if (_adapter) {
        await _adapter.$disconnect().catch(() => undefined);
        _adapter = null;
    }
})
    .then(() => {
    process.exit(0);
})
    .catch((err) => {
    console.error("❌ Pull failed:", err);
    process.exit(1);
});
