"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AN5_CONTRACT_MAJOR = exports.AN5_CONTRACT_VERSION = void 0;
exports.buildSchemaIr = buildSchemaIr;
exports.parseContractMajor = parseContractMajor;
exports.validateSchemaIr = validateSchemaIr;
const field_types_1 = require("./field-types");
const types_1 = require("./types");
/** Current version of the AN5 schema intermediate representation (IR) contract. */
exports.AN5_CONTRACT_VERSION = '1.0.0';
/** Major version supported by this generator release. */
exports.AN5_CONTRACT_MAJOR = 1;
function buildSchemaIr(models, provider = 'mssql') {
    const irModels = models.map((model) => {
        const entry = {
            name: model.name,
            schemaName: model.schemaName ?? '',
            tableName: model.tableName,
            qualifiedTable: (0, types_1.bracketedTableName)({ ...model, provider: model.provider ?? provider }),
            isView: Boolean(model.isView),
            fields: model.fields.map((field) => {
                const f = {
                    name: field.name,
                    ts: field.type,
                    sql: field.sqlType,
                    isOptional: Boolean(field.isOptional),
                    hasDefault: Boolean(field.hasDefault),
                    isId: Boolean(field.isId),
                };
                if (field.description !== undefined)
                    f.description = field.description;
                return f;
            }),
            relations: model.relations.map((rel) => {
                const r = {
                    name: rel.name,
                    type: rel.type,
                    isArray: Boolean(rel.isArray),
                    isOptional: Boolean(rel.isOptional),
                    foreignKey: rel.foreignKey || 'id',
                    localKey: rel.localKey || 'id',
                    relationName: rel.relationName || '',
                };
                if (rel.description !== undefined)
                    r.description = rel.description;
                return r;
            }),
        };
        if (model.viewSql !== undefined)
            entry.viewSql = model.viewSql;
        if (model.compoundUniques && model.compoundUniques.length > 0) {
            entry.compoundUniques = model.compoundUniques.map((u) => [...u]);
        }
        if (model.description !== undefined)
            entry.description = model.description;
        return entry;
    });
    return {
        schemaVersion: exports.AN5_CONTRACT_VERSION,
        provider,
        models: irModels,
    };
}
function parseContractMajor(version) {
    if (typeof version !== 'string')
        return null;
    const match = /^(\d+)\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.exec(version);
    if (!match)
        return null;
    return Number.parseInt(match[1], 10);
}
function validateSchemaIr(doc) {
    const errors = [];
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
        return { ok: false, errors: ['IR document must be a JSON object.'] };
    }
    const obj = doc;
    const major = parseContractMajor(obj.schemaVersion);
    if (major === null) {
        errors.push(`Invalid or missing schemaVersion: ${String(obj.schemaVersion)}. Expected semver (e.g. "${exports.AN5_CONTRACT_VERSION}").`);
    }
    else if (major !== exports.AN5_CONTRACT_MAJOR) {
        errors.push(`Unsupported schemaVersion major ${major} (${String(obj.schemaVersion)}). Expected major ${exports.AN5_CONTRACT_MAJOR}.x.x.`);
    }
    if (typeof obj.provider !== 'string' || !field_types_1.PROVIDERS.includes(obj.provider)) {
        errors.push(`provider must be one of: ${field_types_1.PROVIDERS.join(', ')}.`);
    }
    if (!Array.isArray(obj.models)) {
        errors.push('models must be an array.');
        return { ok: false, errors };
    }
    const seenModels = new Set();
    obj.models.forEach((m, mi) => {
        if (!m || typeof m !== 'object' || Array.isArray(m)) {
            errors.push(`models[${mi}] must be an object.`);
            return;
        }
        const model = m;
        for (const key of ['name', 'tableName', 'qualifiedTable']) {
            if (typeof model[key] !== 'string' || !String(model[key]).trim()) {
                errors.push(`models[${mi}].${key} must be a non-empty string.`);
            }
        }
        if (typeof model.name === 'string' && model.name.trim()) {
            if (seenModels.has(model.name)) {
                errors.push(`Duplicate model name "${model.name}" at models[${mi}].`);
            }
            else {
                seenModels.add(model.name);
            }
        }
        if (typeof model.schemaName !== 'string') {
            errors.push(`models[${mi}].schemaName must be a string.`);
        }
        if (typeof model.isView !== 'boolean') {
            errors.push(`models[${mi}].isView must be a boolean.`);
        }
        if (model.viewSql !== undefined && typeof model.viewSql !== 'string') {
            errors.push(`models[${mi}].viewSql must be a string.`);
        }
        if (model.description !== undefined && typeof model.description !== 'string') {
            errors.push(`models[${mi}].description must be a string.`);
        }
        if (model.compoundUniques !== undefined) {
            if (!Array.isArray(model.compoundUniques)) {
                errors.push(`models[${mi}].compoundUniques must be an array.`);
            }
            else {
                model.compoundUniques.forEach((group, gi) => {
                    if (!Array.isArray(group)) {
                        errors.push(`models[${mi}].compoundUniques[${gi}] must be an array of non-empty strings.`);
                        return;
                    }
                    group.forEach((col, ci) => {
                        if (typeof col !== 'string' || !col.trim()) {
                            errors.push(`models[${mi}].compoundUniques[${gi}][${ci}] must be a non-empty string.`);
                        }
                    });
                });
            }
        }
        if (!Array.isArray(model.fields)) {
            errors.push(`models[${mi}].fields must be an array.`);
        }
        else {
            const seenFields = new Set();
            model.fields.forEach((f, fi) => {
                if (!f || typeof f !== 'object' || Array.isArray(f)) {
                    errors.push(`models[${mi}].fields[${fi}] must be an object.`);
                    return;
                }
                const field = f;
                for (const key of ['name', 'ts', 'sql']) {
                    if (typeof field[key] !== 'string' || !String(field[key]).trim()) {
                        errors.push(`models[${mi}].fields[${fi}].${key} must be a non-empty string.`);
                    }
                }
                if (typeof field.name === 'string' && field.name.trim()) {
                    if (seenFields.has(field.name)) {
                        errors.push(`Duplicate field name "${field.name}" in models[${mi}].fields[${fi}].`);
                    }
                    else {
                        seenFields.add(field.name);
                    }
                }
                for (const key of ['isOptional', 'hasDefault', 'isId']) {
                    if (typeof field[key] !== 'boolean') {
                        errors.push(`models[${mi}].fields[${fi}].${key} must be a boolean.`);
                    }
                }
                if (field.description !== undefined && typeof field.description !== 'string') {
                    errors.push(`models[${mi}].fields[${fi}].description must be a string.`);
                }
            });
        }
        if (!Array.isArray(model.relations)) {
            errors.push(`models[${mi}].relations must be an array.`);
        }
        else {
            const seenRelations = new Set();
            model.relations.forEach((r, ri) => {
                if (!r || typeof r !== 'object' || Array.isArray(r)) {
                    errors.push(`models[${mi}].relations[${ri}] must be an object.`);
                    return;
                }
                const rel = r;
                for (const key of ['name', 'type', 'foreignKey', 'localKey']) {
                    if (typeof rel[key] !== 'string' || !String(rel[key]).trim()) {
                        errors.push(`models[${mi}].relations[${ri}].${key} must be a non-empty string.`);
                    }
                }
                if (typeof rel.name === 'string' && rel.name.trim()) {
                    if (seenRelations.has(rel.name)) {
                        errors.push(`Duplicate relation name "${rel.name}" in models[${mi}].relations[${ri}].`);
                    }
                    else {
                        seenRelations.add(rel.name);
                    }
                }
                if (typeof rel.relationName !== 'string') {
                    errors.push(`models[${mi}].relations[${ri}].relationName must be a string.`);
                }
                for (const key of ['isArray', 'isOptional']) {
                    if (typeof rel[key] !== 'boolean') {
                        errors.push(`models[${mi}].relations[${ri}].${key} must be a boolean.`);
                    }
                }
                if (rel.description !== undefined && typeof rel.description !== 'string') {
                    errors.push(`models[${mi}].relations[${ri}].description must be a string.`);
                }
            });
        }
    });
    return { ok: errors.length === 0, errors };
}
