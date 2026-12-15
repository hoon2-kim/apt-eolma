/**
 * HTTP 입출력만 맡는다. 요청 형식 검증 → ChatService 호출 → 결과를 그대로 응답.
 * 규칙(대화 존재 확인, LLM 루프, 저장)은 ChatService에 있다.
 *
 *   POST /conversations                 → 201 { id }
 *   POST /conversations/:id/messages    → 201 { answer, sql, columns, rows, chart, usage }
 *
 * :id는 ParseUUIDPipe가 먼저 검사한다. UUID가 아니면 DB까지 가지 않고 400이다
 * (그대로 보내면 Postgres가 uuid 변환 오류를 내서 500이 된다).
 */
import { Body, Controller, Param, ParseUUIDPipe, Post } from '@nestjs/common';

import { parseAskBody } from './chat.dto';
import { type AskResult, ChatService } from './chat.service';

@Controller('conversations')
export class ChatController {
    constructor(private readonly chat: ChatService) {}

    @Post()
    async createConversation(): Promise<{ id: string }> {
        const id = await this.chat.createConversation();

        return { id };
    }

    @Post(':id/messages')
    ask(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<AskResult> {
        const { question } = parseAskBody(body);

        return this.chat.ask(id, question);
    }
}
