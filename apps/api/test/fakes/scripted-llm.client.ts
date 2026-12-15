/**
 * 테스트용 가짜 LLM: 미리 정해 둔 응답을 순서대로 돌려준다.
 *
 * e2e에서 LLM_CLIENT 프로바이더를 이걸로 바꿔 끼운다. 실제 Claude를 부르지 않으니 비용이 0원이고
 * 결과가 매번 같다. 받은 요청은 requests에 복사해 두어서 "두 번째 호출에 tool_result가 붙었나"를 확인할 수 있다.
 *
 * 응답은 toolUse()·finalAnswer()로 만든다. Claude 응답 중 ChatService가 읽는 필드만 채운다.
 */
import type Anthropic from '@anthropic-ai/sdk';

import type { Answer } from '../../src/chat/answer.schema';
import type { LlmClient, LlmRequest } from '../../src/llm/llm.client';

export class ScriptedLlmClient implements LlmClient {
    readonly requests: LlmRequest[] = [];
    private responses: (Anthropic.Message | Error)[] = [];

    /** Error를 넣으면 그 차례에 응답 대신 던진다(API 장애 흉내). */
    script(...responses: (Anthropic.Message | Error)[]): void {
        this.responses = [...responses];
        this.requests.length = 0;
    }

    create(request: LlmRequest): Promise<Anthropic.Message> {
        // ChatService가 같은 배열에 이어 붙이므로, 호출 시점의 모습을 복사해 둔다
        this.requests.push(structuredClone(request));

        const next = this.responses.shift();
        if (!next) {
            throw new Error('준비한 가짜 응답을 다 썼습니다');
        }

        if (next instanceof Error) {
            return Promise.reject(next);
        }

        return Promise.resolve(next);
    }
}

const USAGE = {
    input_tokens: 100,
    output_tokens: 20,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
};

function message(
    content: unknown[],
    stopReason: Anthropic.Message['stop_reason'],
): Anthropic.Message {
    const fake = {
        id: 'msg_fake',
        type: 'message',
        role: 'assistant',
        model: 'fake',
        content,
        stop_reason: stopReason,
        stop_sequence: null,
        usage: USAGE,
    };

    return fake as unknown as Anthropic.Message;
}

export function toolUse(sql: string, id = 'toolu_1'): Anthropic.Message {
    const block = { type: 'tool_use', id, name: 'run_sql', input: { sql } };

    return message([block], 'tool_use');
}

export function finalAnswer(answer: Answer): Anthropic.Message {
    const block = { type: 'text', text: JSON.stringify(answer) };

    return message([block], 'end_turn');
}

/** 같은 응답에 토큰 사용량만 바꾼다. 캐시 항목은 실제 API처럼 null일 수 있다. */
export function withUsage(
    response: Anthropic.Message,
    usage: Partial<Anthropic.Usage>,
): Anthropic.Message {
    return { ...response, usage: { ...response.usage, ...usage } };
}

/**
 * 끝까지 못 쓰고 멈춘 응답. refusal(거부)·max_tokens(출력 길이 초과)·model_context_window_exceeded(컨텍스트 초과)
 * 등으로 멈추면 text는 미완성일 수 있다.
 */
export function stoppedAnswer(
    stopReason: Exclude<Anthropic.StopReason, 'end_turn' | 'tool_use'>,
    text: string,
): Anthropic.Message {
    const block = { type: 'text', text };

    return message([block], stopReason);
}

/** end_turn으로 끝났지만 text가 스키마 JSON이 아닌 응답(구조화 출력이 보장하므로 방어 테스트용). */
export function rawFinalText(text: string): Anthropic.Message {
    return message([{ type: 'text', text }], 'end_turn');
}
