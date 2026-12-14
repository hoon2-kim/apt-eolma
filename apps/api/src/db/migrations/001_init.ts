import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
    await db.schema
        .createTable('apt_trade')
        .addColumn('id', 'bigserial', (c) => c.primaryKey())
        .addColumn('sgg_code', 'varchar(5)', (c) => c.notNull())
        .addColumn('sgg_name', 'text', (c) => c.notNull())
        .addColumn('umd_name', 'text', (c) => c.notNull())
        .addColumn('apt_name', 'text', (c) => c.notNull())
        .addColumn('exclusive_area', 'numeric(7, 2)', (c) => c.notNull())
        .addColumn('floor', 'integer', (c) => c.notNull())
        .addColumn('deal_amount', 'integer', (c) => c.notNull())
        .addColumn('deal_date', 'date', (c) => c.notNull())
        .addColumn('build_year', 'integer')
        .execute();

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

    await db.schema
        .createTable('conversation')
        .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
        .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
        .execute();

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

    await db.schema
        .createIndex('message_conversation_id_id')
        .on('message')
        .columns(['conversation_id', 'id'])
        .execute();

    // 역할은 클러스터 전체에 하나라 개발·테스트 DB가 함께 쓴다. 비밀번호는 DATABASE_READONLY_URL에서 가져온다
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
