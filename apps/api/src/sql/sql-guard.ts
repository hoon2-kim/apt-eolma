import { parse } from 'libpg-query';

export class SqlGuardError extends Error {}

const ALLOWED_TABLE = 'apt_trade';
const ALLOWED_SCHEMA = 'public';

// 어디에 있든(CTE 안 포함) 데이터를 바꾸는 문
const WRITE_STATEMENTS = ['InsertStmt', 'UpdateStmt', 'DeleteStmt', 'MergeStmt'];

// pg_로 시작하는 함수 말고도 거부하는 함수: 설정 읽기·쓰기, 문자열 속 SQL 실행, 외부 연결, 대용량 객체
const FORBIDDEN_FUNCTION = /^(pg_|set_config$|current_setting$|dblink|lo_)|_to_xml(schema)?$/;

type AstNode = Record<string, unknown>;

/**
 * LLM이 만든 SQL을 실행 전에 거른다.
 * PostgreSQL 자체 파서(libpg-query)로 구조를 읽으므로, 문자열·주석·따옴표 이름을 DB와 똑같이 해석한다.
 * 진짜 방어선은 읽기 전용 역할(apt_reader)이고, 여기서는 잘못된 SQL을 일찍, 고칠 수 있는 메시지로 돌려준다.
 */
export class SqlGuard {
    /** 통과하면 SQL을 그대로 돌려준다. 끝 세미콜론만 뗀다(커서 선언에 넣으려고). */
    async check(input: string): Promise<string> {
        const statement = await this.parseSingleStatement(input);
        const select = statement.stmt as AstNode | undefined;

        if (!select || !('SelectStmt' in select)) {
            throw new SqlGuardError('SELECT 또는 WITH로 시작하는 조회 문만 실행할 수 있습니다.');
        }

        const cteNames = new Set<string>();
        this.walk(select, (key, node) => {
            if (key === 'CommonTableExpr') {
                cteNames.add(node.ctename as string);
            }
        });

        this.walk(select, (key, node) => this.checkNode(key, node, cteNames));

        return this.sliceStatement(input, statement);
    }

    private async parseSingleStatement(input: string): Promise<AstNode> {
        let stmts: AstNode[];

        try {
            const result = await parse(input);
            stmts = (result.stmts ?? []) as AstNode[];
        } catch (error) {
            throw new SqlGuardError(`SQL 문법 오류: ${(error as Error).message}`);
        }

        if (stmts.length === 0) {
            throw new SqlGuardError('실행할 SQL이 없습니다.');
        }

        if (stmts.length > 1) {
            throw new SqlGuardError('SQL 문은 하나만 실행할 수 있습니다.');
        }

        return stmts[0];
    }

    private checkNode(key: string, node: AstNode, cteNames: Set<string>): void {
        if (WRITE_STATEMENTS.includes(key)) {
            throw new SqlGuardError('조회만 할 수 있습니다. 데이터를 바꾸는 문은 쓸 수 없습니다.');
        }

        if (key === 'SelectStmt' && node.intoClause) {
            throw new SqlGuardError('SELECT INTO는 쓸 수 없습니다.');
        }

        if (key === 'SelectStmt' && node.lockingClause) {
            throw new SqlGuardError('FOR UPDATE·FOR SHARE는 쓸 수 없습니다.');
        }

        if (key === 'RangeVar') {
            this.checkTable(node, cteNames);
        }

        if (key === 'FuncCall') {
            this.checkFunction(node);
        }
    }

    private checkTable(node: AstNode, cteNames: Set<string>): void {
        const schema = node.schemaname as string | undefined;
        const table = node.relname as string;

        const isAptTrade = table === ALLOWED_TABLE && (!schema || schema === ALLOWED_SCHEMA);
        const isCte = !schema && cteNames.has(table);

        if (!isAptTrade && !isCte) {
            const name = schema ? `${schema}.${table}` : table;
            throw new SqlGuardError(`apt_trade 테이블만 조회할 수 있습니다: ${name}`);
        }
    }

    private checkFunction(node: AstNode): void {
        // funcname은 [스키마, 이름] 또는 [이름]이다. extract(...)도 pg_catalog.extract로 나오므로 이름만 본다
        const nameParts = node.funcname as { String: { sval: string } }[];
        const name = nameParts[nameParts.length - 1].String.sval.toLowerCase();

        if (FORBIDDEN_FUNCTION.test(name)) {
            throw new SqlGuardError(`${name} 함수는 쓸 수 없습니다.`);
        }
    }

    /** 원문에서 문장 부분만 잘라 끝 세미콜론과 그 뒤를 버린다. 문장 안쪽은 한 글자도 바꾸지 않는다. */
    private sliceStatement(input: string, statement: AstNode): string {
        // 파서가 주는 위치는 UTF-8 바이트 기준이라 바이트로 자른다
        const bytes = Buffer.from(input, 'utf8');
        const start = (statement.stmt_location as number | undefined) ?? 0;
        const length = statement.stmt_len as number | undefined;
        const end = length ? start + length : bytes.length;

        return bytes.subarray(start, end).toString('utf8').trim().replace(/;$/, '');
    }

    /** AST의 모든 노드를 돌며 { 노드종류: 내용 } 쌍마다 visit을 부른다. */
    private walk(value: unknown, visit: (key: string, node: AstNode) => void): void {
        if (Array.isArray(value)) {
            for (const item of value) {
                this.walk(item, visit);
            }
            return;
        }

        if (value === null || typeof value !== 'object') {
            return;
        }

        for (const [key, child] of Object.entries(value)) {
            if (child !== null && typeof child === 'object' && !Array.isArray(child)) {
                visit(key, child as AstNode);
            }

            this.walk(child, visit);
        }
    }
}
