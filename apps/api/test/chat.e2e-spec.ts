import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import Anthropic from '@anthropic-ai/sdk';
import { type INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Kysely, sql } from 'kysely';
import request from 'supertest';

import { AppModule } from '../src/app.module';
import { createDb } from '../src/db/database.module';
import { migrateToLatest } from '../src/db/migrate';
import type { Database } from '../src/db/schema';
import { LLM_CLIENT } from '../src/llm/llm.client';
import { ScriptedLlmClient, finalAnswer, toolUse, withUsage } from './fakes/scripted-llm.client';
import { type ClaudeRecording, loadClaudeRecording } from './fixtures/claude/recording';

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
            ['question이 없으면', {}, 'question을 입력해 주세요.'],
            ['question이 공백뿐이면', { question: '   ' }, 'question을 입력해 주세요.'],
            ['question이 문자열이 아니면', { question: 123 }, 'question을 입력해 주세요.'],
            [
                'question이 500자를 넘으면',
                { question: '가'.repeat(501) },
                'question은 500자 이하로 입력해 주세요.',
            ],
        ])('%s 400이고 message 행 수는 그대로다', async (_name, body, message) => {
            const id = await newConversation();
            const before = await countRows('message');

            const res = await request(app.getHttpServer())
                .post(`/conversations/${id}/messages`)
                .send(body)
                .expect(400);

            expect(res.body).toEqual({ statusCode: 400, message, error: 'Bad Request' });
            expect(await countRows('message')).toBe(before);
        });

        it('question에 NUL 문자가 있으면 LLM을 부르기 전에 400이고 message 행 수는 그대로다', async () => {
            // PostgreSQL text 컬럼은 NUL(\u0000)을 저장하지 못해, 거르지 않으면 LLM 비용을 쓴 뒤 저장에서 500이 난다
            const id = await newConversation();
            llm.script();
            const before = await countRows('message');

            const res = await request(app.getHttpServer())
                .post(`/conversations/${id}/messages`)
                .send({ question: '마포구\u0000 평균가는?' })
                .expect(400);

            expect(res.body).toEqual({
                statusCode: 400,
                message: 'question에 쓸 수 없는 문자(NUL)가 있습니다.',
                error: 'Bad Request',
            });
            expect(llm.requests).toHaveLength(0);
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

            expect(res.body).toEqual({
                statusCode: 400,
                message: 'Validation failed (uuid is expected)',
                error: 'Bad Request',
            });
            expect(await countRows('message')).toBe(before);
        });

        it('없는 대화면 404이고 message 행 수는 그대로다', async () => {
            const before = await countRows('message');

            const res = await request(app.getHttpServer())
                .post('/conversations/00000000-0000-4000-8000-000000000000/messages')
                .send({ question: '마포구 평균가는?' })
                .expect(404);

            expect(res.body).toEqual({
                statusCode: 404,
                message: '대화를 찾을 수 없습니다.',
                error: 'Not Found',
            });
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

    describe('예상 못 한 오류', () => {
        it('코드 버그 같은 예외는 500이고 스택을 로그에 남기며 메시지를 저장하지 않는다', async () => {
            // 가짜 로거로 바꿔 출력 대신 호출을 확인한다
            const logged = jest
                .spyOn(Logger.prototype, 'error')
                .mockImplementation(() => undefined);
            const id = await newConversation();
            llm.script(new TypeError('예상 못 한 버그'));
            const before = await countRows('message');

            try {
                const res = await request(app.getHttpServer())
                    .post(`/conversations/${id}/messages`)
                    .send({ question: '강남구 월별 거래량 추이 보여줘' })
                    .expect(500);

                expect(res.body).toEqual({ statusCode: 500, message: 'Internal server error' });
                // Nest 기본 처리는 Error 객체를 그대로 넘기고, 스택은 그 안에 있다
                expect(logged).toHaveBeenCalledTimes(1);
                const [loggedError] = logged.mock.calls[0] as [Error];
                expect(loggedError.stack).toContain('TypeError: 예상 못 한 버그');
                expect(await countRows('message')).toBe(before);
            } finally {
                logged.mockRestore();
            }
        });
    });

    describe('대화 이력과 사용량 저장', () => {
        // 질문 n의 답은 「답변 n」이고, 매번 MONTHLY_SQL을 실행한다
        async function ask(id: string, n: number): Promise<void> {
            llm.script(toolUse(MONTHLY_SQL), finalAnswer({ answer: `답변 ${n}`, chart: null }));

            await request(app.getHttpServer())
                .post(`/conversations/${id}/messages`)
                .send({ question: `질문 ${n}` })
                .expect(201);
        }

        // 이번 질문의 첫 LLM 호출에 실린 대화
        function firstCallMessages(): Anthropic.MessageParam[] {
            return llm.requests[0].messages;
        }

        function pastTurn(n: number): Anthropic.MessageParam[] {
            return [
                { role: 'user', content: `질문 ${n}` },
                { role: 'assistant', content: `답변 ${n}\n\n(실행한 SQL: ${MONTHLY_SQL})` },
            ];
        }

        it('2번째 질문에는 1번째 턴(질문·답변·실행 SQL)이 앞에 붙는다', async () => {
            const id = await newConversation();
            await ask(id, 1);

            await ask(id, 2);

            expect(firstCallMessages()).toEqual([
                ...pastTurn(1),
                { role: 'user', content: '질문 2' },
            ]);
        });

        it('11번째 질문에는 1~10턴이 모두, 12번째 질문에는 2~11턴이 들어간다', async () => {
            const id = await newConversation();
            for (let n = 1; n <= 10; n++) {
                await ask(id, n);
            }

            await ask(id, 11);
            const eleventh = firstCallMessages();

            await ask(id, 12);
            const twelfth = firstCallMessages();

            const turns = (from: number, to: number) =>
                Array.from({ length: to - from + 1 }, (_, i) => pastTurn(from + i)).flat();

            expect(eleventh).toEqual([...turns(1, 10), { role: 'user', content: '질문 11' }]);
            expect(twelfth).toEqual([...turns(2, 11), { role: 'user', content: '질문 12' }]);
        });

        it('다른 대화의 메시지는 이력에 들어가지 않는다', async () => {
            const other = await newConversation();
            await ask(other, 1);
            const id = await newConversation();

            await ask(id, 2);

            expect(firstCallMessages()).toEqual([{ role: 'user', content: '질문 2' }]);
        });

        it('assistant 메시지 행에 실행 SQL과 네 가지 토큰 합계를 저장한다', async () => {
            const id = await newConversation();
            const usage = { cache_read_input_tokens: 700, cache_creation_input_tokens: 300 };
            llm.script(
                withUsage(toolUse(MONTHLY_SQL), usage),
                withUsage(finalAnswer({ answer: '강남구 월별 거래량입니다.', chart: null }), usage),
            );

            await request(app.getHttpServer())
                .post(`/conversations/${id}/messages`)
                .send({ question: '강남구 월별 거래량 추이 보여줘' })
                .expect(201);

            const saved = await db
                .selectFrom('message')
                .selectAll()
                .where('conversation_id', '=', id)
                .where('role', '=', 'assistant')
                .executeTakeFirstOrThrow();

            expect(saved).toMatchObject({
                sql: MONTHLY_SQL,
                input_tokens: 200,
                output_tokens: 40,
                cache_read_tokens: 1400,
                cache_creation_tokens: 600,
            });
        });
    });

    // 실제 Claude 응답을 녹화해 둔 것(test/fixtures/claude/)을 순서대로 재생한다.
    // 가짜 응답을 손으로 만들면 실제 응답 모양(thinking 블록, 구조화 출력 JSON)과 어긋나도 모르므로,
    // 실제 모양으로도 도구 루프·답변 파싱·chart 보정이 도는지 여기서 확인한다.
    describe('실제 Claude 응답 재생', () => {
        // 녹화 하나 = 대화 하나. 턴마다 녹화된 응답을 틀어 주고, 녹화 때와 같은 결과·같은 요청인지 본다.
        // 앞 턴이 DB에 저장되어야 다음 턴의 이력이 녹화와 같아지므로 턴을 순서대로 같은 대화에 보낸다.
        async function replay(name: string): Promise<ClaudeRecording> {
            const recording = loadClaudeRecording(name);
            const id = await newConversation();

            for (const turn of recording.turns) {
                llm.script(...turn.calls.map((call) => call.response));

                const res = await request(app.getHttpServer())
                    .post(`/conversations/${id}/messages`)
                    .send({ question: turn.question })
                    .expect(201);

                expect(res.body).toMatchObject({
                    answer: turn.result.answer,
                    sql: turn.result.sql,
                    columns: turn.result.columns,
                    rows: turn.result.rows,
                    chart: turn.result.chart,
                });
                expect(llm.requests).toHaveLength(turn.calls.length);

                // 가짜 LLM은 받은 요청과 상관없이 정해 둔 응답을 주므로, 이력·이전 응답 블록·tool_result가
                // 빠져도 위 검사는 통과한다. 그래서 보낸 대화도 녹화와 같은지 본다.
                // system은 오늘 날짜가 들어 있어 녹화일과 달라지므로 비교하지 않는다.
                const sentMessages = llm.requests.map((req) => req.messages);
                const recordedMessages = turn.calls.map((call) => call.request.messages);
                expect(sentMessages).toEqual(recordedMessages);
            }

            return recording;
        }

        it.each([
            'scenario1-average',
            'scenario2-follow-up',
            'scenario3-alias',
            'scenario4-monthly',
            'scenario5-compare',
        ])(
            '%s: 턴마다 녹화 때와 같은 sql·rows·chart를 주고, 녹화 때와 같은 대화를 보낸다',
            async (name) => {
                const recording = await replay(name);

                // 시나리오 녹화는 모두 조회에 성공해 답한 경우여야 의미가 있다
                for (const turn of recording.turns) {
                    expect(turn.result.sql).not.toBeNull();
                }
            },
        );

        it('scenario2-follow-up: 후속 질문의 응답 sql은 답한 지역(성동구) 조회다', async () => {
            // 비교하려고 앞 지역을 다시 조회하면 마지막 성공 SQL이 그쪽이 되어, 답과 화면의 표가 어긋난다
            const recording = await replay('scenario2-follow-up');
            const followUp = recording.turns[1].result;

            expect(followUp.sql).toContain("sgg_name = '성동구'");
            expect(followUp.sql).not.toContain('마포구');
        });

        it('scenario5-compare: 비교를 직접 요청한 후속 질문은 두 구를 한 SQL로 조회한다', async () => {
            // 각각 따로 조회하면 마지막 조회(한 구)만 화면 표에 나가 비교 답과 어긋난다
            const recording = await replay('scenario5-compare');
            const compare = recording.turns[1].result;

            expect(compare.sql).toContain("IN ('마포구', '성동구')");
            expect(compare.rows).toHaveLength(2);
        });

        it('sql-error: 실패한 run_sql을 is_error로 돌려준 뒤의 실제 응답도 같은 결과로 재생된다', async () => {
            const recording = await replay('sql-error');

            const toolResults = recording.turns
                .flatMap((turn) => turn.calls)
                .flatMap((call) => call.request.messages)
                .flatMap((message) => (Array.isArray(message.content) ? message.content : []))
                .filter((block) => block.type === 'tool_result');

            expect(toolResults.some((block) => block.is_error === true)).toBe(true);
        });
    });
});
