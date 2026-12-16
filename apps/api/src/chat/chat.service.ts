/**
 * 질문 하나를 처리하는 규칙. ChatController가 ask()를 부른다.
 *
 * ask() 흐름(이 함수 하나만 읽으면 전체가 보이게 두었다):
 *   1. 대화가 있는지 확인 → 없으면 ConversationNotFoundError(404) → 이미 끝난 턴 최근 10개를 이력으로 앞에 붙임
 *   2. LLM 호출 → 응답이 run_sql 도구 요청이면
 *   3.   SqlGuard 검사 → TradeQueryRepository로 실행 → 결과를 tool_result로 붙여 2로 돌아감
 *   4. 도구 요청이 아니면 최종 답변(JSON) → chart 보정
 *   5. user·assistant 메시지 저장 → 응답
 *
 * 답하지 못한 경우는 예외 대신 201 + 안내문(FALLBACK_ANSWER, sql·rows·chart 비움)으로 끝내고 메시지도 저장한다:
 *   - 4번째 호출에서도 도구를 요청함(한도 초과)
 *   - 성공한 run_sql 없이 답함(조회 없이 만든 숫자일 수 있다. 인사말도 여기에 걸린다)
 *   - stop_reason이 refusal(거부)·max_tokens(길이 초과로 잘림). 잘린 JSON은 파싱하면 500이 나므로 읽지 않는다
 * LLM API가 일시 장애(연결 실패·5xx·재시도가 소진된 429)이거나 run_sql 중 조회 DB에 연결하지 못하면
 * 503이고 아무것도 저장하지 않는다. LLM API의 400·401·403·404(키·모델 이름·요청 모양 문제)는 500이다.
 * 여기서는 도메인 예외(chat.errors.ts, QueryDbUnavailableError)만 던지고, 상태 코드는 전역 필터(common/app-exception.filter.ts)가 정한다.
 *
 * 도구 루프 용어: Claude가 "이 SQL 실행해 줘"(tool_use)라고 답하면, 우리가 실행해서
 * 결과(tool_result)를 다음 요청에 붙여 보낸다. Claude는 그 결과를 보고 SQL을 고치거나 최종 답을 낸다.
 * 한 질문 안에서는 Claude 응답(response.content)을 손대지 않고 그대로 이어 붙인다(thinking 블록 포함).
 * 블록을 빼거나 고치면 API가 거부하거나 Claude가 앞 추론을 잃는다.
 */
import Anthropic from '@anthropic-ai/sdk';
import { Inject, Injectable } from '@nestjs/common';

import {
    ConversationRepository,
    type PastTurn,
    type TokenUsage,
} from '../conversation/conversation.repository';
import { LLM_CLIENT, type LlmClient, type LlmRequest } from '../llm/llm.client';
import { SqlGuard } from '../sql/sql-guard';
import { QueryDbUnavailableError, TradeQueryRepository } from '../sql/trade-query.repository';
import type { Answer, Chart } from './answer.schema';
import { ConversationNotFoundError, LlmUnavailableError } from './chat.errors';
import { buildSystemPrompt } from './prompt';

/**
 * 질문 하나에 LLM을 부를 수 있는 최대 횟수(run_sql 3번 + 최종 답변 1번).
 * 없으면 Claude가 도구 요청을 멈추지 않을 때 비용이 끝없이 나간다.
 */
const MAX_LLM_CALLS = 4;

/**
 * 다음 질문에 붙이는 이전 턴 수. 「그럼 성동구는?」처럼 앞 질문을 이어받으려면 이력이 필요하지만,
 * 다 붙이면 대화가 길어질수록 질문마다 입력 토큰(비용)이 끝없이 는다.
 */
const MAX_HISTORY_TURNS = 10;

/**
 * run_sql 결과를 Claude에 넘길 최대 크기(tool_result JSON의 UTF-8 바이트). 행 수 상한(1000행)만으로는
 * 한 칸이 큰 결과(예: select repeat('x', 10000000))를 막지 못해, 입력 토큰 비용이 튀거나 API 요청 크기를 넘는다.
 * 정상 결과는 1000행을 채워도 대략 50~150KB, 지금까지의 질문은 수 KB다. 낮추면 컬럼이 많은 정상 결과도 거절된다.
 * shortcut: 결과를 DB에서 다 받은 뒤 재므로 Node 메모리 사용 자체는 막지 못한다. 막아야 하면 커서로 나눠 읽으며 잰다.
 */
export const MAX_RESULT_BYTES = 100 * 1024;

export const FALLBACK_ANSWER =
    '질문에 답하지 못했습니다. 지역·기간·면적을 넣어 다시 질문해 주세요.';

export interface AskResult {
    answer: string;
    sql: string | null;
    columns: string[];
    rows: Record<string, unknown>[];
    chart: Chart | null;
    usage: TokenUsage;
}

