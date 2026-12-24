import { drizzle } from 'drizzle-orm/mysql2';
import mysql from 'mysql2/promise';
import * as schema from './schema'; // ✅ ensure this imports all table definitions
import { dbConnectionSettings } from './db-config';

const settings = dbConnectionSettings();

// Name the variables that are missing or empty, so a deployment with a mistyped
// or unset variable can be fixed from the log alone. Values are never logged.
if (settings.urlProblem) console.warn(settings.urlProblem);
if (settings.missing.length > 0) {
  console.warn(
    `Database environment variables not configured: ${settings.missing.join(', ')} ${settings.missing.length === 1 ? 'is' : 'are'} missing or empty. ` +
      'Set them (or a single DATABASE_URL of the form mysql://user:password@host:3306/database) in the deployment ' +
      'environment and redeploy; the database cannot be used until then.'
  );
}

function intFromEnv(name: string, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(parsed) ? Math.min(Math.max(parsed, min), max) : fallback;
}

/**
 * DB_SSL=true      encrypt the connection and verify the server certificate
 * DB_SSL=no-verify encrypt only (for servers with a self-signed certificate)
 * unset / other    plain connection (unchanged default)
 */
function sslFromEnv(): mysql.PoolOptions['ssl'] {
  if (settings.ssl === 'true') return { rejectUnauthorized: true };
  if (settings.ssl === 'no-verify') return { rejectUnauthorized: false };
  return undefined;
}

function createPool(): mysql.Pool {
  // Connections one server instance may open. The database is shared with the
  // admin panel, so keep this small; raise DB_POOL_SIZE on a single long-running server.
  const connectionLimit = intFromEnv('DB_POOL_SIZE', 5, 1, 100);

  return mysql.createPool({
    host: settings.host,
    user: settings.user,
    password: settings.password,
    database: settings.database,
    port: settings.port,
    ssl: sslFromEnv(),
    // MySQL 8 accounts (caching_sha2_password) log in over a plain connection by
    // fetching the server's public key. mysql2 3.27 refuses that unless told
    // otherwise, which would stop the app from connecting. Someone able to alter
    // traffic between app and database could abuse it: set DB_SSL when they are
    // not on the same machine or private network. With TLS this is not used.
    allowPublicKeyRetrieval: sslFromEnv() === undefined,
    waitForConnections: true,
    connectionLimit,
    // Idle connections are only closed when maxIdle is below connectionLimit.
    maxIdle: Math.max(1, Math.min(2, connectionLimit - 1)),
    idleTimeout: 60_000,
    connectTimeout: 10_000,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10_000,
    // SECURITY: with the mysql2 default (false) a JSON object that reaches a
    // query parameter is expanded into `key` = value SQL, so a request body
    // like {"status": {"total_amount": "0"}} would rewrite other columns or
    // match every row. With true, objects are bound as a plain string.
    stringifyObjects: true,
  });
}

// One pool per server instance. Without the global, every hot reload in
// development (and every re-evaluation of this module) would open a new pool
// and leak the old connections.
const globalForDb = globalThis as unknown as { __storefrontDbPool?: mysql.Pool };
const pool = globalForDb.__storefrontDbPool ?? createPool();
globalForDb.__storefrontDbPool = pool;

export const db = drizzle(pool, { schema, mode: "default" });
