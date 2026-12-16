import type Anthropic from '@anthropic-ai/sdk';

import { ANSWER_SCHEMA } from '../chat/answer.schema';
import { ClaudeLlmClient, RUN_SQL_TOOL_NAME, parseLlmEffort } from './llm.client';

describe('ClaudeLlmClient', () => {
    const fakeResponse = { id: 'msg_1', content: [] } as unknown as Anthropic.Message;

    const system: Anthropic.TextBlockParam[] = [
        { type: 'text', text: '고정 규칙' },
        { type: 'text', text: '오늘은 2026-03-05' },
    ];
    const messages: Anthropic.MessageParam[] = [{ role: 'user', content: '작년 마포구 평균가는?' }];

    async function sendAndCapture(): Promise<{
        params: Anthropic.MessageCreateParamsNonStreaming;
        result: Anthropic.Message;
    }> {
        const create = jest.fn().mockResolvedValue(fakeResponse);
        const sdk = { messages: { create } } as unknown as Anthropic;

        const client = new ClaudeLlmClient(sdk, { model: 'claude-haiku-5-5', effort: 'medium' });
        const result = await client.create({ system, messages });

        expect(create).toHaveBeenCalledTimes(1);

        const params = create.mock.calls[0][0] as Anthropic.MessageCreateParamsNonStreaming;

        return { params, result };
    }

    it('설정한 모델과 effort로 요청한다', async () => {
        const { params } = await sendAndCapture();

        expect(params.model).toBe('claude-haiku-5-5');
        expect(params.output_config?.effort).toBe('medium');
    });

    it('run_sql 도구 하나를 strict: true로 넣고, sql 문자열 하나만 받게 한다', async () => {
        const { params } = await sendAndCapture();

        expect(params.tools).toHaveLength(1);

        const tool = params.tools![0] as Anthropic.Tool;

        expect(tool.name).toBe(RUN_SQL_TOOL_NAME);
        expect(tool.strict).toBe(true);
        expect(tool.input_schema).toEqual({
            type: 'object',
            properties: { sql: { type: 'string', description: expect.any(String) } },
            required: ['sql'],
            additionalProperties: false,
        });
    });

    it('run_sql 설명에 하는 일·쓸 때·제약(문 하나, apt_trade만, 1000행, 5초)·오류 시 행동을 적는다', async () => {
        const { params } = await sendAndCapture();
        const tool = params.tools?.[0] as Anthropic.Tool;

        for (const word of [
            'apt_trade',
            'SELECT',
            'WITH',
            '세미콜론',
            '1000행',
            'GROUP BY',
            '5초',
            '고쳐',
        ]) {
            expect(tool.description).toContain(word);
        }
    });

    it('도구 정의 끝에 캐시 경계(cache_control)를 단다', async () => {
        const { params } = await sendAndCapture();

        const lastTool = params.tools![params.tools!.length - 1] as Anthropic.Tool;

        expect(lastTool.cache_control).toEqual({ type: 'ephemeral' });
    });

    it('도구 선택은 auto이고 병렬 호출을 끈다', async () => {
        const { params } = await sendAndCapture();

        expect(params.tool_choice).toEqual({ type: 'auto', disable_parallel_tool_use: true });
    });

    it('최종 답변 형식으로 output_config.format에 답변 스키마를 넣는다', async () => {
        const { params } = await sendAndCapture();

        expect(params.output_config?.format).toEqual({
            type: 'json_schema',
            schema: ANSWER_SCHEMA,
        });
    });

    it('시스템 프롬프트와 메시지는 받은 그대로 보내고, SDK 응답을 그대로 돌려준다', async () => {
        const { params, result } = await sendAndCapture();

        expect(params.system).toBe(system);
        expect(params.messages).toBe(messages);
        expect(result).toBe(fakeResponse);
    });
});

describe('ANSWER_SCHEMA', () => {
    it('answer 문자열과, line/bar 차트 또는 null인 chart만 받는다', () => {
        expect(ANSWER_SCHEMA).toEqual({
            type: 'object',
            properties: {
                answer: { type: 'string' },
                chart: {
                    anyOf: [
                        {
                            type: 'object',
                            properties: {
                                type: { type: 'string', enum: ['line', 'bar'] },
                                x: { type: 'string' },
                                y: { type: 'string' },
                            },
                            required: ['type', 'x', 'y'],
                            additionalProperties: false,
                        },
                        { type: 'null' },
                    ],
                },
            },
            required: ['answer', 'chart'],
            additionalProperties: false,
        });
    });
});

describe('parseLlmEffort', () => {
    it('값이 없으면 medium이다', () => {
        expect(parseLlmEffort(undefined)).toBe('medium');
    });

    it.each(['low', 'medium', 'high', 'xhigh', 'max'])('%s는 그대로 받는다', (value) => {
        expect(parseLlmEffort(value)).toBe(value);
    });

    // 그대로 두면 첫 질문에서야 API가 400을 내고, 그 사이 서버는 정상처럼 보인다
    it.each(['Medium', 'mid', ''])('허용하지 않는 값 %p는 시작할 때 오류를 던진다', (value) => {
        expect(() => parseLlmEffort(value)).toThrow('LLM_EFFORT');
    });
});
