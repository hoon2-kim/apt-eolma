import { compareResults } from './compare';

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
