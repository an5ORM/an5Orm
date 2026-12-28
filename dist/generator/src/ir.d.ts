import { Provider } from './field-types';
import { Model } from './types';
/** Current version of the AN5 schema intermediate representation (IR) contract. */
export declare const AN5_CONTRACT_VERSION = "1.0.0";
/** Major version supported by this generator release. */
export declare const AN5_CONTRACT_MAJOR = 1;
export interface An5IrField {
    name: string;
    ts: string;
    sql: string;
    isOptional: boolean;
    hasDefault: boolean;
    isId: boolean;
    description?: string;
}
export interface An5IrRelation {
    name: string;
    type: string;
    isArray: boolean;
    isOptional: boolean;
    foreignKey: string;
    localKey: string;
    relationName: string;
    description?: string;
}
export interface An5IrModel {
    name: string;
    schemaName: string;
    tableName: string;
    qualifiedTable: string;
    isView: boolean;
    viewSql?: string;
    compoundUniques?: string[][];
    description?: string;
    fields: An5IrField[];
    relations: An5IrRelation[];
}
export interface An5IrDocument {
    schemaVersion: string;
    provider: Provider;
    models: An5IrModel[];
}
export declare function buildSchemaIr(models: Model[], provider?: Provider): An5IrDocument;
export declare function parseContractMajor(version: unknown): number | null;
export declare function validateSchemaIr(doc: unknown): {
    ok: boolean;
    errors: string[];
};
