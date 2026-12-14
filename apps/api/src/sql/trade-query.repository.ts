import type { Pool } from 'pg';

export const MAX_ROWS = 1000;

export interface QueryResult {
    columns: string[];
    rows: Record<string, unknown>[];
}

/** run_sql 실행. 읽기 전용 역할(apt_reader)의 풀만 받는다. */
export class TradeQueryRepository {
    constructor(private readonly pool: Pool) {}

    // SQL 문자열에 LIMIT을 덧붙이면 서브쿼리·CTE의 LIMIT에 속을 수 있어, 커서로 최상위 결과에서 1000행만 읽는다
    async run(sql: string): Promise<QueryResult> {
        const client = await this.pool.connect();

        try {
            await client.query('begin read only');
            await client.query(`declare c no scroll cursor for ${sql}`);

            const result = await client.query(`fetch ${MAX_ROWS} from c`);
            const columns = result.fields.map((field) => field.name);

            return { columns, rows: result.rows };
        } finally {
            // rollback마저 실패한 연결은 풀에 돌려보내지 않고 버린다
            let broken = false;
            try {
                await client.query('rollback');
            } catch {
                broken = true;
            }

            client.release(broken);
        }
    }
}
