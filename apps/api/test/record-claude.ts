/**
 * 실제 Claude에 질문을 보내고, 오간 요청·응답을 test/fixtures/claude/<이름>.json으로 저장하는 수동 도구.
 * 질문을 여러 개 주면 한 대화 안에서 차례로 묻는다(후속 질문의 이력까지 녹화하려고).
 *
 * 실행(비용이 든다. 자동 테스트에서는 부르지 않는다):
 *   pnpm --filter api record:claude <이름> "<질문>" ["<후속 질문>" ...]
 *   예) pnpm --filter api record:claude scenario1-average "작년 마포구 84㎡ 평균 거래가는?"
 *   예) pnpm --filter api record:claude scenario2-follow-up "작년 마포구 84㎡ 평균 거래가는?" "그럼 성동구는?"
 * 저장한 뒤 `pnpm --filter api format`으로 JSON 줄바꿈을 Prettier 형식에 맞춘다(안 하면 lint가 실패한다).
 * .env의 ANTHROPIC_API_KEY와 개발 DB(DATABASE_URL·DATABASE_READONLY_URL, 샘플 데이터 적재)를 쓴다.
 *
 * 서버 대신 ChatService를 직접 조립해 부른다. 컨트롤러는 본문 검사만 하고 ask()를 부르므로 도구 루프는 서버와 같다.
 * (tsx는 Nest 의존성 주입에 필요한 데코레이터 메타데이터를 만들지 않아서 Nest 앱을 띄우지 않는다.)
 * SDK의 messages.create를 감싸서, ClaudeLlmClient가 실제로 보낸 요청 본문 전체(model·tools·output_config 포함)를 남긴다.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import Anthropic from '@anthropic-ai/sdk';
import { Pool } from 'pg';

import { ChatService } from '../src/chat/chat.service';
import { ConversationRepository } from '../src/conversation/conversation.repository';
import { createDb } from '../src/db/database.module';
import { ClaudeLlmClient, type LlmEffort } from '../src/llm/llm.client';
import { SqlGuard } from '../src/sql/sql-guard';
import { TradeQueryRepository } from '../src/sql/trade-query.repository';
import type { ClaudeCall, ClaudeRecording, ClaudeTurn } from './fixtures/claude/recording';

function recordingSdk(calls: ClaudeCall[]): Anthropic {
    const sdk = new Anthropic();
    const create = sdk.messages.create.bind(sdk.messages);

    const recordingCreate = async (params: Anthropic.MessageCreateParamsNonStreaming) => {
        // ChatService가 messages 배열에 이어 붙이므로 보낸 시점의 모습을 복사해 둔다
        const request = structuredClone(params);
        const response = await create(params);

        calls.push({ request, response });

        return response;
    };

    sdk.messages.create = recordingCreate as typeof sdk.messages.create;

    return sdk;
}

async function main() {
    const [name, ...questions] = process.argv.slice(2);
    if (!name || questions.length === 0) {
        throw new Error('사용법: record:claude <이름> "<질문>" ["<후속 질문>" ...]');
    }

    const calls: ClaudeCall[] = [];
    const model = process.env.LLM_MODEL ?? 'claude-haiku-5-5';
    const effort = (process.env.LLM_EFFORT ?? 'medium') as LlmEffort;
    const llm = new ClaudeLlmClient(recordingSdk(calls), { model, effort });

    const db = createDb(process.env.DATABASE_URL!);
    const readonlyPool = new Pool({ connectionString: process.env.DATABASE_READONLY_URL });
    const chat = new ChatService(
        llm,
        new ConversationRepository(db),
        new SqlGuard(),
        new TradeQueryRepository(readonlyPool),
    );

    try {
        const id = await chat.createConversation();
        const turns: ClaudeTurn[] = [];

        for (const question of questions) {
            // recordingSdk가 calls에 쌓으므로, 턴마다 비워서 그 질문의 호출만 담는다
            calls.length = 0;
            const result = await chat.ask(id, question);

            turns.push({ question, calls: [...calls], result });
            console.log(`「${question}」 Claude 호출 ${calls.length}번`);
            console.log(JSON.stringify(result, null, 4));
        }

        const recording: ClaudeRecording = { recordedAt: new Date().toISOString(), turns };
        const path = join(__dirname, 'fixtures/claude', `${name}.json`);
        writeFileSync(path, JSON.stringify(recording, null, 4) + '\n');

        console.log(`저장: ${path}`);
    } finally {
        await db.destroy();
        await readonlyPool.end();
    }
}

main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
});
