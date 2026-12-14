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

    it('전용면적은 반올림하지 않고 원본 값 그대로 저장한다', async () => {
        const inserted = await db
            .insertInto('apt_trade')
            .values({
                sgg_code: '11440',
                sgg_name: '마포구',
                umd_name: '아현동',
                apt_name: '테스트정밀도',
                exclusive_area: '84.999',
                floor: 1,
                deal_amount: 1,
                deal_date: '2024-01-01',
            })
            .returning(['id', 'exclusive_area'])
            .executeTakeFirstOrThrow();

        await db.deleteFrom('apt_trade').where('id', '=', inserted.id).execute();

        expect(inserted.exclusive_area).toBe('84.999');
    });

    it('bigint(id, count(*))는 number로 돌려준다', async () => {
        const row = await db
            .selectFrom('apt_trade')
            .select((eb) => ['id', eb.fn.countAll().over().as('total')])
            .limit(1)
            .executeTakeFirstOrThrow();

        expect(typeof row.id).toBe('number');
        expect(typeof row.total).toBe('number');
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
