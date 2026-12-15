/**
 * POST /conversations/:id/messages 요청 본문 검증.
 *
 * ChatController가 본문을 parseAskBody()에 넘긴다. 형식이 틀리면 BadRequestException을 던져
 * Nest 기본 오류 형식 { statusCode: 400, message, error: 'Bad Request' }으로 나간다.
 * 검증이 이 세 줄뿐이라 class-validator 같은 라이브러리는 쓰지 않았다.
 *
 * 500자 제한: 질문이 길수록 입력 토큰(비용)이 늘고, 실거래가 질문은 보통 한두 문장이라 넉넉하다.
 * 바꾸면 e2e의 경계값(500자 통과 / 501자 거부)도 같이 고친다.
 */
import { BadRequestException } from '@nestjs/common';

export const MAX_QUESTION_LENGTH = 500;

export interface AskQuestionDto {
    question: string;
}

export function parseAskBody(body: unknown): AskQuestionDto {
    const question = (body as { question?: unknown } | undefined)?.question;

    if (typeof question !== 'string' || question.trim() === '') {
        throw new BadRequestException('question을 입력해 주세요.');
    }

    if (question.length > MAX_QUESTION_LENGTH) {
        throw new BadRequestException(`question은 ${MAX_QUESTION_LENGTH}자 이하로 입력해 주세요.`);
    }

    return { question: question.trim() };
}
