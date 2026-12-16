/**
 * 실거래 저장소. apt_trade에 구·월 단위로 행을 바꿔 넣는 일만 한다.
 *
 * 부르는 쪽: IngestService. 한 구·월의 모든 페이지를 다 받고 변환까지 끝난 뒤에만 부른다.
 *
 * 왜 "지우고 다시 넣기"인가: 국토부 응답에 거래 하나를 가리키는 식별자가 없다. 그래서 유일 키로 중복을 거를 수 없고,
 * 값이 모두 같은 서로 다른 거래도 있다. 구·월을 통째로 바꾸면 두 번 적재해도 행 수가 같고,
 * 같은 값 거래도 건수대로 남고, 그사이 해제된 거래는 빠진다.
 * 같은 구·월의 교체는 advisory 잠금으로 차례로 실행한다(명령을 두 번 동시에 돌려도 중복되지 않게).
 * 지우기와 넣기를 한 트랜잭션으로 묶어, 넣다가 실패하면 그 구·월의 기존 행이 그대로 남게 한다.
 */
import { type Kysely, sql } from 'kysely';

import type { Database } from '../db/schema';
import type { TradeRow } from './ingest.service';

export class TradeRepository {
    constructor(private readonly db: Kysely<Database>) {}

    /** yearMonth는 'YYYY-MM'. 그 달 계약일(deal_date)인 그 구의 행을 rows로 바꾼다. */
    async replaceMonth(sggCode: string, yearMonth: string, rows: TradeRow[]): Promise<void> {
        const first = `${yearMonth}-01`;
        const next = firstDayOfNextMonth(yearMonth);

        await this.db.transaction().execute(async (trx) => {
            // 같은 구·월을 동시에 교체하면 두 삭제가 먼저 끝나고 두 삽입이 모두 남아 거래가 중복된다.
            // 행이 없어도 걸리는 advisory 잠금으로 같은 구·월 교체를 한 줄로 세운다(트랜잭션이 끝나면 풀린다).
            // 해시가 겹친 다른 구·월은 잠깐 기다릴 뿐 결과는 같다.
            const lockKey = `apt_trade:${sggCode}:${yearMonth}`;
            await sql`select pg_advisory_xact_lock(hashtext(${lockKey}))`.execute(trx);

            await trx
                .deleteFrom('apt_trade')
                .where('sgg_code', '=', sggCode)
                .where('deal_date', '>=', first)
                .where('deal_date', '<', next)
                .execute();

            // shortcut: 한 번에 넣는다. pg 파라미터 한도(65535 ÷ 9컬럼 ≈ 7천 행)를 넘는 구·월이 생기면 나눠 넣는다
            if (rows.length > 0) {
                await trx.insertInto('apt_trade').values(rows).execute();
            }
        });
    }
}

function firstDayOfNextMonth(yearMonth: string): string {
    const [year, month] = yearMonth.split('-').map(Number);
    const nextYear = month === 12 ? year + 1 : year;
    const nextMonth = month === 12 ? 1 : month + 1;

    return `${nextYear}-${String(nextMonth).padStart(2, '0')}-01`;
}
