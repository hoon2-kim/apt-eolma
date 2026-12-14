import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'kysely';
import { createDb } from './database.module';

const db = createDb(process.env.DATABASE_URL!);
const seedSql = readFileSync(join(__dirname, 'seed.sql'), 'utf8');

sql.raw(seedSql)
    .execute(db)
    .finally(() => db.destroy());
