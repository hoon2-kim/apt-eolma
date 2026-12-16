import { Test } from '@nestjs/testing';
import { Pool } from 'pg';

import { AppModule } from '../src/app.module';
import { LLM_CLIENT } from '../src/llm/llm.client';
import { createDb } from '../src/db/database.module';
import { migrateToLatest } from '../src/db/migrate';
import { QueryDbUnavailableError, TradeQueryRepository } from '../src/sql/trade-query.repository';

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

    it('시간대 없는 timestamp 값도 로컬 시간대로 바꾸지 않고 문자열 그대로 돌려준다', async () => {
        const { rows } = await repo.run("select timestamp '2026-01-01 00:00:00' as m");

        expect(rows).toEqual([{ m: '2026-01-01 00:00:00' }]);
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

    it('number 범위를 넘는 bigint는 결과 변환 오류로 던지고(연결 장애가 아님) 다음 조회는 정상이다', async () => {
        const overflow = repo.run('select 9007199254740993::bigint as n');

        await expect(overflow).rejects.toThrow('number 범위를 넘습니다');
        await expect(overflow).rejects.not.toBeInstanceOf(QueryDbUnavailableError);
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

/**
 * 위 테스트는 테스트가 직접 만든 풀만 본다. 여기서는 앱 모듈이 실제로 주입한 저장소를 꺼내,
 * 앱의 연결 설정이 apt_reader를 가리키는지 확인한다(설정을 DATABASE_URL로 잘못 바꾸면 여기서 깨진다).
 */
describe('앱에 주입된 TradeQueryRepository', () => {
    function compileApp() {
        return Test.createTestingModule({ imports: [AppModule] })
            .overrideProvider(LLM_CLIENT)
            .useValue({})
            .compile();
    }

    it('읽기 전용 계정 apt_reader로 실행하고, apt_trade 밖의 테이블은 권한 오류다', async () => {
        const app = await compileApp();
        const repo = app.get(TradeQueryRepository);

        try {
            const { rows } = await repo.run('select current_user as who');
            expect(rows).toEqual([{ who: 'apt_reader' }]);

            await expect(repo.run('select id from message')).rejects.toThrow('permission denied');
        } finally {
            await app.close();
        }
    });

    it('5초를 넘는 SQL은 statement_timeout으로 끊긴다', async () => {
        const app = await compileApp();
        const repo = app.get(TradeQueryRepository);

        try {
            await expect(repo.run('select pg_sleep(6)')).rejects.toThrow('statement timeout');
        } finally {
            await app.close();
        }
    }, 15_000);

    it('DATABASE_READONLY_URL이 없으면 앱이 시작되지 않는다', async () => {
        const saved = process.env.DATABASE_READONLY_URL;
        delete process.env.DATABASE_READONLY_URL;

        try {
            await expect(compileApp()).rejects.toThrow('DATABASE_READONLY_URL');
        } finally {
            process.env.DATABASE_READONLY_URL = saved;
        }
    });
});
