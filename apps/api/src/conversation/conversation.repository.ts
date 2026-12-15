/**
 * 대화·메시지 저장소. conversation·message 테이블을 읽고 쓰는 일만 한다(규칙은 ChatService에 있다).
 *
 * ChatService가 부른다:
 *   create()   POST /conversations → 새 대화 id 발급
 *   exists()   질문 전에 대화가 있는지 확인 → 없으면 404
 *   saveTurn() 질문 하나가 끝나면 user·assistant 메시지 두 줄을 한 번에 저장
 *
 * saveTurn을 트랜잭션으로 묶는 이유: user 행만 들어가고 assistant 행이 빠지면
 * 다음 질문의 대화 이력이 "질문만 있고 답이 없는 턴"으로 꼬인다. 둘 다 들어가거나 둘 다 안 들어가게 한다.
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

    async saveTurn(conversationId: string, question: string, turn: AssistantTurn): Promise<void> {
        await this.db.transaction().execute(async (trx) => {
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
