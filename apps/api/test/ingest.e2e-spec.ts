import type { Kysely } from 'kysely';

import { createDb } from '../src/db/database.module';
import { migrateToLatest } from '../src/db/migrate';
import type { Database } from '../src/db/schema';
import { runIngest } from '../src/ingest/ingest.command';
import { TradeRepository } from '../src/ingest/trade.repository';
import type { MolitClient, MolitItem, MolitPageRequest } from '../src/ingest/molit.client';

const MAPO = '11440';
const GANGNAM = '11680';

/**
 * 구·월마다 정해 둔 항목을 pageNo·numOfRows대로 잘라 주는 가짜 국토부 API.
 * failPage를 정하면 그 구·월의 그 페이지에서 던진다.
 */
class FakeMolitClient implements MolitClient {
    readonly requests: MolitPageRequest[] = [];
    private readonly data = new Map<
        string,
        { items: MolitItem[]; totalCount: number | ((pageNo: number) => number) }
    >();
    private failure: { key: string; pageNo: number } | null = null;

    /** totalCount를 주면 실제 항목 수와 다르게 알린다. 함수면 페이지마다 다르게 알린다(수집 중 건수가 바뀌는 경우). */
    set(
        sggCode: string,
        yearMonth: string,
        items: MolitItem[],
        totalCount: number | ((pageNo: number) => number) = items.length,
    ): void {
        this.data.set(`${sggCode}-${yearMonth}`, { items, totalCount });
    }

    failPage(sggCode: string, yearMonth: string, pageNo: number): void {
        this.failure = { key: `${sggCode}-${yearMonth}`, pageNo };
    }

    fetchPage(request: MolitPageRequest) {
        this.requests.push(request);

        const key = `${request.sggCode}-${request.yearMonth}`;
        if (this.failure?.key === key && this.failure.pageNo === request.pageNo) {
            return Promise.reject(new Error('Connect Timeout Error'));
        }

        const { items, totalCount } = this.data.get(key) ?? { items: [], totalCount: 0 };
        const start = (request.pageNo - 1) * request.numOfRows;

        return Promise.resolve({
            totalCount: typeof totalCount === 'function' ? totalCount(request.pageNo) : totalCount,
            items: items.slice(start, start + request.numOfRows),
        });
    }
}

function trade(sggCd: number, n: number, overrides: Partial<MolitItem> = {}): MolitItem {
    return {
        sggCd,
        umdNm: '테스트동',
        aptNm: `적재테스트단지-${n}`,
        excluUseAr: 84.5,
        floor: 5,
        dealAmount: '100,000',
        dealYear: 2023,
        dealMonth: 1,
        dealDay: 10,
        buildYear: 2010,
        cdealType: ' ',
        ...overrides,
    };
}

function trades(sggCd: number, count: number): MolitItem[] {
    return Array.from({ length: count }, (_, i) => trade(sggCd, i + 1));
}

