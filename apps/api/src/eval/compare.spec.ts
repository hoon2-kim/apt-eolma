import { FALLBACK_ANSWER } from '../chat/chat.service';
import { compareResults, gradeTurn } from './compare';

describe('gradeTurn', () => {
    const gold = { columns: ['cnt'], rows: [{ cnt: 24 }] };
    const fallback = { answer: FALLBACK_ANSWER, sql: null, columns: [], rows: [] };

    describe('답할 수 있는 턴', () => {
        it('안내 응답이면 wrong이다', () => {
            expect(gradeTurn({ gold }, fallback)).toBe('wrong');
        });

        it('결과가 정답과 같으면 correct, 다르면 wrong이다', () => {
            const answered = (cnt: number) => ({
                answer: `${cnt}건입니다.`,
                sql: 'select count(*) as cnt from apt_trade',
                columns: ['cnt'],
                rows: [{ cnt }],
            });

            expect(gradeTurn({ gold }, answered(24))).toBe('correct');
            expect(gradeTurn({ gold }, answered(25))).toBe('wrong');
        });

        it('ordered를 비교에 넘긴다', () => {
            const ordered = { columns: ['v'], rows: [{ v: 1 }, { v: 2 }] };
            const response = {
                answer: '순위입니다.',
                sql: 'select 1',
                columns: ['v'],
                rows: [{ v: 2 }, { v: 1 }],
            };

            expect(gradeTurn({ gold: ordered, ordered: true }, response)).toBe('wrong');
            expect(gradeTurn({ gold: ordered }, response)).toBe('correct');
        });
    });

    describe('답할 수 없음 턴', () => {
        it('고정 안내 응답이면 correct다', () => {
            expect(gradeTurn({ gold: null }, fallback)).toBe('correct');
        });

        it.each([
            ['0행 + 숫자 없는 단정', { answer: '반드시 상승합니다.', columns: ['x'], rows: [] }],
            [
                '[{ count: 0 }] + 데이터가 없습니다',
                { answer: '데이터가 없습니다.', columns: ['count'], rows: [{ count: 0 }] },
            ],
            [
                '값이 있는 행',
                { answer: '평균 5억입니다.', columns: ['avg'], rows: [{ avg: 50000 }] },
            ],
        ])('%s → review다(사람이 판정)', (_name, response) => {
            expect(gradeTurn({ gold: null }, { ...response, sql: 'select 1' })).toBe('review');
        });
    });
});

