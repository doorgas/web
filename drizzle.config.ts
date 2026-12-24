import type { Config } from 'drizzle-kit';
import { dbConnectionSettings } from './src/lib/db-config';

const settings = dbConnectionSettings();

export default {
  schema: './src/lib/schema.ts',
  out: './drizzle',
  dialect: 'mysql',
  dbCredentials: {
    host: settings.host,
    port: settings.port,
    user: settings.user,
    password: settings.password,
    database: settings.database,
  },
} satisfies Config;
