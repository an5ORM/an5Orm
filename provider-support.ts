import { PROVIDER_LABELS, Provider } from './generator/src/field-types';

/**
 * Which commands can only run against SQL Server.
 *
 * `db:push` is not among them: it goes through the dialect layer in
 * `./generator/src/dialect`, so it writes the DDL each provider understands.
 * `db:pull` is not either: it reads the SQL Server, PostgreSQL, MySQL, and SQLite
 * catalogs and is gated by `pullProviderError()` below. `db:cleanup` is the one
 * that still emits T-SQL against `sys.*`; running it against another database fails on the first
 * catalog query with a driver error that says nothing about the real problem, or
 * worse, half-applies a change before it does. So the provider is checked up
 * front, where the message can name it.
 *
 * Not a reason to narrow the type tables though: the tables describe what each
 * provider accepts, which is what the generated client and the schema files must
 * stay within, whoever runs the commands.
 */
export const SQL_SERVER_ONLY_COMMANDS: Record<string, string> = {
  'db:cleanup': 'drop tables and foreign keys that are no longer in the schema',
};

/**
 * Why `db:pull` cannot run against this provider, or null when it can.
 */
export function pullProviderError(provider: Provider, command = 'db:pull'): string | null {
  if (provider === 'mssql' || provider === 'postgres' || provider === 'mysql' || provider === 'sqlite') return null;
  return (
    `❌ ${command} currently supports SQL Server, PostgreSQL, MySQL, and SQLite, but the connection string selects ` +
    `${PROVIDER_LABELS[provider]}.\n` +
    `   ${command} reads database catalog metadata to write schema files, and ` +
    `${PROVIDER_LABELS[provider]} catalog introspection is not supported yet.`
  );
}

/**
 * Why a command cannot run against this provider, or null when it can.
 *
 * Returns the message instead of printing it and exiting, so this stays a plain
 * function: it is shared by command files, and a module that calls
 * `process.exit` cannot be imported outside a Node CLI — nor unit tested for the
 * thing it exists to say.
 */
export function sqlServerOnlyError(provider: Provider, command: string): string | null {
  if (provider === 'mssql') return null;
  const what = SQL_SERVER_ONLY_COMMANDS[command] ?? 'run';
  return (
    `❌ ${command} only supports SQL Server, but the connection string selects ` +
    `${PROVIDER_LABELS[provider]}.\n` +
    `   ${command} ${what} using sys.* catalog views and T-SQL, so pointing it at ` +
    `${PROVIDER_LABELS[provider]} would run the wrong SQL.\n` +
    '   Use a SQL Server connection string, or generate and apply the schema with ' +
    `${PROVIDER_LABELS[provider]}'s own tooling.`
  );
}

export function migrationProviderError(provider: Provider, command: string): string | null {
  if (provider === 'mssql' || provider === 'postgres' || provider === 'mysql' || provider === 'sqlite') return null;
  return (
    `❌ ${command} currently supports SQL Server, PostgreSQL, MySQL, and SQLite, but the connection string selects ` +
    `${PROVIDER_LABELS[provider]}.\n` +
    `   ${command} requires relational DDL and a transaction-scoped migration lock; ` +
    `${PROVIDER_LABELS[provider]} is not supported by the migration engine yet.`
  );
}