import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { SEOUL_DISTRICTS, toTradeRows } from './ingest.service';
import { type MolitItem, parseMolitResponse } from './molit.client';

function item(overrides: Partial<MolitItem> = {}): MolitItem {
    return {
        sggCd: 11440,
        umdNm: '아현동',
        aptNm: '마포래미안푸르지오',
        excluUseAr: 84.59,
        floor: 12,
        dealAmount: '82,500',
        dealYear: 2025,
        dealMonth: 3,
        dealDay: 7,
        buildYear: 2014,
        cdealType: ' ',
        ...overrides,
    };
}

describe('toTradeRows', () => {
    it('응답 항목을 apt_trade 행으로 바꾼다', () => {
        expect(toTradeRows([item()])).toEqual([
            {
                sgg_code: '11440',
                sgg_name: '마포구',
                umd_name: '아현동',
                apt_name: '마포래미안푸르지오',
                exclusive_area: '84.59',
                floor: 12,
                deal_amount: 82500,
                deal_date: '2025-03-07',
                build_year: 2014,
            },
        ]);
    });

    it.each([
        ['82,500', 82500],
        [' 82,500 ', 82500],
        ['123,000', 123000],
        ['9,800', 9800],
        ['650', 650],
    ])('금액 "%s"는 정수 %d(만원)로 저장한다', (dealAmount, expected) => {
        const [row] = toTradeRows([item({ dealAmount })]);

        expect(row.deal_amount).toBe(expected);
    });

    it('숫자로 읽을 수 없는 금액이면 던진다', () => {
        expect(() => toTradeRows([item({ dealAmount: '팔억' })])).toThrow('팔억');
    });

    it('해제 거래(cdealType이 O)는 넣지 않는다', () => {
        const rows = toTradeRows([
            item({ aptNm: '남는 거래' }),
            item({ aptNm: '해제 거래', cdealType: 'O' }),
        ]);

        expect(rows.map((row) => row.apt_name)).toEqual(['남는 거래']);
    });

    it('실제 응답 10건 중 해제 2건을 빼고 8행을 만든다', () => {
        const path = join(__dirname, '../../test/fixtures/molit/mapo-202511-page4.json');
        const page = parseMolitResponse(JSON.parse(readFileSync(path, 'utf8')));

        const rows = toTradeRows(page.items);

        expect(rows).toHaveLength(8);
        expect(rows.every((row) => row.deal_date.startsWith('2025-11-'))).toBe(true);
    });

    it('한 자리 월·일은 0을 채워 YYYY-MM-DD로 만든다', () => {
        const [row] = toTradeRows([item({ dealYear: 2026, dealMonth: 1, dealDay: 5 })]);

        expect(row.deal_date).toBe('2026-01-05');
    });

    it('전용면적은 반올림하지 않고 받은 자릿수 그대로 문자열로 저장한다', () => {
        const [row] = toTradeRows([item({ excluUseAr: 84.999 })]);

        expect(row.exclusive_area).toBe('84.999');
    });

    it('건축년도가 없으면 null로 둔다', () => {
        const [row] = toTradeRows([item({ buildYear: undefined })]);

        expect(row.build_year).toBeNull();
    });

    it('서울 25개구 코드를 구 이름으로 바꾸고, 목록에 없는 코드면 던진다', () => {
        const [row] = toTradeRows([item({ sggCd: 11680 })]);

        expect(row.sgg_name).toBe('강남구');
        expect(Object.keys(SEOUL_DISTRICTS)).toHaveLength(25);
        expect(() => toTradeRows([item({ sggCd: 41135 })])).toThrow('41135');
    });

    it.each<[string, Partial<MolitItem>]>([
        ['excluUseAr', { excluUseAr: 'NaN' as unknown as number }],
        ['excluUseAr', { excluUseAr: Number.NaN }],
        ['excluUseAr', { excluUseAr: Number.POSITIVE_INFINITY }],
        ['excluUseAr', { excluUseAr: 0 }],
        ['excluUseAr', { excluUseAr: -84.5 }],
        ['floor', { floor: 1.5 }],
        ['floor', { floor: '3' as unknown as number }],
        ['dealYear', { dealYear: '2025' as unknown as number }],
        ['dealMonth', { dealMonth: 13 }],
        ['dealDay', { dealDay: 0 }],
        ['dealDay', { dealDay: 32 }],
        ['aptNm', { aptNm: ' ' }],
        ['umdNm', { umdNm: undefined as unknown as string }],
        ['dealAmount', { dealAmount: 82500 as unknown as string }],
        ['buildYear', { buildYear: '2014' as unknown as number }],
        ['cdealType', { cdealType: undefined as unknown as string }],
        ['sggCd', { sggCd: '11440' as unknown as number }],
    ])('항목의 %s 값이 잘못되면(%j) 저장하지 않고 필드 이름을 담아 던진다', (field, overrides) => {
        expect(() => toTradeRows([item(overrides)])).toThrow(field);
    });
});
