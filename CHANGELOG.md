# Changelog

## [Unreleased]

### Added
- **Cross-dialect `SortOrderInput` (`{ sort, nulls: 'first' | 'last' }`) support in standalone Go client generator (`generator/src/golang-generator.ts`)**: Added `formatOrderExpr()` and `parseSortOrderSpec()` inside `parseOrderByValue()` and `parseOrderByWithModel()` emitting native `NULLS FIRST`/`NULLS LAST` on PostgreSQL/SQLite and `CASE WHEN ... IS NULL` prefix ordering on MySQL/SQL Server with strict validation on `sort`, `nulls`, and unknown keys; guarded in `test/generator-regressions.test.js`.
- **Cross-dialect `SortOrderInput` (`{ sort, nulls: 'first' | 'last' }`) support in standalone `.NET` client generator (`generator/src/dotnet-generator.ts`)**: Added `FormatOrderExpr()` inside `An5WhereBuilder.BuildOrderBy()` emitting native `NULLS FIRST`/`NULLS LAST` on PostgreSQL/SQLite and `CASE WHEN ... IS NULL` prefix ordering on MySQL/SQL Server; guarded in `test/generator-regressions.test.js`.
- **Generator regression guards for Rust, Go, and .NET SQL parity (`test/generator-regressions.test.js`)**: Added assertions verifying `RustGenerator` `take: Some(0)` short-circuiting, `GolangGenerator` `escapeLikePattern()` / `ESCAPE '!'`, and `DotnetGenerator` `BuildLikeCondition()`, PostgreSQL `ILIKE`, and NULL-safe `IN`/`NOT IN` partitioning.
- **Expanded `sql-utils.ts` SQLite execution & contract tests (`test/query-semantics.test.js`)**: Added tests covering NULL-safe `in`/`notIn` (empty, mixed `[val, null]`, `[null]`, and `not: { in | notIn }` with `mode: 'insensitive'`), literal `LIKE` wildcard escaping (`%`, `_`, `!`, `[` with `ESCAPE '!'`), and `SortOrderInput` (`nulls: 'first' | 'last'` plus invalid-option rejection).

