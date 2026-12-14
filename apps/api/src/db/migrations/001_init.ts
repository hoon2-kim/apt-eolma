/**
 * 첫 마이그레이션: 테이블 3개(apt_trade, conversation, message)와 읽기 전용 계정(apt_reader)을 만든다.
 *
 * 실행: pnpm --filter api db:migrate  (적용 기록은 DB의 kysely_migration 테이블에 남는다)
 *
 * 주의: 운영·공유 DB에 한 번 적용한 뒤에는 이 파일을 고치지 않는다. 이미 적용된 파일은 다시 실행되지 않아서
 *       고쳐도 반영되지 않는다. 바꿀 게 생기면 002_xxx.ts를 새로 만들고 migrate.ts 목록에 추가한다.
 *       (아직 실제 데이터가 없는 지금은 001을 고치고 docker compose down -v로 DB를 새로 만들어도 된다)
 */
import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
    // 아파트 매매 실거래 1건 = 1행. 국토부 API에서 적재한다(ingest 명령).
    // 원천에 거래 고유번호가 없어 유일 키를 두지 않는다. 대신 "구·월 단위로 지우고 다시 넣기"로 중복을 막는다(R1).
    await db.schema
        .createTable('apt_trade')
        .addColumn('id', 'bigserial', (c) => c.primaryKey())
        .addColumn('sgg_code', 'varchar(5)', (c) => c.notNull()) // 시군구 코드 5자리(마포구 11440)
        .addColumn('sgg_name', 'text', (c) => c.notNull())
        .addColumn('umd_name', 'text', (c) => c.notNull()) // 법정동(아현동)
        .addColumn('apt_name', 'text', (c) => c.notNull())
        // 전용면적 ㎡. 자릿수를 제한하면 반올림된다(84.999 → 85.00이 되어 '국평 84~85㎡ 미만'에서 빠짐)
        .addColumn('exclusive_area', 'numeric', (c) => c.notNull())
        .addColumn('floor', 'integer', (c) => c.notNull())
        .addColumn('deal_amount', 'integer', (c) => c.notNull()) // 거래 금액, 만원 단위(8억 2,500 → 82500)
        .addColumn('deal_date', 'date', (c) => c.notNull()) // 계약일
        .addColumn('build_year', 'integer')
        .execute();

    // 질문 대부분이 "어느 구, 어느 기간"이라 그 두 컬럼으로 찾는 인덱스를 둔다. LLM은 구 이름으로도 거르므로 둘 다 만든다
    await db.schema
        .createIndex('apt_trade_sgg_code_deal_date')
        .on('apt_trade')
        .columns(['sgg_code', 'deal_date'])
        .execute();

    await db.schema
        .createIndex('apt_trade_sgg_name_deal_date')
        .on('apt_trade')
        .columns(['sgg_name', 'deal_date'])
        .execute();

    // 대화방 하나. 로그인이 없어서 이 id(UUID)를 아는 사람이 곧 대화의 주인이다
    await db.schema
        .createTable('conversation')
        .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
        .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
        .execute();

    // 대화 안의 질문(user)·답변(assistant) 한 줄씩. 답변에는 실행한 SQL과 토큰 사용량을 남긴다(비용 추적, R11).
    // 조회 결과 행은 저장하지 않는다(용량이 크고, 다시 실행하면 되므로)
    await db.schema
        .createTable('message')
        .addColumn('id', 'bigserial', (c) => c.primaryKey())
        .addColumn('conversation_id', 'uuid', (c) =>
            c.notNull().references('conversation.id').onDelete('cascade'),
        )
        .addColumn('role', 'text', (c) => c.notNull().check(sql`role in ('user', 'assistant')`))
        .addColumn('content', 'text', (c) => c.notNull())
        .addColumn('sql', 'text')
        .addColumn('input_tokens', 'integer')
        .addColumn('output_tokens', 'integer')
        .addColumn('cache_read_tokens', 'integer')
        .addColumn('cache_creation_tokens', 'integer')
        .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
        .execute();

    // "이 대화의 최근 메시지 N개" 조회용(R4 대화 이력)
    await db.schema
        .createIndex('message_conversation_id_id')
        .on('message')
        .columns(['conversation_id', 'id'])
        .execute();

    // run_sql 전용 읽기 전용 계정(apt_reader). apt_trade 조회 권한만 주고, 쿼리 하나는 5초에서 끊는다.
    // DB 계정은 DB마다가 아니라 서버(컨테이너) 전체에 하나라서, 개발 DB와 테스트 DB가 같은 계정을 쓴다.
    // 그래서 "없으면 만든다"로 쓰고, 비밀번호는 .env의 DATABASE_READONLY_URL에 적힌 값으로 맞춘다.
    const readonlyUrl = new URL(process.env.DATABASE_READONLY_URL!);
    const password = decodeURIComponent(readonlyUrl.password);

    await sql`
        do $$
        begin
            if not exists (select from pg_roles where rolname = 'apt_reader') then
                create role apt_reader login;
            end if;
        end
        $$
    `.execute(db);

    await sql`alter role apt_reader with login password ${sql.lit(password)}`.execute(db);

    await sql`alter role apt_reader set statement_timeout = '5s'`.execute(db);

    await sql`grant select on apt_trade to apt_reader`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
    await sql`revoke all on apt_trade from apt_reader`.execute(db);

    await db.schema.dropTable('message').execute();

    await db.schema.dropTable('conversation').execute();

    await db.schema.dropTable('apt_trade').execute();
}
