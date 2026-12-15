/**
 * 실거래가 적재 규칙. 구·월 하나의 모든 페이지를 받아 apt_trade 행으로 바꾼 뒤 그 구·월을 통째로 교체한다.
 *
 * 부르는 쪽: 적재 명령(ingest.command.ts). 명령이 기간을 월 목록으로 풀어 넘기면 25개구 × 각 월을 차례로 처리한다.
 *
 * 수집 규칙:
 * - 첫 페이지의 totalCount를 보고 남은 페이지를 모두 받는다. 페이지 크기는 주입한다(기본 1000, 테스트는 10).
 * - 페이지마다 totalCount가 첫 페이지와 같고, 받은 원본 건수(해제 포함)가 totalCount와 정확히 같아야 한다.
 * - 한 페이지라도 실패하거나 위 검사가 어긋나면(네트워크·국토부 오류·불완전 응답·변환 오류) 그 구·월은 저장하지 않는다. 기존 행이 그대로 남는다.
 *   일부 페이지만으로 교체하면 거래가 사라진 것처럼 보이기 때문이다. 다른 구·월은 계속 진행하고 실패 목록으로 돌려준다.
 *
 * 변환 규칙과 이유:
 * - 해제 거래(cdealType이 "O")는 넣지 않는다. 계약 뒤 취소된 거래라 시세에 넣으면 안 된다.
 *   이미 넣은 거래가 나중에 해제로 오면, 구·월 단위로 다시 적재할 때 이 규칙 때문에 빠진다.
 * - 금액 "82,500"(만원)은 쉼표·공백을 지우고 정수 82500으로 저장한다. 숫자가 아니면 던진다
 *   (조용히 0이나 NaN으로 넣으면 평균가가 틀어진다).
 * - 전용면적은 JSON 숫자(84.999)를 문자열로 바꿔 numeric 컬럼에 그대로 넣는다. 반올림하면
 *   84.999가 85가 되어 '국평 84~85㎡ 미만' 조건에서 빠진다.
 * - 쓰는 필드는 저장 전에 타입·범위를 검사한다(assertValidItem). 요청한 구·월과 다른 거래가 섞여 와도 던진다.
 * - 구 이름은 응답에 없고 코드(sggCd)만 오므로 아래 서울 25개구 표로 바꾼다. 표에 없는 코드는 던진다
 *   (서울 밖 데이터가 섞였다는 뜻이라 sgg_name이 빈 채로 들어가면 안 된다).
 */
import type { Selectable } from 'kysely';

import type { AptTradeTable } from '../db/schema';
import type { MolitClient, MolitItem } from './molit.client';
import type { TradeRepository } from './trade.repository';

/** apt_trade에 넣을 행(id는 DB가 매긴다). */
export type TradeRow = Omit<Selectable<AptTradeTable>, 'id'>;

/** 서울 25개구 시군구 코드(국토부 LAWD_CD) → 구 이름. 적재 명령은 이 코드들을 차례로 조회한다. */
export const SEOUL_DISTRICTS: Record<string, string> = {
    '11110': '종로구',
    '11140': '중구',
    '11170': '용산구',
    '11200': '성동구',
    '11215': '광진구',
    '11230': '동대문구',
    '11260': '중랑구',
    '11290': '성북구',
    '11305': '강북구',
    '11320': '도봉구',
    '11350': '노원구',
    '11380': '은평구',
    '11410': '서대문구',
    '11440': '마포구',
    '11470': '양천구',
    '11500': '강서구',
    '11530': '구로구',
    '11545': '금천구',
    '11560': '영등포구',
    '11590': '동작구',
    '11620': '관악구',
    '11650': '서초구',
    '11680': '강남구',
    '11710': '송파구',
    '11740': '강동구',
};

const CANCELLED = 'O';

/** 국토부 API가 한 번에 주는 최대 행 수. 구·월 하나가 대부분 한 페이지로 끝난다. */
const DEFAULT_PAGE_SIZE = 1000;

export interface IngestFailure {
    sggCode: string;
    sggName: string;
    yearMonth: string; // 'YYYY-MM'
    reason: string;
}

export class IngestService {
    constructor(
        private readonly molit: MolitClient,
        private readonly trades: TradeRepository,
        private readonly pageSize = DEFAULT_PAGE_SIZE,
        private readonly log: (line: string) => void = console.log,
    ) {}

    /** months는 'YYYY-MM' 목록. 실패한 구·월 목록을 돌려준다(비었으면 모두 성공). */
    async ingest(months: string[]): Promise<IngestFailure[]> {
        const failures: IngestFailure[] = [];

        for (const yearMonth of months) {
            for (const [sggCode, sggName] of Object.entries(SEOUL_DISTRICTS)) {
                try {
                    const count = await this.ingestOne(sggCode, yearMonth);
                    this.log(`${sggName}(${sggCode}) ${yearMonth}: ${count}건`);
                } catch (error) {
                    const reason = error instanceof Error ? error.message : String(error);
                    this.log(`${sggName}(${sggCode}) ${yearMonth}: 실패 — ${reason}`);
                    failures.push({ sggCode, sggName, yearMonth, reason });
                }
            }
        }

        return failures;
    }

