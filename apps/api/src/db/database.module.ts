import { Global, Inject, Logger, Module, OnApplicationShutdown } from '@nestjs/common';
import { Kysely, PostgresDialect } from 'kysely';
import { Pool, type PoolConfig, types } from 'pg';
import type { Database } from './schema';

export const DB = Symbol('DB');

/**
 * bigint를 number로 받는다. (앱 전체, 모든 DB 연결에 적용된다)
 *
 * pg 드라이버는 bigint를 기본으로 문자열("384")로 준다. JS number가 bigint의 큰 값을 정확히 못 담기 때문이다.
 * 그대로 두면 id + 1이 "11"처럼 문자열 이어 붙이기가 되고, run_sql 결과의 count(*)·sum()도 문자열이라
 * 차트에 그릴 때 따로 변환해야 한다.
 * 이 프로젝트의 bigint 값(id, 거래 건수, 금액 합계)은 number가 정확히 담는 범위(약 9천조)보다 한참 작아서 number로 받는다.
 * 만에 하나 범위를 넘으면 틀린 숫자를 조용히 쓰지 않도록 오류를 낸다.
 *
 * numeric(avg 결과, exclusive_area)은 소수 정밀도 때문에 여전히 문자열로 온다.
 */
types.setTypeParser(types.builtins.INT8, (value) => {
    const parsed = Number(value);

    if (!Number.isSafeInteger(parsed)) {
        throw new Error(`bigint 값이 number 범위를 넘습니다: ${value}`);
    }

    return parsed;
});

/**
 * date는 '2024-12-07' 문자열 그대로 받는다. (앱 전체에 적용된다)
 *
 * 기본값은 JS Date인데, 서버 시간대(KST) 자정으로 만들어져 JSON에서는 UTC인 '2024-12-06T15:00:00.000Z'가 된다.
 * 날짜가 하루 밀려 보이고, run_sql 결과를 읽는 Claude도 이 어긋남을 설명하느라 답이 길어진다.
 * date에는 시각이 없으니 시간대 변환을 아예 하지 않는다.
 */
types.setTypeParser(types.builtins.DATE, (value) => value);

/**
 * 시간대 없는 timestamp도 '2026-01-01 00:00:00' 문자열 그대로 받는다. (앱 전체에 적용된다)
 *
 * 기본값은 Node 로컬 시간대(KST)로 해석한 Date라, JSON에서는 '2025-12-31T15:00:00.000Z'가 되어 하루 밀린다.
 * 생성 SQL이 deal_date::timestamp나 date + interval을 쓰면 이 타입이 나오고, 평가 채점이 날짜를 틀리게 본다.
 * timestamptz는 건드리지 않는다. 시간대가 있는 값이라 Date로 받아도 시각이 바뀌지 않는다(DB 시간대 UTC).
 */
types.setTypeParser(types.builtins.TIMESTAMP, (value) => value);

const logger = new Logger('Database');

/**
 * pg 연결 풀을 만든다. 앱의 두 풀(일반 계정·읽기 전용 계정)은 모두 이 함수로 만든다.
 *
 * 쉬고 있던 연결이 끊기면(DB 재시작·네트워크 끊김) 풀이 error 이벤트를 낸다. 리스너가 없으면 Node가 그 이벤트를
 * 예외로 던져 서버 프로세스가 통째로 죽는다(node-postgres 문서). 끊긴 연결은 풀이 알아서 버리고 다음 요청에
 * 새로 맺으므로, 여기서는 로그만 남긴다. 리스너를 지우면 DB가 한 번 재시작될 때 API 서버도 같이 죽는다.
 */
export function createPool(connectionString: string, options: PoolConfig = {}): Pool {
    const pool = new Pool({ connectionString, ...options });

    pool.on('error', (error) => {
        logger.error(`쉬고 있던 DB 연결이 끊겼습니다: ${error.message}`);
    });

    return pool;
}

/** 일반 계정용 Kysely 인스턴스를 만든다. 앱(DatabaseModule), 마이그레이션, 테스트가 같이 쓴다. */
export function createDb(connectionString: string): Kysely<Database> {
    return new Kysely<Database>({
        dialect: new PostgresDialect({ pool: createPool(connectionString) }),
    });
}

/** 앱 어디서든 @Inject(DB)로 DB를 받을 수 있게 하는 Nest 모듈. 앱이 꺼질 때 연결을 닫는다. */
@Global()
@Module({
    providers: [{ provide: DB, useFactory: () => createDb(process.env.DATABASE_URL!) }],
    exports: [DB],
})
export class DatabaseModule implements OnApplicationShutdown {
    constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

    onApplicationShutdown() {
        return this.db.destroy();
    }
}
