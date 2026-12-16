import { FALLBACK_ANSWER } from '../chat/chat.service';
import { matchAnswerNumbers } from './answer-numbers';

describe('matchAnswerNumbers', () => {
    const numbersOf = (answer: string, question = '') =>
        matchAnswerNumbers(answer, question, []).numbers;

    it.each([
        ['15억 2,300만 원', 152300],
        ['8.5억', 85000],
        ['2,300만원', 2300],
        ['15억', 150000],
        ['5.2%', 5.2],
        ['123건', 123],
        ['1,234', 1234],
    ])('%s를 뽑는다(금액은 만원 단위로 바꿈)', (text, expected) => {
        expect(numbersOf(`평균은 ${text}입니다.`)).toEqual([expected]);
    });

    it.each([
        ['연도', '2025년 거래입니다.'],
        ['네 자리 연도', '2025 기준입니다.'],
        ['월·일', '1월 1일~12월 31일 계약분입니다.'],
        ['면적·평', '전용 84㎡, 34평입니다.'],
        ['층', '15층입니다.'],
        ['개월', '최근 12개월입니다.'],
        ['개구', '4개구 기준입니다.'],
    ])('%s 숫자는 뺀다', (_name, answer) => {
        expect(numbersOf(answer)).toEqual([]);
    });

    it.each([
        ['월', '2025년 1~6월 평균은 15억입니다.'],
        ['일', '3월 1~3일 거래는 15억입니다.'],
        ['개월', '최근 1~3개월 평균은 15억입니다.'],
        ['개구', '2~4개구 평균은 15억입니다.'],
        ['㎡', '전용 59~84㎡ 평균은 15억입니다.'],
        ['평', '25~34평 평균은 15억입니다.'],
        ['층', '10~20층 평균은 15억입니다.'],
        ['년', '준공 5~10년 된 단지 평균은 15억입니다.'],
    ])('범위 앞 숫자도 N%s로 보고 뺀다', (_unit, answer) => {
        expect(numbersOf(answer)).toEqual([150000]);
    });

    it('질문 숫자와 「억」 앞 숫자만 같은 금액은 빼지 않는다', () => {
        expect(numbersOf('평균 3억 2,000만 원입니다.', '최근 3개월 강남구 평균 거래가는?')).toEqual(
            [32000],
        );
    });

    it('질문에 있는 숫자는 뺀다', () => {
        expect(numbersOf('10억 넘는 거래는 7건입니다.', '10억 넘는 거래 몇 건이야?')).toEqual([7]);
    });

    it.each([
        ['15억', true],
        ['15.2억', true],
        ['16억', false],
    ])('반올림 경계: %s ↔ 152345만 원 → %p', (text, expected) => {
        const result = matchAnswerNumbers(`평균 ${text}입니다.`, '', [{ avg: '152345.0000' }]);

        expect(result.matched).toBe(expected);
    });

    it('%는 비율 값 v와 v×100 둘 다 대조한다', () => {
        expect(matchAnswerNumbers('5.2% 올랐습니다.', '', [{ rate: 0.052 }]).matched).toBe(true);
        expect(matchAnswerNumbers('5.2% 올랐습니다.', '', [{ rate: '5.2' }]).matched).toBe(true);
        expect(matchAnswerNumbers('5.2% 올랐습니다.', '', [{ rate: 0.061 }]).matched).toBe(false);
    });

    it('rows에 없는 숫자는 unmatched에 들어가고 matched는 false다', () => {
        const result = matchAnswerNumbers('거래 24건, 차이는 4,525만 원입니다.', '', [
            { cnt: 24, avg: 126718 },
        ]);

        expect(result).toEqual({ numbers: [24, 4525], unmatched: [4525], matched: false });
    });

    it('뽑은 숫자가 모두 rows에 있으면 matched는 true다', () => {
        const result = matchAnswerNumbers('평균 12억 6,718만 원, 거래 24건입니다.', '', [
            { cnt: 24, avg: '126718.4583' },
        ]);

        expect(result).toEqual({ numbers: [126718, 24], unmatched: [], matched: true });
    });

    it('숫자 없는 답과 안내 응답은 matched가 null이다', () => {
        expect(matchAnswerNumbers('데이터가 없습니다.', '', []).matched).toBeNull();
        expect(matchAnswerNumbers(FALLBACK_ANSWER, '', []).matched).toBeNull();
    });
});
