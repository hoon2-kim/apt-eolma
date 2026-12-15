import {
    ScriptedLlmClient,
    finalAnswer,
    rawFinalText,
    stoppedAnswer,
    toolUse,
    withUsage,
} from '../../test/fakes/scripted-llm.client';
import type { ConversationRepository } from '../conversation/conversation.repository';
import type { SqlGuard } from '../sql/sql-guard';
import type { TradeQueryRepository } from '../sql/trade-query.repository';
import { ChatService, FALLBACK_ANSWER, correctChart } from './chat.service';

describe('correctChart', () => {
    const columns = ['month', 'trade_count'];

    it('x·y가 모두 결과 컬럼이면 차트를 그대로 둔다', () => {
        const chart = { type: 'line' as const, x: 'month', y: 'trade_count' };

        expect(correctChart(chart, columns)).toEqual(chart);
    });

    it.each([
        ['x가 없는 컬럼', { type: 'line' as const, x: 'date', y: 'trade_count' }],
        ['y가 없는 컬럼', { type: 'bar' as const, x: 'month', y: 'count' }],
    ])('%s이면 null로 바꾼다', (_name, chart) => {
        expect(correctChart(chart, columns)).toBeNull();
    });

    it('LLM이 차트를 안 줬으면 null 그대로다', () => {
        expect(correctChart(null, columns)).toBeNull();
    });

    it('실행한 결과가 없으면(컬럼 없음) null이다', () => {
        const chart = { type: 'line' as const, x: 'month', y: 'trade_count' };

        expect(correctChart(chart, [])).toBeNull();
    });
});

// 답하지 못한 경우의 응답. 조회 결과가 있었더라도 내보내지 않는다.
const FALLBACK = { answer: FALLBACK_ANSWER, sql: null, columns: [], rows: [], chart: null };

const GOOD_SQL = 'select sgg_name, count(*) as n from apt_trade group by 1';
const BAD_SQL = 'select * from no_such_table';
const REJECTED_SQL = 'select * from message';
const OTHER_SQL = 'select sgg_name, avg(deal_amount) as avg_amount from apt_trade group by 1';
const ROWS = [{ sgg_name: '강남구', n: 96 }];

