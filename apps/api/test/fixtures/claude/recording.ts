/**
 * 실제 Claude 호출 녹화 파일(이 폴더의 *.json) 형식과 읽는 함수.
 *
 * 녹화는 test/record-claude.ts가 만들고, chat.e2e-spec.ts가 읽어서 가짜 LLM으로 재생한다.
 * 파일 하나 = 대화 하나. turns에는 같은 대화에서 차례로 물은 질문이, 각 턴의 calls에는 그 질문을 처리하며
 * Claude에 보낸 요청과 받은 응답이 순서대로 들어 있다. 후속 질문(「그럼 성동구는?」)을 녹화하려고 턴을 여러 개 둔다.
 * 요청은 SDK에 넘긴 본문 그대로라 API 키는 들어 있지 않다(키는 HTTP 헤더로만 간다).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type Anthropic from '@anthropic-ai/sdk';

import type { AskResult } from '../../../src/chat/chat.service';

export interface ClaudeCall {
    request: Anthropic.MessageCreateParamsNonStreaming;
    response: Anthropic.Message;
}

export interface ClaudeTurn {
    question: string;
    calls: ClaudeCall[];
    /** 녹화 때 ChatService.ask()가 돌려준 값. 재생 결과가 이것과 같아야 한다. */
    result: AskResult;
}

export interface ClaudeRecording {
    recordedAt: string;
    turns: ClaudeTurn[];
}

export function loadClaudeRecording(name: string): ClaudeRecording {
    const text = readFileSync(join(__dirname, `${name}.json`), 'utf8');

    return JSON.parse(text) as ClaudeRecording;
}
