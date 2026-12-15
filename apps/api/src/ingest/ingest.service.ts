/**
 * 실거래가 적재 규칙. 국토부 응답 항목을 apt_trade 행으로 바꾼다.
 *
 * 부르는 쪽: 적재 명령(ingest). MolitClient가 받아 온 항목을 여기서 행으로 바꾼 뒤 저장한다.
 *
 * 규칙과 이유:
 * - 해제 거래(cdealType이 "O")는 넣지 않는다. 계약 뒤 취소된 거래라 시세에 넣으면 안 된다.
 *   이미 넣은 거래가 나중에 해제로 오면, 구·월 단위로 다시 적재할 때 이 규칙 때문에 빠진다.
 * - 금액 "82,500"(만원)은 쉼표·공백을 지우고 정수 82500으로 저장한다. 숫자가 아니면 던진다
 *   (조용히 0이나 NaN으로 넣으면 평균가가 틀어진다).
 * - 전용면적은 JSON 숫자(84.999)를 문자열로 바꿔 numeric 컬럼에 그대로 넣는다. 반올림하면
 *   84.999가 85가 되어 '국평 84~85㎡ 미만' 조건에서 빠진다.
 * - 구 이름은 응답에 없고 코드(sggCd)만 오므로 아래 서울 25개구 표로 바꾼다. 표에 없는 코드는 던진다
 *   (서울 밖 데이터가 섞였다는 뜻이라 sgg_name이 빈 채로 들어가면 안 된다).
 */
import type { Selectable } from 'kysely';

import type { AptTradeTable } from '../db/schema';
import type { MolitItem } from './molit.client';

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

export function toTradeRows(items: MolitItem[]): TradeRow[] {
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