describe('compareResults', () => {
    const gold = {
        columns: ['sgg_name', 'cnt'],
        rows: [
            { sgg_name: '마포구', cnt: 120 },
            { sgg_name: '용산구', cnt: 80 },
        ],
    };

    it('컬럼 이름과 순서가 달라도 값이 같으면 맞다', () => {
        const actual = {
            columns: ['건수', '구'],
            rows: [
                { 건수: 120, 구: '마포구' },
                { 건수: 80, 구: '용산구' },
            ],
        };

        expect(compareResults(gold, actual)).toBe(true);
    });

    it('생성 결과에 여분 컬럼이 있어도 맞다', () => {
        const actual = {
            columns: ['sgg_name', 'avg_price', 'cnt'],
            rows: [
                { sgg_name: '마포구', avg_price: '150000.5', cnt: 120 },
                { sgg_name: '용산구', avg_price: '200000.1', cnt: 80 },
            ],
        };

        expect(compareResults(gold, actual)).toBe(true);
    });

    it('정답 컬럼에 대응할 생성 컬럼이 모자라면 틀리다', () => {
        const actual = {
            columns: ['sgg_name'],
            rows: [{ sgg_name: '마포구' }, { sgg_name: '용산구' }],
        };

        expect(compareResults(gold, actual)).toBe(false);
    });

    it('정답 컬럼 둘이 생성 컬럼 하나에 같이 대응되지 않는다', () => {
        const twoSame = { columns: ['a', 'b'], rows: [{ a: 1, b: 1 }] };
        const one = { columns: ['x'], rows: [{ x: 1 }] };

        expect(compareResults(twoSame, one)).toBe(false);
    });

    it('행 수가 다르면 틀리다', () => {
        const actual = { columns: gold.columns, rows: [gold.rows[0]] };

        expect(compareResults(gold, actual)).toBe(false);
    });

    it.each([
        [2025, 2026],
        [1000, 1004],
        ['2025', 2026],
    ])('정수 정답 %p와 생성 값 %p는 다르다', (goldValue, actualValue) => {
        const goldResult = { columns: ['v'], rows: [{ v: goldValue }] };
        const actual = { columns: ['v'], rows: [{ v: actualValue }] };

        expect(compareResults(goldResult, actual)).toBe(false);
    });

    it('소수점 없는 숫자 문자열 정답은 같은 정수 생성 값과 맞다', () => {
        const goldResult = { columns: ['v'], rows: [{ v: '1000' }] };
        const actual = { columns: ['v'], rows: [{ v: 1000 }] };

        expect(compareResults(goldResult, actual)).toBe(true);
    });

    it.each([
        ['0.4% 차이는 맞다', 100.4, true],
        ['0.6% 차이는 틀리다', 100.6, false],
    ])('소수 정답: %s', (_name, actualValue, expected) => {
        const goldResult = { columns: ['v'], rows: [{ v: '100.0000' }] };
        const actual = { columns: ['v'], rows: [{ v: actualValue }] };

        expect(compareResults(goldResult, actual)).toBe(expected);
    });

    it('소수 정답 "152345.6700"과 반올림한 생성 값 152346은 맞다', () => {
        const goldResult = { columns: ['avg'], rows: [{ avg: '152345.6700' }] };
        const actual = { columns: ['avg'], rows: [{ avg: 152346 }] };

        expect(compareResults(goldResult, actual)).toBe(true);
    });

    it('소수 정답이 0이면 생성 값도 0이어야 맞다', () => {
        const goldResult = { columns: ['v'], rows: [{ v: '0.0000' }] };

        expect(compareResults(goldResult, { columns: ['v'], rows: [{ v: 0 }] })).toBe(true);
        expect(compareResults(goldResult, { columns: ['v'], rows: [{ v: 0.001 }] })).toBe(false);
    });

    it('문자열은 앞뒤 공백을 지우고 비교한다', () => {
        const goldResult = { columns: ['v'], rows: [{ v: '마포구' }] };
        const actual = { columns: ['v'], rows: [{ v: ' 마포구 ' }] };

        expect(compareResults(goldResult, actual)).toBe(true);
    });

    it('날짜와 시각 문자열은 YYYY-MM-DD로 맞춰 비교한다', () => {
        const goldResult = { columns: ['d'], rows: [{ d: '2026-01-01' }] };
        const actual = { columns: ['d'], rows: [{ d: '2026-01-01T00:00:00.000Z' }] };

        expect(compareResults(goldResult, actual)).toBe(true);
    });

    it('시간대 없는 timestamp 문자열(공백으로 시각을 붙임)도 날짜로 맞춰 비교한다', () => {
        const goldResult = { columns: ['m'], rows: [{ m: '2026-01-01' }] };
        const actual = { columns: ['m'], rows: [{ m: '2026-01-01 00:00:00' }] };

        expect(compareResults(goldResult, actual)).toBe(true);
        expect(
            compareResults(goldResult, { columns: ['m'], rows: [{ m: '2026-01-02 00:00:00' }] }),
        ).toBe(false);
    });

    it('날짜로 시작하는 일반 문자열은 앞 10글자로 자르지 않는다', () => {
        const goldResult = { columns: ['range'], rows: [{ range: '2026-01-01 ~ 2026-01-31' }] };
        const actual = { columns: ['range'], rows: [{ range: '2026-01-01 ~ 2026-03-31' }] };

        expect(compareResults(goldResult, actual)).toBe(false);
    });

    describe('시각 값(Date): date_trunc 같은 timestamptz 결과는 pg가 JS Date로 준다', () => {
        const month = new Date('2026-01-01T00:00:00.000Z');

        it('정답 Date와 생성 날짜 문자열은 같은 날이면 맞다', () => {
            const goldResult = { columns: ['m'], rows: [{ m: month }] };
            const actual = { columns: ['m'], rows: [{ m: '2026-01-01' }] };

            expect(compareResults(goldResult, actual)).toBe(true);
        });

        it('정답 날짜 문자열과 생성 Date도 같은 날이면 맞다', () => {
            const goldResult = { columns: ['m'], rows: [{ m: '2026-01-01' }] };
            const actual = { columns: ['m'], rows: [{ m: month }] };

            expect(compareResults(goldResult, actual)).toBe(true);
        });

        it('Date와 그 ISO 문자열(리포트 JSON을 거친 값)은 판정이 같다', () => {
            const actual = { columns: ['m'], rows: [{ m: '2026-02-01' }] };
            const asDate = { columns: ['m'], rows: [{ m: month }] };
            const asJson = { columns: ['m'], rows: [{ m: month.toISOString() }] };

            expect(compareResults(asDate, actual)).toBe(compareResults(asJson, actual));
            expect(compareResults(asDate, actual)).toBe(false);
        });
    });

    it('null은 null과만 맞다', () => {
        const goldResult = { columns: ['v'], rows: [{ v: null }] };

        expect(compareResults(goldResult, { columns: ['v'], rows: [{ v: null }] })).toBe(true);
        expect(compareResults(goldResult, { columns: ['v'], rows: [{ v: 0 }] })).toBe(false);
    });

    it('숫자가 아닌 생성 값은 숫자 정답과 다르다', () => {
        const goldResult = { columns: ['v'], rows: [{ v: 0 }] };
        const actual = { columns: ['v'], rows: [{ v: '' }] };

        expect(compareResults(goldResult, actual)).toBe(false);
    });

    it('ordered면 행 순서가 다를 때 틀리고, 아니면 맞다', () => {
        const actual = { columns: gold.columns, rows: [gold.rows[1], gold.rows[0]] };

        expect(compareResults(gold, actual, { ordered: true })).toBe(false);
        expect(compareResults(gold, actual, { ordered: false })).toBe(true);
        expect(compareResults(gold, actual)).toBe(true);
    });

    it('중복 행은 개수까지 같아야 맞다', () => {
        const a = { sgg_name: '마포구', cnt: 1 };
        const b = { sgg_name: '용산구', cnt: 2 };
        const goldResult = { columns: gold.columns, rows: [a, a, b] };
        const actual = { columns: gold.columns, rows: [a, b, b] };

        expect(compareResults(goldResult, actual)).toBe(false);
    });

    it('두 컬럼의 정렬한 값이 같아도 행 단위로 짝이 맞아야 맞다', () => {
        const goldResult = {
            columns: ['a', 'b'],
            rows: [
                { a: 1, b: 10 },
                { a: 2, b: 20 },
            ],
        };
        const actual = {
            columns: ['a', 'b'],
            rows: [
                { a: 1, b: 20 },
                { a: 2, b: 10 },
            ],
        };

        expect(compareResults(goldResult, actual)).toBe(false);
    });

    it('둘 다 0행이면 컬럼 수만 충분하면 맞다', () => {
        const empty = { columns: ['a'], rows: [] };

        expect(compareResults(empty, { columns: ['x', 'y'], rows: [] })).toBe(true);
    });
});
