import { Provider } from './generator/src/field-types';
/**
 * Which commands can only run against SQL Server.
 *
 * `db:push` goes through the dialect layer in `./generator/src/dialect`;
 * `db:pull`, `db:migrate`, and `db:cleanup` support SQL Server, PostgreSQL,
 * MySQL, and SQLite and are gated by `pullProviderError()`,
 * `migrationProviderError()`, and `cleanupProviderError()` below.
 *
 * Not a reason to narrow the type tables though: the tables describe what each
 * provider accepts, which is what the generated client and the schema files must
 * stay within, whoever runs the commands.
 */
export declare const SQL_SERVER_ONLY_COMMANDS: Record<string, string>;
/**
 * Why `db:pull` cannot run against this provider, or null when it can.
 */
export declare function pullProviderError(provider: Provider, command?: string): string | null;
/**
 * Why `db:cleanup` cannot run against this provider, or null when it can.
 */
export declare function cleanupProviderError(provider: Provider, command?: string): string | null;
/**
 * Why a command cannot run against this provider, or null when it can.
 *
 * Returns the message instead of printing it and exiting, so this stays a plain
 * function: it is shared by command files, and a module that calls
 * `process.exit` cannot be imported outside a Node CLI — nor unit tested for the
 * thing it exists to say.
 */
export declare function sqlServerOnlyError(provider: Provider, command: string): string | null;
export declare function migrationProviderError(provider: Provider, command: string): string | null;
