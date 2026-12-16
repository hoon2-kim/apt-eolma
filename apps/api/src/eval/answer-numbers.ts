/**
 * 답변 숫자 일치(보조 지표): 답변 문장에 쓴 숫자가 실제 조회 결과(rows)에 있는 값인지 본다.
 * 평가 명령(eval)과 다시 채점(eval:report)이 턴마다 부른다. 순수 함수다.
 *
 * 정답률(compareResults)은 SQL 결과만 보므로, 결과는 맞는데 답변에 다른 숫자를 쓴 경우를 놓친다.
 * 예: rows는 126718(만 원)인데 답변은 「13억 2,000만 원」. 이 함수가 그런 턴을 unmatched로 드러낸다.
 *
 * 한계(알고 쓴다): 숫자가 rows 어딘가에만 있으면 맞으므로 두 지역 값을 서로 바꿔 쓴 답과
 * 숫자 없는 답은 잡지 못한다. 두 행의 차이처럼 계산한 숫자는 unmatched로 나와 사람이 본다.
 * 그래서 보조 지표로만 쓰고 정규식을 더 키우지 않는다.
 */
import { toNumber } from './compare';

export interface AnswerNumbers {
    /** 답변에서 뽑은 숫자. 금액은 만 원 단위로 바꾼 값(15억 → 150000)이다. */
    numbers: number[];
    /** rows의 어떤 값과도 맞지 않은 숫자 */
    unmatched: number[];
    /** 모두 맞음 true, 하나라도 안 맞음 false, 뽑은 숫자가 없음 null(해당 없음. 안내 응답도 여기다) */
    matched: boolean | null;
}

/**
 * 숫자 하나와 바로 뒤 단위. 쉼표 든 숫자(1,234)와 소수(8.5)를 받는다.
 *   억(뒤에 「N만」이 붙을 수 있음) → 금액, 만 → 금액, % → 비율, 나머지 단위 → 빼는 숫자.
 * 「개월」을 「월」보다 먼저 써야 「12개월」이 「12」+「개…」로 갈리지 않는다.
 */
const NUMBER_TOKEN =
    /(\d[\d,]*(?:\.\d+)?)\s*(?:(억)(?:\s*(\d[\d,]*(?:\.\d+)?)\s*만)?|(만)|(%)|(년|개월|개구|월|일|㎡|평|층))?/g;

/**
 * 「1~6월」·「59~84㎡」·「5~10년」처럼 빼는 단위가 붙은 범위의 앞 숫자. 뒤 단위를 앞에도 붙여(「1월~6월」) 빼는 숫자로 만든다.
 * 붙이지 않으면 앞 숫자가 일반 숫자로 뽑혀 rows에 없다고 잡힌다. 단위 목록은 NUMBER_TOKEN의 빼는 단위와 같아야 한다.
 */
const RANGE_START = /(\d+)\s*~\s*(?=[\d,.]+\s*(년|개월|개구|월|일|㎡|평|층))/g;

/** 질문 속 숫자를 모을 때 쓰는 맨 숫자 */
const BARE_NUMBER = /\d[\d,]*(?:\.\d+)?/g;

/** 단위 없이 쓴 연도(「2025 기준」). 2000~2099의 네 자리만 연도로 본다. */
const YEAR_TEXT = /^20\d{2}$/;

/** 1억 = 10,000만 원. rows의 금액(deal_amount)은 만 원 단위다. */
const MAN_PER_EOK = 10000;

/** rows 값과의 상대 오차 허용. 답변이 반올림한 숫자라 정답률 채점(compare.ts)의 소수 오차와 같은 0.5%를 쓴다. */
const RELATIVE_TOLERANCE = 0.005;

interface ExtractedNumber {
    value: number;
    /** 답변에 쓴 마지막 자릿수의 단위. 15억 → 10000(1억), 15.2억 → 1000, 5.2% → 0.1 */
    unit: number;
    isPercent: boolean;
}

export function matchAnswerNumbers(
    answer: string,
    question: string,
    rows: Record<string, unknown>[],
): AnswerNumbers {
    // 질문 속 숫자는 맨 숫자(「84㎡」의 84)와 단위를 바꾼 값(「10억」의 100000)을 모두 모은다.
    // 답변 숫자는 바꾼 값 전체로 비교한다. 「억」 앞 숫자로만 비교하면 질문 「최근 3개월」 때문에
    // 답변 「3억 2,000만 원」이 통째로 빠져, 틀린 금액이 「해당 없음」으로 숨는다.
    const questionNumbers = new Set([
        ...[...question.matchAll(BARE_NUMBER)].map((m) => parse(m[0])),
        ...extractNumbers(question).map((item) => item.value),
    ]);
    const extracted = extractNumbers(answer).filter((item) => !questionNumbers.has(item.value));

    const rowValues = rows.flatMap((row) => Object.values(row).map(toNumber));
    const candidates = rowValues.filter((v): v is number => v !== null);

    const numbers = extracted.map((item) => item.value);
    const unmatched = extracted
        .filter((item) => !candidates.some((v) => isClose(item, v)))
        .map((item) => item.value);

    const matched = numbers.length === 0 ? null : unmatched.length === 0;

    return { numbers, unmatched, matched };
}

function extractNumbers(text: string): ExtractedNumber[] {
    const result: ExtractedNumber[] = [];

    for (const match of text.replace(RANGE_START, '$1$2~').matchAll(NUMBER_TOKEN)) {
        const [, raw, eok, manAfterEok, man, percent, excludedUnit] = match;
        const rawValue = parse(raw);
        const isBareYear = !eok && !man && !percent && YEAR_TEXT.test(raw);

        if (excludedUnit !== undefined || isBareYear) {
            continue;
        }

        if (eok && manAfterEok) {
            const value = rawValue * MAN_PER_EOK + parse(manAfterEok);

            result.push({ value, unit: digitUnit(manAfterEok), isPercent: false });
        } else if (eok) {
            const value = rawValue * MAN_PER_EOK;
            const unit = digitUnit(raw) * MAN_PER_EOK;

            result.push({ value, unit, isPercent: false });
        } else {
            result.push({ value: rawValue, unit: digitUnit(raw), isPercent: !!percent });
        }
    }

    return result;
}

/**
 * |x − v| ≤ max(v의 0.5%, 답변 마지막 자릿수 단위의 절반)이면 맞다.
 * 예: 「15억」(1억 단위, 절반 5000만)은 152345만 원과 맞고, 「16억」은 7655만 차이라 틀리다.
 * %는 rows가 비율(0.052)일 수도 백분율(5.2)일 수도 있어 v와 v×100 둘 다 본다.
 * 하락률은 답변에 「3.2% 하락」처럼 부호 없이 쓰므로 rows 값의 절댓값과 비교한다.
 */
function isClose(item: ExtractedNumber, rowValue: number): boolean {
    const targets = item.isPercent ? [rowValue, rowValue * 100] : [rowValue];

    return targets.some((target) => {
        const v = Math.abs(target);
        const allowed = Math.max(v * RELATIVE_TOLERANCE, item.unit / 2);

        return Math.abs(item.value - v) <= allowed;
    });
}

function parse(text: string): number {
    return Number(text.replace(/,/g, ''));
}

/** 소수점 아래 자릿수로 마지막 자릿수 단위를 구한다. 「15」 → 1, 「15.2」 → 0.1 */
function digitUnit(text: string): number {
    const decimals = text.split('.')[1]?.length ?? 0;

    return 10 ** -decimals;
}
