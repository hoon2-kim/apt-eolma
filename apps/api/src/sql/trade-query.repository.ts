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
import { DatabaseError, type Pool, type PoolClient } from 'pg';

/** LLM에 돌려줄 최대 행 수. 많이 돌려주면 토큰 비용이 커지고 응답이 느려진다. */
export const MAX_ROWS = 1000;

export interface QueryResult {
    /** 결과가 0행이어도 컬럼명은 알 수 있게 따로 준다. 차트 x·y 컬럼 확인에 쓴다. */
    columns: string[];
    rows: Record<string, unknown>[];
}

/**
 * 조회 DB에 닿지 못했다는 뜻. SQL이 틀려서가 아니라 DB가 없거나 멈춘 것이라, LLM이 SQL을 고쳐도 소용없다.
 * ChatService는 이 오류만 그대로 던지고(전역 필터가 503으로 바꾼다), 다른 오류는 LLM에 돌려준다.
 */
export class QueryDbUnavailableError extends Error {
    constructor(cause: unknown) {
        super('조회 DB에 연결할 수 없습니다', { cause });
        this.name = 'QueryDbUnavailableError';
    }
}

/**
 * 연결 장애로 보는 SQLSTATE. 08 계열(connection exception)에 더해 서버가 연결을 끊거나 받지 못하는 57P0x:
 *   57P01 관리자 종료(pg_terminate_backend·서버 재시작), 57P02 다른 프로세스 장애로 종료, 57P03 서버 시작 중.
 * 같은 57 계열이라도 57014(statement_timeout·취소)는 SQL이 무거운 것이라 넣지 않는다(Claude가 SQL을 줄여야 함).
 */
const CONNECTION_SQLSTATES = new Set(['57P01', '57P02', '57P03']);

/** DB 응답 없이 소켓 단계에서 나는 Node 오류 코드 */
const SOCKET_ERROR_CODES = new Set([
    'ECONNREFUSED',
    'ECONNRESET',
    'ETIMEDOUT',
    'EPIPE',
    'EHOSTUNREACH',
    'ENETUNREACH',
    'ENOTFOUND',
    'EAI_AGAIN',
]);

/**
 * node-postgres가 연결이 끊겼을 때 코드 없이 내는 오류 메시지.
 * shortcut: pg가 이 경우 오류 코드를 주지 않아 메시지로 판별한다. pg 업그레이드로 문구가 바뀌면 SQL 오류로 분류되니 단위 테스트를 함께 본다.
 */
const PG_CONNECTION_MESSAGES = [
    'Connection terminated',
    'Query read timeout', // query_timeout(읽기 전용 풀 설정)을 넘김: 연결 뒤 DB가 응답 없이 멈춤
    'Client has encountered a connection error and is not queryable',
];

/**
 * 오류가 연결 탓인지 가른다. 연결 탓이 확실할 때만 true이고, 나머지(SQL 오류, 결과 변환 오류 등)는 false다.
 * 예) 문법·권한·statement_timeout은 DatabaseError(42xxx·57014) → false → LLM이 고친다
 *     bigint가 number 범위를 넘어 INT8 파서가 던진 Error → false → LLM이 형변환 등으로 고칠 수 있다
 *     ECONNRESET·"Connection terminated unexpectedly"·57P01 → true → 503
 * 이 판단을 바꾸면 SQL 오류에 503을 주거나(Claude가 고칠 기회를 잃음), 장애를 LLM에 돌려줘 헛된 재시도 비용이 든다.
 * pool.connect() 실패는 여기를 거치지 않고 모두 연결 장애로 본다(connect()).
 */
function isConnectionFailure(error: unknown): boolean {
    if (error instanceof DatabaseError) {
        const code = error.code ?? '';

        return code.startsWith('08') || CONNECTION_SQLSTATES.has(code);
    }

    if (!(error instanceof Error)) {
        return false;
    }

    const code = (error as NodeJS.ErrnoException).code;
    if (code && SOCKET_ERROR_CODES.has(code)) {
        return true;
    }

    return PG_CONNECTION_MESSAGES.some((message) => error.message.startsWith(message));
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
        const client = await this.connect();
        let connectionLost = false;

        try {
            const result = await fetchRows(client, sql);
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
        } catch (error) {
            connectionLost = error instanceof QueryDbUnavailableError;
            throw error;
        } finally {
            await closeTransaction(client, connectionLost);
        }
    }

    private async connect(): Promise<PoolClient> {
        try {
            return await this.pool.connect();
        } catch (error) {
            throw new QueryDbUnavailableError(error);
        }
    }
}

/**
 * 트랜잭션을 닫고 연결을 풀에 돌려준다. 성공·실패와 상관없이 부른다.
 * 망가진 연결을 풀에 돌려주면 다음 질문이 그 연결을 받아 이유 없이 실패하므로 release(true)로 버린다.
 *   - 연결 장애였으면 rollback을 보내지 않고 바로 버린다. query_timeout 뒤에도 멈춘 쿼리가 연결에 남아 있어,
 *     rollback을 보내면 그 뒤에 줄을 서서 함께 멈춘다(요청이 끝나지 않음). 버린 연결의 트랜잭션은 DB가 정리한다.
 *   - 그 밖에는 rollback을 보내고, rollback마저 실패하면 버린다.
 */
async function closeTransaction(client: PoolClient, connectionLost: boolean): Promise<void> {
    if (connectionLost) {
        client.release(true);
        return;
    }

    let broken = false;
    try {
        await client.query('rollback');
    } catch {
        broken = true;
    }

    client.release(broken);
}

/** 읽기 전용 트랜잭션에서 커서로 앞의 MAX_ROWS행을 꺼낸다. 연결 문제로 실패하면 QueryDbUnavailableError로 바꾼다. */
async function fetchRows(client: PoolClient, sql: string) {
    try {
        await client.query('begin read only');
        await client.query(`declare c no scroll cursor for ${sql}`);

        return await client.query(`fetch ${MAX_ROWS} from c`);
    } catch (error) {
        if (isConnectionFailure(error)) {
            throw new QueryDbUnavailableError(error);
        }

        throw error;
    }
}
