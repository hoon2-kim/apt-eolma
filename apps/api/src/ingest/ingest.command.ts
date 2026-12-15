/**
 * 실거래가 적재 명령. 기간 인자를 월 목록으로 풀고, IngestService로 서울 25개구 × 각 월을 적재한다.
 *
 * 실행: pnpm --filter api ingest --from 2023-01 --to 2023-02
 *   .env의 MOLIT_API_KEY(공공데이터포털에서 받은 인코딩된 키)와 DATABASE_URL을 쓴다.
 *   구·월마다 한 줄씩 건수를 찍는다. 실패한 구·월이 있으면 끝에 목록을 찍고 exit code 1로 끝난다.
 *   실패한 구·월은 기존 행이 그대로 남으므로, 같은 기간으로 다시 실행하면 된다(두 번 실행해도 행 수는 같다).
 *
 * runIngest는 DB·국토부 클라이언트·페이지 크기를 받아 exit code를 돌려준다. e2e는 가짜 국토부 클라이언트로 이것을 부른다.
 */
import { parseArgs } from 'node:util';

import type { Kysely } from 'kysely';

import { createDb } from '../db/database.module';
import type { Database } from '../db/schema';
import { IngestService } from './ingest.service';
import { HttpMolitClient, type MolitClient } from './molit.client';
import { TradeRepository } from './trade.repository';

const YEAR_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export interface IngestDeps {
    db: Kysely<Database>;
    molit: MolitClient;
    pageSize?: number;
    log: (line: string) => void;
}

export async function runIngest(args: string[], deps: IngestDeps): Promise<number> {
    const months = parseMonths(args);

    if (typeof months === 'string') {
        deps.log(months);

        return 1;
    }

    const service = new IngestService(
        deps.molit,
        new TradeRepository(deps.db),
        deps.pageSize,
        deps.log,
    );
    const failures = await service.ingest(months);

    if (failures.length === 0) {
        return 0;
    }

    deps.log(`\n실패한 구·월 ${failures.length}개(기존 행은 그대로 둠):`);
    for (const f of failures) {
        deps.log(`  ${f.sggName}(${f.sggCode}) ${f.yearMonth} — ${f.reason}`);
    }

    return 1;
}

/** --from·--to('YYYY-MM')를 그 사이 모든 월 목록으로 푼다. 잘못되면 안내문(string)을 돌려준다. */
function parseMonths(args: string[]): string[] | string {
    const usage = '사용법: ingest --from YYYY-MM --to YYYY-MM (from ≤ to)';

    let values: { from?: string; to?: string };
    try {
        values = parseArgs({
            args,
            options: { from: { type: 'string' }, to: { type: 'string' } },
        }).values;
    } catch {
        return usage;
    }

    const { from, to } = values;
    if (!from || !to || !YEAR_MONTH.test(from) || !YEAR_MONTH.test(to) || from > to) {
        return usage;
    }

    const months: string[] = [];
    let [year, month] = from.split('-').map(Number);

    for (let current = from; current <= to;) {
        months.push(current);

        month = month === 12 ? 1 : month + 1;
        year = month === 1 ? year + 1 : year;
        current = `${year}-${String(month).padStart(2, '0')}`;
    }

    return months;
}

async function main(): Promise<void> {
    const serviceKey = process.env.MOLIT_API_KEY;
    if (!serviceKey) {
        console.error('MOLIT_API_KEY가 없습니다(.env 확인)');
        process.exitCode = 1;

        return;
    }

    const db = createDb(process.env.DATABASE_URL!);
    try {
        const deps = { db, molit: new HttpMolitClient(serviceKey), log: console.log };
        process.exitCode = await runIngest(process.argv.slice(2), deps);
    } finally {
        await db.destroy();
    }
}

if (require.main === module) {
    void main();
}
