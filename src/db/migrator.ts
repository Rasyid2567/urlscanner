import { getSqliteDbPath, isValidPostgresUri } from './configStore.js';
import { PostgresDatabase } from './postgres.js';
import { SqliteDatabase } from './sqlite.js';
import type { DatabaseConfig, MigrationDirection, MigrationResult } from './types.js';

export async function migrateDatabase(
  direction: MigrationDirection,
  config: DatabaseConfig,
  dataDir: string
): Promise<MigrationResult> {
  const uri = config.supabase_url.trim();
  if (!isValidPostgresUri(uri)) {
    throw new Error(
      'Supabase Postgres URI is missing or invalid (expected postgres:// or postgresql://).'
    );
  }

  const sqliteDb = new SqliteDatabase(getSqliteDbPath(dataDir));
  const pgDb = new PostgresDatabase(uri);

  try {
    await sqliteDb.init();
    await pgDb.init();

    if (direction === 'sqlite_to_supabase') {
      const dump = await sqliteDb.exportAllForMigration();
      const stats = await pgDb.importFromMigration(dump);
      return { direction, ...stats };
    }

    const dump = await pgDb.exportAllForMigration();
    const stats = await sqliteDb.importFromMigration(dump);
    return { direction, ...stats };
  } finally {
    await Promise.allSettled([sqliteDb.close(), pgDb.close()]);
  }
}
