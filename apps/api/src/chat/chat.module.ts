/**
 * 질문 처리에 필요한 것들을 묶는 Nest 모듈. AppModule이 불러온다.
 *
 * 두 프로바이더는 환경변수로 만든다:
 *   READONLY_POOL  DATABASE_READONLY_URL(apt_reader 계정) 연결. run_sql은 이 연결로만 실행한다.
 *                  일반 계정(DATABASE_URL)으로 바꾸면 DB 쪽 읽기 전용 방어가 사라진다.
 *   LLM_CLIENT     실제 Claude. ANTHROPIC_API_KEY·LLM_MODEL·LLM_EFFORT를 읽는다. e2e는 가짜로 바꿔 끼운다.
 */
import { Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import type { Pool } from 'pg';

import { ConversationRepository } from '../conversation/conversation.repository';
import { createPool } from '../db/database.module';
import { ClaudeLlmClient, LLM_CLIENT, parseLlmEffort } from '../llm/llm.client';
import { SqlGuard } from '../sql/sql-guard';
import { TradeQueryRepository } from '../sql/trade-query.repository';
import { ChatController } from './chat.controller';
import { ChatService } from './chat.service';

const READONLY_POOL = Symbol('READONLY_POOL');

/**
 * 조회 DB 연결을 기다리는 최대 시간. pg 기본값은 "제한 없음"이라, 연결만 받고 응답하지 않는 DB(멈춘 서버·방화벽)를
 * 만나면 질문 요청이 끝나지 않는다. 넘기면 ChatService가 503으로 바꾼다.
 */
const READONLY_CONNECT_TIMEOUT_MS = 3000;

function createClaudeLlmClient(): ClaudeLlmClient {
    const model = process.env.LLM_MODEL ?? 'claude-haiku-5-5';
    const effort = parseLlmEffort(process.env.LLM_EFFORT);

    return new ClaudeLlmClient(new Anthropic(), { model, effort });
}

/**
 * 주소가 없으면 pg가 기본값(PGUSER 환경변수·OS 사용자)으로 조용히 연결해, 어떤 계정으로 run_sql이 돌지
 * 환경마다 달라진다. 읽기 전용 계정이 확실하도록 시작할 때 실패시킨다.
 */
function createReadonlyPool(): Pool {
    const connectionString = process.env.DATABASE_READONLY_URL;

    if (!connectionString) {
        throw new Error(
            'DATABASE_READONLY_URL이 없습니다. run_sql은 읽기 전용 계정(apt_reader)으로만 실행합니다.',
        );
    }

    return createPool(connectionString, { connectionTimeoutMillis: READONLY_CONNECT_TIMEOUT_MS });
}

@Module({
    controllers: [ChatController],
    providers: [
        ChatService,
        ConversationRepository,
        SqlGuard,
        {
            provide: READONLY_POOL,
            useFactory: createReadonlyPool,
        },
        {
            provide: TradeQueryRepository,
            inject: [READONLY_POOL],
            useFactory: (pool: Pool) => new TradeQueryRepository(pool),
        },
        { provide: LLM_CLIENT, useFactory: createClaudeLlmClient },
    ],
})
export class ChatModule implements OnApplicationShutdown {
    constructor(@Inject(READONLY_POOL) private readonly readonlyPool: Pool) {}

    onApplicationShutdown() {
        return this.readonlyPool.end();
    }
}
