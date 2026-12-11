import { join } from 'path';
import { DataSource, DataSourceOptions } from 'typeorm';

/**
 * Connection options shared by the Nest app and the TypeORM CLI.
 *
 * The schema is changed only by migrations (`src/database/migrations`), never
 * by `synchronize`, which could drop columns in the live finance data.
 */
export function databaseOptions(url: string | undefined): DataSourceOptions {
  return {
    type: 'postgres',
    url,
    entities: [join(__dirname, '..', '**', '*.entity{.ts,.js}')],
    // Only .js once compiled: a {.ts,.js} glob would also load the emitted .d.ts files.
    migrations: [join(__dirname, 'migrations', __filename.endsWith('.ts') ? '*.ts' : '*.js')],
    migrationsTableName: 'migrations',
    synchronize: false,
    ssl: {
      rejectUnauthorized: false,
    },
  };
}

// Used by the TypeORM CLI (npm run migration:*), which loads .env via --env-file.
export default new DataSource(databaseOptions(process.env.DATABASE_URL));
