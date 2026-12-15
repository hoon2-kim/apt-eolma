/**
 * 질문 하나를 처리하는 규칙. ChatController가 ask()를 부른다.
 *
 * ask() 흐름(이 함수 하나만 읽으면 전체가 보이게 두었다):
 *   1. 대화가 있는지 확인 → 없으면 404
 *   2. LLM 호출 → 응답이 run_sql 도구 요청이면
 *   3.   SqlGuard 검사 → TradeQueryRepository로 실행 → 결과를 tool_result로 붙여 2로 돌아감
 *   4. 도구 요청이 아니면 최종 답변(JSON) → chart 보정
 *   5. user·assistant 메시지 저장 → 응답
 *
 * 도구 루프 용어: Claude가 "이 SQL 실행해 줘"(tool_use)라고 답하면, 우리가 실행해서
 * 결과(tool_result)를 다음 요청에 붙여 보낸다. Claude는 그 결과를 보고 SQL을 고치거나 최종 답을 낸다.
 * 한 질문 안에서는 Claude 응답(response.content)을 손대지 않고 그대로 이어 붙인다(thinking 블록 포함).
 * 블록을 빼거나 고치면 API가 거부하거나 Claude가 앞 추론을 잃는다.
 */
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type Anthropic from '@anthropic-ai/sdk';

import { ConversationRepository, type TokenUsage } from '../conversation/conversation.repository';
import { LLM_CLIENT, type LlmClient } from '../llm/llm.client';
import { SqlGuard } from '../sql/sql-guard';
import { TradeQueryRepository } from '../sql/trade-query.repository';
import type { Answer, Chart } from './answer.schema';
import { buildSystemPrompt } from './prompt';

/**
 * 질문 하나에 LLM을 부를 수 있는 최대 횟수(run_sql 3번 + 최종 답변 1번).
 * 없으면 Claude가 도구 요청을 멈추지 않을 때 비용이 끝없이 나간다.
 */
const MAX_LLM_CALLS = 4;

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
            throw new NotFoundException('대화를 찾을 수 없습니다.');
        }

        const system = buildSystemPrompt(new Date());
        const messages: Anthropic.MessageParam[] = [{ role: 'user', content: question }];
        const usage = emptyUsage();

        let lastRun: SqlRun | null = null;
        let answer: Answer = { answer: FALLBACK_ANSWER, chart: null };

        for (let call = 1; call <= MAX_LLM_CALLS; call++) {
            const response = await this.llm.create({ system, messages });
            addUsage(usage, response.usage);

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

        const columns = lastRun?.columns ?? [];
        const chart = correctChart(answer.chart, columns);
        const sql = lastRun?.sql ?? null;

        await this.conversations.saveTurn(conversationId, question, {
            answer: answer.answer,
            sql,
            usage,
        });

        return { answer: answer.answer, sql, columns, rows: lastRun?.rows ?? [], chart, usage };
    }

    /**
     * run_sql 한 번 실행. 가드 거부·DB 오류는 예외로 끝내지 않고 is_error tool_result로 돌려준다.
     * Claude가 오류 메시지를 읽고 SQL을 고쳐 다시 부르게 하기 위해서다.
     */
    private async runSql(
        toolUse: Anthropic.ToolUseBlock,
    ): Promise<{ result: Anthropic.ToolResultBlockParam; run: SqlRun | null }> {
        const input = toolUse.input as { sql: string };

        try {
            const checkedSql = await this.guard.check(input.sql);
            const { columns, rows } = await this.tradeQuery.run(checkedSql);

            const result: Anthropic.ToolResultBlockParam = {
                type: 'tool_result',
                tool_use_id: toolUse.id,
                content: JSON.stringify({ columns, rows }),
            };

            return { result, run: { sql: input.sql, columns, rows } };
        } catch (error) {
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

/** 최종 응답의 text 블록은 output_config.format 덕분에 answer.schema.ts 모양의 JSON이다. */
function parseAnswer(response: Anthropic.Message): Answer {
    const textBlock = response.content.find((block) => block.type === 'text');

    if (!textBlock) {
        return { answer: FALLBACK_ANSWER, chart: null };
    }

    return JSON.parse(textBlock.text) as Answer;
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
