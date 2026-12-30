"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.PythonGenerator = void 0;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const types_1 = require("./types");
const ir_1 = require("./ir");
const type_kinds_1 = require("./type-kinds");
class PythonGenerator {
    constructor(outputPath) {
        this.outputPath = outputPath;
    }
    /**
     * The metadata module name, taken from the configured file name itself.
     *
     * The imports used to hardcode `an5_metadata` while `outputPath` was
     * configurable, so setting `python.metadataFile` to another name (say
     * `an5Metadata.py`) still generated `from an5_metadata import ...` and the
     * client broke on import — a failure that only showed up at runtime.
     */
    metadataModule() {
        return path_1.default.basename(this.outputPath).replace(/\.py$/i, '');
    }
    generate(models) {
        this.provider = models[0]?.provider;
        const outputDir = path_1.default.dirname(this.outputPath);
        if (!fs_1.default.existsSync(outputDir)) {
            fs_1.default.mkdirSync(outputDir, { recursive: true });
        }
        // 1. Generate an5_metadata.py
        this.generateMetadata(models);
        // 2. Generate per-model entity files like dotnet (<Model>.py)
        for (const model of models) {
            this.generateModelFile(model, outputDir);
        }
        // 3. Generate an5_models.py as backward-compat aggregator
        this.generateModelsIndex(models, outputDir);
        // 4. Generate an5_orm_types.py - type-safe ORM filter/args dataclasses
        this.generateOrmTypes(models, outputDir);
        // 5. Generate an5_client.py
        this.generateClient(models, outputDir);
        // 6. Generate __init__.py
        this.generateInit(models, outputDir);
    }
    getPyFilterType(field) {
        switch ((0, type_kinds_1.fieldKind)(field, this.provider)) {
            case 'date': return 'DateTimeFilter';
            case 'bool': return 'BoolFilter';
            case 'int':
            case 'bigint': return 'IntFilter';
            case 'float': return 'NumberFilter';
            default: return 'StringFilter';
        }
    }
    getCompoundUniqueEntries(model) {
        if (!model.compoundUniques || model.compoundUniques.length === 0)
            return [];
        const modelName = this.capitalize(model.name);
        const taken = new Set([
            'AND',
            'OR',
            'NOT',
            ...model.fields.map(f => this.toSnakeCase(f.name)),
            ...model.relations.map(r => this.toSnakeCase(r.name)),
        ]);
        const fieldMap = new Map(model.fields.map(f => [f.name, f]));
        const entries = [];
        for (const compound of model.compoundUniques) {
            const snakeKey = compound.map(f => this.toSnakeCase(f)).join('_');
            if (!snakeKey || taken.has(snakeKey))
                continue;
            taken.add(snakeKey);
            const className = `${modelName}${compound.map(f => this.capitalize(f)).join('')}CompoundUniqueInput`;
            const fields = compound.map((fName) => {
                const field = fieldMap.get(fName);
                let pyType = field ? this.mapPyType(field) : 'Any';
                if (field && (0, type_kinds_1.fieldKind)(field, this.provider) === 'date') {
                    pyType = 'Union[datetime, str]';
                }
                return { snakeName: this.toSnakeCase(fName), pyType };
            });
            entries.push({ snakeKey, className, fields });
        }
        return entries;
    }
    getPyWhereFieldType(field) {
        switch ((0, type_kinds_1.fieldKind)(field, this.provider)) {
            case 'date': return 'Union[datetime, str, DateTimeFilter]';
            case 'bool': return 'Union[bool, BoolFilter]';
            case 'int':
            case 'bigint': return 'Union[int, IntFilter]';
            case 'float': return 'Union[float, NumberFilter]';
            default: return 'Union[str, StringFilter]';
        }
    }
    generateOrmTypes(models, outputDir) {
        let content = '# This file is auto-generated. Do not edit directly.\n';
        content += '"""\nAN5 ORM typed filter/args dataclasses.\n\nThe Python adapter accepts both these dataclasses (`UserWhereInput`, `StringFilter`,\n`UserOrderByInput`, `UserFindManyArgs`, etc.) and plain dicts with either schema\nfield names (`createdAt`) or snake_case aliases (`created_at`):\n\n    db.user.find_many(where=UserWhereInput(name=StringFilter(contains="John")),\n                      order_by=UserOrderByInput(created_at="desc"),\n                      take=10)\n\n    db.user.find_many(where={"name": {"contains": "John"}},\n                      order_by={"created_at": "desc"},\n                      take=10)\n"""\n';
        content += 'from __future__ import annotations\n';
        content += 'from dataclasses import dataclass, field\n';
        content += 'from typing import Dict, List, Optional, Any, Union, ClassVar\n';
        content += 'from datetime import datetime\n\n';
        // Base filter types
        content += '# ─── Base filter types ────────────────────────────────────────────────────────\n\n';
        content += `@dataclass\nclass StringFilter:\n    """Type-safe filter for string fields."""\n    equals: Optional[str] = None\n    not_: Optional[str] = None\n    contains: Optional[str] = None\n    starts_with: Optional[str] = None\n    ends_with: Optional[str] = None\n    in_: Optional[List[Optional[str]]] = None\n    not_in: Optional[List[Optional[str]]] = None\n    gt: Optional[str] = None\n    gte: Optional[str] = None\n    lt: Optional[str] = None\n    lte: Optional[str] = None\n    mode: Optional[str] = None\n\n`;
        content += `@dataclass\nclass IntFilter:\n    """Type-safe filter for integer fields."""\n    equals: Optional[int] = None\n    not_: Optional[int] = None\n    in_: Optional[List[Optional[int]]] = None\n    not_in: Optional[List[Optional[int]]] = None\n    gt: Optional[int] = None\n    gte: Optional[int] = None\n    lt: Optional[int] = None\n    lte: Optional[int] = None\n\n`;
        content += `@dataclass\nclass NumberFilter:\n    """Type-safe filter for float/decimal fields."""\n    equals: Optional[float] = None\n    not_: Optional[float] = None\n    in_: Optional[List[Optional[float]]] = None\n    not_in: Optional[List[Optional[float]]] = None\n    gt: Optional[float] = None\n    gte: Optional[float] = None\n    lt: Optional[float] = None\n    lte: Optional[float] = None\n\n`;
        content += `@dataclass\nclass BoolFilter:\n    """Type-safe filter for boolean fields."""\n    equals: Optional[bool] = None\n    not_: Optional[bool] = None\n\n`;
        content += `@dataclass\nclass DateTimeFilter:\n    """Type-safe filter for datetime fields."""\n    equals: Optional[datetime] = None\n    not_: Optional[datetime] = None\n    in_: Optional[List[Optional[datetime]]] = None\n    not_in: Optional[List[Optional[datetime]]] = None\n    gt: Optional[datetime] = None\n    gte: Optional[datetime] = None\n    lt: Optional[datetime] = None\n    lte: Optional[datetime] = None\n\n`;
        content += `@dataclass\nclass SortOrderInput:\n    """Type-safe sort direction with optional NULLS placement (\'first\' or \'last\')."""\n    sort: str = "asc"\n    nulls: Optional[str] = None\n\n`;
        // Per-model types
        for (const model of models) {
            const name = this.capitalize(model.name);
            content += `# ─── ${name} ORM Types ────────────────────────────────────────────────────────\n\n`;
            const compoundEntries = this.getCompoundUniqueEntries(model);
            for (const entry of compoundEntries) {
                content += `@dataclass\nclass ${entry.className}:\n    """Compound unique selector for ${name}."""\n`;
                for (const cf of entry.fields) {
                    content += `    ${cf.snakeName}: Optional[${cf.pyType}] = None\n`;
                }
                if (entry.fields.length === 0)
                    content += '    pass\n';
                content += '\n';
            }
            // WhereInput
            content += `@dataclass\nclass ${name}WhereInput:\n    """Type-safe WHERE filter for ${name} queries."""\n`;
            content += `    AND: Optional[List['${name}WhereInput']] = None\n`;
            content += `    OR: Optional[List['${name}WhereInput']] = None\n`;
            content += `    NOT: Optional[Union['${name}WhereInput', List['${name}WhereInput']]] = None\n`;
            const scalarSnakeNames = new Set(model.fields.map(f => this.toSnakeCase(f.name)));
            for (const f of model.fields) {
                const ft = this.getPyWhereFieldType(f);
                content += `    ${this.toSnakeCase(f.name)}: Optional[${ft}] = None\n`;
            }
            for (const rel of model.relations) {
                const relSnake = this.toSnakeCase(rel.name);
                if (!scalarSnakeNames.has(relSnake)) {
                    content += `    ${relSnake}: Optional[Dict[str, Any]] = None\n`;
                }
            }
            for (const entry of compoundEntries) {
                content += `    ${entry.snakeKey}: Optional[Union['${entry.className}', Dict[str, Any]]] = None\n`;
            }
            content += '\n';
            // OrderByInput
            content += `@dataclass\nclass ${name}OrderByInput:\n    """Type-safe ORDER BY for ${name} queries. Value: 'asc', 'desc', or SortOrderInput."""\n`;
            for (const f of model.fields) {
                content += `    ${this.toSnakeCase(f.name)}: Optional[Union[str, SortOrderInput, Dict[str, Any]]] = None\n`;
            }
            content += '\n';
            // CreateInput / UpdateInput describe writes; a view has none.
            if (!model.isView) {
                const requiredFields = model.fields.filter(f => !f.isId && !f.isOptional && !f.hasDefault);
                const optionalFields = model.fields.filter(f => !f.isId && (f.isOptional || f.hasDefault));
                const createNames = new Set(model.fields.filter(f => !f.isId).map(f => this.toSnakeCase(f.name)));
                content += `@dataclass\nclass ${name}CreateInput:\n    """Typed data for creating a new ${name} record."""\n`;
                for (const f of requiredFields) {
                    content += `    ${this.toSnakeCase(f.name)}: ${this.mapPyType(f)}\n`;
                }
                for (const f of optionalFields) {
                    content += `    ${this.toSnakeCase(f.name)}: Optional[${this.mapPyType(f)}] = None\n`;
                }
                let hasCreateRel = false;
                for (const rel of model.relations) {
                    const relSnake = this.toSnakeCase(rel.name);
                    if (createNames.has(relSnake))
                        continue;
                    createNames.add(relSnake);
                    content += `    ${relSnake}: Optional[Dict[str, Any]] = None\n`;
                    hasCreateRel = true;
                }
                if (requiredFields.length === 0 && optionalFields.length === 0 && !hasCreateRel)
                    content += '    pass\n';
                content += '\n';
                const updateFields = model.fields.filter(f => !f.isId);
                const updateNames = new Set(updateFields.map(f => this.toSnakeCase(f.name)));
                content += `@dataclass\nclass ${name}UpdateInput:\n    """Typed data for updating an existing ${name} record."""\n`;
                for (const f of updateFields) {
                    content += `    ${this.toSnakeCase(f.name)}: Optional[${this.mapPyType(f)}] = None\n`;
                }
                let hasUpdateRel = false;
                for (const rel of model.relations) {
                    const relSnake = this.toSnakeCase(rel.name);
                    if (updateNames.has(relSnake))
                        continue;
                    updateNames.add(relSnake);
                    content += `    ${relSnake}: Optional[Dict[str, Any]] = None\n`;
                    hasUpdateRel = true;
                }
                if (updateFields.length === 0 && !hasUpdateRel)
                    content += '    pass\n';
                content += '\n';
            }
            // Omit
            content += `@dataclass\nclass ${name}Omit:\n    """Type-safe scalar field exclusion for ${name} queries."""\n`;
            for (const f of model.fields) {
                content += `    ${this.toSnakeCase(f.name)}: Optional[bool] = None\n`;
            }
            if (model.fields.length === 0)
                content += '    pass\n';
            content += '\n';
            // Include
            content += `@dataclass\nclass ${name}Include:\n    """Type-safe eager relation loading and relation counts for ${name} queries."""\n`;
            content += `    _an5_include: ClassVar[bool] = True\n`;
            const includeFieldNames = new Set(['_count']);
            for (const rel of model.relations) {
                const relSnake = this.toSnakeCase(rel.name);
                if (includeFieldNames.has(relSnake))
                    continue;
                includeFieldNames.add(relSnake);
                const targetName = this.capitalize(rel.type);
                content += `    ${relSnake}: Optional[Union[bool, '${targetName}FindManyArgs', '${targetName}Include', Dict[str, Any]]] = None\n`;
            }
            content += `    _count: Optional[Union[bool, Dict[str, Any]]] = None\n\n`;
            // FindManyArgs
            content += `@dataclass\nclass ${name}FindManyArgs:\n    """ORM-style args for ${name}.find_many()."""\n`;
            content += `    where: Optional[${name}WhereInput] = None\n`;
            content += `    order_by: Optional[Union[${name}OrderByInput, List[${name}OrderByInput], Dict[str, Any], List[Dict[str, Any]]]] = None\n`;
            content += `    cursor: Optional[${name}WhereInput] = None\n`;
            content += `    take: Optional[int] = None\n`;
            content += `    skip: int = 0\n`;
            content += `    distinct: Optional[Union[str, List[str]]] = None\n`;
            content += `    select: Optional[Union[List[str], Dict[str, Any]]] = None\n`;
            content += `    omit: Optional[Union['${name}Omit', Dict[str, Any]]] = None\n`;
            content += `    include: Optional[Union['${name}Include', Dict[str, Any]]] = None\n\n`;
            // FindFirstArgs
            content += `@dataclass\nclass ${name}FindFirstArgs:\n    """ORM-style args for ${name}.find_first()."""\n`;
            content += `    where: Optional[${name}WhereInput] = None\n`;
            content += `    order_by: Optional[Union[${name}OrderByInput, List[${name}OrderByInput], Dict[str, Any], List[Dict[str, Any]]]] = None\n`;
            content += `    cursor: Optional[${name}WhereInput] = None\n`;
            content += `    skip: int = 0\n`;
            content += `    distinct: Optional[Union[str, List[str]]] = None\n`;
            content += `    select: Optional[Union[List[str], Dict[str, Any]]] = None\n`;
            content += `    omit: Optional[Union['${name}Omit', Dict[str, Any]]] = None\n`;
            content += `    include: Optional[Union['${name}Include', Dict[str, Any]]] = None\n\n`;
            // FindUniqueArgs
            content += `@dataclass\nclass ${name}FindUniqueArgs:\n    """ORM-style args for ${name}.find_unique()."""\n`;
            content += `    where: Optional[${name}WhereInput] = None\n`;
            content += `    select: Optional[Union[List[str], Dict[str, Any]]] = None\n`;
            content += `    omit: Optional[Union['${name}Omit', Dict[str, Any]]] = None\n`;
            content += `    include: Optional[Union['${name}Include', Dict[str, Any]]] = None\n\n`;
            if (!model.isView) {
                content += `@dataclass\nclass ${name}CreateManyAndReturnArgs:\n    """ORM-style args for ${name}.create_many_and_return()."""\n`;
                content += `    data: List[Union[${name}CreateInput, Dict[str, Any]]] = field(default_factory=list)\n`;
                content += `    skip_duplicates: bool = False\n`;
                content += `    select: Optional[Union[List[str], Dict[str, Any]]] = None\n`;
                content += `    omit: Optional[Union['${name}Omit', Dict[str, Any]]] = None\n`;
                content += `    include: Optional[Union['${name}Include', Dict[str, Any]]] = None\n\n`;
                content += `@dataclass\nclass ${name}UpdateManyAndReturnArgs:\n    """ORM-style args for ${name}.update_many_and_return()."""\n`;
                content += `    where: Optional[${name}WhereInput] = None\n`;
                content += `    data: Optional[Union[${name}UpdateInput, Dict[str, Any]]] = None\n`;
                content += `    select: Optional[Union[List[str], Dict[str, Any]]] = None\n`;
                content += `    omit: Optional[Union['${name}Omit', Dict[str, Any]]] = None\n`;
                content += `    include: Optional[Union['${name}Include', Dict[str, Any]]] = None\n\n`;
            }
            // AggregateHavingInput
            content += `@dataclass\nclass ${name}AggregateHavingInput:\n    """Type-safe HAVING filter for ${name}.group_by() queries."""\n`;
            content += `    AND: Optional[Union['${name}AggregateHavingInput', List['${name}AggregateHavingInput']]] = None\n`;
            content += `    OR: Optional[List['${name}AggregateHavingInput']] = None\n`;
            content += `    NOT: Optional[Union['${name}AggregateHavingInput', List['${name}AggregateHavingInput']]] = None\n`;
            for (const f of model.fields) {
                const ft = this.getPyWhereFieldType(f);
                content += `    ${this.toSnakeCase(f.name)}: Optional[${ft}] = None\n`;
            }
            content += `    _count: Optional[Dict[str, Union[int, IntFilter, NumberFilter, Dict[str, Any]]]] = None\n`;
            content += `    _sum: Optional[Dict[str, Union[int, float, IntFilter, NumberFilter, Dict[str, Any]]]] = None\n`;
            content += `    _avg: Optional[Dict[str, Union[int, float, IntFilter, NumberFilter, Dict[str, Any]]]] = None\n`;
            content += `    _min: Optional[Dict[str, Any]] = None\n`;
            content += `    _max: Optional[Dict[str, Any]] = None\n\n`;
            // OrderByWithAggregationInput
            content += `@dataclass\nclass ${name}OrderByWithAggregationInput:\n    """Type-safe ORDER BY for ${name}.group_by() supporting grouped fields and aggregates."""\n`;
            for (const f of model.fields) {
                content += `    ${this.toSnakeCase(f.name)}: Optional[Union[str, SortOrderInput, Dict[str, Any]]] = None\n`;
            }
            content += `    _count: Optional[Union[str, SortOrderInput, Dict[str, Union[str, SortOrderInput]]]] = None\n`;
            content += `    _sum: Optional[Dict[str, Union[str, SortOrderInput]]] = None\n`;
            content += `    _avg: Optional[Dict[str, Union[str, SortOrderInput]]] = None\n`;
            content += `    _min: Optional[Dict[str, Union[str, SortOrderInput]]] = None\n`;
            content += `    _max: Optional[Dict[str, Union[str, SortOrderInput]]] = None\n\n`;
            // GroupByArgs
            content += `@dataclass\nclass ${name}GroupByArgs:\n    """ORM-style args for ${name}.group_by()."""\n`;
            content += `    by: Union[str, List[str]]\n`;
            content += `    where: Optional[${name}WhereInput] = None\n`;
            content += `    having: Optional[${name}AggregateHavingInput] = None\n`;
            content += `    order_by: Optional[Union[${name}OrderByWithAggregationInput, ${name}OrderByInput, List[Union[${name}OrderByWithAggregationInput, ${name}OrderByInput]], Dict[str, Any], List[Dict[str, Any]]]] = None\n`;
            content += `    skip: int = 0\n`;
            content += `    take: Optional[int] = None\n`;
            content += `    _count: Optional[Union[bool, str, List[str], Dict[str, bool]]] = None\n`;
            content += `    _sum: Optional[Union[str, List[str], Dict[str, bool]]] = None\n`;
            content += `    _avg: Optional[Union[str, List[str], Dict[str, bool]]] = None\n`;
            content += `    _min: Optional[Union[str, List[str], Dict[str, bool]]] = None\n`;
            content += `    _max: Optional[Union[str, List[str], Dict[str, bool]]] = None\n\n`;
        }
        fs_1.default.writeFileSync(path_1.default.join(outputDir, 'an5_orm_types.py'), content);
    }
    generateMetadata(models) {
        let pyContent = '# This file is auto-generated. Do not edit directly.\n\n';
        pyContent += `CONTRACT_VERSION = ${JSON.stringify(ir_1.AN5_CONTRACT_VERSION)}\n\n`;
        // 1. MODEL_TO_TABLE
        pyContent += 'MODEL_TO_TABLE = {\n';
        for (const model of models) {
            const props = this.getAllPropertyVariations(model.name);
            const fullTableName = (0, types_1.bracketedTableName)(model);
            for (const prop of props) {
                pyContent += `    "${prop}": "${fullTableName}",\n`;
            }
        }
        pyContent += '}\n\n';
        // 2. MODEL_DESCRIPTIONS
        pyContent += 'MODEL_DESCRIPTIONS = {\n';
        for (const model of models) {
            const props = this.getAllPropertyVariations(model.name);
            for (const prop of props) {
                pyContent += `    "${prop}": ${this.pyString(model.description)},\n`;
            }
        }
        pyContent += '}\n\n';
        // 3. MODEL_FIELDS
        pyContent += 'MODEL_FIELDS = {\n';
        for (const model of models) {
            const props = this.getAllPropertyVariations(model.name);
            const fieldsStr = this.formatFields(model);
            for (const prop of props) {
                pyContent += `    "${prop}": ${fieldsStr},\n`;
            }
        }
        pyContent += '}\n\n';
        // 4. RELATION_MAP
        pyContent += 'RELATION_MAP = {\n';
        for (const model of models) {
            const props = this.getAllPropertyVariations(model.name);
            let relationsContent = `{\n`;
            for (const rel of model.relations) {
                relationsContent += `        "${rel.name}": {\n`;
                relationsContent += `            "modelName": "${this.toCamelCase(rel.type)}",\n`;
                relationsContent += `            "relationType": "${rel.isArray ? 'many' : 'one'}",\n`;
                relationsContent += `            "foreignKey": "${rel.foreignKey || 'id'}",\n`;
                relationsContent += `            "localKey": "${rel.localKey || 'id'}"\n`;
                relationsContent += `        },\n`;
            }
            relationsContent += `    }`;
            for (const prop of props) {
                pyContent += `    "${prop}": ${relationsContent},\n`;
            }
        }
        pyContent += '}\n';
        fs_1.default.writeFileSync(this.outputPath, pyContent);
    }
    /**
     * The Python type for a field.
     *
     * From the declared type, so `DECIMAL` is a `float` and `BIGINT` stays an `int`:
     * both arrived as `number` before and took the integer branch.
     */
    mapPyType(field) {
        switch ((0, type_kinds_1.fieldKind)(field, this.provider)) {
            case 'int':
            case 'bigint': return 'int';
            case 'float': return 'float';
            case 'bool': return 'bool';
            case 'date': return 'datetime';
            case 'bytes': return 'bytes';
            case 'json': return 'Any';
            case 'vector': return 'List[float]';
            default: return 'str';
        }
    }
    generateModelFile(model, outputDir) {
        // Single-entity file like dotnet `${model.name}.cs` / typescript `${model.name}.ts`.
        // Contains the @dataclass entity + TypedDict row shapes for that model only.
        let content = '# This file is auto-generated. Do not edit directly.\n';
        content += 'from dataclasses import dataclass, field\n';
        content += 'from typing import Optional, List, Any, TypedDict\n';
        content += 'from datetime import datetime\n\n';
        if (model.description) {
            content += `"""${model.description}"""\n`;
        }
        content += `@dataclass\nclass ${model.name}:\n`;
        if (model.fields.length === 0 && model.relations.length === 0) {
            content += '    pass\n\n';
        }
        else {
            // Required fields first
            const required = model.fields.filter(f => !f.isOptional && !f.hasDefault);
            const optionals = model.fields.filter(f => f.isOptional || f.hasDefault);
            for (const f of required) {
                const pyType = this.mapPyType(f);
                const snakeName = this.toSnakeCase(f.name);
                content += `    ${snakeName}: ${pyType}\n`;
            }
            for (const f of optionals) {
                const pyType = this.mapPyType(f);
                const snakeName = this.toSnakeCase(f.name);
                content += `    ${snakeName}: Optional[${pyType}] = None\n`;
            }
            // Relations
            for (const rel of model.relations) {
                const relName = this.toSnakeCase(rel.name);
                if (rel.isArray) {
                    content += `    ${relName}: List[Any] = field(default_factory=list)\n`;
                }
                else {
                    content += `    ${relName}: Optional[Any] = None\n`;
                }
            }
            content += '\n';
            // TypedDict row shape: mirrors what the runtime actually returns
            // (plain dicts), so `AdapterTableClient["<Model>Row"]` delegates
            // type-check. All table columns are guaranteed keys in fetched rows
            // (nullable columns take Optional[...] values); relations stay
            // optional keys (total=False) because they are only present when
            // joined/included.
            content += `class _${model.name}Required(TypedDict):\n`;
            content += `    """Required keys of a ${model.name} row."""\n`;
            if (model.fields.length === 0) {
                content += '    pass\n';
            }
            for (const f of model.fields) {
                const pyType = f.isOptional ? `Optional[${this.mapPyType(f)}]` : this.mapPyType(f);
                content += `    ${this.toSnakeCase(f.name)}: ${pyType}\n`;
            }
            content += `\nclass ${model.name}Row(_${model.name}Required, total=False):\n`;
            content += `    """Row shape returned for ${model.name} queries."""\n`;
            if (model.relations.length === 0) {
                content += '    pass\n';
            }
            for (const rel of model.relations) {
                const relName = this.toSnakeCase(rel.name);
                content += rel.isArray ? `    ${relName}: List[Any]\n` : `    ${relName}: Any\n`;
            }
            content += '\n';
        }
        fs_1.default.writeFileSync(path_1.default.join(outputDir, `${model.name}.py`), content);
    }
    generateModelsIndex(models, outputDir) {
        // Backward-compat aggregator: `from an5_models import User` keeps working.
        // New code can also import directly: `from .User import User, UserRow`.
        // Supports both package-relative (`python -m`) and top-level (`sys.path`
        // pointing at the output dir) imports via try/except fallback.
        let content = '# This file is auto-generated. Do not edit directly.\n';
        content += '"""Backward-compat aggregator re-exporting per-model entity files."""\n';
        for (const model of models) {
            content += `try:\n`;
            content += `    from .${model.name} import ${model.name}, ${model.name}Row, _${model.name}Required\n`;
            content += `except ImportError:\n`;
            content += `    from ${model.name} import ${model.name}, ${model.name}Row, _${model.name}Required\n`;
        }
        if (models.length > 0) {
            content += '\n__all__ = [\n';
            for (const model of models) {
                content += `    "${model.name}", "${model.name}Row", "_${model.name}Required",\n`;
            }
            content += ']\n';
        }
        else {
            content += '\n__all__ = []\n';
        }
        fs_1.default.writeFileSync(path_1.default.join(outputDir, 'an5_models.py'), content);
    }
    generateClient(models, outputDir) {
        let content = '# This file is auto-generated. Do not edit directly.\n';
        content += 'import os\n';
        content += 'from typing import Dict, List, Optional, Any, Callable, TYPE_CHECKING\n\n';
        // Runtime adapter comes from the `an5-adapters` PyPI package
        // (module `an5_adapter`). There is no local adapter file in the
        // generated output dir, so no relative-import fallback here — a
        // relative fallback would be unresolvable and trip Pylance
        // `reportMissingImports` on every generated client.
        content += 'from an5_adapter import An5Adapter, AdapterTableClient, ViewClient, create_an5_adapter, set_adapter_metadata, An5DatabaseError, An5NotFoundError\n\n';
        const metadataModule = this.metadataModule();
        content += 'try:\n';
        content += `    from .${metadataModule} import CONTRACT_VERSION, MODEL_TO_TABLE, MODEL_FIELDS, RELATION_MAP\n`;
        content += 'except ImportError:\n';
        content += `    from ${metadataModule} import CONTRACT_VERSION, MODEL_TO_TABLE, MODEL_FIELDS, RELATION_MAP\n\n`;
        if (models.length > 0) {
            content += 'if TYPE_CHECKING:\n';
            for (const m of models) {
                content += '    try:\n';
                content += `        from .${m.name} import ${m.name}Row\n`;
                content += '    except ImportError:\n';
                content += `        from .an5_models import ${m.name}Row  # fallback aggregator\n`;
            }
            content += '\n';
        }
        content += 'class An5Client:\n';
        content += '    """AN5 Python ORM Client - type-safe database access.\n\n';
        content += '    Accepts both schema field names (`createdAt`) and snake_case aliases (`created_at`),\n';
        content += '    as well as typed filter/input dataclasses from `an5_orm_types`.\n\n';
        content += '    Usage:\n';
        content += '        db = An5Client()\n';
        content += '        users = db.user.find_many(where={"name": {"contains": "John"}}, order_by={"created_at": "asc"}, take=10)\n';
        content += '        user  = db.user.find_first(where={"id": "abc"})\n';
        content += '        new   = db.user.create(data={"name": "Alice", "email": "alice@example.com"})\n';
        content += '    """\n';
        content += '    def __init__(\n';
        content += '        self,\n';
        content += '        connection_string: Optional[str] = None,\n';
        content += '        sqlite_vec: Optional[str] = None,\n';
        content += '        vector_strategy: Optional[str] = None,\n';
        content += '        pool_min: int = 1,\n';
        content += '        pool_max: int = 10,\n';
        content += '        connection_timeout: Optional[int] = None,\n';
        content += '    ):\n';
        content += '        conn_str = (connection_string or \n';
        content += '                    os.getenv("DATABASE_URL") or \n';
        content += '                    "Server=localhost;Database=master;Trusted_Connection=True;TrustServerCertificate=True;")\n';
        content += '        set_adapter_metadata({"contract_version": CONTRACT_VERSION, "model_to_table": MODEL_TO_TABLE, "model_fields": MODEL_FIELDS, "relation_map": RELATION_MAP})\n';
        content += '        adapter_kwargs: Dict[str, Any] = {}\n';
        content += '        if sqlite_vec is not None:\n';
        content += '            adapter_kwargs["sqlite_vec"] = sqlite_vec\n';
        content += '        if vector_strategy is not None:\n';
        content += '            adapter_kwargs["vector_strategy"] = vector_strategy\n';
        content += '        if pool_min != 1:\n';
        content += '            adapter_kwargs["pool_min"] = pool_min\n';
        content += '        if pool_max != 10:\n';
        content += '            adapter_kwargs["pool_max"] = pool_max\n';
        content += '        if connection_timeout is not None:\n';
        content += '            adapter_kwargs["connection_timeout"] = connection_timeout\n';
        content += '        self.adapter: An5Adapter = create_an5_adapter(conn_str, **adapter_kwargs)\n\n';
        for (const model of models) {
            const propName = this.toSnakeCase(model.name) + 's';
            const singleName = this.toSnakeCase(model.name);
            if (model.isView) {
                // The adapter's ViewClient refuses writes; assigning it here is what makes
                // `db.activeUsers.update(...)` fail with the read-only message instead of
                // reaching the database as a table write.
                content += `        client = self.adapter.view("${model.name}")\n`;
                content += `        self.${model.name}: ViewClient = client\n`;
                content += `        self.${model.name}s: ViewClient = client\n`;
                content += `        self.${singleName}: ViewClient = client\n`;
                content += `        self.${propName}: ViewClient = client\n`;
                continue;
            }
            content += `        client = AdapterTableClient(self.adapter, "${model.name}")\n`;
            content += `        self.${model.name}: AdapterTableClient["${model.name}Row"] = client\n`;
            content += `        self.${model.name}s: AdapterTableClient["${model.name}Row"] = client\n`;
            content += `        self.${singleName}: AdapterTableClient["${model.name}Row"] = client\n`;
            content += `        self.${propName}: AdapterTableClient["${model.name}Row"] = client\n`;
        }
        content += '\n';
        content += '    def __getattr__(self, name: str) -> AdapterTableClient[Any]:\n';
        content += '        return self.adapter.table(name)\n\n';
        content += '    def view(self, name: str) -> ViewClient:\n';
        content += '        return self.adapter.view(name)\n\n';
        content += '    def close(self) -> None:\n';
        content += '        self.adapter.close()\n\n';
        content += '    def __enter__(self) -> \'An5Client\':\n';
        content += '        return self\n\n';
        content += '    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:\n';
        content += '        self.close()\n\n';
        content += '    def use(self, middleware: Callable[[Dict[str, Any]], Any]) -> \'An5Client\':\n';
        content += '        self.adapter.use(middleware)\n';
        content += '        return self\n\n';
        content += '    def on(self, event: str, callback: Callable[..., Any]) -> \'An5Client\':\n';
        content += '        self.adapter.on(event, callback)\n';
        content += '        return self\n\n';
        content += '    def off(self, event: str, callback: Callable[..., Any]) -> \'An5Client\':\n';
        content += '        self.adapter.off(event, callback)\n';
        content += '        return self\n\n';
        content += '    def emit(self, event: str, *args: Any) -> None:\n';
        content += '        self.adapter.emit(event, *args)\n\n';
        content += '    def query_raw(self, sql: str, *params) -> List[Dict]:\n';
        content += '        return self.adapter.query_raw(sql, *params)\n\n';
        content += '    def execute_raw(self, sql: str, *params) -> int:\n';
        content += '        return self.adapter.execute_raw(sql, *params)\n\n';
        content += '    def transaction(\n';
        content += '        self,\n';
        content += '        fn: Callable,\n';
        content += '        isolation_level: Optional[str] = None,\n';
        content += '        timeout: Optional[float] = None,\n';
        content += '    ) -> Any:\n';
        content += '        return self.adapter.transaction(fn, isolation_level=isolation_level, timeout=timeout)\n\n';
        content += '    @property\n';
        content += '    def vector_store_only(self) -> bool:\n';
        content += '        return self.adapter.vector_store_only\n\n';
        content += '    def vector_store(self) -> Any:\n';
        content += '        return self.adapter.vector_store()\n\n';
        content += '    def set_vector_store(self, store: Any) -> None:\n';
        content += '        self.adapter.set_vector_store(store)\n\n';
        content += '    def vector_health(self) -> Dict[str, Any]:\n';
        content += '        return self.adapter.vector_health()\n\n';
        content += '    def list_vector_collections(self) -> List[str]:\n';
        content += '        return self.adapter.list_vector_collections()\n';
        fs_1.default.writeFileSync(path_1.default.join(outputDir, 'an5_client.py'), content);
    }
    generateInit(models, outputDir) {
        let content = '# This file is auto-generated. Do not edit directly.\n';
        content += `from .${this.metadataModule()} import MODEL_TO_TABLE, MODEL_DESCRIPTIONS, MODEL_FIELDS, RELATION_MAP\n`;
        content += 'from .an5_models import *\n';
        content += 'from .an5_orm_types import (\n';
        content += '    StringFilter, IntFilter, NumberFilter, BoolFilter, DateTimeFilter, SortOrderInput,\n';
        for (const m of models) {
            const name = this.capitalize(m.name);
            const compoundNames = this.getCompoundUniqueEntries(m).map(e => `${e.className}, `).join('');
            content += `    ${compoundNames}${name}WhereInput, ${name}OrderByInput, ${name}OrderByWithAggregationInput,\n`;
            if (!m.isView) {
                content += `    ${name}CreateInput, ${name}UpdateInput,\n`;
                content += `    ${name}CreateManyAndReturnArgs, ${name}UpdateManyAndReturnArgs,\n`;
            }
            content += `    ${name}AggregateHavingInput, ${name}GroupByArgs,\n`;
            content += `    ${name}Omit, ${name}Include, ${name}FindManyArgs, ${name}FindFirstArgs, ${name}FindUniqueArgs,\n`;
        }
        content += ')\n';
        content += 'from .an5_client import An5Client, An5DatabaseError, An5NotFoundError\n\n';
        content += '__all__ = [\n';
        content += '    "MODEL_TO_TABLE",\n';
        content += '    "MODEL_DESCRIPTIONS",\n';
        content += '    "MODEL_FIELDS",\n';
        content += '    "RELATION_MAP",\n';
        content += '    "An5Client",\n';
        content += '    "An5DatabaseError",\n';
        content += '    "An5NotFoundError",\n';
        content += '    "StringFilter", "IntFilter", "NumberFilter", "BoolFilter", "DateTimeFilter", "SortOrderInput",\n';
        for (const m of models) {
            const name = this.capitalize(m.name);
            const compoundQuoted = this.getCompoundUniqueEntries(m).map(e => `"${e.className}", `).join('');
            content += `    "${m.name}",\n`;
            content += `    ${compoundQuoted}"${name}WhereInput", "${name}OrderByInput", "${name}OrderByWithAggregationInput",\n`;
            if (!m.isView) {
                content += `    "${name}CreateInput", "${name}UpdateInput",\n`;
                content += `    "${name}CreateManyAndReturnArgs", "${name}UpdateManyAndReturnArgs",\n`;
            }
            content += `    "${name}AggregateHavingInput", "${name}GroupByArgs",\n`;
            content += `    "${name}Omit", "${name}Include", "${name}FindManyArgs", "${name}FindFirstArgs", "${name}FindUniqueArgs",\n`;
        }
        content += ']\n';
        fs_1.default.writeFileSync(path_1.default.join(outputDir, '__init__.py'), content);
    }
    getAllPropertyVariations(modelName) {
        const variations = new Set();
        variations.add(this.toCamelCase(modelName));
        variations.add(this.toSnakeCase(modelName));
        const acronyms = ['LLM', 'AI', 'MCP', 'IT', 'QC', 'HR', 'MR', 'WH', 'SSIS', 'API', 'URL', 'ID', 'JSON'];
        for (const acronym of acronyms) {
            if (modelName.startsWith(acronym)) {
                variations.add(acronym.toLowerCase() + modelName.slice(acronym.length));
                variations.add(acronym[0].toLowerCase() + acronym.slice(1) + modelName.slice(acronym.length));
                variations.add(this.toSnakeCase(acronym.toLowerCase() + modelName.slice(acronym.length)));
            }
        }
        return Array.from(variations);
    }
    formatFields(model) {
        if (model.fields.length === 0)
            return '[]';
        const fields = model.fields.map(f => {
            return `        { "name": "${f.name}", "type": "${f.type}${f.isOptional ? '?' : ''}", "sql": "${f.sqlType}", "isOptional": ${f.isOptional ? 'True' : 'False'}, "hasDefault": ${f.hasDefault ? 'True' : 'False'}, "isId": ${f.isId ? 'True' : 'False'}, "description": ${this.pyString(f.description)} }`;
        });
        return `[\n${fields.join(',\n')}\n    ]`;
    }
    pyString(value) {
        return value ? JSON.stringify(value) : 'None';
    }
    toCamelCase(str) {
        if (!str)
            return '';
        return str[0].toLowerCase() + str.slice(1);
    }
    toSnakeCase(str) {
        if (!str)
            return '';
        return str
            .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
            .replace(/([a-z\d])([A-Z])/g, '$1_$2')
            .toLowerCase();
    }
    capitalize(str) {
        if (!str)
            return '';
        return str[0].toUpperCase() + str.slice(1);
    }
}
exports.PythonGenerator = PythonGenerator;
