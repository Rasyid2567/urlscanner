import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseConfig, DatabaseInfo, DatabaseProvider } from './types.js';

export function getConfigPath(dataDir: string): string {
  return path.join(dataDir, 'config.json');
}

export function getSqliteDbPath(dataDir: string): string {
  return path.join(dataDir, 'scanner.db');
}

export function maskDatabaseUrl(uri: string): string {
  const trimmed = uri.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.password) {
      parsed.password = '****';
    }
    return parsed.toString();
  } catch {
    return trimmed.replace(/(:\/\/[^:@/\s]+):([^@/\s]+)@/, '$1:****@');
  }
}

export function isValidPostgresUri(uri: string): boolean {
  const trimmed = uri.trim();
  if (!/^postgres(ql)?:\/\//i.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return Boolean(parsed.hostname);
  } catch {
    return /^postgres(ql)?:\/\/[^/\s]+/i.test(trimmed) && trimmed.includes('@');
  }
}

export function loadDatabaseConfig(
  dataDir: string,
  env: NodeJS.ProcessEnv = process.env
): DatabaseConfig {
  let fileProvider: DatabaseProvider = 'sqlite';
  let fileSupabaseUrl = '';

  const configPath = getConfigPath(dataDir);
  if (fs.existsSync(configPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
        provider?: string;
        supabase_url?: string;
      };
      if (parsed.provider === 'supabase' || parsed.provider === 'sqlite') {
        fileProvider = parsed.provider;
      }
      if (typeof parsed.supabase_url === 'string') {
        fileSupabaseUrl = parsed.supabase_url.trim();
      }
    } catch {
      // Ignore corrupt config file and fall back to defaults
    }
  }

  const envProvider = env.URLSCANNER_DB_PROVIDER?.trim().toLowerCase();
  const envUrl = env.URLSCANNER_DATABASE_URL?.trim();

  const provider: DatabaseProvider =
    envProvider === 'supabase' || envProvider === 'sqlite' ? envProvider : fileProvider;
  const supabase_url = envUrl !== undefined && envUrl.length > 0 ? envUrl : fileSupabaseUrl;

  return { provider, supabase_url };
}

export function saveDatabaseConfig(dataDir: string, config: DatabaseConfig): void {
  fs.mkdirSync(dataDir, { recursive: true });
  const configPath = getConfigPath(dataDir);
  const payload: DatabaseConfig = {
    provider: config.provider === 'supabase' ? 'supabase' : 'sqlite',
    supabase_url: config.supabase_url.trim(),
  };
  fs.writeFileSync(configPath, JSON.stringify(payload, null, 2) + '\n', {
    encoding: 'utf8',
    mode: 0o600,
  });
  try {
    fs.chmodSync(configPath, 0o600);
  } catch {
    // Ignore on platforms where chmod is unsupported
  }
}

export function toDatabaseInfo(config: DatabaseConfig, dataDir: string): DatabaseInfo {
  return {
    provider: config.provider,
    sqlite_path: getSqliteDbPath(dataDir),
    supabase_url_masked: maskDatabaseUrl(config.supabase_url),
    has_supabase_url: config.supabase_url.trim().length > 0,
  };
}