describe('ChatService.ask 실패 처리', () => {
    const llm = new ScriptedLlmClient();
    const saveTurn = jest.fn();
    const runQuery = jest.fn();

    // DB 없이 돌리려고 저장소·가드를 흉내 낸다. BAD_SQL만 실패하고 나머지는 ROWS를 돌려준다.
    const conversations = {
        exists: () => Promise.resolve(true),
        recentTurns: () => Promise.resolve([]),
        saveTurn,
    } as unknown as ConversationRepository;
    const guard = {
        check: (sql: string) =>
            sql === REJECTED_SQL
                ? Promise.reject(new Error('apt_trade 밖의 테이블은 조회할 수 없습니다: message'))
                : Promise.resolve(sql),
    } as unknown as SqlGuard;
    const tradeQuery = { run: runQuery } as unknown as TradeQueryRepository;

    const chat = new ChatService(llm, conversations, guard, tradeQuery);

    beforeEach(() => {
        saveTurn.mockReset();
        runQuery.mockReset();
        runQuery.mockImplementation((sql: string) => {
            if (sql === BAD_SQL) {
                return Promise.reject(new Error('relation "no_such_table" does not exist'));
            }

            if (sql === OTHER_SQL) {
                return Promise.resolve({ columns: ['sgg_name', 'avg_amount'], rows: [] });
            }

            return Promise.resolve({ columns: ['sgg_name', 'n'], rows: ROWS });
        });
    });

    function expectSavedFallback(): void {
        expect(saveTurn).toHaveBeenCalledTimes(1);
        expect(saveTurn).toHaveBeenCalledWith('conv-1', '질문', {
            answer: FALLBACK_ANSWER,
            sql: null,
            usage: expect.any(Object),
        });
    }

    it('3번 실패한 뒤 4번째 호출이 또 도구를 요청하면 실행하지 않고 안내 응답을 준다', async () => {
        llm.script(
            toolUse(BAD_SQL, 'toolu_1'),
            toolUse(BAD_SQL, 'toolu_2'),
            toolUse(BAD_SQL, 'toolu_3'),
            toolUse(GOOD_SQL, 'toolu_4'),
        );

        const result = await chat.ask('conv-1', '질문');

        expect(result).toMatchObject(FALLBACK);
        expect(llm.requests).toHaveLength(4);
        expect(runQuery).toHaveBeenCalledTimes(3);
        expectSavedFallback();
    });

    it('실패 2번 뒤 3번째 실행이 성공하면 그 결과로 최종 답변을 준다', async () => {
        llm.script(
            toolUse(BAD_SQL, 'toolu_1'),
            toolUse(BAD_SQL, 'toolu_2'),
            toolUse(GOOD_SQL, 'toolu_3'),
            finalAnswer({ answer: '강남구는 96건입니다.', chart: null }),
        );

        const result = await chat.ask('conv-1', '질문');

        expect(result).toMatchObject({
            answer: '강남구는 96건입니다.',
            sql: GOOD_SQL,
            columns: ['sgg_name', 'n'],
            rows: ROWS,
        });
        expect(llm.requests).toHaveLength(4);
    });

    it('run_sql 없이 바로 답하면 숫자를 지어냈을 수 있으니 안내 응답으로 바꾼다', async () => {
        llm.script(finalAnswer({ answer: '강남구 평균은 20억입니다.', chart: null }));

        const result = await chat.ask('conv-1', '질문');

        expect(result).toMatchObject(FALLBACK);
        expectSavedFallback();
    });

    it('run_sql이 모두 실패한 채로 답하면 안내 응답으로 바꾼다', async () => {
        llm.script(toolUse(BAD_SQL), finalAnswer({ answer: '대략 20억입니다.', chart: null }));

        const result = await chat.ask('conv-1', '질문');

        expect(result).toMatchObject(FALLBACK);
        expectSavedFallback();
    });

    it('Claude가 거부(refusal)하면 성공한 조회가 있어도 안내 응답을 주고 메시지를 저장한다', async () => {
        llm.script(toolUse(GOOD_SQL), stoppedAnswer('refusal', ''));

        const result = await chat.ask('conv-1', '질문');

        expect(result).toMatchObject(FALLBACK);
        expectSavedFallback();
    });

    it('max_tokens로 잘린 최종 JSON은 파싱하지 않고 예외 없이 안내 응답을 주며 메시지를 저장한다', async () => {
        llm.script(toolUse(GOOD_SQL), stoppedAnswer('max_tokens', '{"answer":"강남구는 9'));

        const result = await chat.ask('conv-1', '질문');

        expect(result).toMatchObject(FALLBACK);
        expectSavedFallback();
    });

    it.each<[Parameters<typeof stoppedAnswer>[0]]>([
        ['model_context_window_exceeded'],
        ['pause_turn'],
        ['stop_sequence'],
    ])(
        '최종 응답이 %s로 멈추면 잘린 JSON을 파싱하지 않고 안내 응답을 주며 메시지를 저장한다',
        async (stopReason) => {
            llm.script(toolUse(GOOD_SQL), stoppedAnswer(stopReason, '{"answer":"강남구는 9'));

            const result = await chat.ask('conv-1', '질문');

            expect(result).toMatchObject(FALLBACK);
            expectSavedFallback();
        },
    );

    it.each([
        ['JSON이 아님', '강남구는 96건입니다.'],
        ['answer가 문자열이 아님', JSON.stringify({ answer: 42, chart: null })],
        ['answer가 없음', JSON.stringify({ chart: null })],
        [
            'chart 모양이 다름',
            JSON.stringify({ answer: '96건', chart: { type: 'pie', x: 'a', y: 'b' } }),
        ],
    ])('최종 출력이 스키마와 다르면(%s) 안내 응답을 주며 메시지를 저장한다', async (_, text) => {
        llm.script(toolUse(GOOD_SQL), rawFinalText(text));

        const result = await chat.ask('conv-1', '질문');

        expect(result).toMatchObject(FALLBACK);
        expectSavedFallback();
    });

    it.each([
        ['가드 거부', REJECTED_SQL, 'apt_trade 밖의 테이블'],
        ['DB 오류', BAD_SQL, 'does not exist'],
    ])(
        '실행이 실패하면(%s) 오류 메시지를 is_error tool_result로 다음 호출에 넣는다',
        async (_, sql, errorText) => {
            llm.script(
                toolUse(sql, 'toolu_1'),
                toolUse(GOOD_SQL, 'toolu_2'),
                finalAnswer({ answer: '96건', chart: null }),
            );

            await chat.ask('conv-1', '질문');

            const secondCall = llm.requests[1].messages;
            const lastTurn = secondCall[secondCall.length - 1];
            expect(lastTurn).toEqual({
                role: 'user',
                content: [
                    {
                        type: 'tool_result',
                        tool_use_id: 'toolu_1',
                        content: expect.stringContaining(errorText),
                        is_error: true,
                    },
                ],
            });
        },
    );

    it('성공한 조회가 둘이면 응답·저장의 sql과 chart 보정은 마지막 조회를 기준으로 한다', async () => {
        llm.script(
            toolUse(GOOD_SQL, 'toolu_1'),
            toolUse(OTHER_SQL, 'toolu_2'),
            finalAnswer({ answer: '평균입니다.', chart: { type: 'bar', x: 'sgg_name', y: 'n' } }),
        );

        const result = await chat.ask('conv-1', '질문');

        expect(result).toMatchObject({
            sql: OTHER_SQL,
            columns: ['sgg_name', 'avg_amount'],
            chart: null,
        });
        expect(saveTurn).toHaveBeenCalledWith(
            'conv-1',
            '질문',
            expect.objectContaining({ answer: '평균입니다.', sql: OTHER_SQL }),
        );

        llm.script(
            toolUse(GOOD_SQL, 'toolu_1'),
            toolUse(OTHER_SQL, 'toolu_2'),
            finalAnswer({
                answer: '평균입니다.',
                chart: { type: 'bar', x: 'sgg_name', y: 'avg_amount' },
            }),
        );

        const kept = await chat.ask('conv-1', '질문');

        expect(kept.chart).toEqual({ type: 'bar', x: 'sgg_name', y: 'avg_amount' });
    });

    it('LLM을 여러 번 부르면 네 가지 토큰을 모두 더해 응답과 저장에 담는다(null 캐시 값은 0)', async () => {
        llm.script(
            withUsage(toolUse(GOOD_SQL), {
                input_tokens: 1000,
                output_tokens: 50,
                cache_read_input_tokens: null,
                cache_creation_input_tokens: 800,
            }),
            withUsage(finalAnswer({ answer: '강남구는 96건입니다.', chart: null }), {
                input_tokens: 300,
                output_tokens: 70,
                cache_read_input_tokens: 800,
                cache_creation_input_tokens: null,
            }),
        );

        const result = await chat.ask('conv-1', '질문');

        const total = {
            input_tokens: 1300,
            output_tokens: 120,
            cache_read_input_tokens: 800,
            cache_creation_input_tokens: 800,
        };
        expect(result.usage).toEqual(total);
        expect(saveTurn).toHaveBeenCalledWith(
            'conv-1',
            '질문',
            expect.objectContaining({ usage: total }),
        );
    });
});