/** 마지막으로 성공한 run_sql. 응답의 sql·columns·rows가 되고, chart 보정의 기준이 된다. */
interface SqlRun {
    sql: string;
    columns: string[];
    rows: Record<string, unknown>[];
}

/**
 * LLM이 고른 차트 축이 실제 결과 컬럼인지 확인한다.
 * LLM은 결과에 없는 컬럼명(예: month 대신 ym)을 지어낼 수 있고, 그대로 보내면 화면 차트가 빈 채로 그려진다.
 */
export function correctChart(chart: Chart | null, columns: string[]): Chart | null {
    if (!chart) {
        return null;
    }

    const hasX = columns.includes(chart.x);
    const hasY = columns.includes(chart.y);

    if (!hasX || !hasY) {
        return null;
    }

    return chart;
}

@Injectable()
export class ChatService {
    constructor(
        @Inject(LLM_CLIENT) private readonly llm: LlmClient,
        private readonly conversations: ConversationRepository,
        private readonly guard: SqlGuard,
        private readonly tradeQuery: TradeQueryRepository,
    ) {}

    createConversation(): Promise<string> {
        return this.conversations.create();
    }

    async ask(conversationId: string, question: string): Promise<AskResult> {
        const exists = await this.conversations.exists(conversationId);
        if (!exists) {
            throw new ConversationNotFoundError(conversationId);
        }

        const system = buildSystemPrompt(new Date());
        const history = await this.conversations.recentTurns(conversationId, MAX_HISTORY_TURNS);
        const messages: Anthropic.MessageParam[] = [
            ...history.flatMap(toHistoryMessages),
            { role: 'user', content: question },
        ];
        const usage = emptyUsage();

        let lastRun: SqlRun | null = null;
        let answer: Answer | null = null;

        for (let call = 1; call <= MAX_LLM_CALLS; call++) {
            const response = await this.callLlm({ system, messages });
            addUsage(usage, response.usage);

            // 도구 요청(tool_use)이나 정상 완료(end_turn)가 아니면 답이 미완성일 수 있어 안내 응답으로 끝낸다.
            // refusal(거부), max_tokens·model_context_window_exceeded(잘린 JSON), pause_turn·stop_sequence 등.
            const finished =
                response.stop_reason === 'tool_use' || response.stop_reason === 'end_turn';
            if (!finished) {
                break;
            }

            const toolUse = response.content.find((block) => block.type === 'tool_use');

            if (!toolUse) {
                answer = parseAnswer(response);
                break;
            }

            // 마지막 호출인데도 도구를 또 요청하면 실행하지 않고 안내문으로 끝낸다
            if (call === MAX_LLM_CALLS) {
                break;
            }

            const { result, run } = await this.runSql(toolUse);
            if (run) {
                lastRun = run;
            }

            messages.push({ role: 'assistant', content: response.content });
            messages.push({ role: 'user', content: [result] });
        }

        const result = toResult(answer, lastRun, usage);

        await this.conversations.saveTurn(conversationId, question, {
            answer: result.answer,
            sql: result.sql,
            usage,
        });

        return result;
    }

    /**
     * Anthropic SDK 오류 중 일시 장애(연결 실패·429·5xx)만 LlmUnavailableError(503)로 바꾼다. SDK가 이미 몇 번 재시도한 뒤라 지금 다시 해도 소용없다.
     * 400·401·403·404는 키·모델 이름·요청 모양이 틀린 것이라 기다려도 낫지 않는다. 코드 버그와 함께 그대로 500으로 두어야
     * "잠시 뒤 다시 시도"할 장애와 고쳐야 할 설정 문제가 섞이지 않는다.
     */
    private async callLlm(request: LlmRequest): Promise<Anthropic.Message> {
        try {
            return await this.llm.create(request);
        } catch (error) {
            if (isTemporaryLlmFailure(error)) {
                throw new LlmUnavailableError(error);
            }

            throw error;
        }
    }

