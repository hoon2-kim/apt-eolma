import { Global, Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import { Kysely, PostgresDialect } from 'kysely';
import { Pool, types } from 'pg';
import type { Database } from './schema';

export const DB = Symbol('DB');

// pg는 bigint(bigserial id, count(*), sum(int))를 문자열로 준다. 이 데이터의 값은 2^53보다 한참 작아 number로 받는다
types.setTypeParser(types.builtins.INT8, (value) => {
    const parsed = Number(value);

    if (!Number.isSafeInteger(parsed)) {
        throw new Error(`bigint 값이 number 범위를 넘습니다: ${value}`);
    }

    return parsed;
});

export function createDb(connectionString: string): Kysely<Database> {
    return new Kysely<Database>({
        dialect: new PostgresDialect({ pool: new Pool({ connectionString }) }),
    });
}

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
