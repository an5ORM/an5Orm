"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.CodeGenerator = void 0;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
/**
 * Types `resolveFieldType` can return that the SQL keyword table in
 * `normalizeType` does not cover. Kept explicit so a new resolver output is a
 * deliberate addition rather than silently becoming `any`.
 */
const RESOLVED_TS_TYPES = new Set(['Buffer', 'number | bigint', 'number[] | string']);
class CodeGenerator {
    constructor(outputDir) {
        this.outputDir = outputDir;
        if (!fs_1.default.existsSync(this.outputDir)) {
            fs_1.default.mkdirSync(this.outputDir, { recursive: true });
        }
    }
    generate(models) {
        this.generateBaseTs();
        for (const model of models) {
            this.generateModelFile(model);
        }
        this.generateIndexTs(models);
    }
    generateBaseTs() {
        const baseTs = `
import { An5ClientKnownRequestError as An5KnownError } from "@an5/orm";

export namespace An5 {
  export const An5ClientKnownRequestError: typeof An5KnownError = An5KnownError;
  export type An5ClientKnownRequestError = An5KnownError;
  export type SortOrder = 'asc' | 'desc';
  export type NullsOrder = 'first' | 'last';
  export type SortOrderInput = { sort: SortOrder; nulls?: NullsOrder; };
  export type QueryMode = 'default' | 'insensitive';
  export type StringFilter = { equals?: string; in?: string[]; notIn?: string[]; lt?: string; lte?: string; gt?: string; gte?: string; contains?: string; startsWith?: string; endsWith?: string; not?: string | StringFilter; mode?: QueryMode; };
  export type StringNullableFilter = { equals?: string | null; in?: (string | null)[]; notIn?: (string | null)[]; lt?: string; lte?: string; gt?: string; gte?: string; contains?: string; startsWith?: string; endsWith?: string; not?: string | StringNullableFilter | null; mode?: QueryMode; };
  export type ListRelationFilter<T> = { some?: T; none?: T; every?: T; };
  export type RelationFilter<T> = { is?: T | null; isNot?: T | null; };
  export type NumberFilter = { equals?: number; in?: number[]; notIn?: number[]; lt?: number; lte?: number; gt?: number; gte?: number; not?: number | NumberFilter; };
  export type IntFieldUpdateOperationsInput = { set?: number; increment?: number; decrement?: number; multiply?: number; divide?: number; };
  export type FloatFieldUpdateOperationsInput = { set?: number; increment?: number; decrement?: number; multiply?: number; divide?: number; };
  export type NumberNullableFilter = { equals?: number | null; in?: (number | null)[]; notIn?: (number | null)[]; lt?: number; lte?: number; gt?: number; gte?: number; not?: number | NumberNullableFilter | null; };
  export type BooleanFilter = { equals?: boolean; not?: boolean | BooleanFilter; };
  export type BooleanNullableFilter = { equals?: boolean | null; not?: boolean | BooleanNullableFilter | null; };
  export type DateTimeFilter = { equals?: Date | string; in?: (Date | string)[]; notIn?: (Date | string)[]; lt?: Date | string; lte?: Date | string; gt?: Date | string; gte?: Date | string; not?: Date | string | DateTimeFilter; };
  export type DateTimeNullableFilter = { equals?: Date | string | null; in?: ((Date | string) | null)[]; notIn?: ((Date | string) | null)[]; lt?: Date | string; lte?: Date | string; gt?: Date | string; gte?: Date | string; not?: Date | string | DateTimeNullableFilter | null; };
  export type TransactionIsolationLevel = 'ReadUncommitted' | 'ReadCommitted' | 'RepeatableRead' | 'Serializable' | 'Snapshot';
  export type TransactionOptions = { isolationLevel?: TransactionIsolationLevel; timeout?: number; };
  export type An5MiddlewareParams = { model?: string; action: string; args: any; run: (args?: any) => Promise<any>; };
  export type An5Middleware = (params: An5MiddlewareParams) => Promise<any>;
  export type An5QueryEvent = { timestamp: Date; query: string; params?: Record<string, any>; duration: number; dialect: string; };
  export type An5ErrorEvent = { timestamp: Date; query: string; params?: Record<string, any>; duration: number; dialect: string; error: Error; message: string; };
}

export interface TableClient<T, WhereInput = any, _Select = any, Include = any, CreateInput = any, UpdateInput = any, FindManyArgs = any, FindFirstArgs = any, FindUniqueArgs = any, CreateArgs = any, UpdateArgs = any, UpsertArgs = any, DeleteArgs = any, AggregateArgs = any, GroupByArgs = any, CreateManyArgs = { data: CreateInput[]; skipDuplicates?: boolean; }, CreateManyAndReturnArgs = { data: CreateInput[]; skipDuplicates?: boolean; include?: Include; select?: _Select; omit?: any; }, UpdateManyArgs = { where?: WhereInput; data: UpdateInput; }, UpdateManyAndReturnArgs = { where?: WhereInput; data: UpdateInput; include?: Include; select?: _Select; omit?: any; }> {
  findMany(args?: FindManyArgs): Promise<T[]>;
  vectorSearch(args: {
    vector?: number[];
    text?: string;
    take?: number;
    where?: WhereInput;
    include?: Include;
    vectorField?: string;
    distanceMetric?: 'cosine' | 'euclidean' | 'dot';
    vectorElementType?: 'float32' | 'float16' | 'uint8';
    vectorStrategy?: 'auto' | 'sqlite-vec' | 'udf' | 'sql' | 'memory';
    collection?: string;
    namespace?: string;
    efSearch?: number;
    maxDistance?: number;
    includeText?: boolean;
    rerank?: boolean;
    rerankingMethod?: string;
    rerankLambda?: number;
    rerankWeights?: Record<string, number>;
    alpha?: number;
    rrfK?: number;
  }): Promise<(T & { distance: number })[]>;
  indexVectors(args?: {
    vectorField?: string;
    textField?: string;
    where?: WhereInput;
    take?: number;
    batchSize?: number;
    collection?: string;
    namespace?: string;
    upsert?: boolean;
  }): Promise<{ indexed: number }>;
  findFirst(args?: FindFirstArgs): Promise<T | null>;
  findFirstOrThrow(args?: FindFirstArgs): Promise<T>;
  findUnique(args?: FindUniqueArgs): Promise<T | null>;
  findUniqueOrThrow(args: FindUniqueArgs): Promise<T>;
  count(args?: { where?: WhereInput; }): Promise<number>;
  create(args: CreateArgs): Promise<T>;
  createMany(args: CreateManyArgs): Promise<{ count: number }>;
  createManyAndReturn(args: CreateManyAndReturnArgs): Promise<T[]>;
  update(args: UpdateArgs): Promise<T>;
  updateMany(args: UpdateManyArgs): Promise<{ count: number }>;
  updateManyAndReturn(args: UpdateManyAndReturnArgs): Promise<T[]>;
  delete(args: DeleteArgs): Promise<T>;
  deleteMany(args?: { where?: WhereInput; }): Promise<{ count: number }>;
  aggregate(args: AggregateArgs): Promise<any>;
  groupBy(args: GroupByArgs): Promise<any[]>;
  upsert(args: UpsertArgs): Promise<T>;
}

/**
 * A read-only client for a view block.
 *
 * The same query surface as TableClient without any write method, matching the
 * runtime ViewClient in @an5/adapters.
 */
export interface ViewClient<T, WhereInput = any, _Select = any, Include = any, FindManyArgs = any, FindFirstArgs = any, FindUniqueArgs = any, AggregateArgs = any, GroupByArgs = any> {
  findMany(args?: FindManyArgs): Promise<T[]>;
  vectorSearch(args: {
    vector?: number[];
    text?: string;
    take?: number;
    where?: WhereInput;
    include?: Include;
    vectorField?: string;
    distanceMetric?: 'cosine' | 'euclidean' | 'dot';
    vectorElementType?: 'float32' | 'float16' | 'uint8';
    vectorStrategy?: 'auto' | 'sqlite-vec' | 'udf' | 'sql' | 'memory';
    collection?: string;
    namespace?: string;
    efSearch?: number;
    maxDistance?: number;
    includeText?: boolean;
    rerank?: boolean;
    rerankingMethod?: string;
    rerankLambda?: number;
    rerankWeights?: Record<string, number>;
    alpha?: number;
    rrfK?: number;
  }): Promise<(T & { distance: number })[]>;
  findFirst(args?: FindFirstArgs): Promise<T | null>;
  findFirstOrThrow(args?: FindFirstArgs): Promise<T>;
  findUnique(args?: FindUniqueArgs): Promise<T | null>;
  findUniqueOrThrow(args: FindUniqueArgs): Promise<T>;
  count(args?: { where?: WhereInput; }): Promise<number>;
  aggregate(args: AggregateArgs): Promise<any>;
  groupBy(args: GroupByArgs): Promise<any[]>;
}
`;
        fs_1.default.writeFileSync(path_1.default.join(this.outputDir, 'base.ts'), baseTs);
    }
    generateModelFile(model) {
        let content = `import { An5, ${model.isView ? 'ViewClient' : 'TableClient'} } from './base';\n`;
        const relModels = [...new Set(model.relations.map(r => r.type))];
        for (const relModel of relModels) {
            if (relModel !== model.name) {
                content += `import { ${relModel}, ${relModel}WhereInput, ${relModel}FindManyArgs, ${relModel}CreateInput, ${relModel}UpdateInput } from './${relModel}';\n`;
            }
        }
        content += `\nexport interface ${model.name} {\n`;
        for (const field of model.fields) {
            content += `  ${field.name}: ${this.normalizeType(field.type)}${field.isOptional ? ' | null' : ''};\n`;
        }
        for (const rel of model.relations) {
            content += `  ${rel.name}?: ${rel.type}${rel.isArray ? '[]' : ''}${rel.isOptional ? ' | null' : ''};\n`;
        }
        if (model.relations.length > 0) {
            content += `  _count?: { ${model.relations.map(r => `${r.name}: number`).join('; ')} };\n`;
        }
        content += `}\n\n`;
        content += `export type ${model.name}WhereInput = {\n`;
        content += `  AND?: ${model.name}WhereInput | ${model.name}WhereInput[];\n`;
        content += `  OR?: ${model.name}WhereInput[];\n`;
        content += `  NOT?: ${model.name}WhereInput | ${model.name}WhereInput[];\n`;
        for (const field of model.fields) {
            const filter = this.getFieldFilterType(field);
            content += `  ${field.name}?: ${this.inputType(field.type)} | ${filter}${field.isOptional ? ' | null' : ''};\n`;
        }
        for (const rel of model.relations) {
            if (rel.isArray) {
                content += `  ${rel.name}?: An5.ListRelationFilter<${rel.type}WhereInput>;\n`;
            }
            else {
                content += `  ${rel.name}?: An5.RelationFilter<${rel.type}WhereInput>;\n`;
            }
        }
        if (model.compoundUniques) {
            for (const compound of model.compoundUniques) {
                const keyName = compound.join('_');
                const memberTypes = compound.map((f) => {
                    const mf = model.fields.find(field => field.name === f);
                    const base = mf ? this.inputType(mf.type) : 'any';
                    return `${f}: ${mf?.isOptional ? `${base} | null` : base}`;
                }).join('; ');
                content += `  ${keyName}?: { ${memberTypes} };\n`;
            }
        }
        content += `};\n\n`;
        const selectFields = model.fields.map(f => `${f.name}?: boolean`);
        const selectRels = model.relations.map(r => `${r.name}?: boolean | ${r.type}FindManyArgs`);
        const countEntries = model.relations.map(r => `${r.name}?: boolean | { where?: ${r.type}WhereInput }`).join('; ');
        const countType = `_count?: boolean | { select?: { ${countEntries} } } | { ${countEntries} }`;
        if (model.relations.length > 0) {
            selectRels.push(countType);
        }
        content += `export type ${model.name}Select = { ${[...selectFields, ...selectRels].join('; ')}${[...selectFields, ...selectRels].length > 0 ? ';' : ''} };\n`;
        const includeRels = model.relations.map(r => `${r.name}?: boolean | ${r.type}FindManyArgs`);
        if (model.relations.length > 0) {
            includeRels.push(countType);
        }
        content += `export type ${model.name}Include = { ${includeRels.join('; ')}${includeRels.length > 0 ? ';' : ''} };\n`;
        if (!model.isView) {
            content += `export type ${model.name}CreateInput = { ${model.fields.map(f => `${f.name}${f.isOptional || f.hasDefault ? '?' : ''}: ${this.inputType(f.type)}${f.isOptional ? ' | null' : ''}`).join('; ')}; ${model.relations.map(r => `${r.name}?: { create?: ${r.type}CreateInput | ${r.type}CreateInput[]; connect?: ${r.type}WhereInput | ${r.type}WhereInput[]; connectOrCreate?: { where: ${r.type}WhereInput; create: ${r.type}CreateInput; } | { where: ${r.type}WhereInput; create: ${r.type}CreateInput; }[]; }`).join('; ')} };\n`;
            content += `export type ${model.name}UpdateInput = { ${model.fields.filter(f => !f.isId).map(f => `${f.name}?: ${f.type === 'number' ? 'number | An5.IntFieldUpdateOperationsInput' : this.inputType(f.type)}${f.isOptional ? ' | null' : ''}`).join('; ')}; ${model.relations.map(r => `${r.name}?: { create?: ${r.type}CreateInput | ${r.type}CreateInput[]; connect?: ${r.type}WhereInput | ${r.type}WhereInput[]; connectOrCreate?: { where: ${r.type}WhereInput; create: ${r.type}CreateInput; } | { where: ${r.type}WhereInput; create: ${r.type}CreateInput; }[]; set?: ${r.type}WhereInput | ${r.type}WhereInput[] | null; disconnect?: boolean | ${r.type}WhereInput | ${r.type}WhereInput[]; delete?: boolean | ${r.type}WhereInput | ${r.type}WhereInput[]; deleteMany?: ${r.type}WhereInput | ${r.type}WhereInput[]; update?: ${r.isArray ? `{ where: ${r.type}WhereInput; data: ${r.type}UpdateInput; } | { where: ${r.type}WhereInput; data: ${r.type}UpdateInput; }[]` : `${r.type}UpdateInput | { where?: ${r.type}WhereInput; data: ${r.type}UpdateInput; }`}; updateMany?: { where?: ${r.type}WhereInput; data: ${r.type}UpdateInput; } | { where?: ${r.type}WhereInput; data: ${r.type}UpdateInput; }[]; upsert?: ${r.isArray ? `{ where: ${r.type}WhereInput; create: ${r.type}CreateInput; update: ${r.type}UpdateInput; } | { where: ${r.type}WhereInput; create: ${r.type}CreateInput; update: ${r.type}UpdateInput; }[]` : `{ where?: ${r.type}WhereInput; create: ${r.type}CreateInput; update: ${r.type}UpdateInput; }`}; }`).join('; ')} };\n`;
        }
        content += `export type ${model.name}ScalarFieldEnum = ${model.fields.map(f => `'${f.name}'`).join(' | ') || 'never'};\n`;
        content += `export type ${model.name}Omit = { ${model.fields.map(f => `${f.name}?: boolean`).join('; ')}${model.fields.length > 0 ? ';' : ''} };\n`;
        content += `export type ${model.name}OrderByInput = { ${model.fields.map(f => `${f.name}?: ${f.isOptional ? 'An5.SortOrder | An5.SortOrderInput' : 'An5.SortOrder'}`).join('; ')} };\n`;
        const sortValueType = 'An5.SortOrder | An5.SortOrderInput';
        const numericAggSortFields = model.fields.filter(f => this.normalizeType(f.type) === 'number').map(f => `${f.name}?: ${sortValueType}`).join('; ');
        const allAggSortFields = model.fields.map(f => `${f.name}?: ${sortValueType}`).join('; ');
        content += `export type ${model.name}OrderByWithAggregationInput = ${model.name}OrderByInput & { _count?: ${sortValueType} | { _all?: ${sortValueType}${allAggSortFields ? `; ${allAggSortFields}` : ''} }; _sum?: { ${numericAggSortFields} }; _avg?: { ${numericAggSortFields} }; _min?: { ${allAggSortFields} }; _max?: { ${allAggSortFields} }; };\n`;
        content += `export type ${model.name}FindManyArgs = { where?: ${model.name}WhereInput; orderBy?: ${model.name}OrderByInput | ${model.name}OrderByInput[]; cursor?: ${model.name}WhereInput; take?: number; skip?: number; distinct?: ${model.name}ScalarFieldEnum | ${model.name}ScalarFieldEnum[]; include?: ${model.name}Include; select?: ${model.name}Select; omit?: ${model.name}Omit; };\n`;
        content += `export type ${model.name}FindFirstArgs = { where?: ${model.name}WhereInput; orderBy?: ${model.name}OrderByInput | ${model.name}OrderByInput[]; cursor?: ${model.name}WhereInput; skip?: number; distinct?: ${model.name}ScalarFieldEnum | ${model.name}ScalarFieldEnum[]; include?: ${model.name}Include; select?: ${model.name}Select; omit?: ${model.name}Omit; };\n`;
        content += `export type ${model.name}FindUniqueArgs = { where?: ${model.name}WhereInput; include?: ${model.name}Include; select?: ${model.name}Select; omit?: ${model.name}Omit; };\n`;
        if (!model.isView) {
            content += `export type ${model.name}CreateArgs = { data: ${model.name}CreateInput; include?: ${model.name}Include; select?: ${model.name}Select; omit?: ${model.name}Omit; };\n`;
            content += `export type ${model.name}CreateManyArgs = { data: ${model.name}CreateInput[]; skipDuplicates?: boolean; };\n`;
            content += `export type ${model.name}CreateManyAndReturnArgs = { data: ${model.name}CreateInput[]; skipDuplicates?: boolean; include?: ${model.name}Include; select?: ${model.name}Select; omit?: ${model.name}Omit; };\n`;
            content += `export type ${model.name}UpdateArgs = { where: ${model.name}WhereInput; data: ${model.name}UpdateInput; include?: ${model.name}Include; select?: ${model.name}Select; omit?: ${model.name}Omit; };\n`;
            content += `export type ${model.name}UpdateManyArgs = { where?: ${model.name}WhereInput; data: ${model.name}UpdateInput; };\n`;
            content += `export type ${model.name}UpdateManyAndReturnArgs = { where?: ${model.name}WhereInput; data: ${model.name}UpdateInput; include?: ${model.name}Include; select?: ${model.name}Select; omit?: ${model.name}Omit; };\n`;
            content += `export type ${model.name}UpsertArgs = { where: ${model.name}WhereInput; create: ${model.name}CreateInput; update: ${model.name}UpdateInput; include?: ${model.name}Include; select?: ${model.name}Select; omit?: ${model.name}Omit; };\n`;
            content += `export type ${model.name}DeleteArgs = { where: ${model.name}WhereInput; include?: ${model.name}Include; select?: ${model.name}Select; omit?: ${model.name}Omit; };\n`;
        }
        const numericFields = model.fields.filter(f => this.normalizeType(f.type) === 'number');
        const numericMapShape = numericFields.map(f => `${f.name}?: true`).join('; ');
        const numericNameUnion = numericFields.map(f => `'${f.name}'`).join(' | ');
        const allMapShape = model.fields.map(f => `${f.name}?: true`).join('; ');
        const scalarEnum = `${model.name}ScalarFieldEnum`;
        const countSelectorType = model.fields.length > 0
            ? `true | '_all' | { _all?: true; ${allMapShape} } | ${scalarEnum} | ('_all' | ${scalarEnum})[]`
            : `true | '_all' | '_all'[] | { _all?: true; }`;
        const numericSelectorType = numericNameUnion
            ? `{ ${numericMapShape} } | ${numericNameUnion} | (${numericNameUnion})[]`
            : `{ ${numericMapShape} }`;
        const allSelectorType = model.fields.length > 0
            ? `{ ${allMapShape} } | ${scalarEnum} | ${scalarEnum}[]`
            : `{ ${allMapShape} }`;
        content += `export type ${model.name}AggregateArgs = { where?: ${model.name}WhereInput; _count?: ${countSelectorType}; _sum?: ${numericSelectorType}; _avg?: ${numericSelectorType}; _min?: ${allSelectorType}; _max?: ${allSelectorType}; };\n`;
        const numericHavingFields = numericFields.map(f => `${f.name}?: An5.NumberFilter | number`).join('; ');
        const scalarHavingFields = model.fields.map(f => `${f.name}?: any`).join('; ');
        const groupedScalarFields = model.fields.map(f => `${f.name}?: ${this.inputType(f.type)} | ${this.getFieldFilterType(f)}${f.isOptional ? ' | null' : ''}`).join('; ');
        content += `export type ${model.name}AggregateHavingInput = { AND?: ${model.name}AggregateHavingInput | ${model.name}AggregateHavingInput[]; OR?: ${model.name}AggregateHavingInput[]; NOT?: ${model.name}AggregateHavingInput | ${model.name}AggregateHavingInput[]; ${groupedScalarFields ? `${groupedScalarFields}; ` : ''}_count?: { _all?: An5.NumberFilter | number; ${model.fields.map(f => `${f.name}?: An5.NumberFilter | number`).join('; ')} }; _sum?: { ${numericHavingFields} }; _avg?: { ${numericHavingFields} }; _min?: { ${scalarHavingFields} }; _max?: { ${scalarHavingFields} }; };\n`;
        content += `export type ${model.name}GroupByArgs = { by: ${model.name}ScalarFieldEnum | ${model.name}ScalarFieldEnum[]; where?: ${model.name}WhereInput; having?: ${model.name}AggregateHavingInput; orderBy?: ${model.name}OrderByWithAggregationInput | ${model.name}OrderByWithAggregationInput[]; skip?: number; take?: number; _count?: ${countSelectorType}; _sum?: ${numericSelectorType}; _avg?: ${numericSelectorType}; _min?: ${allSelectorType}; _max?: ${allSelectorType}; };\n`;
        if (model.isView) {
            content += `export type ${model.name}ViewClient = ViewClient<\n  ${model.name},\n  ${model.name}WhereInput,\n  ${model.name}Select,\n  ${model.name}Include,\n  ${model.name}FindManyArgs,\n  ${model.name}FindFirstArgs,\n  ${model.name}FindUniqueArgs,\n  ${model.name}AggregateArgs,\n  ${model.name}GroupByArgs\n>;\n`;
        }
        else {
            content += `export type ${model.name}TableClient = TableClient<\n  ${model.name},\n  ${model.name}WhereInput,\n  ${model.name}Select,\n  ${model.name}Include,\n  ${model.name}CreateInput,\n  ${model.name}UpdateInput,\n  ${model.name}FindManyArgs,\n  ${model.name}FindFirstArgs,\n  ${model.name}FindUniqueArgs,\n  ${model.name}CreateArgs,\n  ${model.name}UpdateArgs,\n  ${model.name}UpsertArgs,\n  ${model.name}DeleteArgs,\n  ${model.name}AggregateArgs,\n  ${model.name}GroupByArgs,\n  ${model.name}CreateManyArgs,\n  ${model.name}CreateManyAndReturnArgs,\n  ${model.name}UpdateManyArgs,\n  ${model.name}UpdateManyAndReturnArgs\n>;\n`;
        }
        fs_1.default.writeFileSync(path_1.default.join(this.outputDir, `${model.name}.ts`), content);
    }
    generateIndexTs(models) {
        let content = `export * from './base';\n`;
        for (const model of models) {
            content += `export * from './${model.name}';\n`;
        }
        content += `\nimport { An5 as BaseAn5 } from './base';\n`;
        for (const model of models) {
            content += `import * as ${model.name}Types from './${model.name}';\n`;
        }
        content += `\nexport namespace An5 {\n`;
        content += `  export type SortOrder = BaseAn5.SortOrder;\n`;
        content += `  export type NullsOrder = BaseAn5.NullsOrder;\n`;
        content += `  export type SortOrderInput = BaseAn5.SortOrderInput;\n`;
        content += `  export type QueryMode = BaseAn5.QueryMode;\n`;
        content += `  export type StringFilter = BaseAn5.StringFilter;\n`;
        content += `  export type StringNullableFilter = BaseAn5.StringNullableFilter;\n`;
        content += `  export type ListRelationFilter<T> = BaseAn5.ListRelationFilter<T>;\n`;
        content += `  export type RelationFilter<T> = BaseAn5.RelationFilter<T>;\n`;
        content += `  export type NumberFilter = BaseAn5.NumberFilter;\n`;
        content += `  export type NumberNullableFilter = BaseAn5.NumberNullableFilter;\n`;
        content += `  export type BooleanFilter = BaseAn5.BooleanFilter;\n`;
        content += `  export type BooleanNullableFilter = BaseAn5.BooleanNullableFilter;\n`;
        content += `  export type DateTimeFilter = BaseAn5.DateTimeFilter;\n`;
        content += `  export type DateTimeNullableFilter = BaseAn5.DateTimeNullableFilter;\n`;
        content += `  export type IntFieldUpdateOperationsInput = BaseAn5.IntFieldUpdateOperationsInput;\n`;
        content += `  export type FloatFieldUpdateOperationsInput = BaseAn5.FloatFieldUpdateOperationsInput;\n`;
        content += `  export type TransactionIsolationLevel = BaseAn5.TransactionIsolationLevel;\n`;
        content += `  export type TransactionOptions = BaseAn5.TransactionOptions;\n`;
        content += `  export type An5MiddlewareParams = BaseAn5.An5MiddlewareParams;\n`;
        content += `  export type An5Middleware = BaseAn5.An5Middleware;\n`;
        content += `  export type An5QueryEvent = BaseAn5.An5QueryEvent;\n`;
        content += `  export type An5ErrorEvent = BaseAn5.An5ErrorEvent;\n`;
        content += `  export const An5ClientKnownRequestError = BaseAn5.An5ClientKnownRequestError;\n`;
        for (const model of models) {
            content += `  export type ${model.name} = ${model.name}Types.${model.name};\n`;
            content += `  export type ${model.name}WhereInput = ${model.name}Types.${model.name}WhereInput;\n`;
            content += `  export type ${model.name}Select = ${model.name}Types.${model.name}Select;\n`;
            content += `  export type ${model.name}Omit = ${model.name}Types.${model.name}Omit;\n`;
            content += `  export type ${model.name}Include = ${model.name}Types.${model.name}Include;\n`;
            if (!model.isView) {
                content += `  export type ${model.name}CreateInput = ${model.name}Types.${model.name}CreateInput;\n`;
                content += `  export type ${model.name}UpdateInput = ${model.name}Types.${model.name}UpdateInput;\n`;
            }
            content += `  export type ${model.name}OrderByInput = ${model.name}Types.${model.name}OrderByInput;\n`;
            content += `  export type ${model.name}OrderByWithAggregationInput = ${model.name}Types.${model.name}OrderByWithAggregationInput;\n`;
            content += `  export type ${model.name}FindManyArgs = ${model.name}Types.${model.name}FindManyArgs;\n`;
            content += `  export type ${model.name}FindFirstArgs = ${model.name}Types.${model.name}FindFirstArgs;\n`;
            content += `  export type ${model.name}FindUniqueArgs = ${model.name}Types.${model.name}FindUniqueArgs;\n`;
            if (!model.isView) {
                content += `  export type ${model.name}CreateArgs = ${model.name}Types.${model.name}CreateArgs;\n`;
                content += `  export type ${model.name}CreateManyArgs = ${model.name}Types.${model.name}CreateManyArgs;\n`;
                content += `  export type ${model.name}CreateManyAndReturnArgs = ${model.name}Types.${model.name}CreateManyAndReturnArgs;\n`;
                content += `  export type ${model.name}UpdateArgs = ${model.name}Types.${model.name}UpdateArgs;\n`;
                content += `  export type ${model.name}UpdateManyArgs = ${model.name}Types.${model.name}UpdateManyArgs;\n`;
                content += `  export type ${model.name}UpdateManyAndReturnArgs = ${model.name}Types.${model.name}UpdateManyAndReturnArgs;\n`;
                content += `  export type ${model.name}UpsertArgs = ${model.name}Types.${model.name}UpsertArgs;\n`;
                content += `  export type ${model.name}DeleteArgs = ${model.name}Types.${model.name}DeleteArgs;\n`;
                content += `  export type ${model.name}TableClient = ${model.name}Types.${model.name}TableClient;\n`;
            }
            else {
                content += `  export type ${model.name}ViewClient = ${model.name}Types.${model.name}ViewClient;\n`;
            }
            content += `  export type ${model.name}ScalarFieldEnum = ${model.name}Types.${model.name}ScalarFieldEnum;\n`;
            content += `  export type ${model.name}AggregateArgs = ${model.name}Types.${model.name}AggregateArgs;\n`;
            content += `  export type ${model.name}GroupByArgs = ${model.name}Types.${model.name}GroupByArgs;\n`;
        }
        content += `}\n`;
        content += `\nexport class An5Client {\n  $connect(): Promise<void> { return Promise.resolve(); }\n  $disconnect(): Promise<void> { return Promise.resolve(); }\n  $on(event: 'query', callback: (event: An5.An5QueryEvent) => void): this;\n  $on(event: 'error', callback: (event: An5.An5ErrorEvent) => void): this;\n  $on(event: 'warn' | 'info' | (string & {}), callback: (...args: any[]) => void): this;\n  $on(_event: string, _callback: (...args: any[]) => void): this { return this; }\n  $off(event: 'query', callback: (event: An5.An5QueryEvent) => void): this;\n  $off(event: 'error', callback: (event: An5.An5ErrorEvent) => void): this;\n  $off(event: 'warn' | 'info' | (string & {}), callback: (...args: any[]) => void): this;\n  $off(_event: string, _callback: (...args: any[]) => void): this { return this; }\n  $emit(_event: string, ..._args: any[]): void {}\n  $use(_middleware: An5.An5Middleware): this { return this; }\n  $transaction<R>(fn: (tx: An5Client) => Promise<R>, options?: An5.TransactionOptions): Promise<R>;\n  $transaction<R>(list: Promise<R>[], options?: An5.TransactionOptions): Promise<R[]>;\n  $transaction(fn: any, _options?: any): Promise<any> { return typeof fn === 'function' ? fn(this) : Promise.all(fn); }\n  $begin(_options?: An5.TransactionOptions): Promise<An5Client> { return Promise.resolve(this); }\n  $commit(): Promise<void> { return Promise.resolve(); }\n  $rollback(): Promise<void> { return Promise.resolve(); }\n  $queryRaw<T = any>(_queryParts: TemplateStringsArray | string, ..._values: any[]): Promise<T> { return Promise.resolve([] as any); }\n  $queryRawUnsafe<R = any>(_query: string, ..._values: any[]): Promise<R> { return Promise.resolve([] as any); }\n  $executeRaw<_T = any>(_queryParts: TemplateStringsArray | string, ..._values: any[]): Promise<any> { return Promise.resolve(0 as any); }\n  $executeRawUnsafe(_query: string, ..._values: any[]): Promise<number> { return Promise.resolve(0); }\n  $vectorHealth(): Promise<{ ok: boolean; provider?: string; endpoint?: string; error?: string; [key: string]: any }> { return Promise.resolve({ ok: false, error: 'No vector store configured.' }); }\n  $listVectorCollections(): Promise<string[]> { return Promise.resolve([]); }\n`;
        const addedProps = new Set();
        for (const model of models) {
            const props = this.getAllPropertyVariations(model.name);
            const clientType = `${model.name}Types.${model.name}${model.isView ? 'ViewClient' : 'TableClient'}`;
            for (const prop of props) {
                if (!addedProps.has(prop)) {
                    content += `  ${prop}!: ${clientType};\n`;
                    addedProps.add(prop);
                }
            }
        }
        content += `}\n`;
        fs_1.default.writeFileSync(path_1.default.join(this.outputDir, 'index.ts'), content);
    }
    getAllPropertyVariations(modelName) {
        const variations = new Set();
        variations.add(modelName);
        variations.add(this.toCamelCase(modelName));
        variations.add(modelName + 's');
        variations.add(this.toCamelCase(modelName) + 's');
        const acronyms = ['LLM', 'AI', 'MCP', 'IT', 'QC', 'HR', 'MR', 'WH', 'SSIS', 'API', 'URL', 'ID', 'JSON'];
        for (const acronym of acronyms) {
            if (modelName.startsWith(acronym)) {
                variations.add(acronym.toLowerCase() + modelName.slice(acronym.length));
                variations.add(acronym[0].toLowerCase() + acronym.slice(1) + modelName.slice(acronym.length));
                variations.add(acronym.toLowerCase() + modelName.slice(acronym.length) + 's');
            }
        }
        return Array.from(variations);
    }
    getFieldFilterType(field) {
        const normalizedType = this.normalizeType(field.type);
        if (normalizedType === 'string')
            return field.isOptional ? 'An5.StringNullableFilter' : 'An5.StringFilter';
        if (normalizedType === 'number')
            return field.isOptional ? 'An5.NumberNullableFilter' : 'An5.NumberFilter';
        if (normalizedType === 'boolean')
            return field.isOptional ? 'An5.BooleanNullableFilter' : 'An5.BooleanFilter';
        if (normalizedType === 'Date')
            return field.isOptional ? 'An5.DateTimeNullableFilter' : 'An5.DateTimeFilter';
        return 'any';
    }
    // Input positions (create/update/where scalars) accept ISO strings as well
    // as Date objects — Prisma parity for DateTime fields.
    inputType(tsType) {
        return tsType === 'Date' ? 'Date | string' : tsType;
    }
    normalizeType(type) {
        const lowerType = type.toLowerCase();
        if (['string', 'varchar', 'nvarchar', 'char', 'nchar', 'text', 'ntext', 'xml', 'guid', 'uuid', 'uniqueidentifier', 'sysname', 'hierarchyid', 'geography', 'geometry', 'sql_variant', 'sqlvariant', 'rowversion', 'variant'].includes(lowerType)) {
            return 'string';
        }
        if (['int', 'integer', 'smallint', 'tinyint', 'bigint', 'long', 'number', 'decimal', 'numeric', 'money', 'smallmoney', 'float', 'real', 'double'].includes(lowerType)) {
            return 'number';
        }
        if (['bool', 'boolean', 'bit'].includes(lowerType)) {
            return 'boolean';
        }
        if (['datetime', 'datetime2', 'datetimeoffset', 'smalldatetime', 'date', 'time', 'timestamp'].includes(lowerType)) {
            return 'Date';
        }
        if (['bytes', 'binary', 'varbinary', 'image'].includes(lowerType)) {
            return 'string';
        }
        // `Field.type` already holds the TypeScript type the parser resolved for the
        // provider, and the resolver returns a few types this SQL table does not list:
        // `Buffer` (BLOB), `number | bigint` (BIGINT) and `number[] | string` (VECTOR).
        // Those used to fall through to `any`, so the generated client silently lost the
        // type of every byte and vector column.
        return RESOLVED_TS_TYPES.has(type) ? type : 'any';
    }
    toCamelCase(str) {
        if (!str)
            return '';
        return str[0].toLowerCase() + str.slice(1);
    }
}
exports.CodeGenerator = CodeGenerator;
