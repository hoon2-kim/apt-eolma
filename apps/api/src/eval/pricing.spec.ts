import { costOf } from './pricing';

describe('costOf', () => {
    const million = {
        input_tokens: 1_000_000,
        output_tokens: 1_000_000,
        cache_read_input_tokens: 1_000_000,
        cache_creation_input_tokens: 1_000_000,
    };

    it.each([
        // 입력 + 출력 + 캐시 읽기 + 캐시 쓰기(5분)
        ['claude-haiku-5-5', 0.1 + 0.5 + 0.01 + 0.125],
        ['claude-sonnet-5-5', 2 + 10 + 0.1 + 2.5],
    ])('%s: 토큰 4종에 각 단가를 곱해 더한다', (model, expected) => {
        expect(costOf(model, million)).toBeCloseTo(expected, 10);
    });

    it('토큰 수에 비례한다', () => {
        const usage = {
            input_tokens: 2000,
            output_tokens: 300,
            cache_read_input_tokens: 5000,
            cache_creation_input_tokens: 0,
        };

        // 2000×0.1 + 300×0.5 + 5000×0.01 = 400 (백만 토큰당 달러 → ÷ 1e6)
        expect(costOf('claude-haiku-5-5', usage)).toBeCloseTo(400 / 1e6, 12);
    });

    it('단가가 없는 모델이면 오류를 던진다', () => {
        expect(() => costOf('claude-unknown-1', million)).toThrow('claude-unknown-1');
    });
});
