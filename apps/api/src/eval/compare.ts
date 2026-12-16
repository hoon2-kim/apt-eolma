/**
 * 평가 채점 규칙: 정답 SQL의 실행 결과와 생성 SQL의 실행 결과(응답 columns·rows)가 같은지 본다.
 * 평가 명령(eval)과 다시 채점(eval:report)이 턴마다 부른다. DB·LLM을 부르지 않는 순수 함수다.
 *
 * SQL 문자열이 아니라 결과 값을 비교하는 이유: 같은 뜻의 SQL은 여러 모양으로 쓸 수 있다
 * (예: `count(*)`와 `count(id)`, `between`과 `>= and <`). 결과가 같으면 맞은 것으로 본다.
 *
 * 컬럼 이름은 보지 않는다. 정답 컬럼마다 생성 결과의 서로 다른 컬럼 하나를 대응시켜,
 * 대응된 값으로 만든 행들이 정답 행들과 같으면 맞다(생성 결과에 남는 컬럼은 허용).
 * 예: 정답 (sgg_name, cnt) ↔ 생성 (건수, 구, 평균가) → 구→sgg_name, 건수→cnt로 대응되면 맞음.
 */
import { FALLBACK_ANSWER, type AskResult } from '../chat/chat.service';
import type { QueryResult } from '../sql/trade-query.repository';

export interface CompareOptions {
    /** true면 행 순서까지 같아야 한다(순위·추이 질문). 기본은 순서를 보지 않는다. */
    ordered?: boolean;
}

/**
 * 턴 상태 다섯 가지. gradeTurn은 앞의 셋을 정하고,
 * error(ask가 예외를 던짐)·skipped(앞 턴 오류로 묻지 않음)는 평가 명령이 붙인다.
 */
export type TurnStatus = 'correct' | 'wrong' | 'review' | 'error' | 'skipped';

export interface GradeTarget extends CompareOptions {
    /** 정답 SQL 결과. 답할 수 없음 유형의 턴은 정답 SQL이 없어 null이다. */
    gold: QueryResult | null;
}

/**
 * 턴 하나의 상태를 정한다.
 *   답할 수 있는 턴: 안내 응답(sql: null) → wrong, 아니면 결과 비교로 correct·wrong.
 *   답할 수 없음 턴: 고정 안내 응답 → correct, 그 밖은 모두 review(사람이 판정).
 * 답할 수 없음 턴을 결과·숫자로 자동 판정하지 않는 이유: 0행에 숫자 없는 답도
 * 「반드시 오릅니다」 같은 틀린 단정일 수 있고, [{ count: 0 }] + 「없습니다」는 맞는 거절일 수 있다.
 * 거절 표현 정규식을 넣으면 이 둘을 반대로 잡기 쉬워 사람에게 넘긴다.
 */
export function gradeTurn(
    target: GradeTarget,
    response: Pick<AskResult, 'answer' | 'sql' | 'columns' | 'rows'>,
): 'correct' | 'wrong' | 'review' {
    if (target.gold === null) {
        const isFallback = response.sql === null && response.answer === FALLBACK_ANSWER;

        return isFallback ? 'correct' : 'review';
    }

    if (response.sql === null) {
        return 'wrong';
    }

    const same = compareResults(target.gold, response, { ordered: target.ordered });

    return same ? 'correct' : 'wrong';
}

/**
 * 소수 정답(평균가·비율)에 허용하는 상대 오차.
 * pg의 avg·나눗셈은 "152345.6700"처럼 오고, 생성 SQL은 round()로 152346을 낼 수 있어 오차를 준다.
 * 0.5%보다 키우면 실제로 다른 조건(면적 범위가 살짝 다름 등)의 평균도 맞다고 보게 된다.
 */
const DECIMAL_TOLERANCE = 0.005;

/** 소수점 없는 숫자 문자열. pg는 bigint·numeric 정수 결과를 문자열로 줄 수 있다. */
const INTEGER_TEXT = /^-?\d+$/;

/** 소수점 있는 숫자 문자열. pg의 avg·numeric 나눗셈 결과 모양이다. */
const DECIMAL_TEXT = /^-?\d+\.\d+$/;

/**
 * `2026-01-01`, `2026-01-01T00:00:00.000Z`(Date를 JSON으로 바꾼 값), `2026-01-01 00:00:00`(시간대 없는 timestamp).
 * 앞 10글자(YYYY-MM-DD)만 비교한다. 뒤에 시각(hh:)이 올 때만 자른다.
 * 「2026-01-01 ~ 2026-03-31」 같은 기간 문자열까지 자르면 뒤 날짜가 달라도 맞다고 보게 된다.
 */
const DATE_TEXT = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:|$)/;

export function compareResults(
    gold: QueryResult,
    actual: QueryResult,
    options: CompareOptions = {},
): boolean {
    if (gold.rows.length !== actual.rows.length) {
        return false;
    }

    const candidates = gold.columns.map((goldColumn) =>
        actual.columns.filter((actualColumn) =>
            sameSortedValues(columnValues(gold, goldColumn), columnValues(actual, actualColumn)),
        ),
    );

    // 정답 컬럼 순서대로 아직 쓰지 않은 후보를 하나씩 고르는 전수 탐색.
    // 컬럼이 보통 5개 안이고 후보도 정렬 값으로 좁혀 두어 경우의 수가 작다.
    const search = (index: number, picked: string[]): boolean => {
        if (index === gold.columns.length) {
            return sameRows(gold, actual, picked, options.ordered ?? false);
        }

        return candidates[index].some(
            (column) => !picked.includes(column) && search(index + 1, [...picked, column]),
        );
    };

    return search(0, []);
}

