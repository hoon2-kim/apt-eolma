import type { Kysely } from 'kysely';
import { Migrator } from 'kysely/migration';
import { createDb } from './database.module';
import * as m001 from './migrations/001_init';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 어떤 스키마 타입의 db든 받는다
export async function migrateToLatest(db: Kysely<any>): Promise<void> {
    const migrator = new Migrator({
        db,
        provider: { getMigrations: async () => ({ '001_init': m001 }) },
    });

    const { error } = await migrator.migrateToLatest();
    if (error) {
        throw error;
    }
}

if (require.main === module) {
    const db = createDb(process.env.DATABASE_URL!);
    migrateToLatest(db).finally(() => db.destroy());
}
