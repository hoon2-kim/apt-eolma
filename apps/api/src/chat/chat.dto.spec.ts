import { BadRequestException } from '@nestjs/common';

import { MAX_QUESTION_LENGTH, parseAskBody } from './chat.dto';

describe('parseAskBody 질문 길이', () => {
    it('앞뒤 공백을 지운 뒤 500자면 받아들이고 공백 없는 질문을 돌려준다', () => {
        const question = '가'.repeat(MAX_QUESTION_LENGTH);

        expect(parseAskBody({ question: `   ${question}\n` })).toEqual({ question });
    });

    it('앞뒤 공백을 지운 뒤 501자면 400이다', () => {
        const question = ` ${'가'.repeat(MAX_QUESTION_LENGTH + 1)} `;

        expect(() => parseAskBody({ question })).toThrow(BadRequestException);
    });

    // 이모지는 JS 문자열 길이로 2지만 사람이 보기엔 1자다
    it('이모지는 한 글자로 센다(500개 통과, 501개 거부)', () => {
        expect(parseAskBody({ question: '😀'.repeat(500) })).toEqual({
            question: '😀'.repeat(500),
        });
        expect(() => parseAskBody({ question: '😀'.repeat(501) })).toThrow(BadRequestException);
    });
});
