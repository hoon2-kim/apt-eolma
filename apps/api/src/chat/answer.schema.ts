/**
 * LLM 최종 답변의 형식(구조화 출력 스키마).
 *
 * ClaudeLlmClient가 요청의 output_config.format에 이 스키마를 넣는다.
 * 그러면 Claude는 도구를 부르지 않는 마지막 응답을 반드시 이 모양의 JSON으로 낸다.
 * 예: { "answer": "작년 마포구 84㎡ 평균은 ...", "chart": { "type": "line", "x": "month", "y": "avg_price" } }
 *
 * chart.x·chart.y는 run_sql 결과의 컬럼명을 가리킨다. 실제로 그 컬럼이 있는지는
 * ChatService가 확인하고, 없으면 chart를 null로 바꾼다(LLM이 없는 컬럼을 지어낼 수 있어서).
 *
 * 바꿀 때 주의: 구조화 출력은 additionalProperties: false와 required가 모든 객체에 있어야 한다.
 * 필드를 늘리면 Answer 타입과 화면(③) 쪽도 같이 고친다.
 */

export interface Chart {
    type: 'line' | 'bar';
    x: string;
    y: string;
}

export interface Answer {
    answer: string;
    chart: Chart | null;
}

const CHART_SCHEMA = {
    type: 'object',
    properties: {
        type: { type: 'string', enum: ['line', 'bar'] },
        x: { type: 'string' },
        y: { type: 'string' },
    },
    required: ['type', 'x', 'y'],
    additionalProperties: false,
};

export const ANSWER_SCHEMA = {
    type: 'object',
    properties: {
        answer: { type: 'string' },
        // 차트가 어울리지 않는 답(숫자 하나 등)은 null
        chart: { anyOf: [CHART_SCHEMA, { type: 'null' }] },
    },
    required: ['answer', 'chart'],
    additionalProperties: false,
};
