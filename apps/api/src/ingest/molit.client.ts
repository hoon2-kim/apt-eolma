/**
 * 국토교통부 아파트 매매 실거래가 상세 자료 API(공공데이터포털 15126468) 어댑터.
 * 구·월·페이지 하나를 요청해 totalCount와 거래 항목 목록을 돌려주는 일만 한다.
 * 해제 거래 제외·금액 파싱 같은 변환과 전체 페이지 수집은 IngestService가 한다.
 *
 * 부르는 쪽: IngestService(적재 명령). 테스트에서는 MolitClient 인터페이스를 가짜로 바꿔 끼운다.
 *
 * 실제 응답에서 확인한 것(2026-12, 마포구 2025-11):
 * - `_type=json`을 붙이면 JSON으로 준다. 그래서 XML 파서를 쓰지 않는다.
 * - 공공데이터포털이 발급한 키는 이미 URL 인코딩된 형태다. 다시 인코딩하면(encodeURIComponent)
 *   `SERVICE_KEY_IS_NOT_REGISTERED_ERROR`(403)가 나므로 문자열 그대로 붙인다.
 * - 항목이 1건이면 `items.item`이 배열이 아니라 객체 하나로, 0건이면 `items`가 빈 문자열("")로 온다.
 *   여기서 언제나 배열로 맞춘다. 마지막 페이지를 넘긴 pageNo도 `items: ""`로 온다.
 * - 성공 코드인데 totalCount·items가 빠지거나 모양이 다르면 던진다(0건으로 보면 기존 행이 지워진다).
 * - 오류는 두 형식이다. 일반 오류는 `response.header.resultCode`가 "000"이 아니고,
 *   인증 오류는 `OpenAPI_ServiceResponse.cmmMsgHeader.errMsg`로 온다(HTTP 403).
 */

const BASE_URL = 'https://apis.data.go.kr/1613000/RTMSDataSvcAptTradeDev/getRTMSDataSvcAptTradeDev';

/** 한 번 요청에 기다리는 최대 시간. 국토부 서버가 연결만 받고 답하지 않는 경우가 있어서 둔다. */
const REQUEST_TIMEOUT_MS = 15_000;

/**
 * 응답 항목 중 적재에 쓰는 필드만 적었다(실제로는 도로명·지번 등 30여 개가 더 온다).
 * JSON에서 숫자처럼 보이는 값은 숫자로 온다. 금액은 쉼표가 있어 문자열("65,400", 만원)로 온다.
 * 거래 하나를 가리키는 식별자는 없다(`aptSeq`는 단지 번호). 그래서 적재는 구·월 단위 교체로 한다.
 */
export interface MolitItem {
    sggCd: number; // 시군구 코드(마포구 11440)
    umdNm: string; // 법정동 이름
    aptNm: string;
    excluUseAr: number; // 전용면적 ㎡(예: 59.955)
    floor: number;
    dealAmount: string; // 만원, 쉼표 포함
    dealYear: number;
    dealMonth: number;
    dealDay: number;
    buildYear?: number;
    cdealType: string; // 해제면 "O", 아니면 " "(공백)
}

export interface MolitPage {
    totalCount: number;
    items: MolitItem[];
}

export interface MolitPageRequest {
    sggCode: string; // LAWD_CD, 예: '11440'
    yearMonth: string; // DEAL_YMD, 예: '202511'
    pageNo: number;
    numOfRows: number;
}

export interface MolitClient {
    fetchPage(request: MolitPageRequest): Promise<MolitPage>;
}

interface MolitBody {
    response?: {
        header?: { resultCode?: string; resultMsg?: string };
        body?: { totalCount?: number; items?: '' | { item?: MolitItem | MolitItem[] } };
    };
    OpenAPI_ServiceResponse?: { cmmMsgHeader?: { errMsg?: string } };
}

/** 응답 JSON을 MolitPage로 바꾼다. 오류 응답이면 국토부가 준 메시지를 담아 던진다. */
export function parseMolitResponse(json: unknown): MolitPage {
    const body = json as MolitBody;

    const authError = body.OpenAPI_ServiceResponse?.cmmMsgHeader?.errMsg;
    if (authError !== undefined) {
        throw new Error(`국토부 API 오류: ${authError}`);
    }

    const header = body.response?.header;
    if (header?.resultCode !== '000') {
        throw new Error(`국토부 API 오류: ${header?.resultCode} ${header?.resultMsg}`);
    }

    // 성공 코드만 있고 본문이 빠진 응답을 0건으로 보면, 적재가 그 구·월의 기존 행을 모두 지운다.
    // 그래서 totalCount가 0 이상 정수이고 items가 알려진 모양("" 또는 item을 가진 객체)일 때만 받는다.
    const page = body.response?.body;
    const totalCount = page?.totalCount;

    if (typeof totalCount !== 'number' || !Number.isInteger(totalCount) || totalCount < 0) {
        throw new Error(`국토부 API 응답이 불완전함: totalCount=${JSON.stringify(totalCount)}`);
    }

    const items = page?.items;
    if (items === '') {
        return { totalCount, items: [] };
    }

    if (typeof items !== 'object' || items === null || items.item === undefined) {
        throw new Error(`국토부 API 응답이 불완전함: items=${JSON.stringify(items)}`);
    }

    return { totalCount, items: [items.item].flat() };
}

export class HttpMolitClient implements MolitClient {
    constructor(
        private readonly serviceKey: string,
        private readonly fetchFn: typeof fetch = fetch,
    ) {}

    async fetchPage({
        sggCode,
        yearMonth,
        pageNo,
        numOfRows,
    }: MolitPageRequest): Promise<MolitPage> {
        const query = new URLSearchParams({
            LAWD_CD: sggCode,
            DEAL_YMD: yearMonth,
            pageNo: String(pageNo),
            numOfRows: String(numOfRows),
            _type: 'json',
        });
        // URLSearchParams는 값을 인코딩하므로 이미 인코딩된 키는 따로 붙인다
        const url = `${BASE_URL}?serviceKey=${this.serviceKey}&${query}`;

        const res = await this.fetchFn(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        const text = await res.text();

        // 인증 오류(403)도 본문에 errMsg가 있어 그대로 메시지에 담긴다
        if (!res.ok) {
            throw new Error(`국토부 API HTTP ${res.status}: ${text.slice(0, 200)}`);
        }

        return parseMolitResponse(JSON.parse(text));
    }
}
