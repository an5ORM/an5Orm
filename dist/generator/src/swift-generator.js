"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.SwiftGenerator = void 0;
/**
 * The Swift client generator.
 *
 * Emits `an5Client/swift` sources that depend on the runtime in `an5Adapters/swift`:
 * a `struct` per model, typed filter builders, the metadata the runtime reads its tables
 * and columns from, and an `An5Db` that hands out one client per model.
 *
 * Models are value types with an explicit `init(row:)` rather than anything Codable: the
 * runtime's rows are keyed by column label and carry their own nullability, and a Codable
 * conformance would have to invent a second shape that agrees with neither.
 */
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const type_kinds_1 = require("./type-kinds");
/** `DECIMAL(10,2)` → `DECIMAL`. */
function declaredBase(sqlType) {
    return sqlType.replace(/\([^)]*\)/g, ' ').trim().replace(/\s+/g, ' ').toUpperCase();
}
/** Acronyms that must keep their capitals when a name becomes camelCase. */
const ACRONYMS = ['LLM', 'AI', 'MCP', 'IT', 'QC', 'HR', 'MR', 'WH', 'SSIS', 'API', 'URL', 'ID', 'JSON'];
/** Lower-cased words that would collide with a `CaseIterable` member or read oddly. */
const SWIFT_KEYWORDS = new Set([
    'associatedtype', 'class', 'deinit', 'enum', 'extension', 'fileprivate', 'func', 'import',
    'init', 'inout', 'internal', 'let', 'open', 'operator', 'private', 'protocol', 'public',
    'rethrows', 'static', 'struct', 'subscript', 'typealias', 'var', 'break', 'case', 'continue',
    'default', 'defer', 'do', 'else', 'fallthrough', 'for', 'guard', 'if', 'in', 'repeat',
    'return', 'switch', 'where', 'while', 'as', 'catch', 'false', 'is', 'nil', 'super', 'self',
    'throw', 'throws', 'true', 'try',
]);
class SwiftGenerator {
    constructor(outputDir) {
        this.outputDir = outputDir;
        if (!fs_1.default.existsSync(this.outputDir)) {
            fs_1.default.mkdirSync(this.outputDir, { recursive: true });
        }
    }
    generate(models) {
        this.provider = models[0]?.provider;
        this.generatePackageManifest();
        this.generateModels(models);
        this.generateOrmTypes(models);
        this.generateMetadata(models);
        this.generateConfig();
        this.generateClient(models);
    }
    /**
     * The SwiftPM manifest for the generated client.
     *
     * <p>SwiftPM has no "point a build at this folder" story the way a csproj or a go.mod
     * does: a target's sources have to live under `Sources/<Target>/`. Emitting the manifest
     * and that layout together is what makes the output a package an app can depend on,
     * rather than a directory a consumer has to restructure by hand.
     */
    generatePackageManifest() {
        fs_1.default.mkdirSync(this.sourceDir, { recursive: true });
        const content = `// swift-tools-version: 5.9
// This file is auto-generated. Do not edit deliberately.
import PackageDescription

let package = Package(
    name: "An5Client",
    products: [
        .library(name: "An5Client", targets: ["An5Client"])
    ],
    dependencies: [
        .package(url: "https://github.com/an5ORM/an5Adapters.git", from: "${ADAPTER_VERSION}")
    ],
    targets: [
        .target(name: "An5Client", dependencies: [
            .product(name: "An5Adapters", package: "an5Adapters")
        ])
    ]
)
`;
        fs_1.default.writeFileSync(path_1.default.join(this.outputDir, 'Package.swift'), content);
    }
    /** Where SwiftPM expects a target's sources. */
    get sourceDir() {
        return path_1.default.join(this.outputDir, 'Sources', 'An5Client');
    }
    // ─── Naming ─────────────────────────────────────────────────────────────────────
    capitalize(value) {
        return value ? value.charAt(0).toUpperCase() + value.slice(1) : value;
    }
    /**
     * The property name for a column.
     *
     * Backticked rather than renamed where possible: `default` and `class` are valid column
     * names, and renaming them in the model but not in the SQL is a mismatch nobody notices.
     */
    property(name) {
        const camel = SwiftGenerator.toCamelCase(name);
        return SWIFT_KEYWORDS.has(camel) ? `\`${camel}\`` : camel;
    }
    static toCamelCase(value) {
        if (!value)
            return value;
        const spaced = ACRONYMS.reduce((text, acronym) => text.replace(new RegExp(`\\b${acronym}\\b`, 'g'), ` ${acronym} `), value);
        const words = spaced.split(/[\s_\-.]+/).filter(Boolean);
        if (words.length === 0)
            return value;
        const [first, ...rest] = words;
        return (first.charAt(0).toLowerCase() +
            first.slice(1) +
            rest.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(''));
    }
    static toLowerCamelCase(value) {
        return SwiftGenerator.toCamelCase(value);
    }
    // ─── Types ───────────────────────────────────────────────────────────────────────
    /** The Swift type for a column. */
    mapType(field) {
        const base = declaredBase(field.sqlType ?? field.type);
        switch ((0, type_kinds_1.fieldKind)(field, this.provider)) {
            case 'int':
                return 'Int';
            case 'bigint':
                return 'Int64';
            case 'float':
                // `DECIMAL`/`NUMERIC`/`MONEY` stay exact; Swift's `Double` would round money.
                return ['DECIMAL', 'NUMERIC', 'MONEY', 'SMALLMONEY', 'FIXED'].includes(base)
                    ? 'Decimal'
                    : 'Double';
            case 'bool':
                return 'Bool';
            case 'date':
                if (base === 'DATE')
                    return 'Date';
                return 'Date';
            case 'bytes':
                return 'Data';
            case 'vector':
                return '[Double]';
            case 'json':
                return 'String';
            default:
                return 'String';
        }
    }
    mapOptionalType(field) {
        const mapped = this.mapType(field);
        return `${mapped}?`;
    }
    /** How a column is read out of a row, as a Swift expression. */
    readExpression(field) {
        const base = declaredBase(field.sqlType ?? field.type);
        switch ((0, type_kinds_1.fieldKind)(field, this.provider)) {
            case 'int':
                return `row.int("${field.name}")`;
            case 'bigint':
                return `row.int64("${field.name}")`;
            case 'float':
                return ['DECIMAL', 'NUMERIC', 'MONEY', 'SMALLMONEY', 'FIXED'].includes(base)
                    ? `row.decimal("${field.name}")`
                    : `row.double("${field.name}")`;
            case 'bool':
                return `row.bool("${field.name}")`;
            case 'date':
                return `row.date("${field.name}")`;
            case 'bytes':
                return `row.data("${field.name}")`;
            case 'vector':
                // A `VECTOR(n)` column is nullable like any other column, so the generated
                // property is `[Double]?` and a row without one reads as `nil`.
                return `row.vector("${field.name}")`;
            default:
                return `row.string("${field.name}")`;
        }
    }
    filterType(field) {
        switch ((0, type_kinds_1.fieldKind)(field, this.provider)) {
            case 'date':
                return 'DateFilter';
            case 'bool':
                return 'BoolFilter';
            case 'int':
            case 'bigint':
            case 'float':
                return 'NumberFilter';
            default:
                return 'StringFilter';
        }
    }
    // ─── Models ──────────────────────────────────────────────────────────────────────
    generateModels(models) {
        for (const model of models) {
            fs_1.default.writeFileSync(path_1.default.join(this.sourceDir, `${model.name}.swift`), this.modelSource(model));
        }
    }
    countPropertyName(model) {
        const taken = new Set([
            ...model.fields.map((field) => this.property(field.name).replace(/`/g, '')),
            ...model.relations.map((rel) => this.property(rel.name).replace(/`/g, '')),
        ]);
        if (!taken.has('count'))
            return 'count';
        if (!taken.has('relationCounts'))
            return 'relationCounts';
        return 'an5RelationCounts';
    }
    modelSource(model) {
        const name = model.name;
        const countProp = this.countPropertyName(model);
        let content = `// This file is auto-generated. Do not edit deliberately.
import Foundation
import An5Adapters

/// ${model.description ? escapeDoc(model.description) : `The \`${name}\` model.`}
public struct ${name} {
`;
        for (const field of model.fields) {
            const property = this.property(field.name);
            const type = this.mapOptionalType(field);
            content += `    /// \`${field.sqlType}\`${field.isId ? ', primary key' : ''}${field.description ? ` — ${escapeDoc(field.description)}` : ''}\n`;
            content += `    public let ${property}: ${type}\n`;
        }
        for (const rel of model.relations) {
            const property = this.property(rel.name);
            const type = rel.isArray ? `[${rel.type}]` : `${rel.type}?`;
            content += `\n    /// Eager-loaded with \`include: ["${rel.name}": true]\`.\n`;
            content += `    public var ${property}: ${type} = ${rel.isArray ? '[]' : 'nil'}\n`;
        }
        content += `\n    /// Relation counts populated when the query asks for \`_count\`, or \`nil\`.\n`;
        content += `    public var ${countProp}: [String: Int]? = nil\n`;
        content += `\n    public init(\n`;
        content += model.fields
            .map((field) => `        ${this.property(field.name)}: ${this.mapOptionalType(field)} = nil${field === model.fields[model.fields.length - 1] ? '' : ','}`)
            .join('\n');
        content += `\n    ) {\n`;
        content += model.fields
            .map((field) => `        self.${this.property(field.name)} = ${this.property(field.name)}`)
            .join('\n');
        content += `\n    }\n\n`;
        content += `    /// Reads \`${name}\` from a database row.\n`;
        content += `    ///\n`;
        content += `    /// Every column goes through a converter rather than a cast: a \`BOOL\` arrives as an\n`;
        content += `    /// \`Int\` on one driver and \`Bool\` on another, and a \`NUMERIC\` column still arrives\n`;
        content += `    /// as a \`Decimal\` even when it would fit in an \`Int\`.\n`;
        content += `    ///\n`;
        content += `    /// Eager-loaded relations arrive as nested rows and are converted the same way; one\n`;
        content += `    /// that was not asked for keeps its default, so an empty \`orders\` does not say\n`;
        content += `    /// whether the query included it.\n`;
        content += `    public init(row: Row) {\n`;
        content += model.fields
            .map((field) => `        self.${this.property(field.name)} = ${this.readExpression(field)}`)
            .join('\n');
        if (model.relations.length > 0) {
            content += '\n';
            for (const rel of model.relations) {
                const property = this.property(rel.name);
                if (rel.isArray) {
                    content += `        self.${property} = row.related("${rel.name}").map { ${rel.type}(row: $0) }\n`;
                }
                else {
                    content += `        self.${property} = row.relatedOne("${rel.name}").map { ${rel.type}(row: $0) }\n`;
                }
            }
        }
        content += `${model.relations.length > 0 ? '' : '\n'}        self.${countProp} = row.relationCounts\n    }\n\n`;
        content += `    /// The columns to write, in declaration order, with \`nil\` left out.\n`;
        content += `    ///\n`;
        content += `    /// An unset column takes the schema's DEFAULT, which is what leaving it out means —\n`;
        content += `    /// and what \`update\` needs so a partial value does not blank every other column.\n`;
        content += `    public var values: Values {\n`;
        content += `        var values = Values()\n`;
        content += model.fields
            .map((field) => `        if let value = self.${this.property(field.name)} { values["${field.name}"] = value }`)
            .join('\n');
        content += `\n        return values\n    }\n}\n`;
        return content;
    }
    // ─── ORM types ───────────────────────────────────────────────────────────────────
    generateOrmTypes(models) {
        let content = `// This file is auto-generated. Do not edit deliberately.
import Foundation
import An5Adapters

/// Typed filters for the generated models.
///
/// A filter is a small builder whose \`build()\` produces the filter tree the runtime's SQL
/// builder reads, so a query is checked at the call site and still compiles down to bind
/// parameters rather than interpolated SQL.
public enum An5Orm {

    /// A filter on a string column.
    public struct StringFilter {
        private var operators: Where = [:]

        public init() {}

        public static func \`is\`(_ value: String?) -> StringFilter {
            var filter = StringFilter()
            filter.operators["equals"] = value.map { $0 as Any } ?? NSNull()
            return filter
        }

        public static func isNot(_ value: String?) -> StringFilter {
            var filter = StringFilter()
            filter.operators["not"] = value.map { $0 as Any } ?? NSNull()
            return filter
        }

        public static func has(_ value: String) -> StringFilter {
            var filter = StringFilter()
            filter.operators["contains"] = value
            return filter
        }

        public static func starts(_ value: String) -> StringFilter {
            var filter = StringFilter()
            filter.operators["startsWith"] = value
            return filter
        }

        public static func ends(_ value: String) -> StringFilter {
            var filter = StringFilter()
            filter.operators["endsWith"] = value
            return filter
        }

        public static func inList(_ values: [String]) -> StringFilter {
            StringFilter().inList(values)
        }

        public static func notInList(_ values: [String]) -> StringFilter {
            StringFilter().notInList(values)
        }

        public func inList(_ values: [String]) -> StringFilter {
            var filter = self
            filter.operators["in"] = values
            return filter
        }

        public func notInList(_ values: [String]) -> StringFilter {
            var filter = self
            filter.operators["notIn"] = values
            return filter
        }

        public func mode(_ value: String) -> StringFilter {
            var filter = self
            filter.operators["mode"] = value
            return filter
        }

        public func insensitive() -> StringFilter {
            mode("insensitive")
        }

        /// The filter as the runtime reads it.
        public func build() -> Where { operators }
    }

    /// A filter on an integer or floating-point column.
    public struct NumberFilter {
        private var operators: Where = [:]

        public init() {}

        public static func \`is\`(_ value: Double?) -> NumberFilter {
            var filter = NumberFilter()
            filter.operators["equals"] = value.map { $0 as Any } ?? NSNull()
            return filter
        }

        public static func isNot(_ value: Double?) -> NumberFilter {
            var filter = NumberFilter()
            filter.operators["not"] = value.map { $0 as Any } ?? NSNull()
            return filter
        }

        public static func atLeast(_ value: Double?) -> NumberFilter {
            var filter = NumberFilter()
            if let value { filter.operators["gte"] = value }
            return filter
        }

        public static func atMost(_ value: Double?) -> NumberFilter {
            var filter = NumberFilter()
            if let value { filter.operators["lte"] = value }
            return filter
        }

        public static func greater(_ value: Double?) -> NumberFilter {
            var filter = NumberFilter()
            if let value { filter.operators["gt"] = value }
            return filter
        }

        public static func less(_ value: Double?) -> NumberFilter {
            var filter = NumberFilter()
            if let value { filter.operators["lt"] = value }
            return filter
        }

        public static func inList(_ values: [Double]) -> NumberFilter {
            NumberFilter().inList(values)
        }

        public static func notInList(_ values: [Double]) -> NumberFilter {
            NumberFilter().notInList(values)
        }

        public func inList(_ values: [Double]) -> NumberFilter {
            var filter = self
            filter.operators["in"] = values
            return filter
        }

        public func notInList(_ values: [Double]) -> NumberFilter {
            var filter = self
            filter.operators["notIn"] = values
            return filter
        }

        /// The filter as the runtime reads it.
        public func build() -> Where { operators }
    }

    /// A filter on a boolean column.
    public struct BoolFilter {
        private var operators: Where = [:]

        public init() {}

        public static func \`is\`(_ value: Bool?) -> BoolFilter {
            var filter = BoolFilter()
            filter.operators["equals"] = value.map { $0 as Any } ?? NSNull()
            return filter
        }

        public static func isNot(_ value: Bool?) -> BoolFilter {
            var filter = BoolFilter()
            filter.operators["not"] = value.map { $0 as Any } ?? NSNull()
            return filter
        }

        /// The filter as the runtime reads it.
        public func build() -> Where { operators }
    }

    /// A filter on a date column.
    public struct DateFilter {
        private var operators: Where = [:]

        public init() {}

        public static func \`is\`(_ value: Date?) -> DateFilter {
            var filter = DateFilter()
            filter.operators["equals"] = value.map { $0 as Any } ?? NSNull()
            return filter
        }

        public static func atLeast(_ value: Date?) -> DateFilter {
            var filter = DateFilter()
            if let value { filter.operators["gte"] = value }
            return filter
        }

        public static func atMost(_ value: Date?) -> DateFilter {
            var filter = DateFilter()
            if let value { filter.operators["lte"] = value }
            return filter
        }

        /// The filter as the runtime reads it.
        public func build() -> Where { operators }
    }

    /// Common interface for generated per-model \`WHERE\` builders.
    public protocol WhereBuilder {
        init()
        func build() -> Where
    }

    /// Common interface for generated per-model \`HAVING\` builders.
    public protocol HavingBuilder {
        init()
        func build() -> Where
    }

    /// Common interface for generated per-model \`groupBy\` builders.
    public protocol GroupByBuilder {
        func build() -> Aggregate
    }

    /// A filter on a to-many relation (\`some\`, \`none\`, \`every\`).
    public struct ListRelationFilter<Target: WhereBuilder> {
        private var operators: Where = [:]

        public init() {}

        public static func some(_ filter: Target = Target()) -> ListRelationFilter {
            var relation = ListRelationFilter()
            relation.operators["some"] = filter.build()
            return relation
        }

        public static func none(_ filter: Target = Target()) -> ListRelationFilter {
            var relation = ListRelationFilter()
            relation.operators["none"] = filter.build()
            return relation
        }

        public static func every(_ filter: Target) -> ListRelationFilter {
            var relation = ListRelationFilter()
            relation.operators["every"] = filter.build()
            return relation
        }

        public func some(_ filter: Target = Target()) -> ListRelationFilter {
            var relation = self
            relation.operators["some"] = filter.build()
            return relation
        }

        public func none(_ filter: Target = Target()) -> ListRelationFilter {
            var relation = self
            relation.operators["none"] = filter.build()
            return relation
        }

        public func every(_ filter: Target) -> ListRelationFilter {
            var relation = self
            relation.operators["every"] = filter.build()
            return relation
        }

        /// The relation filter as the runtime reads it.
        public func build() -> Where { operators }
    }

    /// A filter on a to-one relation (\`is\`, \`isNot\`).
    public struct RelationFilter<Target: WhereBuilder> {
        private var operators: Where = [:]

        public init() {}

        public static func \`is\`(_ filter: Target?) -> RelationFilter {
            var relation = RelationFilter()
            let payload: Any = filter.map { $0.build() as Any } ?? NSNull()
            relation.operators["is"] = payload
            return relation
        }

        public static func isNot(_ filter: Target?) -> RelationFilter {
            var relation = RelationFilter()
            let payload: Any = filter.map { $0.build() as Any } ?? NSNull()
            relation.operators["isNot"] = payload
            return relation
        }

        public func \`is\`(_ filter: Target?) -> RelationFilter {
            var relation = self
            let payload: Any = filter.map { $0.build() as Any } ?? NSNull()
            relation.operators["is"] = payload
            return relation
        }

        public func isNot(_ filter: Target?) -> RelationFilter {
            var relation = self
            let payload: Any = filter.map { $0.build() as Any } ?? NSNull()
            relation.operators["isNot"] = payload
            return relation
        }

        /// The relation filter as the runtime reads it.
        public func build() -> Where { operators }
    }
`;
        for (const model of models) {
            const name = model.name;
            const whereProps = [
                ...model.fields.map((field) => `        public var ${this.property(field.name)}: ${this.filterType(field)}?`),
                ...model.relations.map((rel) => `        public var ${this.property(rel.name)}: ${rel.isArray ? `ListRelationFilter<${rel.type}Where>` : `RelationFilter<${rel.type}Where>`}?`),
            ];
            const buildLines = [
                ...model.fields.map((field) => {
                    const property = this.property(field.name);
                    return `            if let ${property} = ${property} { filter["${field.name}"] = ${property}.build() }`;
                }),
                ...model.relations.map((rel) => {
                    const property = this.property(rel.name);
                    return `            if let ${property} = ${property} { filter["${rel.name}"] = ${property}.build() }`;
                }),
            ];
            content += `
    /// A \`WHERE\` for ${name}. Unset filters are left out.
    public struct ${name}Where: WhereBuilder {
        private var operators: Where = [:]
${whereProps.join('\n')}

        /// Creates a filter with every column unset; assign the ones you want to match.
        public init() {}

        public func and(_ clauses: ${name}Where...) -> ${name}Where {
            var filter = self
            filter.operators["AND"] = clauses.map { $0.build() }
            return filter
        }

        public func or(_ clauses: ${name}Where...) -> ${name}Where {
            var filter = self
            filter.operators["OR"] = clauses.map { $0.build() }
            return filter
        }

        public func not(_ clause: ${name}Where) -> ${name}Where {
            var filter = self
            filter.operators["NOT"] = [clause.build()]
            return filter
        }

        /// The filter tree as the runtime reads it.
        ///
        /// Column conditions are read from the properties here rather than written into
        /// \`operators\` as they are assigned, because a condition dropped on the way in is not
        /// an error — it is a filter that quietly matches every row.
        public func build() -> Where {
            var filter = operators
${buildLines.join('\n')}
            return filter
        }
    }

    /// An \`ORDER BY\` for ${name}.
    public struct ${name}OrderBy {
        private var entries: [[String: String]] = []

        public init() {}

        /// Orders by the columns, ascending.
        public func asc(_ columns: String...) -> ${name}OrderBy {
            var order = self
            for column in columns { order.entries.append([column: "asc"]) }
            return order
        }

        /// Orders by the column, descending.
        public func desc(_ column: String) -> ${name}OrderBy {
            var order = self
            order.entries.append([column: "desc"])
            return order
        }

        /// The sort as the runtime reads it.
        public func build() -> [[String: String]] { entries }
    }
`;
            const countFilterProps = [
                `        public var _all: NumberFilter?`,
                ...model.fields.map((field) => `        public var ${this.property(field.name)}: NumberFilter?`),
            ];
            const countBuildLines = [
                `            if let _all = _all { filter["_all"] = _all.build() }`,
                ...model.fields.map((field) => {
                    const property = this.property(field.name);
                    return `            if let ${property} = ${property} { filter["${field.name}"] = ${property}.build() }`;
                }),
            ];
            const numericFields = model.fields.filter((field) => {
                const kind = (0, type_kinds_1.fieldKind)(field, this.provider);
                return kind === 'int' || kind === 'bigint' || kind === 'float';
            });
            const numericProps = numericFields.map((field) => `        public var ${this.property(field.name)}: NumberFilter?`);
            const numericBuildLines = numericFields.map((field) => {
                const property = this.property(field.name);
                return `            if let ${property} = ${property} { filter["${field.name}"] = ${property}.build() }`;
            });
            const scalarProps = model.fields.map((field) => `        public var ${this.property(field.name)}: ${this.filterType(field)}?`);
            const scalarBuildLines = model.fields.map((field) => {
                const property = this.property(field.name);
                return `            if let ${property} = ${property} { filter["${field.name}"] = ${property}.build() }`;
            });
            content += `
    /// Count aggregate filter for ${name}.groupBy() HAVING clauses.
    public struct ${name}CountAggregateFilter {
${countFilterProps.join('\n')}

        public init() {}

        public func build() -> Where {
            var filter: Where = [:]
${countBuildLines.join('\n')}
            return filter
        }
    }

    /// Numeric aggregate filter (sum/avg) for ${name}.groupBy() HAVING clauses.
    public struct ${name}NumericAggregateFilter {
${numericProps.join('\n')}

        public init() {}

        public func build() -> Where {
${numericBuildLines.length === 0 ? '            return [:]' : `            var filter: Where = [:]\n${numericBuildLines.join('\n')}\n            return filter`}
        }
    }

    /// Scalar aggregate filter (min/max) for ${name}.groupBy() HAVING clauses.
    public struct ${name}ScalarAggregateFilter {
${scalarProps.join('\n')}

        public init() {}

        public func build() -> Where {
            var filter: Where = [:]
${scalarBuildLines.join('\n')}
            return filter
        }
    }

    /// A \`HAVING\` builder for ${name}.groupBy() queries.
    public struct ${name}AggregateHaving: HavingBuilder {
        private var operators: Where = [:]
        public var _count: ${name}CountAggregateFilter?
        public var _sum: ${name}NumericAggregateFilter?
        public var _avg: ${name}NumericAggregateFilter?
        public var _min: ${name}ScalarAggregateFilter?
        public var _max: ${name}ScalarAggregateFilter?
${scalarProps.join('\n')}

        public init() {}

        public func and(_ clauses: ${name}AggregateHaving...) -> ${name}AggregateHaving {
            var filter = self
            filter.operators["AND"] = clauses.map { $0.build() }
            return filter
        }

        public func or(_ clauses: ${name}AggregateHaving...) -> ${name}AggregateHaving {
            var filter = self
            filter.operators["OR"] = clauses.map { $0.build() }
            return filter
        }

        public func not(_ clause: ${name}AggregateHaving) -> ${name}AggregateHaving {
            var filter = self
            filter.operators["NOT"] = [clause.build()]
            return filter
        }

        public func build() -> Where {
            var filter = operators
            if let _count = _count { filter["_count"] = _count.build() }
            if let _sum = _sum { filter["_sum"] = _sum.build() }
            if let _avg = _avg { filter["_avg"] = _avg.build() }
            if let _min = _min { filter["_min"] = _min.build() }
            if let _max = _max { filter["_max"] = _max.build() }
${scalarBuildLines.join('\n')}
            return filter
        }
    }

    /// Type-safe \`groupBy\` builder for ${name}.
    public struct ${name}GroupBy: GroupByBuilder {
        private var spec = Aggregate()

        public init() {}

        public func by(_ columns: String...) -> ${name}GroupBy {
            var builder = self
            builder.spec.by.append(contentsOf: columns)
            return builder
        }

        public func \`where\`(_ filter: ${name}Where) -> ${name}GroupBy {
            var builder = self
            builder.spec.filter = filter.build()
            return builder
        }

        public func \`where\`(_ filter: Where) -> ${name}GroupBy {
            var builder = self
            builder.spec.filter = filter
            return builder
        }

        public func having(_ filter: ${name}AggregateHaving) -> ${name}GroupBy {
            var builder = self
            builder.spec.having = filter.build()
            return builder
        }

        public func having(_ filter: Where) -> ${name}GroupBy {
            var builder = self
            builder.spec.having = filter
            return builder
        }

        public func orderBy(_ order: ${name}OrderBy) -> ${name}GroupBy {
            var builder = self
            builder.spec.orderBy = order.build()
            return builder
        }

        public func orderBy(_ entries: [[String: String]]) -> ${name}GroupBy {
            var builder = self
            builder.spec.orderBy = entries
            return builder
        }

        public func skip(_ value: Int) -> ${name}GroupBy {
            var builder = self
            builder.spec.skip = Swift.max(0, value)
            return builder
        }

        public func take(_ value: Int?) -> ${name}GroupBy {
            var builder = self
            builder.spec.take = value
            return builder
        }

        public func count() -> ${name}GroupBy {
            var builder = self
            builder.spec.count = true
            return builder
        }

        public func count(_ columns: String...) -> ${name}GroupBy {
            var builder = self
            for column in columns {
                if column == "_all" {
                    builder.spec.count = true
                }
                if !builder.spec.countFields.contains(column) {
                    builder.spec.countFields.append(column)
                }
            }
            return builder
        }

        public func sum(_ columns: String...) -> ${name}GroupBy {
            var builder = self
            builder.spec.sum.append(contentsOf: columns)
            return builder
        }

        public func average(_ columns: String...) -> ${name}GroupBy {
            var builder = self
            builder.spec.average.append(contentsOf: columns)
            return builder
        }

        public func min(_ columns: String...) -> ${name}GroupBy {
            var builder = self
            builder.spec.minimum.append(contentsOf: columns)
            return builder
        }

        public func max(_ columns: String...) -> ${name}GroupBy {
            var builder = self
            builder.spec.maximum.append(contentsOf: columns)
            return builder
        }

        public func build() -> Aggregate { spec }
    }
`;
        }
        content += `}\n`;
        fs_1.default.writeFileSync(path_1.default.join(this.sourceDir, 'An5OrmTypes.swift'), content);
    }
    // ─── Metadata ────────────────────────────────────────────────────────────────────
    generateMetadata(models) {
        let content = `// This file is auto-generated. Do not edit deliberately.
import Foundation
import An5Adapters

/// The generated models' tables, columns and relations.
///
/// Passed to the runtime when a database is opened. Without it the table clients have no
/// table names to work with and no primary key to fill in.
public enum An5Metadata {

    /// Model name to table name, schema-qualified.
    public static let modelToTable: [String: String] = [
${models.map((model) => `        "${model.name}": "${this.tableName(model)}",`).join('\n')}
    ]

    /// Model name to its columns, as the runtime reads them.
    public static let modelFields: [String: [[String: Any?]]] = [
${models
            .map((model) => `        "${model.name}": [
${model.fields
            .map((field) => `            ["name": "${field.name}", "type": "${field.type}", "sql": "${field.sqlType}", "isOptional": ${field.isOptional}, "hasDefault": ${field.hasDefault}, "isId": ${field.isId}${field.description ? `, "description": ${swiftString(field.description)}` : ''}],`)
            .join('\n')}
        ],`)
            .join('\n')}
    ]

    /// Model name to its relations, keyed by relation name.
    public static let relationMap: [String: [String: [String: String]]] = ${models.some((model) => model.relations.length > 0) ? '[' : '[:]'}
${models.some((model) => model.relations.length > 0)
            ? models
                .filter((model) => model.relations.length > 0)
                .map((model) => `        "${model.name}": [
${model.relations
                .map((rel) => `            "${rel.name}": ["modelName": "${rel.type}", "relationType": "${rel.isArray ? 'many' : 'one'}", "foreignKey": "${rel.foreignKey || 'id'}", "localKey": "${rel.localKey || 'id'}"],`)
                .join('\n')}
        ],`)
                .join('\n') + '\n    ]'
            : ''}

    /// This schema, in the shape the runtime reads.
    public static var metadata: Metadata {
        Metadata([
            "modelToTable": modelToTable,
            "modelFields": modelFields,
            "relationMap": relationMap,
        ]) ?? .empty
    }
}
`;
        fs_1.default.writeFileSync(path_1.default.join(this.sourceDir, 'An5Metadata.swift'), content);
    }
    // ─── Config ──────────────────────────────────────────────────────────────────────
    generateConfig() {
        const content = `// This file is auto-generated. Do not edit deliberately.
import Foundation
import An5Adapters

/// Where the connection string comes from.
///
/// The \`AN5_DATABASE_URL\` environment variable first, then the \`AN5_CONNECTION_STRING\`
/// Info.plist entry an app bundle carries, so one build can be pointed at a different
/// database without a recompile.
public enum An5Config {

    public static func connectionString() throws -> String {
        if let fromEnvironment = ProcessInfo.processInfo.environment["AN5_DATABASE_URL"],
           !fromEnvironment.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return fromEnvironment.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if let fromBundle = Bundle.main.object(forInfoDictionaryKey: "AN5_CONNECTION_STRING") as? String,
           !fromBundle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return fromBundle.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        throw An5Error.configuration(
            "no connection string: set AN5_DATABASE_URL or the AN5_CONNECTION_STRING Info.plist entry")
    }
}
`;
        fs_1.default.writeFileSync(path_1.default.join(this.sourceDir, 'An5Config.swift'), content);
    }
    // ─── Client ──────────────────────────────────────────────────────────────────────
    generateClient(models) {
        let accessors = models.map((model) => ({
            property: SwiftGenerator.toLowerCamelCase(model.name),
            name: model.name,
            isView: model.isView === true,
        }));
        const unique = new Map();
        for (const entry of accessors) {
            const key = SwiftGenerator.toLowerCamelCase(entry.name);
            if (!unique.has(key))
                unique.set(key, { property: key, name: entry.name, isView: entry.isView });
        }
        let content = `// This file is auto-generated. Do not edit deliberately.
import Foundation
import An5Adapters

/// A typed client for one model.
///
/// The runtime's \`TableClient\` works on untyped rows so it stays independent of the
/// schema; this adds the model's own type on top, which is what makes
/// \`db.${Array.from(unique.values())[0]?.property ?? 'user'}.findMany()\` come back as
/// \`[${models[0]?.name ?? 'User'}]\` rather than \`[Row]\`.
public struct ModelClient<T> {

    private let table: TableClient
    private let read: (Row) -> T
    private let write: (T) -> Values

    init(table: TableClient, read: @escaping (Row) -> T, write: @escaping (T) -> Values) {
        self.table = table
        self.read = read
        self.write = write
    }

    /// The model this client reads and writes.
    public var model: String { table.model }

    public func findMany() throws -> [T] { try table.findMany().map { read($0) } }

    public func findMany(_ query: Query) throws -> [T] { try table.findMany(query).map { read($0) } }

    public func findMany(filter: Where) throws -> [T] { try table.findMany(filter: filter).map { read($0) } }

    public func findMany(filter: Where, _ query: Query) throws -> [T] { try table.findMany(filter: filter, query).map { read($0) } }

    public func findFirst(_ query: Query = Query()) throws -> T? { try table.findFirst(query).map { read($0) } }

    public func findFirst(filter: Where) throws -> T? { try table.findFirst(filter: filter).map { read($0) } }

    public func findFirst(filter: Where, _ query: Query) throws -> T? { try table.findFirst(filter: filter, query).map { read($0) } }

    public func findUnique(_ query: Query) throws -> T? { try table.findUnique(query).map { read($0) } }

    public func findUnique(filter: Where) throws -> T? { try table.findUnique(filter: filter).map { read($0) } }

    public func findUnique(filter: Where, _ query: Query) throws -> T? { try table.findUnique(filter: filter, query).map { read($0) } }

    public func count(_ filter: Where? = nil) throws -> Int { try table.count(filter) }

    /// Inserts a value and returns it as stored.
    @discardableResult
    public func create(_ value: T) throws -> T { read(try table.create(write(value))) }

    /// Inserts a value and returns it with the relations the query asked for.
    @discardableResult
    public func create(_ value: T, _ query: Query) throws -> T { read(try table.create(write(value), query)) }

    /// Inserts many values, one statement each.
    @discardableResult
    public func createMany(_ values: [T], skipDuplicates: Bool = false) throws -> Int {
        try table.createMany(values.map(write), skipDuplicates: skipDuplicates)
    }

    /// Updates the matching rows and returns the first of them re-read.
    @discardableResult
    public func update(filter: Where, data: T) throws -> T? { try table.update(filter: filter, data: write(data)).map { read($0) } }

    /// Updates the matching rows and returns the first of them re-read with \`query\` options.
    @discardableResult
    public func update(filter: Where, data: T, query: Query) throws -> T? { try table.update(filter: filter, data: write(data), query: query).map { read($0) } }

    /// Updates every matching row and gives back how many changed.
    @discardableResult
    public func updateMany(filter: Where?, data: T) throws -> Int { try table.updateMany(filter: filter, data: write(data)) }

    /// Deletes the matching rows and returns the one that was there first.
    @discardableResult
    public func delete(filter: Where) throws -> T? { try table.delete(filter: filter).map { read($0) } }

    /// Deletes the matching rows and returns the first match with \`query\` options resolved first.
    @discardableResult
    public func delete(filter: Where, query: Query) throws -> T? { try table.delete(filter: filter, query: query).map { read($0) } }

    /// Deletes every matching row, or the whole table when \`filter\` is \`nil\`.
    @discardableResult
    public func deleteMany(filter: Where? = nil) throws -> Int { try table.deleteMany(filter: filter) }

    /// Updates the matching row when it exists, creates it otherwise.
    @discardableResult
    public func upsert(filter: Where, create: T, update: T) throws -> T {
        read(try table.upsert(filter: filter, create: write(create), update: write(update)))
    }

    /// Updates the matching row when it exists, creates it otherwise, applying \`query\` options.
    @discardableResult
    public func upsert(filter: Where, create: T, update: T, query: Query) throws -> T {
        read(try table.upsert(filter: filter, create: write(create), update: write(update), query: query))
    }

    /// One row of aggregate values, keyed \`_count\`, \`_sum_<field>\` and so on.
    public func aggregate(_ aggregate: Aggregate) throws -> Row { try table.aggregate(aggregate) }

    /// One row per group, each carrying the group's count and aggregates.
    public func groupBy(_ aggregate: Aggregate) throws -> [Row] { try table.groupBy(aggregate) }

    /// One row per group from a typed \`GroupByBuilder\`.
    public func groupBy(_ builder: An5Orm.GroupByBuilder) throws -> [Row] { try table.groupBy(builder.build()) }

    /// Indexes non-null relational vector rows (plus optional BM25 \`textField\`) into the attached external vector store in batches.
    @discardableResult
    public func indexVectors(
        vectorField: String = "embedding",
        filter: Where? = nil,
        take: Int? = nil,
        batchSize: Int = 200,
        collection: String? = nil,
        namespace: String? = nil,
        textField: String? = nil
    ) throws -> Int {
        try table.indexVectors(
            vectorField: vectorField,
            filter: filter,
            take: take,
            batchSize: batchSize,
            collection: collection,
            namespace: namespace,
            textField: textField
        )
    }

    /// The rows nearest a vector or matching BM25/hybrid text via NBase.
    public func vectorSearch(
        _ vector: [Double]? = nil,
        take: Int = 10,
        filter: Where? = nil,
        vectorField: String = "embedding",
        metric: DistanceMetric = .cosine,
        collection: String? = nil,
        namespace: String? = nil,
        text: String? = nil,
        alpha: Double? = nil,
        rrfK: Int? = nil,
        rerank: Bool? = nil,
        includeText: Bool? = nil
    ) throws -> [T] {
        try table.vectorSearch(
            vector,
            take: take,
            filter: filter,
            vectorField: vectorField,
            metric: metric,
            collection: collection,
            namespace: namespace,
            text: text,
            alpha: alpha,
            rrfK: rrfK,
            rerank: rerank,
            includeText: includeText
        ).map { read($0) }
    }
}

/// A read-only, typed client for one view.
///
/// The name avoids the runtime's own \`ViewClient\`, which is wrapped here: the runtime
/// returns \`Row\` values and this maps them to the generated model. There are no write
/// methods, so writing through a view does not compile.
public struct ViewModelClient<T> {

    private let client: ViewClient
    private let read: (Row) -> T

    init(view: ViewClient, read: @escaping (Row) -> T) {
        self.client = view
        self.read = read
    }

    /// The view this client reads.
    public var view: String { client.view }

    public func findMany() throws -> [T] { try client.findMany().map { read($0) } }

    public func findMany(_ query: Query) throws -> [T] { try client.findMany(query).map { read($0) } }

    public func findMany(filter: Where) throws -> [T] { try client.findMany(filter: filter).map { read($0) } }

    public func findMany(filter: Where, _ query: Query) throws -> [T] { try client.findMany(filter: filter, query).map { read($0) } }

    public func findFirst(_ query: Query = Query()) throws -> T? { try client.findFirst(query).map { read($0) } }

    public func findFirst(filter: Where) throws -> T? { try client.findFirst(filter: filter).map { read($0) } }

    public func findFirst(filter: Where, _ query: Query) throws -> T? { try client.findFirst(filter: filter, query).map { read($0) } }

    public func findUnique(_ query: Query) throws -> T? { try client.findUnique(query).map { read($0) } }

    public func findUnique(filter: Where) throws -> T? { try client.findUnique(filter: filter).map { read($0) } }

    public func findUnique(filter: Where, _ query: Query) throws -> T? { try client.findUnique(filter: filter, query).map { read($0) } }

    public func count(_ filter: Where? = nil) throws -> Int { try client.count(filter) }

    /// One row of aggregate values, keyed \`_count\`, \`_sum_<field>\` and so on.
    public func aggregate(_ aggregate: Aggregate) throws -> Row { try client.aggregate(aggregate) }

    /// One row per group, each carrying the group's count and aggregates.
    public func groupBy(_ aggregate: Aggregate) throws -> [Row] { try client.groupBy(aggregate) }

    /// One row per group from a typed \`GroupByBuilder\`.
    public func groupBy(_ builder: An5Orm.GroupByBuilder) throws -> [Row] { try client.groupBy(builder.build()) }

    /// The rows nearest a vector or matching BM25/hybrid text via NBase.
    public func vectorSearch(
        _ vector: [Double]? = nil,
        take: Int = 10,
        filter: Where? = nil,
        vectorField: String = "embedding",
        metric: DistanceMetric = .cosine,
        collection: String? = nil,
        namespace: String? = nil,
        text: String? = nil,
        alpha: Double? = nil,
        rrfK: Int? = nil,
        rerank: Bool? = nil,
        includeText: Bool? = nil
    ) throws -> [T] {
        try client.vectorSearch(
            vector,
            take: take,
            filter: filter,
            vectorField: vectorField,
            metric: metric,
            collection: collection,
            namespace: namespace,
            text: text,
            alpha: alpha,
            rrfK: rrfK,
            rerank: rerank,
            includeText: includeText
        ).map { read($0) }
    }
}

/// The AN5 entry point: one typed client per model, over one connection.
///
/// \`\`\`
/// let db = try An5Db(path: ":memory:")
/// let ada = try db.user.findUnique(filter: ["name": "Ada"])
/// \`\`\`
public final class An5Db {

    /// The runtime underneath, for raw SQL and for anything the typed clients miss.
    public let an5: An5Adapter

${Array.from(unique.values())
            .map((entry) => `    /// ${entry.isView ? 'Reads' : 'Queries'} for \`${entry.name}\`.\n    public let ${entry.property}: ${entry.isView ? 'ViewModelClient' : 'ModelClient'}<${entry.name}>`)
            .join('\n\n')}

    /// Opens a database from a connection string, registering this schema with the runtime.
    public convenience init(connectionString: String) throws {
        if HttpVectorStoreClient.isVectorConnectionString(connectionString) {
            try self.init(vectorConnectionString: connectionString)
            return
        }
        let driver = try SQLiteDriver(path: An5Db.path(connectionString))
        self.init(adapter: An5Adapter(driver: driver,
                                          connectionString: connectionString,
                                          metadata: An5Metadata.metadata))
    }

    /// Opens a vector-only client from an external vector DB connection string.
    public convenience init(
        vectorConnectionString: String,
        transport: VectorHttpTransport? = nil
    ) throws {
        let adapter = try An5Adapter(
            vectorConnectionString: vectorConnectionString,
            metadata: An5Metadata.metadata,
            transport: transport
        )
        self.init(adapter: adapter)
    }

    /// Opens a vector-only client from a pre-configured \`HttpVectorStoreClient\`.
    public convenience init(vectorStore: HttpVectorStoreClient) {
        self.init(adapter: An5Adapter(vectorStore: vectorStore, metadata: An5Metadata.metadata))
    }

    /// Opens an in-memory or on-disk database, registering this schema with the runtime.
    public convenience init(path: String) throws {
        let driver = try SQLiteDriver(path: path)
        self.init(adapter: An5Adapter(driver: driver,
                                          connectionString: "sqlite::memory:",
                                          metadata: An5Metadata.metadata))
    }

    /// Wraps a runtime the caller already opened.
    public init(adapter: An5Adapter) {
        self.an5 = adapter
${Array.from(unique.values())
            .map((entry) => entry.isView
            ? `        self.${entry.property} = ViewModelClient(\n            view: adapter.view("${entry.name}"),\n            read: { ${entry.name}(row: $0) })`
            : `        self.${entry.property} = ModelClient(\n            table: adapter.table("${entry.name}"),\n            read: { ${entry.name}(row: $0) },\n            write: { $0.values })`)
            .join('\n')}
    }

    /// A typed client for a table outside this schema.
    public func table<T>(_ model: String, read: @escaping (Row) -> T, write: @escaping (T) -> Values) -> ModelClient<T> {
        ModelClient(table: an5.table(model), read: read, write: write)
    }

    /// A read-only client for a database view.
    public func view(_ name: String) -> ViewClient { an5.view(name) }

    /// The dialect the connection string points at.
    public var dialect: Dialect { an5.dialect }

    /// True when configured in vector-only mode without a relational SQL engine.
    public var isVectorStoreOnly: Bool { an5.vectorStoreOnly }

    /// Attaches or replaces the external vector store provider for sidecar search and indexing.
    public func setVectorStore(_ store: HttpVectorStoreClient?) {
        an5.setVectorStore(store)
    }

    /// Attaches or replaces the external vector store provider and returns this client.
    @discardableResult
    public func withVectorStore(_ store: HttpVectorStoreClient?) -> An5Db {
        an5.setVectorStore(store)
        return self
    }

    /// Checks health of the attached external vector store.
    public func vectorHealth() -> [String: Any] {
        an5.vectorHealth()
    }

    /// Lists collections or namespaces reported by the attached external vector store.
    public func listVectorCollections() throws -> [String] {
        try an5.listVectorCollections()
    }

    /// Runs a query and returns its rows keyed by column label.
    public func query(_ sql: String, _ parameters: [Any?] = []) throws -> [Row] {
        try an5.query(sql, parameters)
    }

    /// Runs a statement that returns no rows and gives back the affected row count.
    @discardableResult
    public func execute(_ sql: String, _ parameters: [Any?] = []) throws -> Int {
        try an5.execute(sql, parameters)
    }

    /// Runs \`body\` inside a transaction, committing on return and rolling back on failure.
    public func transaction<T>(_ body: (An5Adapter) throws -> T) throws -> T {
        try an5.transaction(body)
    }

    private static func path(_ connectionString: String) -> String {
        var target = connectionString.trimmingCharacters(in: .whitespacesAndNewlines)
        var lower = target.lowercased()
        if !lower.hasPrefix("sqlite:") && !lower.hasPrefix("file:")
            && (lower.hasPrefix("data source=") || lower.hasPrefix("datasource=")
                || (target.contains(";") && target.contains("="))) {
            for rawPart in target.split(separator: ";") {
                let part = rawPart.trimmingCharacters(in: .whitespacesAndNewlines)
                guard let eq = part.firstIndex(of: "=") else { continue }
                let key = part[..<eq]
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                    .lowercased()
                    .replacingOccurrences(of: " ", with: "")
                if key == "datasource" {
                    target = part[part.index(after: eq)...]
                        .trimmingCharacters(in: .whitespacesAndNewlines)
                        .trimmingCharacters(in: CharacterSet(charactersIn: "\\"'"))
                    lower = target.lowercased()
                    break
                }
            }
        }
        if lower.hasPrefix("sqlite://") {
            let rest = String(target.dropFirst("sqlite://".count))
            let bare = rest.split(separator: "?", maxSplits: 1).first.map(String.init) ?? rest
            if bare.lowercased() == "/:memory:" || bare.lowercased() == ":memory:" {
                return ":memory:"
            }
            return bare
        }
        if lower.hasPrefix("sqlite:") {
            let rest = String(target.dropFirst("sqlite:".count))
            let bare = rest.split(separator: "?", maxSplits: 1).first.map(String.init) ?? rest
            return bare.lowercased() == ":memory:" ? ":memory:" : bare
        }
        return target
    }
}
`;
        fs_1.default.writeFileSync(path_1.default.join(this.sourceDir, 'An5Db.swift'), content);
    }
    // ─── Helpers ─────────────────────────────────────────────────────────────────────
    tableName(model) {
        return model.schemaName ? `${model.schemaName}.${model.tableName}` : model.tableName;
    }
}
exports.SwiftGenerator = SwiftGenerator;
/** The runtime version the generated client declares a dependency on. */
const ADAPTER_VERSION = '0.2.11';
/** A Swift string literal for a schema description. */
function swiftString(value) {
    return JSON.stringify(value);
}
/**
 * Doc-comment text.
 *
 * A comment terminator inside a description would end this comment early and leave the rest
 * of the line as code, so it is split.
 */
function escapeDoc(value) {
    return value.replace(/\*\//g, '*\\/').replace(/\r?\n/g, ' ');
}
