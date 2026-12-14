import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Kysely, sql } from 'kysely';
import { createDb } from '../src/db/database.module';
import { migrateToLatest } from '../src/db/migrate';
import type { Database } from '../src/db/schema';

describe('DB 마이그레이션과 샘플 데이터', () => {
    let db: Kysely<Database>;

    beforeAll(async () => {
        db = createDb(process.env.DATABASE_URL!);
        await migrateToLatest(db);
    });

    afterAll(() => db.destroy());

    it('샘플 데이터를 넣으면 apt_trade에 행이 생긴다', async () => {
        const seedSql = readFileSync(join(__dirname, '../src/db/seed.sql'), 'utf8');
        await sql.raw(seedSql).execute(db);

        const { count } = await db
            .selectFrom('apt_trade')
            .select((eb) => eb.fn.countAll<string>().as('count'))
            .executeTakeFirstOrThrow();

        expect(Number(count)).toBeGreaterThan(0);
    });

    it('conversation·message 테이블과 읽기 전용 역할 apt_reader가 있다', async () => {
        const { rows } = await sql<{ name: string }>`
            select tablename as name from pg_tables where schemaname = 'public'
            union all
            select rolname from pg_roles where rolname = 'apt_reader'
        `.execute(db);

        expect(rows.map((r) => r.name)).toEqual(
            expect.arrayContaining(['apt_trade', 'conversation', 'message', 'apt_reader']),
        );
    });
});
