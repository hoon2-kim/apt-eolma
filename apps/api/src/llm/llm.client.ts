/**
 * LLM 호출 창구.
 *
 * ChatService는 LlmClient 인터페이스만 안다. 운영에서는 ClaudeLlmClient(실제 Claude API),
 * 테스트에서는 가짜 구현을 끼운다. 그래서 자동 테스트는 API 비용 없이, 매번 같은 결과로 돈다.
 *
 * ChatService가 넘기는 것은 system(프롬프트)과 messages(대화)뿐이다.
 * 모델, 도구 정의, 답변 형식, effort처럼 요청마다 같은 설정은 여기서 붙인다.
 * 한 요청에 들어가는 설정:
 *   - tools: run_sql 하나, strict: true(입력이 스키마와 정확히 맞게 보장. sql 키가 빠질 일이 없다)
 *   - tool_choice: auto + disable_parallel_tool_use(응답 하나에 도구 호출은 최대 1개.
 *     ChatService가 "run_sql 최대 3번"을 세기 쉽게 하려고)
 *   - output_config.format: 최종 답변 JSON 스키마(answer.schema.ts)
 *   - output_config.effort: 생각을 얼마나 깊게 할지. 낮출수록 싸고 빠르다(LLM_EFFORT)
 *   - cache_control(프롬프트 캐싱): 도구 정의 끝과 시스템 프롬프트 고정 부분 끝(prompt.ts)에 단다.
 *     요청은 tools → system → messages 순으로 이어지고, 경계까지 글자가 같으면 다음 호출에서 그 부분을
 *     약 1/10 값에 다시 읽는다. 도구 정의나 고정 프롬프트를 요청마다 바꾸면 캐시가 깨진다.
 *
 * thinking은 넣지 않는다. 현재 모델(Haiku 5.5 등)은 넣지 않으면 adaptive로 알아서 생각한다.
 * API 오류(연결 실패·5xx·429)는 SDK가 2번 재시도한 뒤 예외로 던진다. 잡는 건 호출하는 쪽 몫이다.
 */
import type Anthropic from '@anthropic-ai/sdk';

import { ANSWER_SCHEMA } from '../chat/answer.schema';

export const RUN_SQL_TOOL_NAME = 'run_sql';

/** Nest 주입 토큰. ChatService는 @Inject(LLM_CLIENT)로 받고, e2e는 이 토큰을 가짜로 바꿔 끼운다. */
export const LLM_CLIENT = Symbol('LLM_CLIENT');

export type LlmEffort = NonNullable<Anthropic.OutputConfig['effort']>;

const LLM_EFFORTS: readonly LlmEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

/**
 * 환경변수 LLM_EFFORT를 읽는다. 없으면 medium.
 * 오타(예: Medium)를 그대로 보내면 서버는 멀쩡히 뜨고 첫 질문에서야 API가 400을 낸다. 그래서 앱 시작 때 실패시킨다.
 * SDK가 새 effort 값을 추가하면 LLM_EFFORTS에도 넣어야 쓸 수 있다.
 */
export function parseLlmEffort(value: string | undefined): LlmEffort {
    if (value === undefined) {
        return 'medium';
    }

    const effort = LLM_EFFORTS.find((allowed) => allowed === value);
    if (!effort) {
        throw new Error(`LLM_EFFORT는 ${LLM_EFFORTS.join('·')} 중 하나여야 합니다: "${value}"`);
    }

    return effort;
}

export interface LlmRequest {
    system: Anthropic.TextBlockParam[];
    messages: Anthropic.MessageParam[];
}

export interface LlmClient {
    create(request: LlmRequest): Promise<Anthropic.Message>;
}

export interface ClaudeLlmOptions {
    model: string;
    effort: LlmEffort;
}

// 답변 JSON과 생각을 합쳐도 넉넉한 크기. 넘치면 stop_reason이 max_tokens로 온다
const MAX_TOKENS = 16000;

const RUN_SQL_TOOL: Anthropic.Tool = {
    name: RUN_SQL_TOOL_NAME,
    // 공식 문서 권장: 하는 일·쓸 때·제약·오류 시 행동을 3~4문장 이상. 바꾸면 tools부터 프롬프트 캐시가 새로 만들어진다
    description:
        'apt_trade 테이블(서울 아파트 매매 실거래, 거래 1건 = 1행)에 PostgreSQL 조회를 읽기 전용으로 실행하고 ' +
        '결과 컬럼과 행을 JSON으로 돌려준다. 답변에 쓸 숫자(평균가, 거래 건수, 월별 추이 등)가 필요할 때 부른다. ' +
        'SELECT 또는 WITH로 시작하는 문 하나만 받는다(세미콜론으로 여러 문을 잇지 않는다). ' +
        'apt_trade 밖의 테이블과 시스템 카탈로그는 조회할 수 없다. ' +
        '결과는 최대 1000행까지만 돌아오니 행이 많아질 것 같으면 GROUP BY로 묶는다. 실행이 5초를 넘으면 끊긴다. ' +
        '실패하면 오류 메시지를 돌려주니 읽고 SQL을 고쳐 다시 부른다.',
    strict: true,
    cache_control: { type: 'ephemeral' },
    input_schema: {
        type: 'object',
        properties: {
            sql: { type: 'string', description: '실행할 SELECT 또는 WITH 문 하나' },
        },
        required: ['sql'],
        additionalProperties: false,
    },
};

export class ClaudeLlmClient implements LlmClient {
    constructor(
        private readonly sdk: Anthropic,
        private readonly options: ClaudeLlmOptions,
    ) {}

    create(request: LlmRequest): Promise<Anthropic.Message> {
        return this.sdk.messages.create({
            model: this.options.model,
            max_tokens: MAX_TOKENS,
            system: request.system,
            messages: request.messages,

            tools: [RUN_SQL_TOOL],
            tool_choice: { type: 'auto', disable_parallel_tool_use: true },

            output_config: {
                effort: this.options.effort,
                format: { type: 'json_schema', schema: ANSWER_SCHEMA },
            },
        });
    }
}
