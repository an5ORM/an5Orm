import { Model } from './types';
export declare class RustGenerator {
    private outputDir;
    /** The database being generated for; decides types like `TIMESTAMP`. */
    private provider;
    constructor(outputDir: string);
    generate(models: Model[]): void;
    private generateCargoToml;
    private generateLibRs;
    private generateFiltersRs;
    private countPropertyName;
    private generateModelsRs;
    private buildModelsBody;
    private generateMetadataRs;
    private generateConfigRs;
    private generateClientRs;
    /**
     * Typed, executing accessors for a model.
     *
     * Rust has no dynamic property access, so `db.user` cannot exist the way it
     * does in TypeScript or Python. Following the Go generator (which emits a
     * real `ctx.User` field), each model gets a generated method returning a
     * typed handle whose queries run through the an5-adapters runtime.
     */
    private buildModelRuntimeHandle;
    private isBoolField;
    /**
     * The Rust type for a field.
     *
     * From the declared type, so `DECIMAL` is an `f64` and `BIGINT` an `i64`: both
     * arrived as `number` and were written as `i64`.
     */
    private mapRustType;
    private getRustFilterType;
    private getAllPropertyVariations;
    private capitalize;
    private toCamelCase;
    private toSnakeCase;
}
