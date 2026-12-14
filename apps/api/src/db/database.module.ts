import { Global, Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import { Kysely, PostgresDialect } from 'kysely';
import { Pool } from 'pg';
import type { Database } from './schema';

export const DB = Symbol('DB');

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
