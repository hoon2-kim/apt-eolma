import { Pool } from 'pg';
import { createDb } from '../src/db/database.module';
import { migrateToLatest } from '../src/db/migrate';
import { TradeQueryRepository } from '../src/sql/trade-query.repository';

describe('TradeQueryRepository', () => {
    let readonlyPool: Pool;
    let repo: TradeQueryRepository;

    beforeAll(async () => {
        const db = createDb(process.env.DATABASE_URL!);
        await migrateToLatest(db);
        await db.destroy();

        readonlyPool = new Pool({ connectionString: process.env.DATABASE_READONLY_URL });
        repo = new TradeQueryRepository(readonlyPool);
    });

    afterAll(() => readonlyPool.end());

    it.each([
        ['1,500행이 나오는 SQL', 'select g from generate_series(1, 1500) g'],
        [
            '서브쿼리에만 LIMIT 1이 있는 SQL',
            'select s.g, t.g as h from (select g from generate_series(1, 1500) g limit 1) s cross join generate_series(1, 1500) t(g)',
        ],
        [
            'CTE 안에만 LIMIT이 있는 SQL',
            'with t as (select g from generate_series(1, 2000) g limit 1500) select * from t',
        ],
    ])('%s 은(는) 최대 1000행만 돌려준다', async (_name, sqlText) => {
        const { rows } = await repo.run(sqlText);
        expect(rows).toHaveLength(1000);
    });

    it('원래 ORDER BY 순서를 유지하고 컬럼명을 돌려준다', async () => {
        const { columns, rows } = await repo.run(
            'select g as n from generate_series(1, 1500) g order by g desc',
        );
        expect(columns).toEqual(['n']);
        expect(rows[0]).toEqual({ n: 1500 });
        expect(rows[999]).toEqual({ n: 501 });
    });

    it('결과 컬럼명이 겹치면 값이 덮어써지지 않게 별칭을 고치라는 오류를 던진다', async () => {
        await expect(repo.run('select 1 as value, 2 as value')).rejects.toThrow(
            /컬럼명이 겹칩니다: value/,
        );
        await expect(repo.run('select 1, 2')).rejects.toThrow(/\?column\?/);
    });

    it('date 값은 시간대 변환 없이 YYYY-MM-DD 문자열로 돌려준다', async () => {
        const { rows } = await repo.run("select date '2024-12-07' as deal_date");

        expect(rows).toEqual([{ deal_date: '2024-12-07' }]);
    });

    it('SQL 오류는 그대로 던지고 다음 조회는 정상으로 된다', async () => {
        await expect(repo.run('select no_such_column from apt_trade')).rejects.toThrow(
            /no_such_column/,
        );
        await expect(repo.run('select 1 as one')).resolves.toEqual({
            columns: ['one'],
            rows: [{ one: 1 }],
        });
    });

    it('apt_reader로 INSERT하면 권한 오류가 나고 행 수는 그대로다', async () => {
        const countRows = async () => {
            const result = await readonlyPool.query('select count(*)::int as n from apt_trade');
            return result.rows[0].n;
        };

        const before = await countRows();

        const insert = readonlyPool.query(`
            insert into apt_trade
                (sgg_code, sgg_name, umd_name, apt_name, exclusive_area, floor, deal_amount, deal_date)
            values
                ('1', 'x', 'x', 'x', 1, 1, 1, now())
        `);

        await expect(insert).rejects.toThrow(/permission denied/);
        expect(await countRows()).toBe(before);
    });
});
