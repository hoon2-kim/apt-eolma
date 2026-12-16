import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { HttpMolitClient, parseMolitResponse } from './molit.client';

function fixture(name: string): unknown {
    const path = join(__dirname, '../../test/fixtures/molit', name);

    return JSON.parse(readFileSync(path, 'utf8'));
}

/** 빈 객체면 body 자체를 빼고, 아니면 body로 감싼다. */
function wrap(body: object): object {
    return Object.keys(body).length === 0 ? {} : { body };
}

describe('parseMolitResponse', () => {
    it('실제 응답 한 페이지에서 totalCount와 거래 항목을 읽는다', () => {
        const page = parseMolitResponse(fixture('mapo-202511-page4.json'));

        expect(page.totalCount).toBe(96);
        expect(page.items).toHaveLength(10);
        expect(page.items[0]).toMatchObject({
            sggCd: 11440,
            umdNm: expect.any(String),
            aptNm: expect.any(String),
            excluUseAr: expect.any(Number),
            floor: expect.any(Number),
            dealAmount: expect.stringMatching(/^[\d,]+$/),
            dealYear: 2025,
            dealMonth: 11,
            dealDay: expect.any(Number),
        });
        expect(page.items.filter((item) => item.cdealType === 'O')).toHaveLength(2);
    });

    it('항목이 1건이라 item이 객체 하나로 와도 배열로 돌려준다', () => {
        const page = parseMolitResponse(fixture('mapo-202511-single.json'));

        expect(page.items).toHaveLength(1);
        expect(page.items[0].sggCd).toBe(11440);
    });

    it('거래가 없어 items가 빈 문자열이면 빈 배열을 돌려준다', () => {
        const page = parseMolitResponse(fixture('mapo-202701-empty.json'));

        expect(page).toEqual({ totalCount: 0, items: [] });
    });

    it.each([
        ['body가 없음', {}],
        ['totalCount가 없음', { items: '' }],
        ['totalCount가 문자열', { totalCount: '3', items: '' }],
        ['totalCount가 음수', { totalCount: -1, items: '' }],
        ['totalCount가 소수', { totalCount: 1.5, items: '' }],
        ['items가 없음', { totalCount: 3 }],
        ['items가 객체인데 item이 없음', { totalCount: 3, items: {} }],
    ])('성공 코드여도 응답이 불완전하면(%s) 0건으로 보지 않고 던진다', (_, body) => {
        const json = {
            response: { header: { resultCode: '000', resultMsg: 'OK' }, ...wrap(body) },
        };

        expect(() => parseMolitResponse(json)).toThrow('불완전');
    });

    it('resultCode가 000이 아니면 결과 메시지를 담아 던진다', () => {
        const body = {
            response: {
                header: {
                    resultCode: '99',
                    resultMsg: 'LIMITED NUMBER OF SERVICE REQUESTS EXCEEDS ERROR',
                },
            },
        };

        expect(() => parseMolitResponse(body)).toThrow(
            'LIMITED NUMBER OF SERVICE REQUESTS EXCEEDS ERROR',
        );
    });

    it('인증 오류 형식(OpenAPI_ServiceResponse)이면 errMsg를 담아 던진다', () => {
        const body = {
            OpenAPI_ServiceResponse: {
                cmmMsgHeader: {
                    errMsg: 'SERVICE_KEY_IS_NOT_REGISTERED_ERROR',
                    returnReasonCode: '30',
                },
            },
        };

        expect(() => parseMolitResponse(body)).toThrow('SERVICE_KEY_IS_NOT_REGISTERED_ERROR');
    });
});

describe('HttpMolitClient', () => {
    it('인코딩된 키를 다시 인코딩하지 않고 구·월·페이지를 JSON 형식으로 요청한다', async () => {
        const urls: string[] = [];
        const fakeFetch = (url: string | URL | Request) => {
            urls.push(String(url));

            return Promise.resolve(new Response(JSON.stringify(fixture('mapo-202701-empty.json'))));
        };
        const client = new HttpMolitClient('abc%2Bdef%3D%3D', fakeFetch as typeof fetch);

        await client.fetchPage({ sggCode: '11440', yearMonth: '202701', pageNo: 2, numOfRows: 10 });

        expect(urls).toHaveLength(1);
        expect(urls[0]).toContain('/RTMSDataSvcAptTradeDev/getRTMSDataSvcAptTradeDev?');
        expect(urls[0]).toContain('serviceKey=abc%2Bdef%3D%3D&');
        expect(urls[0]).toContain('LAWD_CD=11440');
        expect(urls[0]).toContain('DEAL_YMD=202701');
        expect(urls[0]).toContain('pageNo=2');
        expect(urls[0]).toContain('numOfRows=10');
        expect(urls[0]).toContain('_type=json');
    });

    it('HTTP 오류 상태면 상태 코드를 담아 던진다', async () => {
        const fakeFetch = () =>
            Promise.resolve(new Response('Service Unavailable', { status: 503 }));
        const client = new HttpMolitClient('key', fakeFetch as typeof fetch);

        await expect(
            client.fetchPage({ sggCode: '11440', yearMonth: '202511', pageNo: 1, numOfRows: 10 }),
        ).rejects.toThrow('503');
    });
});
