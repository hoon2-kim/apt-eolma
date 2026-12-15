import { Global, Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import { Kysely, PostgresDialect } from 'kysely';
import { Pool, types } from 'pg';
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
 * date에는 시각이 없으니 시간대 변환을 아예 하지 않는다. timestamp 타입은 건드리지 않는다.
 */
types.setTypeParser(types.builtins.DATE, (value) => value);

/** 일반 계정용 Kysely 인스턴스를 만든다. 앱(DatabaseModule), 마이그레이션, 테스트가 같이 쓴다. */
export function createDb(connectionString: string): Kysely<Database> {
    return new Kysely<Database>({
        dialect: new PostgresDialect({ pool: new Pool({ connectionString }) }),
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