function columnValues(result: QueryResult, column: string): unknown[] {
    return result.rows.map((row) => row[column]);
}

/**
 * 한 컬럼의 값 목록을 정렬해 비교한다. 행 단위 비교 전에 대응할 수 없는 컬럼을 빨리 걸러 내는 용도다.
 * 숫자 순서는 오차를 줘도 유지되므로 정렬 뒤 같은 자리끼리 valueEquals로 비교하면 된다.
 */
function sameSortedValues(goldValues: unknown[], actualValues: unknown[]): boolean {
    const goldSorted = [...goldValues].sort(compareForSort);
    const actualSorted = [...actualValues].sort(compareForSort);

    return goldSorted.every((value, i) => valueEquals(value, actualSorted[i]));
}

/** null → 숫자 → 문자열 순. 숫자로 읽히는 문자열("1000", "152345.67")은 숫자로 정렬한다. */
function compareForSort(a: unknown, b: unknown): number {
    const rank = (v: unknown) => (v === null || v === undefined ? 0 : toNumber(v) !== null ? 1 : 2);
    const rankDiff = rank(a) - rank(b);

    if (rankDiff !== 0) {
        return rankDiff;
    }

    if (rank(a) === 1) {
        return toNumber(a)! - toNumber(b)!;
    }

    return normalizeText(a).localeCompare(normalizeText(b));
}

function sameRows(gold: QueryResult, actual: QueryResult, picked: string[], ordered: boolean) {
    const rowEquals = (goldRow: Record<string, unknown>, actualRow: Record<string, unknown>) =>
        gold.columns.every((column, i) => valueEquals(goldRow[column], actualRow[picked[i]]));

    if (ordered) {
        return gold.rows.every((goldRow, i) => rowEquals(goldRow, actual.rows[i]));
    }

    // 정답 행마다 아직 쓰지 않은 같은 생성 행을 하나씩 지운다. 중복 행도 개수까지 맞아야 한다.
    // shortcut: 탐욕 매칭이라 오차 범위 안의 값이 여러 행에 겹치면 드물게 맞는 결과를 틀리다고 볼 수 있다. 그런 오판이 나오면 이분 매칭으로 바꾼다.
    const unused = [...actual.rows];

    return gold.rows.every((goldRow) => {
        const found = unused.findIndex((actualRow) => rowEquals(goldRow, actualRow));

        if (found === -1) {
            return false;
        }

        unused.splice(found, 1);
        return true;
    });
}

/**
 * 값 하나 비교. 비교 방식은 정답 값의 모양으로 정한다.
 *   정수(JS 정수, "2025") → 정확히 같아야 함. 건수·연도는 1만 달라도 다른 답이다.
 *   소수(JS 소수, "152345.6700") → 상대 오차 0.5% 안. 둘 다 0이면 같음.
 *   그 밖의 문자열 → 앞뒤 공백을 지우고, 날짜·시각은 YYYY-MM-DD로 맞춰 비교.
 */
function valueEquals(goldValue: unknown, actualValue: unknown): boolean {
    if (goldValue === null || goldValue === undefined) {
        return actualValue === null || actualValue === undefined;
    }

    const goldNumber = toNumber(goldValue);

    if (goldNumber === null) {
        return actualValue !== null && normalizeText(goldValue) === normalizeText(actualValue);
    }

    const actualNumber = toNumber(actualValue);

    if (actualNumber === null) {
        return false;
    }

    if (Number.isInteger(goldNumber) && !DECIMAL_TEXT.test(String(goldValue))) {
        return goldNumber === actualNumber;
    }

    if (goldNumber === 0) {
        return actualNumber === 0;
    }

    return Math.abs(actualNumber - goldNumber) <= Math.abs(goldNumber) * DECIMAL_TOLERANCE;
}

/** JS 숫자이거나 숫자 문자열이면 숫자로, 아니면 null. Number('')가 0이 되는 것을 막으려고 정규식으로 본다. */
export function toNumber(value: unknown): number | null {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : null;
    }

    if (typeof value === 'string') {
        const text = value.trim();

        if (INTEGER_TEXT.test(text) || DECIMAL_TEXT.test(text)) {
            return Number(text);
        }
    }

    return null;
}

function normalizeText(value: unknown): string {
    // timestamptz(date_trunc 결과 등)는 pg가 JS Date로 준다. String(Date)는 로컬 시각 문장이라 ISO로 바꾼다.
    // 리포트 JSON을 거치면 같은 값이 ISO 문자열이 되므로, 이렇게 해야 평가와 다시 채점의 판정이 같다.
    const text = value instanceof Date ? value.toISOString() : String(value).trim();

    return DATE_TEXT.test(text) ? text.slice(0, 10) : text;
}
