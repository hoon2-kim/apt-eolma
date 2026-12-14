export class SqlGuardError extends Error {}

const FORBIDDEN_WORD = /\b(insert|update|delete|drop|alter|create|grant|copy|truncate)\b/i;
const SYSTEM_CATALOG = /\bpg_|\binformation_schema\b/i;

// WITH name AS ( ... ), name2 AS ( ... ) 에서 CTE 이름
const CTE_NAME = /(?:\bwith(?:\s+recursive)?|,)\s+(\w+)\s+as\s*\(/gi;

// FROM·JOIN 뒤의 테이블 이름
const TABLE_REF = /\b(?:from|join)\s+([a-z_][\w.]*)/gi;

// 테이블 참조가 아닌 FROM을 쓰는 함수: extract(year from x), substring(x from 1), trim(both from x)
const FUNCTION_WITH_FROM = /\b(extract|substring|trim|overlay|position)\s*\(([^()]*)\)/gi;

const ALLOWED_TABLES = ['apt_trade', 'public.apt_trade'];

/**
 * LLM이 만든 SQL을 실행 전에 거른다.
 * 진짜 방어선은 읽기 전용 역할(apt_reader)이고, 여기서는 잘못된 SQL을 일찍, 고칠 수 있는 메시지로 돌려준다.
 * 문자열 리터럴 속 단어도 걸리는 쪽으로 보수적이다.
 */
export class SqlGuard {
    /** 통과하면 끝 세미콜론을 뗀 SQL을 돌려준다(커서 선언에 그대로 넣는다). */
    check(input: string): string {
        const text = this.normalize(input);

        if (!/^(select|with)\b/i.test(text)) {
            throw new SqlGuardError('SELECT 또는 WITH로 시작하는 조회 문만 실행할 수 있습니다.');
        }

        if (text.includes(';')) {
            throw new SqlGuardError('SQL 문은 하나만 실행할 수 있습니다.');
        }

        const forbidden = text.match(FORBIDDEN_WORD);
        if (forbidden) {
            const word = forbidden[1].toUpperCase();
            throw new SqlGuardError(`${word}는 쓸 수 없습니다. 조회만 할 수 있습니다.`);
        }

        if (SYSTEM_CATALOG.test(text)) {
            throw new SqlGuardError(
                '시스템 카탈로그(pg_*, information_schema)는 조회할 수 없습니다.',
            );
        }

        const otherTable = this.findOtherTable(text);
        if (otherTable) {
            throw new SqlGuardError(`apt_trade 테이블만 조회할 수 있습니다: ${otherTable}`);
        }

        return text;
    }

    /** 주석을 지우고 앞뒤 공백과 끝 세미콜론을 뗀다. */
    private normalize(input: string): string {
        const withoutComments = input.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ');

        return withoutComments.trim().replace(/;\s*$/, '');
    }

    /** apt_trade도 CTE 이름도 아닌 테이블 참조가 있으면 그 이름을 돌려준다. */
    private findOtherTable(text: string): string | undefined {
        const cteNames = new Set<string>();
        for (const match of text.matchAll(CTE_NAME)) {
            cteNames.add(match[1].toLowerCase());
        }

        const textWithoutFunctionFrom = text.replace(FUNCTION_WITH_FROM, '$1()');

        for (const match of textWithoutFunctionFrom.matchAll(TABLE_REF)) {
            const table = match[1].toLowerCase();

            if (!ALLOWED_TABLES.includes(table) && !cteNames.has(table)) {
                return table;
            }
        }

        return undefined;
    }
}
