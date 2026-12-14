/**
 * 마이그레이션 실행기. 아직 적용하지 않은 마이그레이션만 순서대로 적용한다.
 *
 * 쓰는 곳: pnpm --filter api db:migrate(직접 실행), e2e 테스트의 beforeAll(테스트 DB 준비)
 * 새 마이그레이션을 만들면 아래 getMigrations 목록에 이름 순서대로 추가해야 한다(폴더를 자동으로 읽지 않는다).
 */
import type { Kysely } from 'kysely';
import { Migrator } from 'kysely/migration';
import { createDb } from './database.module';
import * as m001 from './migrations/001_init';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 어떤 스키마 타입의 db든 받는다
export async function migrateToLatest(db: Kysely<any>): Promise<void> {
    const migrator = new Migrator({
        db,
        provider: { getMigrations: async () => ({ '001_init': m001 }) },
    });

    const { error } = await migrator.migrateToLatest();
    if (error) {
        throw error;
    }
}

// 이 파일을 직접 실행했을 때만 마이그레이션을 돌린다(테스트에서 import할 때는 돌지 않음)
if (require.main === module) {
    const db = createDb(process.env.DATABASE_URL!);
    migrateToLatest(db).finally(() => db.destroy());
}
