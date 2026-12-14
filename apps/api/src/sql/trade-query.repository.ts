/**
 * run_sql 실행기: SqlGuard를 통과한 SQL을 실제 DB에서 실행하고 결과를 돌려준다.
 *
 * 안전장치 세 겹(가드를 빠져나간 SQL이 있어도 여기서 막힌다):
 *   1. 읽기 전용 계정(apt_reader)의 연결만 받는다 → apt_trade 조회 권한밖에 없어 쓰기·다른 테이블은 DB가 거부
 *   2. 계정에 statement_timeout 5초가 걸려 있다 → 무거운 쿼리는 5초에서 끊김 (001_init 마이그레이션)
 *   3. 트랜잭션을 read only로 연다 → 쓰기가 한 번 더 막힘
 *
 * 생성자에 일반 계정(DATABASE_URL)의 풀을 넘기면 1번 방어가 사라진다. 꼭 DATABASE_READONLY_URL로 만든 풀을 넘긴다.
 */
import type { Pool } from 'pg';

/** LLM에 돌려줄 최대 행 수. 많이 돌려주면 토큰 비용이 커지고 응답이 느려진다. */
export const MAX_ROWS = 1000;

export interface QueryResult {
    /** 결과가 0행이어도 컬럼명은 알 수 있게 따로 준다. 차트 x·y 컬럼 확인에 쓴다. */
    columns: string[];
    rows: Record<string, unknown>[];
}

export class TradeQueryRepository {
    constructor(private readonly pool: Pool) {}

    /**
     * 왜 "SQL 끝에 LIMIT 1000 붙이기"가 아니라 커서인가:
     *   SQL 문자열을 고쳐서 LIMIT을 붙이면, 서브쿼리나 WITH 안에만 LIMIT이 있는 SQL에 속는다.
     *   예) select * from (select ... limit 1) s cross join ...  ← "LIMIT 있음"으로 보이지만 바깥 결과는 수십만 행
     *   커서는 SQL을 건드리지 않고 "최종 결과에서 앞의 1000행만" 꺼낸다. ORDER BY 순서도 그대로 유지된다.
     *
     * SQL 오류(없는 컬럼 등)와 결과 컬럼명 중복은 오류로 던진다. 부르는 쪽(ChatService)이 그 메시지를 LLM에 돌려줘 고치게 한다.
     */
    async run(sql: string): Promise<QueryResult> {
        const client = await this.pool.connect();

        try {
            await client.query('begin read only');
            await client.query(`declare c no scroll cursor for ${sql}`);

            const result = await client.query(`fetch ${MAX_ROWS} from c`);
            const columns = result.fields.map((field) => field.name);

            // 행은 { 컬럼명: 값 } 객체라서 이름이 겹치면 뒤의 값이 앞의 값을 덮어써 조용히 사라진다.
            // 예) select 1 as value, 2 as value → { value: 2 }. 별칭 없는 식 두 개(select 1, 2)도 둘 다 "?column?"이다.
            // 틀린 결과로 답하지 않도록 오류를 던진다. 이 메시지가 LLM에 돌아가 별칭을 고치게 된다.
            const duplicated = columns.filter((name, index) => columns.indexOf(name) !== index);
            if (duplicated.length > 0) {
                const names = [...new Set(duplicated)].join(', ');
                throw new Error(
                    `결과 컬럼명이 겹칩니다: ${names}. 컬럼마다 서로 다른 별칭(AS)을 붙여 주세요.`,
                );
            }

            return { columns, rows: result.rows };
        } finally {
            // 성공·실패와 상관없이 트랜잭션을 닫고 연결을 풀에 돌려준다.
            // rollback마저 실패했다면 연결이 끊겼거나 망가진 것이다. 그런 연결을 풀에 돌려주면
            // 다음 질문이 그 연결을 받아 이유 없이 실패하므로, release(true)로 버린다.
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