describe('실거래가 적재 명령', () => {
    let db: Kysely<Database>;
    let molit: FakeMolitClient;
    let output: string[];

    beforeAll(async () => {
        db = createDb(process.env.DATABASE_URL!);
        await migrateToLatest(db);
    });

    afterAll(() => db.destroy());

    beforeEach(async () => {
        await db.deleteFrom('apt_trade').where('deal_date', '<', '2024-01-01').execute();

        molit = new FakeMolitClient();
        output = [];
    });

    function ingest(from: string, to: string): Promise<number> {
        return runIngest(['--from', from, '--to', to], {
            db,
            molit,
            pageSize: 10,
            log: (line) => output.push(line),
        });
    }

    async function countRows(sggCode: string, yearMonth: string): Promise<number> {
        const { count } = await db
            .selectFrom('apt_trade')
            .select((eb) => eb.fn.countAll<number>().as('count'))
            .where('sgg_code', '=', sggCode)
            .where('deal_date', '>=', `${yearMonth}-01`)
            .where('deal_date', '<', nextMonth(yearMonth))
            .executeTakeFirstOrThrow();

        return count;
    }

    function nextMonth(yearMonth: string): string {
        const [year, month] = yearMonth.split('-').map(Number);
        const next =
            month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, '0')}`;

        return `${next}-01`;
    }

    it('서울 25개구 × 각 월을 조회하고, 3페이지 25건을 전부 적재한다', async () => {
        molit.set(MAPO, '202301', trades(11440, 25));

        const exitCode = await ingest('2023-01', '2023-02');

        expect(exitCode).toBe(0);
        expect(await countRows(MAPO, '2023-01')).toBe(25);

        const mapoPages = molit.requests
            .filter((r) => r.sggCode === MAPO && r.yearMonth === '202301')
            .map((r) => r.pageNo);
        expect(mapoPages).toEqual([1, 2, 3]);

        const districtMonths = new Set(molit.requests.map((r) => `${r.sggCode}-${r.yearMonth}`));
        expect(districtMonths.size).toBe(25 * 2);
    });

    it('같은 명령을 두 번 실행해도 행 수가 같다', async () => {
        molit.set(MAPO, '202301', trades(11440, 25));

        await ingest('2023-01', '2023-01');
        await ingest('2023-01', '2023-01');

        expect(await countRows(MAPO, '2023-01')).toBe(25);
    });

    it('값이 모두 같은 서로 다른 거래 2건을 둘 다 남긴다', async () => {
        molit.set(MAPO, '202301', [trade(11440, 1), trade(11440, 1)]);

        await ingest('2023-01', '2023-01');

        expect(await countRows(MAPO, '2023-01')).toBe(2);
    });

    it('이미 넣은 거래가 다음 적재 때 해제로 오면 그 행이 빠진다', async () => {
        molit.set(MAPO, '202301', [trade(11440, 1), trade(11440, 2)]);
        await ingest('2023-01', '2023-01');

        molit.set(MAPO, '202301', [trade(11440, 1), trade(11440, 2, { cdealType: 'O' })]);
        await ingest('2023-01', '2023-01');

        const names = await db
            .selectFrom('apt_trade')
            .select('apt_name')
            .where('sgg_code', '=', MAPO)
            .where('deal_date', '<', '2024-01-01')
            .execute();
        expect(names.map((r) => r.apt_name)).toEqual(['적재테스트단지-1']);
    });

    it('2페이지가 실패하면 그 구·월의 기존 행은 그대로 두고, 나머지를 적재한 뒤 실패 목록을 출력하고 exit 1', async () => {
        molit.set(MAPO, '202301', trades(11440, 25));
        await ingest('2023-01', '2023-01');

        molit.set(MAPO, '202301', trades(11440, 12));
        molit.set(GANGNAM, '202301', trades(11680, 3));
        molit.failPage(MAPO, '202301', 2);

        const exitCode = await ingest('2023-01', '2023-01');

        expect(exitCode).toBe(1);
        expect(await countRows(MAPO, '2023-01')).toBe(25);
        expect(await countRows(GANGNAM, '2023-01')).toBe(3);
        expect(output.join('\n')).toMatch(/실패.*마포구\(11440\) 2023-01/s);
    });

    it('받은 건수가 totalCount보다 적으면 그 구·월을 실패로 보고 기존 행을 그대로 둔다', async () => {
        molit.set(MAPO, '202301', trades(11440, 25));
        await ingest('2023-01', '2023-01');

        molit.set(MAPO, '202301', trades(11440, 15), 25);

        const exitCode = await ingest('2023-01', '2023-01');

        expect(exitCode).toBe(1);
        expect(await countRows(MAPO, '2023-01')).toBe(25);
    });

    it('수집 중 totalCount가 바뀌면 그 구·월을 실패로 보고 기존 행을 그대로 둔다', async () => {
        molit.set(MAPO, '202301', trades(11440, 25));
        await ingest('2023-01', '2023-01');

        molit.set(MAPO, '202301', trades(11440, 35), (pageNo) => (pageNo === 1 ? 25 : 35));

        const exitCode = await ingest('2023-01', '2023-01');

        expect(exitCode).toBe(1);
        expect(await countRows(MAPO, '2023-01')).toBe(25);
        expect(output.join('\n')).toContain('totalCount');
    });

    it.each<[string, Partial<MolitItem>]>([
        ['다른 달', { dealMonth: 2 }],
        ['다른 해', { dealYear: 2022 }],
        ['다른 구', { sggCd: 11680 }],
    ])(
        '응답에 요청과 %s의 거래가 섞이면 그 구·월을 실패로 보고 기존 행을 그대로 둔다',
        async (_, overrides) => {
            molit.set(MAPO, '202301', trades(11440, 3));
            await ingest('2023-01', '2023-01');

            molit.set(MAPO, '202301', [trade(11440, 1), trade(11440, 2, overrides)]);

            const exitCode = await ingest('2023-01', '2023-01');

            expect(exitCode).toBe(1);
            expect(await countRows(MAPO, '2023-01')).toBe(3);
            expect(await countRows(MAPO, '2023-02')).toBe(0);
            expect(await countRows(GANGNAM, '2023-01')).toBe(0);
        },
    );

    it('같은 구·월을 동시에 교체해도 마지막 한 번의 결과만 남는다', async () => {
        const repository = new TradeRepository(db);
        const row = {
            sgg_code: MAPO,
            sgg_name: '마포구',
            umd_name: '테스트동',
            apt_name: '동시적재테스트',
            exclusive_area: '84.5',
            floor: 5,
            deal_amount: 100000,
            deal_date: '2023-03-10',
            build_year: 2010,
        };

        await Promise.all(
            Array.from({ length: 5 }, () => repository.replaceMonth(MAPO, '2023-03', [row])),
        );

        expect(await countRows(MAPO, '2023-03')).toBe(1);
    });

    it.each([
        [['--from', '2023-1', '--to', '2023-02']],
        [['--from', '2023-03', '--to', '2023-02']],
        [['--to', '2023-02']],
    ])('기간 인자가 잘못되면(%j) 조회하지 않고 exit 1', async (args) => {
        const exitCode = await runIngest(args, {
            db,
            molit,
            pageSize: 10,
            log: (line) => output.push(line),
        });

        expect(exitCode).toBe(1);
        expect(molit.requests).toHaveLength(0);
    });
});
