export class SqlGuardError extends Error {}

const FORBIDDEN = /\b(insert|update|delete|drop|alter|create|grant|copy|truncate)\b/i;
const SYSTEM = /\bpg_|\binformation_schema\b/i;
const CTE_NAME = /(?:\bwith(?:\s+recursive)?|,)\s+(\w+)\s+as\s*\(/gi;
const TABLE_REF = /\b(?:from|join)\s+([a-z_][\w.]*)/gi;
// FROM이 테이블 참조가 아닌 함수 문법: extract(year from x), substring(x from 1), trim(both from x)
const FROM_IN_FUNCTION = /\b(extract|substring|trim|overlay|position)\s*\(([^()]*)\)/gi;

/**
 * LLM이 만든 SQL을 실행 전에 거른다. 진짜 방어선은 읽기 전용 역할(apt_reader)이고,
 * 여기서는 잘못된 SQL을 일찍, 고칠 수 있는 메시지로 돌려준다. 문자열 리터럴 속 단어도 걸리는 쪽으로 보수적이다.
 */
export class SqlGuard {
  /** 통과하면 끝 세미콜론을 뗀 SQL을 돌려준다(커서 선언에 그대로 넣는다). */
  check(input: string): string {
    const text = input.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ').trim().replace(/;\s*$/, '');

    if (!/^(select|with)\b/i.test(text)) throw new SqlGuardError('SELECT 또는 WITH로 시작하는 조회 문만 실행할 수 있습니다.');
    if (text.includes(';')) throw new SqlGuardError('SQL 문은 하나만 실행할 수 있습니다.');
    const word = text.match(FORBIDDEN);
    if (word) throw new SqlGuardError(`${word[1].toUpperCase()}는 쓸 수 없습니다. 조회만 할 수 있습니다.`);
    if (SYSTEM.test(text)) throw new SqlGuardError('시스템 카탈로그(pg_*, information_schema)는 조회할 수 없습니다.');

    const ctes = new Set([...text.matchAll(CTE_NAME)].map((m) => m[1].toLowerCase()));
    const tables = [...text.replace(FROM_IN_FUNCTION, '$1()').matchAll(TABLE_REF)].map((m) => m[1].toLowerCase());
    const other = tables.find((t) => t !== 'apt_trade' && t !== 'public.apt_trade' && !ctes.has(t));
    if (other) throw new SqlGuardError(`apt_trade 테이블만 조회할 수 있습니다: ${other}`);

    return text;
  }
}
