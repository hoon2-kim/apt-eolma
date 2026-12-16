/**
 * 평가 비용 계산: 턴 하나의 토큰 사용량(호출별 usage 합계)을 달러로 바꾼다.
 * 평가 명령(eval)이 턴마다 불러 누적 비용을 --max-cost 한도와 비교하고, 리포트에 턴 비용을 남긴다.
 * 평가 명령은 LLM을 부르기 전에 모델 단가가 있는지 이 함수로 먼저 확인한다(없으면 exit 1).
 *
 * 단가 출처: Anthropic 공식 가격표(claude-api 스킬의 모델 표, 2026-11-03 기준).
 * 캐시 읽기는 Haiku 5.5가 입력 단가의 0.1배, Sonnet 5.5가 $0.10. 캐시 쓰기는 5분 TTL(입력 단가의 1.25배)이다.
 * 이 프로젝트는 cache_control을 기본 5분으로만 쓰므로(prompt.ts) 1시간 쓰기 단가는 두지 않는다.
 * 가격이 바뀌면 여기만 고친다. 이미 쓴 리포트의 비용은 그대로 남는다(실행 당시 비용이다).
 */
import type { TokenUsage } from '../conversation/conversation.repository';

/** 백만 토큰당 달러 */
interface ModelPrice {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite5m: number;
}

/**
 * shortcut: Haiku 5.5는 프롬프트가 10만 토큰을 넘으면 단가가 5배($0.50/$2.50)인데 낮은 쪽만 둔다.
 * 이 챗봇의 요청은 보통 수천~수만 토큰이다. 다만 결과 상한(100KB)에 가까운 조회가 한 질문에서 여러 번 이어지면 넘을 수 있다.
 * 리포트에서 요청당 입력이 10만 토큰에 가까운 턴이 보이면 호출별 사용량으로 나눠 계산한다.
 */
const PRICES: Record<string, ModelPrice> = {
    'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite5m: 0.125 },
    'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite5m: 2.5 },
};

const PER_MILLION = 1_000_000;

export function costOf(model: string, usage: TokenUsage): number {
    const price = PRICES[model];

    if (price === undefined) {
        throw new Error(`단가가 없는 모델입니다: ${model} (src/eval/pricing.ts에 추가하세요)`);
    }

    const dollarsTimesMillion =
        usage.input_tokens * price.input +
        usage.output_tokens * price.output +
        usage.cache_read_input_tokens * price.cacheRead +
        usage.cache_creation_input_tokens * price.cacheWrite5m;

    return dollarsTimesMillion / PER_MILLION;
}
