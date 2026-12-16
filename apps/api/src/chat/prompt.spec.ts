import { buildSystemPrompt } from './prompt';

describe('buildSystemPrompt', () => {
    // 2026-03-05 09:00 KST
    const today = new Date('2026-03-05T00:00:00Z');

    const blocks = buildSystemPrompt(today);
    const fixed = blocks[0].text;
    const dated = blocks[blocks.length - 1].text;

    it('고정 부분 끝에만 캐시 경계(cache_control)를 단다(날짜 블록은 날마다 바뀌어 캐시하지 않는다)', () => {
        expect(blocks[0].cache_control).toEqual({ type: 'ephemeral' });
        expect(blocks[1].cache_control).toBeUndefined();
    });

    it('고정 부분과 날짜 부분, 두 블록으로 나눈다', () => {
        expect(blocks).toHaveLength(2);
    });

    it.each([
        ['마용성', ['마포구', '용산구', '성동구']],
        ['강남3구', ['강남구', '서초구', '송파구']],
        ['노도강', ['노원구', '도봉구', '강북구']],
    ])('별칭 %s의 뜻을 고정 부분에 적는다', (alias, words) => {
        expect(fixed).toContain(alias);

        for (const word of words) {
            expect(fixed).toContain(word);
        }
    });

    it('국평 규칙을 84 이상 85 미만 조건 문장 그대로 적는다', () => {
        expect(fixed).toContain(
            '국평 = 전용 84㎡ 전후. exclusive_area >= 84 and exclusive_area < 85',
        );
    });

    it('정수 N㎡는 N 이상 N+1 미만으로 읽고, 사용자가 준 범위를 우선한다고 적는다', () => {
        expect(fixed).toContain('N 이상 N+1 미만');
        expect(fixed).toContain('59㎡ → 59 이상 60 미만');
        expect(fixed).toContain('범위를 직접 말하면 그 조건을 우선');
        expect(fixed).not.toContain('면적만 말하면 같은 규칙');
    });

    it('「작년」을 오늘 기준 전년도 1~12월로 읽으라고 적는다', () => {
        expect(fixed).toContain('작년');
        expect(fixed).toContain('전년도 1월 1일부터 12월 31일');
    });

    it('상승률 기본값을 최근 12개월과 그 직전 12개월의 ㎡당 평균 거래가 비교로 적는다', () => {
        expect(fixed).toContain('최근 12개월');
        expect(fixed).toContain('직전 12개월');
        expect(fixed).toContain('㎡당 평균 거래가');
    });

    it('이전 턴 수치는 다시 조회하지 말고, 답의 근거가 되는 조회를 마지막에 실행하게 한다', () => {
        // 화면에는 마지막으로 성공한 조회의 SQL·행이 나가므로, 비교용 재조회가 마지막이면 답과 표가 어긋난다
        expect(fixed).toContain(
            '이전 질문의 수치는 대화 이력에 있으니 다시 조회하지 않고 이력의 숫자를 인용한다',
        );
        expect(fixed).toContain('답변의 근거가 되는 조회를 마지막에 실행한다');
    });

    it('비교 대상을 한 SQL에 넣는 것은 사용자가 비교를 직접 요청할 때로 한정한다', () => {
        // 한정하지 않으면 「다시 조회하지 않는다」와 반대로 읽혀 후속 질문마다 앞 지역을 다시 조회할 수 있다
        expect(fixed).toContain(
            '단, 사용자가 비교를 직접 요청하면 비교 대상을 한 SQL에 함께 넣는다',
        );
    });

    it('run_sql 도구 설명에 있는 제약(행 수 상한, 오류 시 재시도, 문 하나)은 시스템 프롬프트에 되풀이하지 않는다', () => {
        expect(fixed).not.toContain('1000');
        expect(fixed).not.toContain('오류가 돌아오면');
        expect(fixed).not.toContain('세미콜론');
    });

    it('컬럼 별칭 규칙과 계산 기준 규칙에 이유를 붙인다', () => {
        expect(fixed).toContain('차트 축');
        expect(fixed).toContain('사용자가 숫자를 검증할 수 있게');
    });

    it('답변에 계산 기준을 적으라고 한다', () => {
        expect(fixed).toContain('계산 기준');
    });

    it('상승률을 단정하지 말고 거래 사례 기준 ㎡당 평균가 변화로 표현하게 한다', () => {
        expect(fixed).toContain('집값이 가장 오른 곳');
        expect(fixed).toContain('이 기간 거래 사례 기준 ㎡당 평균가 변화');
    });

    it('오늘 날짜는 마지막 블록에만 넣는다(고정 부분은 날짜와 무관하게 같다)', () => {
        expect(dated).toContain('2026-03-05');
        expect(fixed).not.toContain('2026');

        const otherDay = buildSystemPrompt(new Date('2027-11-30T00:00:00Z'));

        expect(otherDay[0].text).toBe(fixed);
    });

    it('날짜는 한국 시간 기준이다(UTC로는 전날 밤)', () => {
        // UTC 2026-12-31 15:30 = KST 2027-01-01 00:30
        const newYear = buildSystemPrompt(new Date('2026-12-31T15:30:00Z'));

        expect(newYear[1].text).toContain('2027-01-01');
    });
});
