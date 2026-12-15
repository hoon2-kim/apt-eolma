/**
 * 대화·메시지 저장소. conversation·message 테이블을 읽고 쓰는 일만 한다(규칙은 ChatService에 있다).
 *
 * ChatService가 부른다:
 *   create()   POST /conversations → 새 대화 id 발급
 *   exists()   질문 전에 대화가 있는지 확인 → 없으면 404
 *   recentTurns() 다음 질문에 붙일 대화 이력(이미 끝난 턴 최근 N개)
 *   saveTurn() 질문 하나가 끝나면 user·assistant 메시지 두 줄을 한 번에 저장
 *
 * saveTurn을 트랜잭션으로 묶는 이유: user 행만 들어가고 assistant 행이 빠지면
 * 다음 질문의 대화 이력이 "질문만 있고 답이 없는 턴"으로 꼬인다. 둘 다 들어가거나 둘 다 안 들어가게 한다.
 * 트랜잭션만으로는 같은 대화에 동시에 끝난 다른 요청의 행이 사이에 끼는 것(질문A·질문B·답변A·답변B)을
 * 막지 못한다. 그래서 저장 전에 conversation 행을 잠가(SELECT ... FOR UPDATE) 같은 대화의 저장을 한 줄로 세운다.
 * 이 잠금을 빼면 id순으로 두 행씩 짝짓는 recentTurns가 남의 질문을 답변으로 읽는다.
 * 결과 행(rows)은 저장하지 않는다. 다시 보여 줄 일이 없고 크기만 커지기 때문이다.
 */
import { Inject, Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';

import { DB } from '../db/database.module';
import type { Database } from '../db/schema';

export interface TokenUsage {
    input_tokens: number;
    output_tokens: number;
    cache_read_input_tokens: number;
    cache_creation_input_tokens: number;
}

/** 이미 끝난 질문 하나(user 행 + 바로 뒤 assistant 행). */
export interface PastTurn {
    question: string;
    answer: string;
    sql: string | null;
}

export interface AssistantTurn {
    answer: string;
    sql: string | null;
    usage: TokenUsage;
}

@Injectable()
export class ConversationRepository {
    constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

    async create(): Promise<string> {
        const row = await this.db
            .insertInto('conversation')
            .defaultValues() // 기본값
            .returning('id')
            .executeTakeFirstOrThrow();

        return row.id;
    }

    async exists(id: string): Promise<boolean> {
        const row = await this.db
            .selectFrom('conversation')
            .select('id')
            .where('id', '=', id)
            .executeTakeFirst(); // 없으면 undefined

        return row !== undefined;
    }

    /**
     * 이 대화에서 가장 최근 턴 최대 limit개를 오래된 순으로 돌려준다.
     * saveTurn이 대화 행을 잠근 채 user·assistant 두 행을 이어서 넣으므로 최근 limit×2행은 언제나 턴 단위로 딱 맞는다.
     * id(bigserial)는 넣은 순서대로 커지므로 정렬 기준으로 쓴다.
     */
    async recentTurns(conversationId: string, limit: number): Promise<PastTurn[]> {
        const newestFirst = await this.db
            .selectFrom('message')
            .select(['role', 'content', 'sql'])
            .where('conversation_id', '=', conversationId)
            .orderBy('id', 'desc')
            .limit(limit * 2)
            .execute();

        const rows = newestFirst.reverse();
        const turns: PastTurn[] = [];

        for (let i = 0; i + 1 < rows.length; i += 2) {
            const [user, assistant] = [rows[i], rows[i + 1]];
            turns.push({ question: user.content, answer: assistant.content, sql: assistant.sql });
        }

        return turns;
    }

    async saveTurn(conversationId: string, question: string, turn: AssistantTurn): Promise<void> {
        await this.db.transaction().execute(async (trx) => {
            await trx
                .selectFrom('conversation')
                .select('id')
                .where('id', '=', conversationId)
                .forUpdate()
                .execute();

            await trx
                .insertInto('message')
                .values({ conversation_id: conversationId, role: 'user', content: question })
                .execute();

            await trx
                .insertInto('message')
                .values({
                    conversation_id: conversationId,
                    role: 'assistant',
                    content: turn.answer,
                    sql: turn.sql,
                    input_tokens: turn.usage.input_tokens,
                    output_tokens: turn.usage.output_tokens,
                    cache_read_tokens: turn.usage.cache_read_input_tokens,
                    cache_creation_tokens: turn.usage.cache_creation_input_tokens,
                })
                .execute();
        });
    }
}