    /**
     * run_sql 한 번 실행. 가드 거부·SQL 오류는 예외로 끝내지 않고 is_error tool_result로 돌려준다.
     * Claude가 오류 메시지를 읽고 SQL을 고쳐 다시 부르게 하기 위해서다.
     * 조회 DB에 닿지 못한 경우만 예외(503)로 끝낸다. SQL을 고쳐도 소용없어 LLM에 돌려주면 비용만 든다.
     */
    private async runSql(
        toolUse: Anthropic.ToolUseBlock,
    ): Promise<{ result: Anthropic.ToolResultBlockParam; run: SqlRun | null }> {
        const input = toolUse.input as { sql: string };

        try {
            const checkedSql = await this.guard.check(input.sql);
            const { columns, rows } = await this.tradeQuery.run(checkedSql);
            const content = JSON.stringify({ columns, rows });

            // 너무 큰 결과는 실패처럼 돌려줘 Claude가 집계하거나 컬럼을 줄여 다시 조회하게 한다
            if (Buffer.byteLength(content, 'utf8') > MAX_RESULT_BYTES) {
                throw new Error(
                    `결과가 너무 큽니다(${MAX_RESULT_BYTES / 1024}KB 초과). GROUP BY로 집계하거나 컬럼을 줄여 다시 조회해 주세요.`,
                );
            }

            const result: Anthropic.ToolResultBlockParam = {
                type: 'tool_result',
                tool_use_id: toolUse.id,
                content,
            };

            return { result, run: { sql: input.sql, columns, rows } };
        } catch (error) {
            // 조회 DB 장애만 그대로 던진다(전역 필터가 503으로 바꾼다)
            if (error instanceof QueryDbUnavailableError) {
                throw error;
            }

            const message = error instanceof Error ? error.message : String(error);

            const result: Anthropic.ToolResultBlockParam = {
                type: 'tool_result',
                tool_use_id: toolUse.id,
                content: message,
                is_error: true,
            };

            return { result, run: null };
        }
    }
}

/** 연결 실패(연결 시간 초과 포함)·429·5xx. 요청 취소(APIUserAbortError)처럼 상태 코드가 없는 다른 오류는 아니다. */
function isTemporaryLlmFailure(error: unknown): boolean {
    if (error instanceof Anthropic.APIConnectionError) {
        return true;
    }

    if (!(error instanceof Anthropic.APIError) || error.status === undefined) {
        return false;
    }

    return error.status === 429 || error.status >= 500;
}

/**
 * 이전 턴 하나를 user·assistant 텍스트 두 개로 만든다.
 * 그 턴의 도구 호출 원본·결과 행·thinking 블록은 다시 보내지 않는다(토큰 절약). 대신 실행한 SQL을 답변 뒤에 붙여
 * 「그럼 성동구는?」에서 Claude가 앞 SQL의 조건(면적·기간)을 그대로 가져다 쓸 수 있게 한다.
 */
function toHistoryMessages(turn: PastTurn): Anthropic.MessageParam[] {
    const answer = turn.sql ? `${turn.answer}\n\n(실행한 SQL: ${turn.sql})` : turn.answer;

    return [
        { role: 'user', content: turn.question },
        { role: 'assistant', content: answer },
    ];
}

/**
 * 최종 답변과 마지막으로 성공한 조회를 응답 모양으로 합친다.
 * 둘 중 하나라도 없으면 안내 응답이다. 답은 있는데 조회가 없으면 Claude가 숫자를 지어냈을 수 있어서 내보내지 않는다.
 */
function toResult(answer: Answer | null, lastRun: SqlRun | null, usage: TokenUsage): AskResult {
    if (!answer || !lastRun) {
        return { answer: FALLBACK_ANSWER, sql: null, columns: [], rows: [], chart: null, usage };
    }

    const chart = correctChart(answer.chart, lastRun.columns);

    return { answer: answer.answer, ...lastRun, chart, usage };
}

/**
 * 최종 응답의 text 블록을 answer.schema.ts 모양으로 읽는다. 읽지 못하거나 모양이 다르면 null(안내 응답)이다.
 * 구조화 출력(output_config.format)이 스키마를 보장하므로 보통은 통과한다. 그래도 형변환(as Answer)만 하면
 * answer가 숫자여도 그대로 응답·저장되므로 방어로 검사한다. end_turn이 아닌 응답은 ask()에서 먼저 걸러진다.
 */
function parseAnswer(response: Anthropic.Message): Answer | null {
    const textBlock = response.content.find((block) => block.type === 'text');

    if (!textBlock) {
        return null;
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(textBlock.text);
    } catch {
        return null;
    }

    return isAnswer(parsed) ? parsed : null;
}

function isAnswer(value: unknown): value is Answer {
    const candidate = value as Partial<Answer> | null;

    if (typeof candidate?.answer !== 'string') {
        return false;
    }

    const chart = candidate.chart;
    if (chart === null) {
        return true;
    }

    return (
        typeof chart === 'object' &&
        (chart.type === 'line' || chart.type === 'bar') &&
        typeof chart.x === 'string' &&
        typeof chart.y === 'string'
    );
}

function emptyUsage(): TokenUsage {
    return {
        input_tokens: 0,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
    };
}

/** LLM을 여러 번 불렀으면 토큰을 모두 더한다(비용은 호출마다 나간다). 캐시 항목은 null로 올 수 있다. */
function addUsage(total: TokenUsage, usage: Anthropic.Usage): void {
    total.input_tokens += usage.input_tokens;
    total.output_tokens += usage.output_tokens;
    total.cache_read_input_tokens += usage.cache_read_input_tokens ?? 0;
    total.cache_creation_input_tokens += usage.cache_creation_input_tokens ?? 0;
}
