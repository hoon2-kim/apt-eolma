import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import Anthropic from '@anthropic-ai/sdk';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Kysely, sql } from 'kysely';
import request from 'supertest';

import { AppModule } from '../src/app.module';
import { createDb } from '../src/db/database.module';
import { migrateToLatest } from '../src/db/migrate';
import type { Database } from '../src/db/schema';
import { LLM_CLIENT } from '../src/llm/llm.client';
import { ScriptedLlmClient, finalAnswer, toolUse } from './fakes/scripted-llm.client';
import { loadClaudeRecording } from './fixtures/claude/recording';

const MONTHLY_SQL =
    "select to_char(deal_date, 'YYYY-MM') as month, count(*) as trade_count " +
    "from apt_trade where sgg_name = '강남구' group by 1 order by 1";

describe('대화 API', () => {
    let app: INestApplication;
    let db: Kysely<Database>;
    const llm = new ScriptedLlmClient();

    beforeAll(async () => {
        db = createDb(process.env.DATABASE_URL!);
        await migrateToLatest(db);

        const seedSql = readFileSync(join(__dirname, '../src/db/seed.sql'), 'utf8');
        await sql.raw(seedSql).execute(db);

        const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
            .overrideProvider(LLM_CLIENT)
            .useValue(llm)
            .compile();

        app = moduleRef.createNestApplication();
        await app.init();
    });

    afterAll(async () => {
        await app.close();
        await db.destroy();
    });

    async function countRows(table: 'conversation' | 'message'): Promise<number> {
        const { count } = await db
            .selectFrom(table)
            .select((eb) => eb.fn.countAll<number>().as('count'))
            .executeTakeFirstOrThrow();

        return count;
    }

    async function newConversation(): Promise<string> {
        const res = await request(app.getHttpServer()).post('/conversations').expect(201);

        return (res.body as { id: string }).id;
    }

    describe('POST /conversations', () => {
        it('201과 uuid를 주고 conversation 행이 1개 늘어난다', async () => {
            const before = await countRows('conversation');

            const res = await request(app.getHttpServer()).post('/conversations').expect(201);

            expect(res.body).toEqual({ id: expect.stringMatching(/^[0-9a-f-]{36}$/) });
            expect(await countRows('conversation')).toBe(before + 1);
        });
    });

    describe('POST /conversations/:id/messages', () => {
        it('run_sql 결과로 답하고 201 + sql·rows·chart를 주며 user·assistant 메시지를 저장한다', async () => {
            const id = await newConversation();
            llm.script(
                toolUse(MONTHLY_SQL),
                finalAnswer({
                    answer: '강남구 월별 거래량입니다.',
                    chart: { type: 'line', x: 'month', y: 'trade_count' },
                }),
            );

            const res = await request(app.getHttpServer())
                .post(`/conversations/${id}/messages`)
                .send({ question: '강남구 월별 거래량 추이 보여줘' })
                .expect(201);

            expect(res.body).toMatchObject({
                answer: '강남구 월별 거래량입니다.',
                sql: MONTHLY_SQL,
                columns: ['month', 'trade_count'],
                chart: { type: 'line', x: 'month', y: 'trade_count' },
                usage: {
                    input_tokens: 200,
                    output_tokens: 40,
                    cache_read_input_tokens: 0,
                    cache_creation_input_tokens: 0,
                },
            });
            expect(res.body.rows.length).toBeGreaterThan(0);
            expect(res.body.rows[0]).toEqual({
                month: expect.any(String),
                trade_count: expect.any(Number),
            });

            // 두 번째 LLM 호출에는 첫 응답(tool_use)과 그 실행 결과(tool_result)가 붙어 간다
            expect(llm.requests).toHaveLength(2);
            const [, toolResultTurn] = llm.requests[1].messages.slice(1);
            expect(toolResultTurn).toMatchObject({
                role: 'user',
                content: [{ type: 'tool_result', tool_use_id: 'toolu_1' }],
            });

            const saved = await db
                .selectFrom('message')
                .selectAll()
                .where('conversation_id', '=', id)
                .orderBy('id')
                .execute();

            expect(saved).toHaveLength(2);
            expect(saved[0]).toMatchObject({
                role: 'user',
                content: '강남구 월별 거래량 추이 보여줘',
                sql: null,
            });
            expect(saved[1]).toMatchObject({
                role: 'assistant',
                content: '강남구 월별 거래량입니다.',
                sql: MONTHLY_SQL,
                input_tokens: 200,
                output_tokens: 40,
            });
        });

        it('차트 컬럼이 결과에 없으면 chart를 null로 바꿔 준다', async () => {
            const id = await newConversation();
            llm.script(
                toolUse(MONTHLY_SQL),
                finalAnswer({ answer: '추이입니다.', chart: { type: 'line', x: 'ym', y: 'cnt' } }),
            );

            const res = await request(app.getHttpServer())
                .post(`/conversations/${id}/messages`)
                .send({ question: '강남구 월별 거래량 추이 보여줘' })
                .expect(201);

            expect(res.body.chart).toBeNull();
        });

        it.each([
            ['question이 없으면', {}],
            ['question이 공백뿐이면', { question: '   ' }],
            ['question이 문자열이 아니면', { question: 123 }],
            ['question이 500자를 넘으면', { question: '가'.repeat(501) }],
        ])('%s 400이고 message 행 수는 그대로다', async (_name, body) => {
            const id = await newConversation();
            const before = await countRows('message');

            const res = await request(app.getHttpServer())
                .post(`/conversations/${id}/messages`)
                .send(body)
                .expect(400);

            expect(res.body).toMatchObject({ statusCode: 400, error: 'Bad Request' });
            expect(await countRows('message')).toBe(before);
        });

        it('500자 정확히는 받아들인다', async () => {
            const id = await newConversation();
            llm.script(toolUse('select 1 as one'), finalAnswer({ answer: '네', chart: null }));

            await request(app.getHttpServer())
                .post(`/conversations/${id}/messages`)
                .send({ question: '가'.repeat(500) })
                .expect(201);
        });

        it(':id가 UUID 형식이 아니면 400이고 message 행 수는 그대로다', async () => {
            const before = await countRows('message');

            const res = await request(app.getHttpServer())
                .post('/conversations/not-a-uuid/messages')
                .send({ question: '마포구 평균가는?' })
                .expect(400);

            expect(res.body).toMatchObject({ statusCode: 400, error: 'Bad Request' });
            expect(await countRows('message')).toBe(before);
        });

        it('없는 대화면 404이고 message 행 수는 그대로다', async () => {
            const before = await countRows('message');

            const res = await request(app.getHttpServer())
                .post('/conversations/00000000-0000-4000-8000-000000000000/messages')
                .send({ question: '마포구 평균가는?' })
                .expect(404);

            expect(res.body).toMatchObject({ statusCode: 404, error: 'Not Found' });
            expect(await countRows('message')).toBe(before);
        });

        // SDK는 429·5xx를 스스로 몇 번 재시도하고, 그래도 안 되면 이 오류들을 던진다
        it.each([
            [
                '첫 호출에서 연결 실패',
                [new Anthropic.APIConnectionError({ message: 'connect ECONNREFUSED' })],
            ],
            [
                '도구 실행 뒤 두 번째 호출에서 5xx',
                [
                    toolUse(MONTHLY_SQL),
                    new Anthropic.InternalServerError(529, undefined, 'overloaded', new Headers()),
                ],
            ],
            [
                '재시도가 소진된 429',
                [new Anthropic.RateLimitError(429, undefined, 'rate limited', new Headers())],
            ],
        ])(
            'LLM API가 %s 오류를 내면 503이고 user 메시지도 저장하지 않는다',
            async (_name, responses) => {
                const id = await newConversation();
                llm.script(...responses);
                const before = await countRows('message');

                const res = await request(app.getHttpServer())
                    .post(`/conversations/${id}/messages`)
                    .send({ question: '강남구 월별 거래량 추이 보여줘' })
                    .expect(503);

                expect(res.body).toEqual({
                    statusCode: 503,
                    message: 'LLM 서비스를 사용할 수 없습니다',
                });
                expect(await countRows('message')).toBe(before);
            },
        );
    });

    // 실제 Claude 응답을 녹화해 둔 것(test/fixtures/claude/)을 순서대로 재생한다.
    // 가짜 응답을 손으로 만들면 실제 응답 모양(thinking 블록, 구조화 출력 JSON)과 어긋나도 모르므로,
    // 실제 모양으로도 도구 루프·답변 파싱·chart 보정이 도는지 여기서 확인한다.
    describe('실제 Claude 응답 재생', () => {
        it.each(['scenario1-average', 'scenario4-monthly'])(
            '%s: 녹화된 응답으로 201 + 녹화 때와 같은 sql·rows·chart를 주고, 녹화 때와 같은 대화를 보낸다',
            async (name) => {
                const recording = loadClaudeRecording(name);
                const id = await newConversation();
                llm.script(...recording.calls.map((call) => call.response));

                const res = await request(app.getHttpServer())
                    .post(`/conversations/${id}/messages`)
                    .send({ question: recording.question })
                    .expect(201);

                expect(recording.result.sql).not.toBeNull();
                expect(res.body).toMatchObject({
                    answer: recording.result.answer,
                    sql: recording.result.sql,
                    columns: recording.result.columns,
                    rows: recording.result.rows,
                    chart: recording.result.chart,
                });
                expect(llm.requests).toHaveLength(recording.calls.length);

                // 가짜 LLM은 받은 요청과 상관없이 정해 둔 응답을 주므로, 이전 응답 블록이나
                // tool_result가 빠져도 위 검사는 통과한다. 그래서 보낸 대화도 녹화와 같은지 본다.
                // system은 오늘 날짜가 들어 있어 녹화일과 달라지므로 비교하지 않는다.
                const sentMessages = llm.requests.map((req) => req.messages);
                const recordedMessages = recording.calls.map((call) => call.request.messages);
                expect(sentMessages).toEqual(recordedMessages);
            },
        );
    });
});
