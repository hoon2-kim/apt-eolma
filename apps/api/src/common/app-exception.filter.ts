/**
 * 앱 전체의 예외를 HTTP 응답으로 바꾸는 전역 필터. AppModule이 APP_FILTER로 등록한다.
 *
 * 규칙 계층은 도메인 예외(chat.errors.ts, QueryDbUnavailableError)만 던지고, 상태 코드와 응답 문구는 여기 한곳에서 정한다.
 *   ConversationNotFoundError  → 404 { statusCode, message, error: 'Not Found' }
 *   LlmUnavailableError        → 503 { statusCode, message: 'LLM 서비스를 사용할 수 없습니다' }
 *   QueryDbUnavailableError    → 503 { statusCode, message: '데이터베이스를 사용할 수 없습니다' }
 * 그 밖의 예외는 Nest 기본 처리(BaseExceptionFilter)에 넘긴다:
 *   - HttpException(400 등, 입출력 계층이 던짐)은 본문 그대로
 *   - 예상 못 한 오류는 Nest 기본 Logger('ExceptionsHandler')에 Error 객체(스택 포함)를 남기고 500 { statusCode, message }
 * 응답 본문 형식은 SPEC이 정한 것이라, 바꾸면 화면(③)과 e2e가 깨진다.
 */
import {
    type ArgumentsHost,
    Catch,
    type HttpException,
    NotFoundException,
    ServiceUnavailableException,
} from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';

import { ConversationNotFoundError, LlmUnavailableError } from '../chat/chat.errors';
import { QueryDbUnavailableError } from '../sql/trade-query.repository';

function unavailable(message: string): ServiceUnavailableException {
    return new ServiceUnavailableException({ statusCode: 503, message });
}

/** 도메인 예외를 HTTP 예외로 바꾼다. 모르는 예외면 null. */
function toHttpException(exception: unknown): HttpException | null {
    if (exception instanceof ConversationNotFoundError) {
        return new NotFoundException('대화를 찾을 수 없습니다.');
    }

    if (exception instanceof LlmUnavailableError) {
        return unavailable('LLM 서비스를 사용할 수 없습니다');
    }

    if (exception instanceof QueryDbUnavailableError) {
        return unavailable('데이터베이스를 사용할 수 없습니다');
    }

    return null;
}

@Catch()
export class AppExceptionFilter extends BaseExceptionFilter {
    catch(exception: unknown, host: ArgumentsHost): void {
        const mapped = toHttpException(exception);

        super.catch(mapped ?? exception, host);
    }
}
