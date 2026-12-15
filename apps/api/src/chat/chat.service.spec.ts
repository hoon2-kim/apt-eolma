import {
    ScriptedLlmClient,
    finalAnswer,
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
    const guard = { check: (sql: string) => Promise.resolve(sql) } as unknown as SqlGuard;
    const tradeQuery = { run: runQuery } as unknown as TradeQueryRepository;

    const chat = new ChatService(llm, conversations, guard, tradeQuery);

    beforeEach(() => {
        saveTurn.mockReset();
        runQuery.mockReset();
        runQuery.mockImplementation((sql: string) => {
            if (sql === BAD_SQL) {
                return Promise.reject(new Error('relation "no_such_table" does not exist'));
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