### Fixed
- **Literal `LIKE` wildcard escaping (`ESCAPE '!'`) and native PostgreSQL `ILIKE` in standalone `.NET` client generator (`generator/src/dotnet-generator.ts`)**: Added `BuildLikeCondition()` escaping `%`, `_`, `!`, plus `[` on SQL Server and `\` detection on MySQL via `ESCAPE '!'`, emitting native `ILIKE` on PostgreSQL, and wiring both typed `StringFilter` and dict `contains`/`startsWith`/`endsWith` predicates (matching `an5Adapters/dotnet`).
- **Literal `LIKE` wildcard escaping (`ESCAPE '!'`) in standalone Go client generator (`generator/src/golang-generator.ts`)**: Escaped `%`, `_`, `!`, plus `[` on SQL Server and `\` detection on MySQL via `escapeLikePattern()` inside both typed `StringFilter` and map-based `contains`/`startsWith`/`endsWith` predicates (matching `an5Adapters/golang`).
- **NULL-safe `in` / `notIn` partitioning in standalone `.NET` client generator (`generator/src/dotnet-generator.ts`)**: Partitioned `null`/`DBNull.Value` out of `IN (...)` / `NOT IN (...)` lists into explicit `IS NULL` / `IS NOT NULL` predicates and checked `allStrings` only on non-null items so `Mode = "insensitive"` preserves `LOWER(...)` wrapping when `null` is present.
- **Short-circuit `take: Some(0)` in generated Rust `find_many` and `group_by` (`generator/src/rust-generator.ts`)**: Returned `Ok(Vec::new())` when `args.take == Some(0)` (after serializing `where`/`having`/`order_by`) instead of passing `0` through `args.take.unwrap_or(0)` where `an5-adapters` treats `0` as "no limit".
- **SQL Server `LIKE` wildcard escaping & `SortOrderInput` (`nulls: 'first' | 'last'`) parity in `sql-utils.ts` (`sql-utils.ts`)**: Escaped `%`, `_`, `!`, and `[` with `ESCAPE '!'` inside `parseWhere()` `contains`/`startsWith`/`endsWith` predicates (only when special characters are present), and updated `buildOrderBy()` to support `{ sort, nulls: 'first' | 'last' }` via `CASE WHEN [col] IS NULL` ordering while skipping `undefined`/`null` values and rejecting invalid `nulls` options; verified in `test/unit.test.js`.
- **String, array, and boolean-map aggregate selector types on generated TypeScript `AggregateArgs` & `GroupByArgs` (`generator/src/code-generator.ts`)**: Expanded `_count`, `_sum`, `_avg`, `_min`, and `_max` selector types on generated TypeScript `<Model>AggregateArgs` and `<Model>GroupByArgs` to accept string field names (`'_all'` or scalar/numeric field names), string arrays, and boolean maps matching `@an5/adapters` and Python clients; verified in `test/generator-regressions.test.js` and `test/generator.test.js`.
- **Compound unique (`@@unique`) `WhereInput` typing across TypeScript & Python generators (`generator/src/code-generator.ts`, `generator/src/python-generator.ts`)**: Used `inputType()` (accepting `Date | string` for `DateTime` fields) plus `| null` nullability inside generated TypeScript `<Model>WhereInput` compound unique fields, and emitted typed `*CompoundUniqueInput` dataclasses (re-exported from `__init__.py`) and `snake_case` compound unique fields on generated Python `<Model>WhereInput`; verified in `test/generator-regressions.test.js`.
- **NULL-safe `in` / `notIn` filtering in `sql-utils.ts` and nullable Python filter list typing (`sql-utils.ts`, `generator/src/python-generator.ts`)**: Updated `sql-utils.ts` `parseWhere()` to split `null` out of `in`/`notIn` arrays into `(col IN (...) OR col IS NULL)` / `(col NOT IN (...) AND col IS NOT NULL)` predicates, and widened generated Python `StringFilter`, `IntFilter`, `NumberFilter`, and `DateTimeFilter` `in_`/`not_in` annotations to `Optional[List[Optional[...]]]` matching TypeScript's `(T | null)[]`; verified in `test/unit.test.js` and `test/generator-regressions.test.js`.

### Added
- **`<Model>OrderByWithAggregationInput` on generated TypeScript & Python clients (`generator/src/code-generator.ts`, `generator/src/python-generator.ts`)**: Generated `<Model>OrderByWithAggregationInput` (extending scalar `OrderByInput` with `_count`, `_sum`, `_avg`, `_min`, and `_max` aggregate sort fields including `SortOrderInput` null placement) and wired it into `<Model>GroupByArgs` across both languages (plus `namespace An5` and Python `__init__.py` exports); verified in `test/generator-regressions.test.js`.
- **`NullsOrder` and `SortOrderInput` generation on TypeScript & Python clients (`generator/src/code-generator.ts`, `generator/src/python-generator.ts`)**: Exported `An5.NullsOrder` (`'first' | 'last'`) and `An5.SortOrderInput` (`{ sort: SortOrder; nulls?: NullsOrder; }`) in generated `base.ts`/`index.ts` and allowed `An5.SortOrder | An5.SortOrderInput` on optional model fields in `<Model>OrderByInput`; generated and re-exported `SortOrderInput` (`an5_orm_types.py` / `__init__.py`) and widened `<Model>OrderByInput` plus `order_by` args (`FindManyArgs`/`FindFirstArgs`/`GroupByArgs`) to accept strings, `SortOrderInput`, or dicts cleanly; verified in `test/generator-regressions.test.js`.
- **`$use`/`$on`/`$off`/`$emit` and Python `use`/`on`/`off`/`emit` parity on generated clients (`generator/src/code-generator.ts`, `generator/src/python-generator.ts`)**: Exported `An5.An5MiddlewareParams`, `An5.An5Middleware`, `An5.An5QueryEvent`, and `An5.An5ErrorEvent` in generated `base.ts`/`index.ts`, added `$use`, `$on`, `$off` (with `'query'`/`'error'` overloads), and `$emit` on generated TypeScript `An5Client`, and added `use`, `on`, `off`, and `emit` delegation to `self.adapter` on generated Python `An5Client` so middleware/event registration does not fall through `__getattr__`; verified in `test/generator-regressions.test.js` and `test/generator.test.js`.
- **`An5DatabaseError` re-export in generated Python clients (`generator/src/python-generator.ts`)**: Exported `An5DatabaseError` alongside `An5NotFoundError` in generated `an5_client.py` and `__init__.py`; verified in `test/generator-regressions.test.js`.
- **`TransactionIsolationLevel`, `TransactionOptions`, and Python `transaction` options in generated clients (`generator/src/code-generator.ts`, `generator/src/python-generator.ts`)**: Exported `An5.TransactionIsolationLevel` and `An5.TransactionOptions` in generated `base.ts`/`index.ts`, updated generated TypeScript `An5Client.$transaction` and `$begin(options?: An5.TransactionOptions)` signatures, and updated generated Python `An5Client.transaction(fn, isolation_level=None, timeout=None)` forwarding; verified in `test/generator-regressions.test.js`.
- **Expanded nested relation write typing on TypeScript & Python `CreateInput` / `UpdateInput` (`generator/src/code-generator.ts`, `generator/src/python-generator.ts`)**: Added `connectOrCreate`, `deleteMany`, `updateMany`, `boolean | ...` support on `disconnect`/`delete`, nullable `set` + scalar `update`/`upsert` overloads on to-one relations in TypeScript, and optional relation write fields (`Optional[Dict[str, Any]] = None`) on generated Python `<Model>CreateInput`/`<Model>UpdateInput` dataclasses; verified in `test/generator-regressions.test.js`.
- **`createManyAndReturn` and `updateManyAndReturn` client interfaces and TypeScript/Python args (`generator/src/code-generator.ts`, `generator/src/python-generator.ts`)**: Added `createManyAndReturn` and `updateManyAndReturn` to generated TypeScript `TableClient` interfaces alongside exported `<Model>CreateManyArgs`, `<Model>CreateManyAndReturnArgs`, `<Model>UpdateManyArgs`, and `<Model>UpdateManyAndReturnArgs` types, and emitted/re-exported `<Model>CreateManyAndReturnArgs` and `<Model>UpdateManyAndReturnArgs` dataclasses in Python `an5_orm_types.py` and `__init__.py`; verified in `test/generator-regressions.test.js`.
- **`cursor` pagination fields on generated TypeScript & Python `FindManyArgs` and `FindFirstArgs` (`generator/src/code-generator.ts`, `generator/src/python-generator.ts`)**: Added `cursor?: <Model>WhereInput` (and `skip?: number` on `FindFirstArgs`) in TypeScript plus `cursor: Optional[<Model>WhereInput] = None` (and `skip: int = 0` on `FindFirstArgs`) in Python; verified in `test/generator-regressions.test.js`.
- **Non-nullable `findFirstOrThrow` / `findUniqueOrThrow` client interfaces and Python `An5NotFoundError` export (`generator/src/code-generator.ts`, `generator/src/python-generator.ts`)**: Added `findFirstOrThrow(args?: FindFirstArgs): Promise<T>` and `findUniqueOrThrow(args: FindUniqueArgs): Promise<T>` to generated TypeScript `TableClient` and `ViewClient` interfaces in `base.ts`, and imported/re-exported `An5NotFoundError` (`P2025`) in generated Python `an5_client.py` and `__init__.py`; verified in `test/generator-regressions.test.js`.
- **`<Model>Omit` and `omit` query/write typing across TypeScript & Python generators (`generator/src/code-generator.ts`, `generator/src/python-generator.ts`)**: Generated `<Model>Omit` types (exported cleanly in model files and `namespace An5`) and `omit?: <Model>Omit` across `FindManyArgs`, `FindFirstArgs`, `FindUniqueArgs`, `CreateArgs`, `UpdateArgs`, `UpsertArgs`, and `DeleteArgs` in TypeScript, plus `<Model>Omit` dataclasses (re-exported in `__init__.py`) and `omit` options on Python `FindManyArgs`/`FindFirstArgs`/`FindUniqueArgs`; verified in `test/generator-regressions.test.js`.
- **`distinct` typing on generated TypeScript & Python `FindManyArgs` and `FindFirstArgs` (`generator/src/code-generator.ts`, `generator/src/python-generator.ts`)**: Added `distinct?: <Model>ScalarFieldEnum | <Model>ScalarFieldEnum[]` to generated TypeScript `FindManyArgs`/`FindFirstArgs` (ordering `ScalarFieldEnum` above them cleanly) and `distinct: Optional[Union[str, List[str]]] = None` to generated Python `FindManyArgs`/`FindFirstArgs` dataclasses; verified in `test/generator-regressions.test.js`.

### Added
- **Generated Python `An5Client` pool & vector constructor options (`generator/src/python-generator.ts`)**: Added `sqlite_vec`, `vector_strategy`, `pool_min`, `pool_max`, and `connection_timeout` keyword/positional parameters to `An5Client.__init__()` and forwarded overridden options to `create_an5_adapter()`, enabling Tier 1 PostgreSQL `ThreadedConnectionPool` sizing and SQLite vector strategy selection directly on generated Python clients; verified in `test/generator-regressions.test.js`.
- **Provider & Python scaffolding in `init` (`init.ts`, `cli.ts`)**: Added `--provider <sqlite|postgres|mysql|mssql>` (accepting `postgresql`/`pg`/`sqlserver` aliases) and `--python` flags to `an5 init` so developers can scaffold Tier 1 PostgreSQL (`pgvector` `VECTOR(1536)`, `TIMESTAMPTZ`, `postgres://...`) plus Python/TypeScript projects (as well as MySQL and SQL Server templates) cleanly; verified across all providers × templates (`basic`, `rag-vector`, `api`) with `generate` in `test/cli.test.js`.
- **Automatic PostgreSQL `pgvector` extension provisioning in `db:push` and `db:migrate` (`generator/src/dialect.ts`, `generator/src/push-apply.ts`, `migration-core.ts`, `migrate.ts`)**: Added `extensionExists` / `createExtension` on `PushDialect` so `db:push` (`applySchema`) queries `pg_extension` and runs `CREATE EXTENSION IF NOT EXISTS "vector"` before creating/altering tables when a schema declares `VECTOR(...)` columns and `vector` is not yet installed, and updated `generateDiff()` / `cmdDiff()` / `cmdGenerate()` to prepend `CREATE_EXTENSION: vector` cleanly (omitting `DROP EXTENSION` on `-- migrate:down` and skipping when `'vector'` is already present in `pg_extension`); verified in `test/provider-push.test.js` and `test/migrate.postgres.test.js`.
- **Generated Python `An5Client` context-manager lifecycle and `view()` parity (`generator/src/python-generator.ts`)**: Added `view(name) -> ViewClient`, `close()`, `__enter__()`, and `__exit__()` on generated `An5Client` classes and imported `ViewClient` unconditionally so `with An5Client(...) as db:` and `db.view(...)` work directly without reaching into `db.adapter`, even on schemas without declared `view` blocks; verified in `test/generator-regressions.test.js`.
- **npm provenance attestation in release workflow (`.github/workflows/ci-release.yml`)**: Enabled `permissions: { contents: read, id-token: write }` and `npm publish --provenance --access public` on the `publish-npm` job for supply-chain verification on future npm releases.
- **Versioned schema IR contract (`an5-ir.json` / `generator/an5-ir.schema.json`, `generator/src/ir.ts`)**: Added `AN5_CONTRACT_VERSION` (`1.0.0`), `AN5_CONTRACT_MAJOR` (`1`), `buildSchemaIr()`, `parseContractMajor()`, and `validateSchemaIr()`, exported from `@an5/orm/generator`. The `generate` CLI now emits `an5-ir.json` beside `an5Metadata.ts` and embeds `contractVersion` / `CONTRACT_VERSION` into generated TypeScript and Python metadata (`an5Client` passes `contract_version` into `set_adapter_metadata()`). Verified in `test/ir-contract.test.js`. Also clarified `an5-orm` (PyPI thin shim) vs `an5-adapters` roles, Tier 1 focus (PostgreSQL + TypeScript/Python), and SQL/repository escape-hatch guidance in `README.md` and `pyproject.toml`.
- **Generated Go and .NET 6-provider external `VectorStore` parity (`generator/src/{golang,dotnet}-generator.ts`)** — expanded standalone Go (`DetectVectorProvider`, `CreateVectorStore`, `HttpVectorStoreClient`, `NewHttpVectorStore`) and .NET (`An5Provider.DetectVectorProvider`, `An5Provider.CreateVectorStore`, `HttpVectorStoreClient`, `An5DbContext`) clients to support Qdrant (`qdrant://`, `qdrant+http://`, `qdrant+https://`), Chroma (`chroma://`, `chroma+http://`, `chroma+https://`), Pinecone (`pinecone://`), Weaviate (`weaviate://`, `weaviate+http://`, `weaviate+https://`), and Milvus (`milvus://`, `milvus+http://`, `milvus+https://`) alongside NBase (`nbase://`) with `Health`/`HealthAsync`, `Upsert`/`UpsertAsync`, `Search`/`SearchAsync`, `ListVectorCollections`/`ListVectorCollectionsAsync` (including `Namespace`/`Collection` fallback), and GraphQL identifier guards for Weaviate; verified in `test/generator-regressions.test.js`.
- **Generated client `listVectorCollections` discovery parity across all 8 language generators (`generator/src/{code,python,dotnet,golang,rust,java,kotlin,swift}-generator.ts`)** — added `An5Client.$listVectorCollections()` (TypeScript), `An5Client.list_vector_collections()` (Python), `IVectorCollectionLister`, `NBaseVectorClient.ListVectorCollectionsAsync()`/`ListVectorCollections()`, and `An5DbContext.ListVectorCollectionsAsync()`/`ListVectorCollections()` (.NET), `VectorCollectionLister`, `NBaseVectorClient.ListCollections()`/`ListVectorCollections()`, and `An5DbContext.ListVectorCollections()` (Go), `An5Client::list_vector_collections()` (Rust), `An5DbContext.listVectorCollections()` (Java), `An5Db.listVectorCollections()` (Kotlin), and `An5Db.listVectorCollections()` (Swift), including configured collection fallback when discovery returns empty; verified in `test/generator-regressions.test.js`.
- **Generated client external `VectorStore`, `IndexVectors`, & NBase BM25/hybrid `VectorSearch` parity across Go and .NET (`generator/src/golang-generator.ts`, `generator/src/dotnet-generator.ts`)** — added standalone external vector-store interfaces (`VectorStoreProvider`/`HybridVectorStoreProvider` in Go, `IVectorStoreProvider`/`IHybridVectorStoreProvider` in .NET), built-in `NBaseVectorClient` REST clients (`nbase://`, `nbase+http://`, `nbase+https://`, FNV-1a 63-bit ID hashing, `/api/collections/<name>/...` scoping, `/health`, `/api/vectors`, `/api/search`, `/api/search/text`, `/api/search/hybrid`), vector-only constructors (`NewAn5DbContextVector`/`NewAn5DbContextWithVector` in Go, `An5DbContext(string)` / `An5DbContext(IVectorStoreProvider)` / `An5DbContext(string, HttpClient)` in .NET) with relational-only SQL guards, `SetVectorStore`/`WithVectorStore`/`VectorHealth` helpers, `TableClient.IndexVectors` (`TextField`, `Where`, `Take`, `BatchSize`, `Collection`, `Namespace`), and rank-preserving sidecar & NBase BM25/hybrid `VectorSearch` (`Collection`, `Namespace`, `Text`, `Alpha`, `RrfK`, `Rerank`, `IncludeText`, plus graceful SQL/in-memory fallback on provider HTTP failures) across both `TableClient` and `ViewClient`, completing all-8-language parity; verified in `test/generator.test.js`.
- **Generated client NBase BM25/hybrid `vectorSearch` & `textField` `indexVectors` parity across Python, Rust, Java, Kotlin, and Swift (`generator/src/{python,rust,java,kotlin,swift}-generator.ts`)** — added `An5Client.set_vector_store()` in `python-generator.ts`, `<Model>HybridVectorSearchArgs` plus `vector_search_hybrid()` (`text`, `alpha`, `rrf_k`, `rerank`, `include_text`) and `index_vectors_with_text(..., text_field)` in `rust-generator.ts`, 7-arg `indexVectors(..., textField, ...)` and 12-arg `vectorSearch(..., text, ..., alpha, rrfK, rerank, includeText)` overloads on `ModelClient` and `ViewClient` in `java-generator.ts`, optional `textField` on `indexVectors` plus optional `vector: null` and `text`/`alpha`/`rrfK`/`rerank`/`includeText` on `ModelClient`/`ViewClient.vectorSearch` in `kotlin-generator.ts`, and matching `textField`/`text`/`alpha`/`rrfK`/`rerank`/`includeText` parameters on `ModelClient`/`ViewModelClient` in `swift-generator.ts`; verified in `test/generator.test.js`.
- **Generated client external `VectorStore` parity across TypeScript, Python, Rust, Java, Kotlin, and Swift (`generator/src/{code,python,rust,java,kotlin,swift}-generator.ts`)** — extended `code-generator.ts` (`TableClient`/`ViewClient.vectorSearch` with `collection`/`namespace`/`text`/hybrid options, `TableClient.indexVectors`, and `An5Client.$vectorHealth`), `python-generator.ts` (`An5Client.vector_store`, `vector_store_only`, and `vector_health`), `rust-generator.ts` (`<Model>VectorSearchArgs` `collection`/`namespace`, `vector_search` forwarding to `vector_search_with_scope`, `<Model>Client.index_vectors`, and `An5Client` `connect_vector`/`from_vector_store`/`set_vector_store`/`with_vector_store`/`vector_health`/`is_vector_store_only`), `java-generator.ts` (`ModelClient`/`ViewClient` 7-arg `vectorSearch(..., collection, namespace)`, `ModelClient.indexVectors` overloads, and `An5DbContext` `createVector`/`VectorStoreProvider` constructor/`vectorStore`/`setVectorStore`/`withVectorStore`/`isVectorStoreOnly`/`vectorHealth`), `kotlin-generator.ts` (`ModelClient`/`ViewClient` `vectorSearch(..., collection, namespace)`, `ModelClient.indexVectors`, and `An5Db` `VectorStoreProvider` constructor/`vectorStore`/`isVectorStoreOnly`/`setVectorStore`/`withVectorStore`/`vectorHealth`), and `swift-generator.ts` (`ModelClient`/`ViewModelClient` `vectorSearch(..., collection:, namespace:)`, `ModelClient.indexVectors`, auto-detected vector URI `An5Db(connectionString:)`, `An5Db(vectorConnectionString:transport:)`, `An5Db(vectorStore:)`, `isVectorStoreOnly`, `setVectorStore`/`withVectorStore`, and `vectorHealth`); verified in `test/generator-regressions.test.js`.
- **Streaming SAX snapshot metadata inspection and row-by-row restore (`data-snapshot.ts`, `snapshot.ts`)** — added `SnapshotJsonParser` (`streamSnapshotTableRows()`, `listDataSnapshotsAsync()`, `resolveDataSnapshotMetadataAsync()`) over `fs.createReadStream` and `zlib.createGunzip` so `db:snapshot list`, `db:restore --preview`, and `restoreDataSnapshot()` inspect multi-gigabyte `.json` and `.json.gz` dumps in `O(tables)` memory without whole-file `readFileSync` / `gunzipSync` / `JSON.parse`, and stream rows one object at a time in foreign-key `insertOrder` with backpressure; also updated `summarizeSnapshotFileSync()` to scan uncompressed `.json` snapshots in 64 KB chunks; verified in `test/migration-safety.test.js`.
- **MySQL 8.4 generated migration preflight checks (`migration-core.ts`, `migrate.ts`)** — enabled `-- migrate:preflight` guards for MySQL across `buildAlterColumnPreflightSql()` (NULLs on `NULL -> NOT NULL`, `VARCHAR`/`CHAR`/`*TEXT` shrinking via `char_length()`, `VARBINARY`/`BINARY` shrinking via `octet_length()`), `buildAddColumnPreflightSql()` (non-nullable additive columns without `@default` on non-empty tables), and `buildUniqueConstraintPreflightSql()` (duplicate non-NULL value checks for field `@unique` and composite `@@unique`), emitting standalone pure-SQL scalar derived-table guards (`_an5_fail`) with structured `/* an5 migration preflight failed: ... */` diagnostics surfaced cleanly by `executeBatches()` before implicit-committing DDL executes; fixed `buildIndexDiff()` to skip duplicate preflight checks on columns newly introduced by `ADD_COLUMN` in the same migration (preventing `Unknown column` errors before `-- migrate:up` runs), and verified in `test/migrate.mysql.test.js` and `test/mysql-migrate.integration.test.js`.
- **.NET generator MySQL 8.4 dialect support (`generator/src/dotnet-generator.ts`)** — added `An5Dialect.Mysql` (`mysql://`, `mysql2://`, `mariadb://`, `Port=3306`), `An5Provider.NormalizeMysql()` URI-to-ADO normalization, `MySqlConnector.MySqlConnection` dispatch in `An5Provider.Open()`, backtick identifier/table quoting with `dbo.` stripping in `Quote`, `QuoteTable`, and `TableName`, `LIMIT 18446744073709551615 OFFSET` skip-only pagination across `BuildFindSql` and both `GroupBy` overloads, and fallback scoping in `VectorSearch` for generated `.NET` clients; verified in `test/generator-regressions.test.js`.
- **Go generator MySQL dialect support (`generator/src/golang-generator.ts`)** — added `DialectMysql`, `NormalizeMysqlDsn()`, backtick identifier/table quoting with `dbo.` prefix normalization, `LIMIT 18446744073709551615 OFFSET` skip-only pagination in `buildSelectQuery` and `GroupBy`, and fallback scoping in `VectorSearch` for generated Go clients (`client.go`); verified in `test/generator-regressions.test.js`.
- **Streaming logical JSON and gzip (`.json.gz`) snapshot dumps & transparent restore (`data-snapshot.ts`, `sqlite-snapshot.ts`, `snapshot.ts`, `cli.ts`)** — rewrote `snapshotDatabaseTables()` to stream paginated table rows incrementally through `WriteStream` (optionally piped through `zlib.createGzip()` when `--compress` / `--gzip` / `-z` is passed) with atomic `.tmp` rename and backpressure handling instead of buffering every table in memory, and updated `isDataSnapshotFileName()`, `listDataSnapshots()`, `readDataSnapshot()`, `resolveDataSnapshot()`, and `restoreDataSnapshot()` to inspect, retain, and restore both `.json` and `.json.gz` logical dumps seamlessly (saving compressed pre-restore safety backups automatically when restoring `.json.gz` snapshots); verified across `test/snapshot.test.js` and `test/migration-safety.test.js`.
- **Rust generator MySQL dialect support (`generator/src/rust-generator.ts`)** — added `Dialect::Mysql` (`mysql://`, `mysql2://`, `mariadb://`, `port=3306`) and backtick identifier quoting to generated Rust `filters.rs`.
- **Non-SQLite logical data dump and FK-safe restore (`data-snapshot.ts`, `snapshot.ts`, `sqlite-snapshot.ts`, `cli.ts`)** — extended `db:snapshot` (`list`, `create`, `restore`) and `db:restore` to support SQL Server, PostgreSQL, and MySQL in addition to file-backed SQLite `.bak` backups. Added `buildPagedSelectSql()`, `snapshotDatabaseTables()`, `decodeSnapshotValue()`, `resolveDataSnapshot()`, and `restoreDataSnapshot()` in `data-snapshot.ts` to export full paginated logical JSON dumps (`data-dump-<provider>.<timestamp>.json`, with optional `--tables`, `--page-size`, and `--max-rows`) beyond the 1,000-row migration cap, preview restores (`--preview`/`--dry-run`), save pre-restore safety backups (`pre-restore-<provider>.<timestamp>.json` unless `--no-snapshot` is passed), prompt interactively in TTY sessions (`--yes`/`-y`), delete child-first and insert parent-first by foreign-key dependency order inside transactions, handle SQL Server `SET IDENTITY_INSERT` automatically, and round-trip `$type: "bytes"` binary columns; verified across offline unit, SQLite FK/blob transaction, and live PostgreSQL/MySQL/SQL Server tests.

### Fixed
- **PostgreSQL `pg_toast%`/`pg_temp_%` view exclusion in `db:migrate` and live view migration coverage (`migrate.ts`, `test/migrate.postgres.test.js`, `test/postgres-migrate.integration.test.js`)**: Excluded `pg_toast%` and `pg_temp_%` schemas in `getExistingViews()` (matching `getExistingTables()`, `pull.ts`, and `cleanup-core.ts`) so temporary PostgreSQL views are not reported as orphan views by `db:migrate diff`/`generate`/`status`, and added offline and live PostgreSQL view creation, SQL replacement (`CREATE OR REPLACE VIEW`), in-sync `diff`, and definition-restoring rollback tests.
- **PostgreSQL native array (`TEXT[]`/`INTEGER[]`/`BYTEA[]`) & `json`/`jsonb` round-trip in `db:restore` (`data-snapshot.ts`)**: Added `getPostgresColumnKinds()` inspecting `pg_catalog.pg_type` (`typcategory = 'A'` and `typname IN ('json', 'jsonb')`) inside `restoreDataSnapshot()` and added `DecodeSnapshotValueOptions.pgKind` on `decodeSnapshotValue()` so PostgreSQL array columns receive decoded native JavaScript arrays (preventing `malformed array literal: "[...]"`) while `json`/`jsonb` columns (including scalar strings/numbers/booleans and JSON arrays) stay serialized as valid JSON; verified in `test/migration-safety.test.js` and `test/postgres-migrate.integration.test.js`.
- **PostgreSQL `pgvector` / synonym migration diffing & valid-index introspection (`generator/src/pull-schema.ts`, `migration-core.ts`, `migrate.ts`)**: Extracted shared `postgresUserDefinedType()` so both `db:pull` and `db:migrate` resolve PostgreSQL `USER-DEFINED` extension columns (`pgvector` `VECTOR(n)`, `GEOMETRY`, `GEOGRAPHY` with optional schema qualifiers such as `extensions.` or `"pg_ext".`); projected `udt_name`, `pg_catalog.format_type(...)`, `attnum > 0 AND NOT attisdropped`, and `pi.indisvalid` in `migrate.ts` PostgreSQL catalog queries; and canonicalized parameter spacing plus PostgreSQL type synonyms (`INT`/`INT4`, `INT8`, `INT2`, `BOOL`, `FLOAT4`, `FLOAT8`, `BPCHAR`, `DECIMAL`) in `normalizePostgresType()` to prevent false-positive `ALTER_COLUMN` diffs. Verified in `test/migrate.postgres.test.js` and `test/pull.postgres.test.js`.
- **PostgreSQL `db:pull` covering/partial index introspection & escaped `stringOption()` unescaping (`pull.ts`, `generator/src/attributes.ts`)**: Projected `(pi.indnkeyatts > 0 AND k.ord > pi.indnkeyatts) AS "isIncludedColumn"` and `pg_get_expr(pi.indpred, pi.indrelid) AS "filterDefinition"` via shared `accumulateCatalogIndexRows()` in `pull.ts` so `db:pull` preserves PostgreSQL `INCLUDE (...)` columns and `WHERE` partial-index predicates (`@@index(..., include: [...], filter: "...")`), and unescaped `\"` / `\\` in `stringOption()` so quoted column names inside partial-index `filter:` strings round-trip to valid SQL. Verified in `test/pull.postgres.test.js`.
- **Quote-aware dotted identifiers across logical snapshots and migrations (`data-snapshot.ts`, `migrate.ts`, `migration-core.ts`)**: Reused `splitQualifiedParts()` in `quoteQualifiedTableName()`, `dedupeTables()`, `qualifiedTableParts()`, `tableIdentityName()`, `isReservedMigrationTable()`, and SQL Server `quoteTableName()`, updated `migrate.ts` PostgreSQL table/view discovery to return `quote_ident(schemaname) || '.' || quote_ident(...)`, and preserved schema/table boundaries in `parseSchemaText()` when `@@schema` or `@@map` contains dots so dotted PostgreSQL schemas/tables round-trip across `db:migrate`, `db:snapshot`, and `db:restore`. Verified in `test/migrate.postgres.test.js` and `test/migration-safety.test.js`.
- **Quote-aware dotted identifiers & brace-safe schema scanning in `db:cleanup` (`cleanup-core.ts`, `generator/src/dialect.ts`)**: Reused `splitQualifiedParts()` in `cleanupObjectIdentity()` and `bareObjectName()`, quoted PostgreSQL catalog object names with `quote_ident(...)` in `listDatabaseObjects()` / `listForeignKeyEdges()`, and added brace-depth and block-comment tracking in `declaredCleanupObjects()` so inline blocks, `@default("{}")`, and `/* ... */` comments never misclassify active tables as orphans. Verified in `test/cleanup.test.js`.
- **Atomic `db:push` transactions & PostgreSQL dotted identifier / view schema fixes (`push.ts`, `generator/src/dialect.ts`)**: Wrapped live `db:push` runs inside `db.$transaction()` for transactional DDL providers (`postgres`, `sqlite`) so partial failures roll back cleanly, parsed quoted dotted identifiers via `splitQualifiedParts()` without splitting inside quotes (`"my.schema"."events.v2"`), and projected `schemaname AS "schemaName"` from `pg_views` in `buildViewDefinition('postgres')` for idempotent schema-qualified view comparisons. Verified in `test/provider-push.test.js` and `test/provider-push.sqlite.test.js`.
- **Balanced paren stripping and schema-qualified casts in PostgreSQL `stripPostgresTypeCast()` (`generator/src/pull-schema.ts`, `test/pull.postgres.test.js`)**: Replaced naive outer-paren regex stripping with quote-aware `unwrapOuterParens()`, replaced the 4-iteration cap with a strictly-shrinking loop for nested casts/parens, and supported schema-qualified trailing `::type` casts (e.g. `'active'::public.order_status`). Verified in `test/pull.postgres.test.js`.
- **IR contract validator parity & strictness (`generator/src/ir.ts`, `generator/an5-ir.schema.json`)**: Added `"googlesheets"` to `an5-ir.schema.json` `provider.enum` to match `PROVIDERS`, rejected whitespace in `parseContractMajor()`, validated `provider`, `relationName`, optional metadata fields (`viewSql`, `description`, `compoundUniques`), and rejected duplicate model/field/relation names. Verified in `test/ir-contract.test.js`.
- **PostgreSQL migration rollback DDL and dollar-quoted statement splitting (`migration-core.ts`)**: Parsed `tableSchemaPrefix` with `SQL_IDENT_PART` so dots inside quoted identifiers (`"my.schema"."events"`, `"reports.daily"`) are not split; added `extractQuotedIdentifier` so `ADD_INDEX` rollback unescapes only the matched delimiter; restricted PostgreSQL `ALTER_COLUMN` rollback to emit only the `TYPE` or `SET/DROP NOT NULL` clause that changed (falling back to both when unrecognized); and added dollar-quoted (`$$...$$` / `$tag$...$tag$`) handling to `splitSqlStatements`. Verified in `test/migrate.postgres.test.js`.
- **Rust generator single-row `delete()` safety & projections plus `create_with_projections()`, `upsert_with_projections()`, and `create_many_skip_duplicates()` (`generator/src/rust-generator.ts`)** — fixed generated Rust `${Model}Table::delete()` to call `TableClient::delete(&DeleteArgs)` (returning `Result<Option<Model>>`, forwarding `select`/`include` projections, and rejecting missing or empty `where_` filters instead of delegating to `delete_many()` and risking whole-table deletion), and added `create_with_projections()`, `upsert_with_projections()`, and `create_many_skip_duplicates()` wrappers while preserving existing `UserUpsertArgs` struct compatibility; verified in `test/generator.test.js` and `test/generator-regressions.test.js`.
- **Java, Kotlin, and Swift generators `delete()` & `upsert()` projection overloads (`generator/src/java-generator.ts`, `generator/src/kotlin-generator.ts`, `generator/src/swift-generator.ts`)** — added `An5Query` (`delete(where, query)`, `delete(query)`, `upsert(where, create, update, query)`), Kotlin `QueryBuilder` (`delete(filter, block)`, `upsert(filter, create, update, block)`), and Swift `Query` (`delete(filter:query:)`, `upsert(filter:create:update:query:)`) overloads to generated `ModelClient` classes so callers can resolve `include` relations and `select` projections directly through typed generated clients; verified in `test/generator-regressions.test.js`.
- **Go, Rust, and Swift generators connection dialect detection & SQLite DSN parity (`generator/src/golang-generator.ts`, `generator/src/rust-generator.ts`, `generator/src/swift-generator.ts`)** — aligned generated Go `detectDialect()`/`NormalizeSqliteDsn()` and Rust `Dialect::detect()` with `@an5/adapters` and `@an5/orm` `detectProvider()` (scheme precedence for `mssql://`/`sqlserver://`, query-string stripping before `.db`/`.sqlite`/`.sqlite3` checks, SQLite ADO `Data Source=:memory:` / file extraction without misclassifying SQL Server `Data Source=<host>`, MySQL `AllowPublicKeyRetrieval`/`AllowUserVariables`, and PostgreSQL `Host=...` ADO/libpq detection), and updated generated Swift `An5Db.path()` to extract ADO `Data Source=` paths and strip `sqlite://`/`sqlite:` prefixes case-insensitively with query cleanup while preserving POSIX triple-slash paths (`/abs/path.db`); verified in `test/generator-regressions.test.js`.
- **`.NET` generator `TableClient<T>.Create()`, `FindUnique()`, `Update()`, `Delete()`, and `Upsert()` DB-generated / auto-increment PK parity (`generator/src/dotnet-generator.ts`)** — emitted `ModelPrimaryKeys`, `ModelPrimaryKeyIsString`, and `ResolveIdField()` in `An5ClientMetadata`; updated generated `TableClient<T>.Create(T entity)` to assign `Guid.NewGuid().ToString()` only for empty string primary keys, omit unset numeric/`Guid.Empty` primary keys via `IsUnsetNonStringId()`, emit `DEFAULT VALUES` / `() VALUES ()` for empty/unset payloads, retrieve DB-generated rows and defaults via `INSERT ... RETURNING *` (PostgreSQL/SQLite), `INSERT ... OUTPUT INSERTED.*` with trigger-table fallback (MSSQL), `LastInsertedId` via `ExecuteInsert()` (MySQL), and sorted `ORDER BY <id> DESC` fallback while hydrating both `entity` and the returned instance; updated `TryGetReaderColumnName()`, `FindUnique()`, `Update()`, `Delete()`, and `Upsert()` to resolve entity `[Key]`/`ModelPrimaryKeys` columns instead of hardcoding `"Id"`; verified in `test/generator-regressions.test.js`.
- **Go generator `TableClient[T].Create()`, `Delete()`, and `Upsert()` DB-generated / auto-increment PK parity (`generator/src/golang-generator.ts`)** — emitted `pk:"true"` tags on `@id` struct fields and `ModelPrimaryKeyIsString` in `metadata.go`; updated generated `TableClient[T].Create()` to handle nil guards, generate UUIDv4 via `crypto/rand` only for omitted string primary keys, emit `DEFAULT VALUES` / `() VALUES ()` for zero-value inserts, retrieve DB-generated primary keys and server defaults via `INSERT ... RETURNING *` (PostgreSQL/SQLite), `INSERT ... OUTPUT INSERTED.*` with trigger-table fallback (MSSQL), `LastInsertId()` lookup (MySQL), and sorted `ORDER BY <id> DESC` fallback while hydrating both `*entity` and the returned `*T`; also fixed `Delete()` and `Upsert()` to resolve the schema primary key instead of passing `nil` to `FindUnique()` or hardcoding `"id"`; verified in `test/generator-regressions.test.js`.
- **SQLite snapshot path resolution for ADO `Data Source=` and URI query parameters (`sqlite-snapshot.ts`)** — updated `resolveSqliteFilePath()` (shared by `db:push`, `db:migrate`, `db:cleanup`, `db:snapshot`, and `db:restore`) to extract ADO/keyword `Data Source=` / `DataSource=` database paths, strip `?query` and `#fragment` parameters on `sqlite:`/`file:` URIs and bare suffix paths, normalize `sqlite://localhost/` and `file://localhost/` prefixes, and return `null` for in-memory (`file::memory:?...`, `Data Source=:memory:`) or non-SQLite targets (including SQL Server `Data Source=<host>;Initial Catalog=...`); verified in `test/unit.test.js` and `test/snapshot.test.js`.
- **PostgreSQL `GENERATED ALWAYS AS IDENTITY` and sequence reset on logical snapshot restore (`data-snapshot.ts`)** — updated `restoreDataSnapshot()` to inspect `pg_attribute` / `pg_get_serial_sequence` / `pg_sequence` per restored PostgreSQL table, emit `OVERRIDING SYSTEM VALUE` when inserting explicit values into `GENERATED ALWAYS AS IDENTITY` columns, and run bounded `SELECT setval(...::regclass, ...)` after restoring each table (including empty 0-row tables and 64-bit `BIGSERIAL` bounds) so subsequent auto-increment inserts do not fail with duplicate primary keys; verified in `test/migration-safety.test.js` and `test/postgres-migrate.integration.test.js`.
- **`.NET` generator `An5Provider.Detect()` SQL Server `Data Source=...` parity (`generator/src/dotnet-generator.ts`)** — replaced unconditional `cs.Contains("data source=")` matching with `IsSqliteDataSource(cs)` so generated `.NET` clients route SQL Server `Data Source=<host>;Initial Catalog=...` strings to `An5Dialect.Mssql` rather than `Sqlite`, while preserving SQLite `Data Source=*.db`/`:memory:` and PostgreSQL `port=5432` detection; verified in `test/generator-regressions.test.js`.
- **Generator `detectProvider()` ADO & `file:` parity (`generator/src/config.ts`)** — aligned `detectProvider()` with `@an5/adapters`, VS Code, and `@an5/agent` so `file:` SQLite URIs, `Data Source=:memory:` / `*.sqlite`/`*.sqlite3`/`*.db`, MySQL ADO (`Port=3306`, `AllowPublicKeyRetrieval=`, `AllowUserVariables=`), and PostgreSQL ADO/libpq (`Port=5432`, `Host=...` + `dbname`/`sslmode`/`SSL Mode`/`Username`/`Database`) resolve to the matching SQL provider without mistaking SQL Server `Data Source=<host>` for SQLite; verified in `test/config.test.js`.
- **`db:pull` model block replacement with braces and balanced `@default(...)` merging (`pull.ts`, `generator/src/pull-schema.ts`)** — replaced `modelRegex` (`[^}]*`) scans and updates in `pull.ts` with `blockRange(text, "model", ...)` (and hardened `blockRange()` for CRLF line endings and exact closing-brace lines), preventing models containing `@default("{}")`, `@description("... {}")`, or filtered indexes with `}` from truncating on `@@map`/`@@schema` lookup, dropping existing relations, or leaving trailing fragments after `db:pull`; also switched `existing.line` default/updatedAt preservation in `pull.ts` to balanced `attributeArgs()` / `hasAttribute()` so nested-parenthesis defaults such as `@default(now())` are not clipped, and added unit + SQLite end-to-end regression tests in `test/unit.test.js` and `test/pull.sqlite.test.js`.
- **Live MySQL migration test harness `mysql2://` URL support (`test/mysql-migrate.integration.test.js`)** — accepted `mysql2://` alongside `mysql://` and `mariadb://` in `MYSQL_DATABASE_URL` validation.
- **Generator `detectProvider` `mysql2://` parity (`generator/src/config.ts`)** — recognized `mysql2://` connection strings alongside `mysql://` and `mariadb://` in `detectProvider()` so schema type validation matches multi-language adapter detection; verified in `test/config.test.js`.
- **Go generator URI/DSN connection normalization helpers and SQL Server `@pN` placeholders (`generator/src/golang-generator.ts`)** — added `NormalizeDsn()`, `NormalizePostgresDsn()`, `NormalizeMssqlDsn()`, and `NormalizeSqliteDsn()` to generated Go clients (`client.go`) so semicolon `sqlserver://host:port;database=...` URIs, RFC `mssql://user:pass@host:port/db?...` URIs (converting path `/db` to `?database=db` so `go-mssqldb` does not treat it as a SQL instance name), ADO strings, and PostgreSQL URIs/ADO strings work directly with `database/sql`, and fixed `ph(n)` to emit native SQL Server `@p1`, `@p2`, ... instead of `?` for `DialectMssql`; verified in `test/generator-regressions.test.js`.
- **.NET generator URI connection normalization and dialect identifier quoting (`generator/src/dotnet-generator.ts`)** — added `An5Provider.NormalizePostgres()` (`postgres://` / `postgresql://` URIs including `sslmode`, `options=-c search_path=...`, `connect_timeout`, and `application_name` mapped to Npgsql keyword/value pairs) and `An5Provider.NormalizeMssql()` (`sqlserver://` / `mssql://` semicolon and RFC URIs mapped to SqlClient keyword/value pairs) inside `An5Provider.Open()`, and updated `TableClient<T>` (`FindMany`, `FindFirst`, `FindUnique`, `Create`, `Update`, `Delete`, `Count`, `UpdateMany`, `DeleteMany`, `Aggregate`, `GroupBy`, `VectorSearch`) to quote table names via `An5Provider.QuoteTable()` and resolve/quote schema column names via `An5ClientMetadata.ResolveColumn()`; verified in `test/generator-regressions.test.js` and live PostgreSQL/SQL Server `.NET` client runs.

## [1.6.0] - 2026-12-14

### Added
- **Destructive migration confirmation and non-SQLite pre-mutation data backups (`migration-core.ts`, `data-snapshot.ts`, `migrate.ts`, `cli.ts`)** — added `detectDestructiveSqlStatements()`, `extractDestructiveBackupTables()`, and `confirmDestructiveMigration()` plus `--yes` / `-y` flag support for `db:migrate apply` and `db:migrate rollback` (`parseMigrationCommandOptions` and CLI `--help`). Interactive terminals now warn and prompt before running executable `DROP` / `TRUNCATE` / `ALTER COLUMN` / `MODIFY COLUMN` SQL unless `--yes`/`-y` is passed, and non-SQLite providers (`mssql`, `postgres`, `mysql`) save bounded pre-mutation JSON row-data backups in `.an5/snapshots/pre-migrate-*.json` (up to 1,000 rows per affected table, retaining the 5 most recent backups) unless `--no-snapshot` is passed; verified in `test/migration-safety.test.js`.
- **SQL Server (`mssql`) `db:pull` and `db:migrate` test suites (`test/pull.mssql.test.js`, `test/migrate.mssql.test.js`)** — added dedicated offline unit coverage and isolated live SQL Server integration tests (wired into `test` and `test:integration:live`) verifying byte-length `VARCHAR`/`CHAR` vs UTF-16 `NVARCHAR`/`NCHAR` lengths, `DATETIME2`/`TIME`/`DATETIMEOFFSET` fractional precision, native `VECTOR(n)` introspection, covered/filtered `@@index(..., include: [...], filter: "...")` round-tripping, schema-qualified (`@@schema`) tables/views/rollbacks, and preflight `THROW` checks.
- **SQLite snapshot management and safe restore (`db:snapshot` / `db:restore`)** — added `snapshot.ts`, `parseSnapshotOptions`, `listSqliteSnapshots`, `resolveSqliteSnapshot`, and `restoreSqliteSnapshot` in `sqlite-snapshot.ts`, and wired `db:snapshot` (`list`, `create`, `restore [<file>] [--preview] [--no-snapshot]`) and `db:restore` into `cli.ts` and `package.json`. Restores stage the selected `.an5/snapshots/*.bak` file before taking a pre-restore safety backup (so retention pruning cannot delete the target snapshot), validate snapshot filenames against path traversal and cross-database mismatches, checkpoint WAL state before copying, and remove stale `-wal`/`-shm`/`-journal` sidecars.
- **Pre-mutation SQLite snapshots across `db:migrate` and `db:cleanup`** — extracted `sqlite-snapshot.ts` (`resolveSqliteFilePath` and `snapshotSqliteIfNeeded`) so `db:push`, `db:migrate:apply`, `db:migrate:rollback`, and `db:cleanup` all share one snapshot helper for file-backed SQLite databases (`sqlite:`, `file:`, and bare `.db`/`.sqlite`/`.sqlite3` targets), checkpoint WAL state (`PRAGMA wal_checkpoint(TRUNCATE)`) when a connection is open, retain the 5 most recent `.an5/snapshots/*.bak` backups without millisecond filename collisions, and support `--no-snapshot` (`--preview`/`--dry-run` and clean no-op runs skip snapshotting).

### Fixed
- **SQL Server `db:pull` character length scaling, covered index columns, and view schema qualification** — `sqlServerTypeForColumn()` (`generator/src/pull-schema.ts`) no longer halves single-byte `VARCHAR`/`CHAR` `max_length` values (only UTF-16 `NVARCHAR`/`NCHAR` divide by 2) and preserves non-default `DATETIME2`/`DATETIMEOFFSET`/`TIME` fractional scale (`< 7`). `pull.ts` now separates `sys.indexes` `INCLUDE` columns (`ic.is_included_column`) and `filter_definition` into `@@index(..., include: [...], filter: "...")` via `buildIndexDirectiveLine()` instead of mixing included columns into key columns, and passes schema-qualified view names to `OBJECT_ID(@p_0)` during view column introspection.
- **SQL Server `db:migrate` `DECIMAL`/`DATETIME2`/`VECTOR` diff parity and view comment stripping** — `migrate.ts` now queries `sys.columns.vector_dimensions` and `vector_base_type_desc` during SQL Server introspection when supported, `migration-core.ts` formats `VECTOR(n)` in `formatDbColumnSqlType()` and normalizes SQL Server type whitespace, `VECTOR(n, float32)`, and default `(7)` scale on `DATETIME2`/`TIME`/`DATETIMEOFFSET` during `generateColumnDiff()`, and `viewSqlBody()` (`generator/src/dialect.ts`) strips leading SQL comments before `CREATE [OR ALTER] VIEW ... AS` so SQL Server `OBJECT_DEFINITION` view headers (including migration `-- CREATE_VIEW` batch comments) compare in sync without spurious `ALTER COLUMN` or `CREATE_VIEW` diffs.
- **`db:push` SQLite WAL checkpointing before pre-mutation snapshot** — `push.ts` now runs `PRAGMA wal_checkpoint(TRUNCATE)` when an existing file-backed SQLite database is present before `snapshotSqliteIfNeeded`, matching `migrate.ts` and `cleanup.ts`.
- **Java `ModelClient` and `ViewClient` convenience overloads** — `JavaGenerator` (`generator/src/java-generator.ts`) now emits `findMany(Map<String, Object> where)`, no-arg `findFirst()`, and no-arg `count()` on both `ModelClient<T>` and `ViewClient<T>`, plus `createMany(List<T>)` and no-arg `deleteMany()` on `ModelClient<T>`, matching the Kotlin and Swift client surfaces.
- **`an5 init`, `an5 dev`, and `generate` target/dotenv handling** — `init.ts` now writes a valid `outputs.typescript` object (`{ outputDir, metadataFile }`) in `an5Orm.config.js` instead of a string that `validateConfig()` rejected, updates the `basic`, `rag-vector`, and `api` starter templates to use SQLite-valid column types (`TEXT`, `BOOLEAN`, `DATETIME`, `VECTOR(1536)`), rejects unknown CLI flags, and runs `an5 dev` subcommands inside the target directory while reporting the configured TypeScript output path. `loadConfig()` (`generator/src/config.ts`) now records `configuredOutputs` when `outputs` is specified in `an5Orm.config.js`, and `generator/src/index.ts` loads `.env` via `dotenv/config` and generates only the configured output targets instead of emitting all 8 languages into single-language projects (preserving all-8 generation when `outputs` is omitted or no config file is present).

## [1.5.1] - 2026-12-08

### Fixed
- **`db:push --dry-run` duplicate compound unique DDL and `db:pull` SQL Server catalog fixes** — `applySchema()` in `generator/src/push-apply.ts` now skips the post-create `@@unique` check when `CREATE TABLE` already embedded named unique constraints (`mssql`, `postgres`, `mysql`), eliminating duplicate `ALTER TABLE ... ADD CONSTRAINT` DDL and overcounted statements in `--dry-run` / `--preview` mode, and only increments `tablesAltered` when an existing table actually changes. `push.ts` now validates CLI flags via `parsePushOptions()` (`--dry-run`, `--preview`, `--no-snapshot`), sorts `.an5` files deterministically, rejects empty schema directories, and disconnects its adapter in `finally`. `pull.ts` now excludes `_an5_migrations` during SQL Server `sys.tables` introspection, uses schema-qualified `OBJECT_ID(@p_0)` lookups for non-`dbo` SQL Server table columns and indexes, and disconnects cleanly in `finally`.

### Added
- **Opt-in destructive migration workflow (`--allow-destructive`)** — `db:migrate diff --allow-destructive`, `db:migrate generate --allow-destructive`, and `generateDiff(..., { allowDestructive: true })` now emit executable `DROP INDEX`, `DROP CONSTRAINT`, `DROP COLUMN`, `DROP VIEW`, and `DROP TABLE` DDL across SQL Server, PostgreSQL, MySQL, and SQLite with risk warnings while keeping non-destructive commented drops as the safe default. Stale indexes and unique constraints are dropped before columns, views are dropped before tables, SQL Server column drops remove backing `sys.default_constraints`, SQLite handles inline-unique/PK drops and combined `ALTER COLUMN` rebuilds without recreating stale indexes, `_an5_migrations` is never dropped, and `-- migrate:down` marks destructive operations for manual rollback.

### Added
- **Multi-provider `db:cleanup` with `--preview` / `--dry-run` across SQL Server, PostgreSQL, MySQL, and SQLite** — extracted `cleanup-core.ts` and added `cleanupProviderError()` in `provider-support.ts` so `db:cleanup` now introspects catalogs, normalizes `@@schema`/`@@map` object names, orders orphan child tables before parent tables, drops blocking foreign keys across dialects (and suspends `PRAGMA foreign_keys` safely on SQLite), preserves `_an5_migrations` and `sqlite_%` internal tables, supports `--preview`/`--dry-run` (rejecting unknown options), and disconnects cleanly. Added `test/cleanup.test.js` covering all four SQL dialects, preview mode, provider refusal, and end-to-end SQLite execution.

### Added
- **Automatic SQLite table-rebuild DDL for `ALTER COLUMN` in `db:migrate`** — `generateColumnDiff()` and `buildDownMigrationSql()` now emit atomic SQLite table-rebuild DDL (`CREATE TABLE [_an5_new_...]`, `INSERT INTO ... SELECT ...`, `DROP TABLE`, `ALTER TABLE ... RENAME TO ...`, index/unique-constraint restoration, and reversible `-- migrate:down` rebuild SQL) when column types or nullability change on SQLite, while preserving unmapped columns and ordering `ADD_COLUMN`/`ADD_INDEX` operations cleanly. `migrate.ts` also accurately detects `AUTOINCREMENT` and explicit/inline SQLite index artifacts and suspends/verifies `PRAGMA foreign_keys` with `PRAGMA foreign_key_check` across transactional `apply` and `rollback`.

### Fixed
- **PostgreSQL schema-qualified index rollback and migration-table exclusion in `db:migrate`** — `buildDownMigrationSql()` and `buildIndexDiff()` now qualify `DROP INDEX` with the table's schema on PostgreSQL (e.g., `DROP INDEX "analytics"."ix_events_score"` for `@@schema("analytics")`), preventing rollbacks and stale-index comments from targeting `search_path` instead of the index's schema. `getExistingTables()` in `migrate.ts` now also excludes `_an5_migrations` (plus `pg_toast%`/`pg_temp_%`) on PostgreSQL and SQL Server so `db:migrate diff` stays in sync after migrations are applied.

### Added
- **PostgreSQL migration unit suite (`test/migrate.postgres.test.js`) and expanded multi-DB migration coverage** — added dedicated unit tests for PostgreSQL dollar-quoted/identifier statement splitting, catalog type normalization, schema-qualified index/constraint rollback SQL, and `ALTER COLUMN` preflight/rollback generation; added `rollback --to` end-to-end assertions to `test/migrate.sqlite.test.js`; and expanded `test/postgres-migrate.integration.test.js` and `test/mysql-migrate.integration.test.js` with live mapped/advanced index apply/sync/rollback scenarios.

### Added
- **`db:pull` for MySQL** — introspect MySQL / MariaDB `information_schema` tables, columns (`tinyint(1)` as `BOOLEAN`, `BIT(n)`, `DECIMAL(p,s)`, `DATETIME(n)`/`TIMESTAMP(n)`/`TIME(n)`, `ENUM`/`SET`, and `AUTO_INCREMENT`), defaults (including unquoted string defaults, empty strings, `uuid()`, `CURRENT_TIMESTAMP`, and `b'1'`/`b'0'` bit literals), unique constraints and indexes (preserving `map:` names), and views into `.an5` files. `pullProviderError()` now allows `mysql` alongside `mssql`, `postgres`, and `sqlite`, and `db:migrate diff` reports pulled MySQL schemas in sync.
- **`db:migrate` for MySQL** — `db:migrate` (`diff`, `generate`, `apply`, `rollback`, `status`) now supports MySQL alongside SQL Server, PostgreSQL, and SQLite. It introspects `information_schema` tables, columns (`TINYINT(1)`/`BOOLEAN`, `DECIMAL(p,s)`, `DATETIME(n)`, `ENUM`/`SET`), indexes, unique constraints, and views; generates MySQL `MODIFY COLUMN` alter/rollback statements, `DROP INDEX ... ON ...`, `ALTER TABLE ... DROP INDEX ...` unique constraint rollbacks, and `;`-delimited batches executed statement-by-statement; and coordinates concurrent runs with database-scoped `GET_LOCK`/`RELEASE_LOCK`.

### Fixed
- **MySQL `@unique` DDL syntax in `db:push` and `db:migrate`** — `dialectFor('mysql')` no longer emits invalid inline `CONSTRAINT ... UNIQUE` clauses on column definitions or `ALTER TABLE ... ADD`. Named `@unique` fields now emit table-level `CONSTRAINT ... UNIQUE (...)` clauses in `CREATE TABLE` and separate `ALTER TABLE ... ADD CONSTRAINT ... UNIQUE (...)` statements when altering existing tables.

### Added
- **`db:pull` for PostgreSQL** — introspect PostgreSQL tables, columns, primary keys, identity/sequence columns (`GENERATED ... AS IDENTITY` and `SERIAL`), unique constraints, indexes, defaults (including `gen_random_uuid()`, `now()`, and cast expressions like `'open'::character varying`), `pgvector`/`PostGIS` extension types (`VECTOR(n)`, `GEOMETRY`, `GEOGRAPHY`), non-default schemas (`@@schema(...)`), and views into `.an5` files. Constraint and index names differing from AN5 defaults are preserved via `map:` on named-constraint providers (`mssql`, `postgres`) so `db:migrate diff` reports pulled schemas in sync.
- **`db:pull` for SQLite** — introspect SQLite tables, indexes, defaults and views into `.an5` files alongside SQL Server. Declared column types are kept when `PROVIDER_FIELD_TYPES.sqlite` accepts them and otherwise mapped through SQLite's type-affinity rules (`INT` → `INTEGER`, `CHAR`/`CLOB`/`TEXT` → `TEXT`, `BLOB` → `BLOB`, and so on), so untyped view expressions still produce a usable schema. Providers other than SQL Server, PostgreSQL, and SQLite are refused by `pullProviderError()`, which names the provider and why `db:pull` cannot introspect it.

## [1.5.0] - 2026-11-28

### Added
- **PostgreSQL migrations** — `db:migrate` now introspects PostgreSQL tables, columns, views and indexes, generates PostgreSQL-specific DDL and rollback SQL, and records migration checksums in `_an5_migrations`.
- **Concurrent migration safety** — SQL Server and PostgreSQL migration operations use transaction-scoped locks; each migration's DDL and history update commit together.

### Changed
- **Preview and history safeguards** — migration previews do not create the history table, applied migration drift is rejected, and new migration files are created without overwriting existing files.
- **Provider scope is explicit** — PostgreSQL joins SQL Server for `db:migrate`; MySQL, SQLite and Google Sheets remain explicitly unsupported until their migration semantics are implemented.

## [1.4.0] - 2026-11-28

### Added
- **Typed relation filters in every generated client** — `ListRelationFilter` (`some`, `none`, `every`) for to-many relations and `RelationFilter` (`is`, `isNot`) for to-one relations in TypeScript, Python, .NET, Go, Rust, Java, Kotlin and Swift. Generated metadata now carries relation names, target models, foreign/local keys and `relationType`, so the runtime can build the correlated `EXISTS` query.
- **Case-insensitive string filters** — generated string filters expose `mode: 'insensitive'` (TypeScript, Go, Rust, .NET, Java, Kotlin and Swift; Python accepts the same key in filter dictionaries). PostgreSQL uses `ILIKE`; the other dialects compare `LOWER(...)`.
- **`groupBy` HAVING filters** — generated `GroupByArgs.having` and `<Model>AggregateHavingInput` accept aggregate filters (`_count`, `_sum`, `_avg`, `_min`, `_max`), grouped scalar fields, and `AND`/`OR`/`NOT`.
- **Per-field and filtered `_count`** — generated `_count` types select individual fields and relations, and `include._count` accepts `where` filters in every client.
- **Eager `include` parity for .NET, Go and Python** — nested relation selection, pagination and `_count`, plus `findUnique` query overloads in Java, Kotlin and Swift.
- **Rust query parity** — `aggregate`, `upsert`, batch mutations, nested `include`/`_count`, and `rename = "in"` support on `in_list`.
- **SQLite offset pagination** in the generated Go and Rust clients.

### Changed
- Generated TypeScript `_count` results keep their filtered types instead of widening to `number`.
- Where validation rejects unknown fields, operators and invalid `mode` values instead of ignoring them. Python filter dataclasses and snake_case query keys are accepted; Swift compares `NSNull` explicitly.

### Fixed
- Nested `not` filters inherit the outer `mode: 'insensitive'` and can override it locally.
- `select` is preserved when combined with `include`, and relation includes apply `take`/`skip` once per relation.
- Java, Kotlin and Swift generators no longer collide with a model field named `_count`.

## [1.3.7] - 2026-11-15

### Added
- **`an5 init` & `an5 dev` zero-config local sandbox**: Initialize a SQLite sandbox (`basic`, `rag-vector`, or `api` starter templates) and sync schema + generated client in one command.
- **`push --dry-run` / `--preview` & SQLite auto-snapshots**: Preview DDL statements without modifying the database and automatically save timestamped SQLite backups under `.an5/snapshots/` before pushing.
- **Actionable push error hints**: Surface clear next-step advice when configuration or `DATABASE_URL` is missing.

## [1.3.6] - 2026-11-07

### Added
- **Aggregate and GroupBy generation for .NET and Go** — code generators now emit type-safe `Aggregate` and `GroupBy` methods across .NET `An5DbContext` and Go `TableClient`.
- **PyPI publication workflow** — add automated PyPI release step using `PYPI_TOKEN`.

### Fixed
- **Python relation map registration** — import and register `RELATION_MAP` in `set_adapter_metadata` so related queries resolve model associations properly.
- **Python TypedDict row completeness** — include all model fields in `_<Model>Required` to prevent Pylance `reportTypedDictNotRequiredAccess` diagnostics on fetched rows.
- **Scalar column filtering in .NET** — filter out navigation relations from `Create` and `Update` parameter maps in generated .NET clients.
- **Go UpdateMany where clauses** — correctly serialize where arguments and filters for Go bulk update calls.

## [1.3.5] - 2026-11-05

### Added
- **Native SQL Server `VECTOR` catalog introspection in `db:pull`** — `sqlServerTypeForColumn` now formats introspected SQL Server 2025 vector columns with their defined dimensions (e.g., `VECTOR(1536)`) and half-precision base types (e.g., `VECTOR(3072, float16)`), preserving schema compatibility when running `db:push`.
- **Safe catalog discovery for `vector_dimensions`** — `pull.ts` probes `COL_LENGTH('sys.columns', 'vector_dimensions')` before selecting vector metadata columns, ensuring introspection succeeds across both SQL Server 2025 and older SQL Server instances (2019/2022).
- **Generated .NET client support for `ReadOnlyMemory` and `SqlVector<T>`** — `dotnet-generator` now generates `Bindable` and `DecodeVectorColumn` implementations that recognize `ReadOnlyMemory<float>`, `Memory<float>`, `ReadOnlyMemory<double>`, `Memory<double>`, and struct wrappers exposing `.Memory` such as `Microsoft.Data.SqlTypes.SqlVector<float>`.

### Fixed
- **Vector dimension validation for `float16`** — extended maximum vector dimension limit validation in runtime search from 1,998 to 3,996 when `elementType` is `float16`.

## [1.3.4] - 2026-11-05

### Added
- **Runnable CLI entry point (`an5`, `an5-orm`, `orm`)** — exposed CLI executable binaries via `package.json` `"bin"` pointing to `./dist/cli.js`, supporting `npx @an5/orm <command>`, `npx an5 <command>`, and `npx an5-orm <command>`.
- **Subcommand dispatch** — CLI dispatches `generate` / `codegen`, `db:push` / `push`, `db:pull` / `pull`, `db:migrate` / `migrate` (including `diff`, `generate`, `apply`, `rollback`, `status`, and colon notation `db:migrate:<cmd>`), `db:seed` / `seed`, and `db:cleanup` / `cleanup`, as well as `--version` and `--help`.
- **Pre-pack CLI validation** — `scripts/verify-pack.js` now verifies that all advertised `bin` entry points exist in the package tarball before publish.

### Fixed
- **Missing compiled entry-point files** — `push.ts`, `pull.ts`, `migrate.ts`, `seed.ts`, and `cleanup.ts` are now compiled into `dist/` alongside their `.d.ts` declarations via `tsconfig.cli.json`, eliminating the `could not determine executable to run` failure when invoked in consuming projects without `tsx` (#2).
- **Documentation for consuming projects** — updated `README.md` with explicit `npx @an5/orm <command>` invocations and examples for configuring consuming `package.json` scripts (`"generate": "an5 generate"`, `"db:push": "an5 db:push"`).

## [1.3.2] - 2026-10-21

### Fixed
- **Generated .NET client `VectorSearch` on `float[]` columns and Euclidean / dot metrics** — the standalone generated `TableClient<T>.VectorSearch` in-memory fallback (used for SQLite and when native database vector operators are unavailable) previously checked only `rawVal is string`, leaving `rowVector` as `null` and returning zero hits whenever the entity property was decoded into `float[]` by `DecodeVectorColumn`. It now decodes `float[]`, `double[]`, `byte[]`, `List<double>` and JSON text, and computes true Euclidean distance and negative dot product instead of reusing cosine similarity.
- **Generated Go client `VectorSearch` on SQLite** — `TableClient[T].VectorSearch` now skips the SQL Server `SELECT TOP ... VECTOR_DISTANCE(...) WITH (NOLOCK)` query when `c.Dialect == DialectSqlite`, going straight to the in-memory scoring path without an unnecessary failed query round trip.

## [1.3.1] - 2026-10-10

### Fixed
- The generated Java `An5DbContext` javadoc example called `findUnique(Filters.eq("name", "Ada"))`, but `Filters.eq` takes the filter value alone, so the example did not compile against the client it shipped with. It now builds a `UserWhere` with `StringFilter.is("Ada")` and passes `where.toMap()` to `findUnique`, which is the call the adapter accepts.
- The generated Python client documented examples that could not work. `an5_client.py` ordered results by `created_at`, while the SQL builder quotes a query key verbatim and the schema column is `createdAt`, so the query reached a column that does not exist; it now orders by `createdAt` and states that keys are schema field names. `an5_orm_types.py` showed `UserWhereInput(...)` as a query argument, but the Python adapter has no dataclass support and raises when one is passed; the module now documents the dataclasses as the filter shapes the client accepts and shows the dictionary form the adapter reads.

## [1.3.0] - 2026-10-08

### Added
- generate vector_search in the Rust client (6f43d54)
- Emit `vector_search` and `<Model>VectorSearchArgs` in the generated Rust client, matching
  the other seven clients. Python already exposed it through `AdapterTableClient`.
- `test/query-semantics.test.js` runs the six behaviours above against a real SQLite
  database, so they are asserted on SQL that actually executes.

### Changed
- Update `generator/src/code-generator.ts`.
- Update `generator/src/dialect.ts`.
- Update `generator/src/dotnet-generator.ts`.
- Update `generator/src/golang-generator.ts`.
- Update `generator/src/java-generator.ts`.
- Update `generator/src/kotlin-generator.ts`.
- Update `generator/src/rust-generator.ts`.
- Update `generator/src/swift-generator.ts`.
- Update `pyproject.toml`.
- Update `test/generator-regressions.test.js`.
- Update `test/live-db.integration.test.js`.
- Update `test/provider-push.sqlite.test.js`.
- A SQLite `VECTOR(n)` column is written as a BLOB of little-endian float32 and ranked inside
  the database, and a column that already holds JSON text is still read correctly, so an
  existing database needs no migration. The declared column type is unchanged: the storage is
  the runtime's decision, because SQLite stores the value the adapter binds whatever the DDL
  says. See the adapter changelog for the four ranking strategies.
- The generated Go client uses the same empty-branch and `NOT` semantics as `parseWhere`,
  so a schema produces consistent queries in both runtimes.
- `dist/` is regenerated to match the sources.

### Fixed
- The generated TypeScript client typed a `VECTOR(n)` column as `any`, so reading one gave no
  help from the compiler or an editor. The same fallthrough also reached every `BLOB` and
  `BIGINT` column, which came out as `any` instead of `Buffer` and `number | bigint`.
- The generated Go client could not store a vector at all. `database/sql` binds only a fixed
  set of types, so a `*[]float32` field reached the driver as `unsupported type []float32`, and
  on the way back the column's bytes were scanned straight into the slice. Writes now go
  through the float32 codec, reads decode the stored bytes, and the in-memory fallback scores
  the column too. Because a nullable column is spelled as a pointer to the slice, the codec
  unwraps one; missing that made the search silently return no rows.
- The generated Java client's `An5Values.asVector` re-parsed `[0.1, 0.2]` text, which a BLOB
  never matches, so a `VECTOR(n)` column read back as `null` on SQLite. It now delegates to
  the runtime codec, which accepts the bytes, the older JSON and an already-decoded array.
- The generated Kotlin client read a `VECTOR(n)` column as a `String`, because the row accessor
  had no vector case. It now reads it as a `DoubleArray`.
- The generated Swift client did not compile for a `VECTOR(n)` column: it called
  `An5Values.vector`, which exists in no runtime, and declared the property as a non-optional
  `[Double]` with a `= nil` default and an `if let` binding over it. It now reads through
  `row.vector` and keeps the property optional, as any nullable column is.
- The generated .NET client bound a `float[]` verbatim, which the provider has no mapping for.
  A vector is now bound as the JSON array SQL Server expects, and a `VECTOR` or JSON column is
  decoded into `float[]` on read instead of being left null.
- The example schema declares a real `VECTOR(3)` column, so the round-trip and the in-database
  ranking are exercised end to end in the example suites instead of only being compiled.
- **Empty and `undefined` branches of a filter were dropped instead of being honoured** —
  `parseWhere` now treats `OR: []` as matching no rows, an empty branch inside an `OR` as
  matching every row, and `NOT` over an array as `NOT (a OR b)` rather than `NOT (a AND b)`.
  A filter value of `undefined` is skipped instead of producing a broken clause.
  **This changes results.** Code relying on `OR: []` returning every row, or on `NOT`
  over an array only excluding rows that fail *all* conditions, will see different rows.
- **A generated Go client treated SQLite as SQL Server** — the bare connection string
  `"sqlite"` now selects the SQLite dialect instead of falling through to SQL Server and
  emitting SQL Server syntax against a SQLite file.
- **Generated Go clients kept the `dbo.` schema under SQLite** — the prefix is stripped
  for SQLite, which has no `dbo` schema. Other schemas are untouched.

## [1.2.0] - 2026-10-04

### Added
- Add JavaGenerator, KotlinGenerator and SwiftGenerator, with java, kotlin and swift output targets in an5Orm.config.js, `prepareCodeRequest` language detection, and MCP/agent tool support.
- Export prepareCodeRequest and detectCodeLanguage to prepare schema-grounded application code context for TypeScript, Python, .NET, Go and Rust, with explicit language ambiguity errors.
- Emit isId primary-key markers in generated TypeScript metadata.
### Changed
- Rename migration/release preview flags to --preview and migration option fields to preview. The old flag and option are removed; update scripts and MCP callers before upgrading.
- Reject unsupported migration flags before opening a database connection.

### Fixed
- **Generated Java `*Where.toMap()` dropped nested `AND`/`OR` conditions** — nested clauses
  went into the filter as objects, which the JDBC builder reads as an empty clause, so the
  query matched every row instead of the requested ones. Nested clauses are converted to
  maps, as the comment on `toMapValue` already said they had to be.
- **Generated Swift models did not compile** — relations were declared in an `extension`,
  and Swift forbids stored properties there. They are stored properties on the struct now,
  assigned in `init(row:)`.
- **Eager-loaded relations were missing from the generated Java, Kotlin and Swift models** —
  `fromRow` and `init(row:)` never read the relation key, so an `include` arrived as absent
  data. Included relations are now mapped onto the model.
- **Generated Swift `*Where` column filters never reached the adapter** — the filter tree
  carried only `AND`/`OR`/`NOT`, so a condition assigned to a column was dropped and the
  query matched every row. `build()` now merges every set column condition into the tree.

## [1.1.1] - 2026-10-03

- Correct empty and NOT filter branches and align built generator artifacts.

## [1.1.0] - 2026-10-02

### Added
- **Field types are validated per database provider** — the provider comes from the
  connection string (`DATABASE_URL` first, then `connectionString`), the same way
  `An5Adapter` picks its engine, and each provider has its own table of types in
  `generator/src/field-types.ts`. One shared list used to cover every database, so a
  type from the wrong provider passed validation and only failed at DDL time.
- **`db:push` writes the DDL of the provider it is connected to** — SQL Server,
  PostgreSQL, MySQL and SQLite each get their own quoting, catalog lookups, defaults
  and identity syntax through `generator/src/dialect.ts`. Before, every provider
  received SQL Server T-SQL and `sys.*` queries. Google Sheets reports that there is
  no DDL to send, since a sheet is a range of cells.
- **Every bad field type is reported at once**, with the provider and a "did you
  mean", instead of generating code with an `any` type or turning the token into a
  relation to a model that does not exist.

### Fixed
- **A schema for another database generated `dbo` table names** — the default schema
  was SQL Server's for every provider, so a SQLite or PostgreSQL project generated
  `[dbo].[users]` and every query failed (`no such table: dbo.users`, or invalid SQL on
  PostgreSQL). Those providers now get the bare name and let the adapter quote it per
  dialect, which all five clients already do. SQL Server output is unchanged.
- **`db:migrate` ignored `@@schema`** — the directive was dropped here while `db:push`
  and the generators honoured it, so a migration created the table in the connection's
  default schema and the client then read the one the schema file named.
- **`db:push` dropped columns silently** — SQLite types such as `INTEGER`,
  `BOOLEAN` and `BLOB` were generated into the client but not in the list
  `db:push` checked, so the column was never created and nothing said so.
- **`@default(autoincrement())` produced invalid SQL** — it was emitted as
  `INT DEFAULT IDENTITY(1,1)`; identity is a property of the column type, so it is
  now `INT IDENTITY(1,1)`. SQLite is checked up front, because it only
  auto-increments an `INTEGER PRIMARY KEY`.
- **`db:push` made a required column nullable** — `ALTER TABLE ... ADD` appended
  `NULL` to a column the schema marks required; the branch meant to emit
  `NOT NULL` sat behind an `else` that could not be reached.
- **A defaulted column was created nullable** — the presence of a `DEFAULT` was
  read as "nullability does not matter", so `createdAt DATETIME2 @default(now())`
  could still be left empty.
- **`@@schema("")` was ignored by `db:push`** — the directive exists for databases
  with no schemas, and push dropped it. `@@schema("main")` was ignored too, so the
  table landed in the connection's default schema while the generated client read
  the schema the schema file named.
- **`@@unique([a, b], map: "...")` was dropped by `db:push`** — the reader required
  the closing parenthesis right after the bracket, so a mapped directive was ignored
  while `db:migrate` still honoured it.
- **`db:pull` could write a schema that could not be generated again** — `sysname`
  and `timestamp` were not valid field types, so a column declared that way produced
  a `.an5` file the next `generate` rejected.
- **A relative config path lost the config** — `loadConfig('.')` found the file and
  then required it by bare name, which Node reads as a package, so the config was
  silently dropped.
- **A `.sqlite3` file was treated as SQL Server by the adapter** — the ORM read the
  provider as SQLite and wrote SQLite DDL, which the adapter then sent to SQL Server.
  Both now accept `.sqlite3` and both compare the scheme case-insensitively.
- **Connection strings with capitalised schemes were misread** — `MySQL://` selected
  SQL Server. A URI scheme is case-insensitive.

### Fixed
- **The published types required `@types/node`** — three exported functions took
  `NodeJS.ProcessEnv`, and a parameter type lands verbatim in the emitted `.d.ts`, so
  anything compiling against this package without `@types/node` was told to install
  it. They take a plain `Record<string, string | undefined>` now, and a test fails the
  build if a Node type reaches a declaration again.
- **The Go client generated every numeric column as a `string`** — the generators
  receive the TypeScript type, which is `number` for `INT`, `FLOAT` and `DECIMAL`
  alike, and the Go type table matched none of those. A Go client could only insert
  `"10"` into an `INT` column. The declared type now decides, through one shared
  resolver, in all four statically typed generators: `DECIMAL` is a `float`/`decimal`
  rather than an integer, and a `BIGINT` is 64-bit.
- **MySQL's `BIT` was a number in the TypeScript client and a boolean in the other
  four** — every other dialect's `BIT` is a boolean here, and `BIT` is a flag in
  practice, so it now is one everywhere.
- **`db:push` and `db:migrate` could name the same constraint differently** — `map:`
  on `@@unique([a, b], map: "UQ_x")` was read by `db:migrate` and ignored by `db:push`,
  which invented `UQ_<table>_compound_0`. Push created one constraint, the next
  migration kept trying to add the other. Both now use the mapped name, and the
  unnamed form still derives the same one in each.
- **A mapped table name containing a dot was read as a schema** — `@@map("reports.daily")`
  became `reports.daily` and so `[reports].[daily]`. The schema now comes from
  `@@schema` alone, composed once the model has been read, in either directive order.
- **A tool inventing a type named SQL Server types for any database** — the ORM exposes
  `defaultSqlTypeForTs`, so a project on another provider gets `VARCHAR(255)`,
  `TIMESTAMPTZ` or `TEXT` rather than `NVARCHAR(255)` and `BIT`, which the ORM's own
  validator then rejected.

### Changed
- **Generated numeric types are correct now, which is breaking for Rust consumers** —
  an `INT` column generates `i32` where it generated `i64` before, because the same
  bug put every numeric type in the 64-bit branch. Regenerate and fix the call sites.
- **A type the provider does not have is now an error** — this is the point of the
  change, and it is breaking for schemas that relied on the shared list. Replace
  `BOOLEAN` with `BIT` on SQL Server, `DATETIME2` with `DATETIME` on SQLite or MySQL,
  `INT` with `INTEGER` on PostgreSQL, and so on; the error names each field and the
  provider so the whole schema can be fixed in one pass.
- **`db:pull`, `db:migrate:*` and `db:cleanup` still require SQL Server** and now say
  so instead of failing inside the driver. `db:push` and `db:seed` are unaffected.

## [1.0.13] - 2026-10-02

### Added
- **`connectionString` in an5Orm.config.js** — db:push, db:pull, db:migrate:* and
  db:cleanup can take the connection from the config file. `DATABASE_URL` still
  wins, so a committed config can point at a development database while CI
  supplies its own. `db:pull` and `db:cleanup` previously passed
  `process.env.DATABASE_URL!` straight into the adapter with no check, so a
  missing variable surfaced as a crash inside the adapter rather than a message
  saying what was not set.
- **The config file is typed and validated** — it used to be read as `any`, with
  every field falling back through `config.outputs?.typescript?.outputDir ||
  'default'`. A typo like `outputDirs` was not an error; generation quietly
  wrote to the default directory while the config said otherwise. Every key is
  now known, every value has an expected type, and problems are reported
  together with a "did you mean" for a mistyped key.
- **SQLite for the generated .NET client** — the client works against
  `DbConnection`/`DbCommand` and picks the provider from the connection string,
  so MSSQL, Postgres and SQLite all work from one generated file. It also
  fixes the client for Postgres, which was generated as SQL Server only.
  `SELECT TOP 1` becomes `LIMIT 1` where needed, and the generated `dbo.` table
  prefix is stripped for SQLite, which has no schemas.

### Fixed
- **The PyPI version had drifted from the npm version** — `pyproject.toml`
  carried its own `version`, and nothing compared it to `package.json`. PyPI
  still held 1.0.9 while npm had reached 1.0.12, so the publish job built the
  old version and skipped it as already published: PyPI had not received a new
  release through this pipeline at all. Both are at 1.0.12 now, and
  `test/version-sync.test.js` fails the build if they disagree again.
- **The CLI commands are type-checked** — `tsconfig.json` excludes push, pull,
  migrate and cleanup because they run through tsx, so no compiler ever looked at
  them. A call to a function deleted from another file reached the live-DB job
  and failed there with `requireDatabaseUrl is not defined`, long after the
  change that removed it. `tsconfig.cli.json` checks them, and `test` runs it
  first.
- **`$queryRawUnsafe<any[]>` in db:pull and db:cleanup** — the generic argument
  is the row type, so this typed every row as an array and made `row.tableName`
  an error the compiler never saw. Both files also dereferenced `DATABASE_URL`
  with no check, so an unset variable crashed inside the adapter.
- **`generation.generateMetadata` is now read** — it was documented and defaulted
  but nothing consulted it. `generation.generateComments` is removed instead of
  left in place: no generator emitted comments, so the option promised something
  that did not happen.
- **The four CLI commands share one config loader** — each had its own copy of
  the unvalidated load, so they could disagree about what the file meant.
- **Row materialisation converts values** — `SetValue` was called with whatever
  the provider returned, so a `DateTime` property failed against SQLite's TEXT
  and an `int` property against its Int64. Conversion now matches the adapter's.

## [1.0.11] - 2026-10-01

- fix(ci): let `publish-npm` install without a lockfile, so a v* tag can actually reach `npm publish`
- chore: ignore `.npmrc`

## [1.0.10] - 2026-10-01

- fix(pack): verify the npm tarball before publishing, so a missing generator file can no longer ship again
- fix(build): stop ignoring the committed `dist/`, which silently dropped new build output from commits
- fix(build): normalise emitted files to LF, since TypeScript 7 ignores `newLine`

## [1.0.9] - 2026-08-19

- chore: update misc, build

## [1.0.8] - 2026-07-31

- chore: update build

## [1.0.7] - 2026-07-31

- chore: update misc

## [1.0.6] - 2026-07-31

- chore: update misc, generator

## [1.0.1] - 2026-07-05

- chore(readme): simplify and condense content
