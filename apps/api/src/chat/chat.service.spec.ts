import { correctChart } from './chat.service';

describe('correctChart', () => {
    const columns = ['month', 'trade_count'];

    it('x·y가 모두 결과 컬럼이면 차트를 그대로 둔다', () => {
        const chart = { type: 'line' as const, x: 'month', y: 'trade_count' };

        expect(correctChart(chart, columns)).toEqual(chart);
    });

    it.each([
        ['x가 없는 컬럼', { type: 'line' as const, x: 'date', y: 'trade_count' }],
        ['y가 없는 컬럼', { type: 'bar' as const, x: 'month', y: 'count' }],
    ])('%s이면 null로 바꾼다', (_name, chart) => {
        expect(correctChart(chart, columns)).toBeNull();
    });

    it('LLM이 차트를 안 줬으면 null 그대로다', () => {
        expect(correctChart(null, columns)).toBeNull();
    });

    it('실행한 결과가 없으면(컬럼 없음) null이다', () => {
        const chart = { type: 'line' as const, x: 'month', y: 'trade_count' };

        expect(correctChart(chart, [])).toBeNull();
    });
});