    private async ingestOne(sggCode: string, yearMonth: string): Promise<number> {
        const items = await this.fetchAllPages(sggCode, yearMonth.replace('-', ''));
        assertRequestedMonth(items, sggCode, yearMonth);

        const rows = toTradeRows(items);

        await this.trades.replaceMonth(sggCode, yearMonth, rows);

        return rows.length;
    }

    private async fetchAllPages(sggCode: string, dealYmd: string): Promise<MolitItem[]> {
        const request = { sggCode, yearMonth: dealYmd, numOfRows: this.pageSize };

        const first = await this.molit.fetchPage({ ...request, pageNo: 1 });
        const items = [...first.items];
        const lastPage = Math.ceil(first.totalCount / this.pageSize);

        for (let pageNo = 2; pageNo <= lastPage; pageNo++) {
            const page = await this.molit.fetchPage({ ...request, pageNo });

            // 수집 중 신고·해제가 들어와 건수가 바뀌면 페이지 경계가 밀려 빠지거나 겹치는 거래가 생긴다
            if (page.totalCount !== first.totalCount) {
                throw new Error(
                    `수집 중 totalCount가 바뀜(1페이지 ${first.totalCount}, ${pageNo}페이지 ${page.totalCount})`,
                );
            }

            items.push(...page.items);
        }

        // 중간 페이지가 비어 오거나 더 오면 일부·중복 데이터로 교체하게 되므로 실패로 본다
        if (items.length !== first.totalCount) {
            throw new Error(`받은 건수 ${items.length}가 totalCount ${first.totalCount}와 다름`);
        }

        return items;
    }
}

/**
 * 지우는 범위는 요청한 구·월인데 넣는 행의 구·계약일은 응답값이다. 둘이 다르면 요청한 달은 비고
 * 다른 달에 중복이 쌓이므로, 해제 거래까지 포함해 하나라도 다르면 그 구·월을 실패로 본다.
 */
function assertRequestedMonth(items: MolitItem[], sggCode: string, yearMonth: string): void {
    const [year, month] = yearMonth.split('-').map(Number);

    for (const item of items) {
        const matches =
            item.sggCd === Number(sggCode) && item.dealYear === year && item.dealMonth === month;

        if (!matches) {
            throw new Error(
                `요청(${sggCode} ${yearMonth})과 다른 거래가 응답에 있음: ` +
                    `sggCd=${item.sggCd} ${item.dealYear}-${item.dealMonth}`,
            );
        }
    }
}

export function toTradeRows(items: MolitItem[]): TradeRow[] {
    items.forEach(assertValidItem);

    const kept = items.filter((item) => item.cdealType.trim() !== CANCELLED);

    return kept.map(toTradeRow);
}

function toTradeRow(item: MolitItem): TradeRow {
    const sggCode = String(item.sggCd);
    const sggName = SEOUL_DISTRICTS[sggCode];

    if (sggName === undefined) {
        throw new Error(`서울 25개구가 아닌 시군구 코드: ${sggCode}`);
    }

    return {
        sgg_code: sggCode,
        sgg_name: sggName,
        umd_name: item.umdNm.trim(),
        apt_name: item.aptNm.trim(),
        exclusive_area: String(item.excluUseAr),
        floor: item.floor,
        deal_amount: parseDealAmount(item.dealAmount),
        deal_date: toDealDate(item),
        build_year: item.buildYear ?? null,
    };
}

/**
 * MolitItem 타입 선언은 실행 중에 외부 JSON을 검사하지 않는다. 잘못된 값은 DB가 다 막아 주지도 않는다
 * (numeric 컬럼은 문자열 "NaN"을 받아 NaN으로 저장한다). 그래서 쓰는 필드를 여기서 한 번에 검사한다.
 */
function assertValidItem(item: MolitItem): void {
    const isInt = (value: unknown, min: number, max: number) =>
        Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
    const isText = (value: unknown) => typeof value === 'string' && value.trim() !== '';

    const checks: [keyof MolitItem, boolean][] = [
        ['sggCd', Number.isInteger(item.sggCd)],
        ['umdNm', isText(item.umdNm)],
        ['aptNm', isText(item.aptNm)],
        ['excluUseAr', Number.isFinite(item.excluUseAr) && item.excluUseAr > 0],
        ['floor', Number.isInteger(item.floor)],
        ['dealAmount', typeof item.dealAmount === 'string'],
        ['dealYear', isInt(item.dealYear, 2000, 2100)],
        ['dealMonth', isInt(item.dealMonth, 1, 12)],
        ['dealDay', isInt(item.dealDay, 1, 31)],
        ['buildYear', item.buildYear === undefined || isInt(item.buildYear, 1900, 2100)],
        ['cdealType', typeof item.cdealType === 'string'],
    ];

    for (const [field, ok] of checks) {
        if (!ok) {
            throw new Error(`거래 항목의 ${field} 값이 잘못됨: ${JSON.stringify(item[field])}`);
        }
    }
}

function parseDealAmount(text: string): number {
    const digits = text.replace(/[,\s]/g, '');

    if (!/^\d+$/.test(digits)) {
        throw new Error(`거래 금액을 숫자로 읽을 수 없음: "${text}"`);
    }

    return Number(digits);
}

function toDealDate({ dealYear, dealMonth, dealDay }: MolitItem): string {
    const month = String(dealMonth).padStart(2, '0');
    const day = String(dealDay).padStart(2, '0');

    return `${dealYear}-${month}-${day}`;
}
