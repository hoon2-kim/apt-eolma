/**
 * ChatService가 던지는 도메인 예외. HTTP를 모르는 이름으로 "무슨 일이 났는지"만 말한다.
 *
 * 상태 코드로 바꾸는 일은 입출력 계층의 전역 예외 필터(common/app-exception.filter.ts)가 한다.
 * 규칙 계층이 Nest HTTP 예외를 직접 던지면, 명령줄·배치처럼 HTTP가 아닌 곳에서 같은 규칙을 쓸 때 어색해지고
 * 응답 문구가 규칙 코드 여기저기에 흩어진다. 새 예외를 추가하면 필터의 변환 표에도 넣어야 500이 되지 않는다.
 */

/** 요청한 대화 id가 없다 → 404 */
export class ConversationNotFoundError extends Error {
    constructor(readonly conversationId: string) {
        super(`대화가 없습니다: ${conversationId}`);
        this.name = 'ConversationNotFoundError';
    }
}

/** LLM API 일시 장애(연결 실패·429·5xx, SDK 재시도까지 소진) → 503. 원래 SDK 오류는 cause에 둔다. */
export class LlmUnavailableError extends Error {
    constructor(cause: unknown) {
        super('LLM API를 사용할 수 없습니다', { cause });
        this.name = 'LlmUnavailableError';
    }
}
