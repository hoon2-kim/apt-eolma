/**
 * SQL 가드: LLM이 만든 SQL을 "실행하기 전에" 검사한다.
 *
 * 흐름: LLM이 run_sql 도구로 SQL을 보냄 → SqlGuard.check() → 통과하면 TradeQueryRepository.run()이 실행
 *       거부되면 SqlGuardError의 메시지가 LLM에 그대로 돌아가고, LLM이 그걸 읽고 SQL을 고쳐 다시 보낸다.
 *       그래서 오류 메시지는 LLM이 알아듣기 쉬운 한국어 문장으로 쓴다.
 *
 * 허용하는 것: apt_trade 테이블(또는 WITH로 만든 임시 이름)만 읽는 SELECT 문 하나.
 *
 * 왜 정규식이 아니라 파서인가:
 *   정규식은 따옴표 이름("message"), 쉼표 조인(from a, b), 문자열 속 주석('마포/*역세권*\/')을 DB와 다르게 읽어서
 *   막아야 할 SQL을 놓치거나 SQL 내용을 바꿔 버렸다. libpg-query는 PostgreSQL이 실제로 쓰는 파서라
 *   DB가 이해하는 방식 그대로 SQL을 읽는다.
 *
 * 이 가드가 마지막 방어선은 아니다:
 *   실제 실행은 읽기 전용 계정(apt_reader, apt_trade 조회 권한만)으로 하므로 가드를 빠져나가도 DB가 막는다.
 *   가드의 역할은 위험한 SQL을 DB까지 보내지 않고, LLM이 고칠 수 있게 빨리 알려 주는 것이다.
 */
import { parse } from 'libpg-query';

export class SqlGuardError extends Error {}

const ALLOWED_TABLE = 'apt_trade';
const ALLOWED_SCHEMA = 'public';

/**
 * 데이터를 바꾸는 문. 파서 결과의 노드 이름이다.
 * 맨 바깥뿐 아니라 어디에 있든 거부한다.
 * 예) with d as (delete from apt_trade returning *) select * from d  ← 겉은 SELECT지만 안에서 지운다
 */
const WRITE_STATEMENTS = ['InsertStmt', 'UpdateStmt', 'DeleteStmt', 'MergeStmt'];

/**
 * 쓰면 안 되는 함수 이름.
 * - pg_*            : DB 내부 정보·파일 읽기, pg_sleep(오래 붙잡기) 등
 * - set_config, current_setting : 서버 설정 읽기·바꾸기
 * - *_to_xml, *_to_xmlschema, *_to_xml_and_xmlschema
 *                   : query_to_xml('select * from message') 처럼 "문자열 안의 SQL"을 실행하거나
 *                     table_to_xml·database_to_xml처럼 이름으로 받은 테이블을 통째로 읽는다.
 * - ts_stat, ts_rewrite : 인자로 받은 문자열을 SQL로 실행한다(ts_stat('select ... from pg_roles')).
 *                     문자열 안은 가드가 검사할 수 없어서 함수째로 막는다.
 * - dblink*, lo_*   : 다른 DB 연결, 서버 파일(대용량 객체) 접근
 * 새로 막을 함수가 생기면 여기에 추가하고 sql-guard.spec.ts에 거부 예시를 하나 넣는다.
 */
const FORBIDDEN_FUNCTION =
    /^(pg_|set_config$|current_setting$|dblink|lo_|ts_stat$|ts_rewrite$)|_to_xml(schema|_and_xmlschema)?$/;

/** 파서가 만든 구조 트리(AST)의 노드 하나. { "노드종류": { 내용 } } 모양이다. */
type AstNode = Record<string, unknown>;

export class SqlGuard {
    /**
     * 통과하면 실행할 SQL을 돌려주고, 아니면 SqlGuardError를 던진다.
     * 돌려주는 SQL은 원문 그대로다. 끝의 세미콜론만 뗀다.
     * (TradeQueryRepository가 "declare c cursor for <SQL>" 안에 넣는데, 세미콜론이 있으면 문법 오류가 난다)
     *
     * 파서가 WASM이라 async다. 부르는 쪽에서 await해야 한다.
     */
    async check(input: string): Promise<string> {
        const statement = await this.parseSingleStatement(input);
        const select = statement.stmt as AstNode | undefined;

        // EXPLAIN, COPY, DROP 등 SELECT가 아닌 문은 여기서 걸린다. WITH ... SELECT도 파서에서는 SelectStmt다
        if (!select || !('SelectStmt' in select)) {
            throw new SqlGuardError('SELECT 또는 WITH로 시작하는 조회 문만 실행할 수 있습니다.');
        }

        // 트리 전체를 돌며 금지된 것이 하나라도 있으면 거부한다. 맨 바깥에서는 보이는 CTE 이름이 없다
        this.walk(select, new Set());

        return this.sliceStatement(input, statement);
    }

    /** SQL을 파싱해서 문장이 정확히 하나인지 확인한다. 문법이 틀려도 여기서 걸린다. */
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

        // "select 1; drop table x" 같은 이어 붙이기 차단. 문자열 속 ';'는 파서가 문자열로 보므로 걸리지 않는다
        if (stmts.length > 1) {
            throw new SqlGuardError('SQL 문은 하나만 실행할 수 있습니다.');
        }

        return stmts[0];
    }

    /**
     * SELECT 하나를 검사한다. 서브쿼리, UNION의 양쪽(아래에서 직접 넘김), CTE 정의도 각각 SELECT라 여기로 다시 들어온다.
     *
     * visibleCtes = 이 위치에서 보이는 CTE(WITH 임시 이름) 목록.
     * CTE 이름은 정의된 범위 안에서만 CTE를 가리키고, 범위 밖에서 같은 이름을 쓰면 "진짜 테이블"을 가리킨다.
     * 예) select * from message, (with message as (select 1) select * from message) x
     *     → 괄호 안의 message는 CTE지만, 앞의 message는 진짜 message 테이블이다.
     * 그래서 SQL 전체에서 이름을 한꺼번에 모으면 안 되고, 위치마다 보이는 이름을 따로 계산한다.
     */
    private checkSelect(select: AstNode, visibleCtes: ReadonlySet<string>): void {
        // select * into 새테이블 from apt_trade  ← 조회처럼 보이지만 테이블을 새로 만든다
        if (select.intoClause) {
            throw new SqlGuardError('SELECT INTO는 쓸 수 없습니다.');
        }

        // select ... for update  ← 행에 잠금을 걸어 다른 작업(적재 등)을 막을 수 있다
        if (select.lockingClause) {
            throw new SqlGuardError('FOR UPDATE·FOR SHARE는 쓸 수 없습니다.');
        }

        const { withClause, larg, rarg, ...body } = select;
        const bodyCtes = this.checkWithClause(withClause as AstNode | undefined, visibleCtes);

        // UNION·INTERSECT·EXCEPT의 양쪽(larg·rarg)은 파서가 { SelectStmt: … }로 감싸지 않고 SELECT 본문만 준다.
        // walk에 맡기면 SELECT로 알아보지 못해 INTO·FOR UPDATE 검사와 그쪽 자체 WITH 범위 계산을 건너뛴다.
        // 예) select * into t from apt_trade union select * from apt_trade  ← 이렇게 해야 왼쪽 INTO가 걸린다
        for (const side of [larg, rarg]) {
            if (side) {
                this.checkSelect(side as AstNode, bodyCtes);
            }
        }

        // 본문(SELECT 목록, FROM, WHERE 등)에서는 이 WITH의 이름이 모두 보인다
        this.walk(body, bodyCtes);
    }

    /**
     * WITH 절의 CTE 정의들을 검사하고, 본문에서 보일 CTE 이름 목록을 돌려준다.
     *
     * 정의 안쪽에서 보이는 이름은 PostgreSQL 규칙을 그대로 따른다.
     * - 일반 WITH: 앞에서 정의한 CTE만 보인다. 자기 자신이나 뒤에 정의된 이름은 진짜 테이블이다.
     *   예) with message as (select * from message) ...  ← 괄호 안의 message는 진짜 테이블
     * - WITH RECURSIVE: 자기 자신을 포함해 같은 WITH의 이름이 모두 보인다(반복 쿼리를 만들려고).
     */
    private checkWithClause(
        withClause: AstNode | undefined,
        outerCtes: ReadonlySet<string>,
    ): ReadonlySet<string> {
        if (!withClause) {
            return outerCtes;
        }

        const ctes = (withClause.ctes as { CommonTableExpr: AstNode }[]).map(
            (item) => item.CommonTableExpr,
        );
        const allNames = new Set([...outerCtes, ...ctes.map((cte) => cte.ctename as string)]);
        const definedSoFar = new Set(outerCtes);

        for (const cte of ctes) {
            const visibleInside = withClause.recursive ? allNames : definedSoFar;
            this.walk(cte.ctequery, visibleInside);

            definedSoFar.add(cte.ctename as string);
        }

        return allNames;
    }

    /** 트리의 노드 하나를 보고 금지 규칙에 걸리면 던진다. SELECT는 checkSelect가 따로 본다. */
    private checkNode(key: string, node: AstNode, visibleCtes: ReadonlySet<string>): void {
        if (WRITE_STATEMENTS.includes(key)) {
            throw new SqlGuardError('조회만 할 수 있습니다. 데이터를 바꾸는 문은 쓸 수 없습니다.');
        }

        // RangeVar = FROM·JOIN·쉼표 조인에 나오는 테이블 이름. 따옴표로 감싸도 같은 노드로 나온다
        if (key === 'RangeVar') {
            this.checkTable(node, visibleCtes);
        }

        // FuncCall = 함수 호출. count(), avg() 같은 집계 함수도 여기로 온다
        if (key === 'FuncCall') {
            this.checkFunction(node);
        }
    }

    /**
     * 허용: apt_trade, public.apt_trade, 이 위치에서 보이는 WITH 임시 이름
     * 거부: message, conversation, pg_catalog.pg_roles, information_schema.tables, other.apt_trade 등 나머지 전부
     */
    private checkTable(node: AstNode, visibleCtes: ReadonlySet<string>): void {
        const schema = node.schemaname as string | undefined;
        const table = node.relname as string;

        const isAptTrade = table === ALLOWED_TABLE && (!schema || schema === ALLOWED_SCHEMA);
        const isCte = !schema && visibleCtes.has(table);

        if (!isAptTrade && !isCte) {
            const name = schema ? `${schema}.${table}` : table;
            throw new SqlGuardError(`apt_trade 테이블만 조회할 수 있습니다: ${name}`);
        }
    }

    private checkFunction(node: AstNode): void {
        // 함수 이름은 [스키마, 이름] 또는 [이름] 배열로 온다. 마지막 칸이 함수 이름이다.
        // 주의: extract(year from x)는 파서가 pg_catalog.extract로 바꿔서 준다.
        //       스키마(pg_catalog)까지 검사하면 정상 SQL이 막히므로 함수 이름만 본다.
        const nameParts = node.funcname as { String: { sval: string } }[];
        const name = nameParts[nameParts.length - 1].String.sval.toLowerCase();

        if (FORBIDDEN_FUNCTION.test(name)) {
            throw new SqlGuardError(`${name} 함수는 쓸 수 없습니다.`);
        }
    }

    /**
     * 원문에서 SQL 문장 부분만 잘라 낸다(끝 세미콜론과 그 뒤는 버림).
     * 문장 안쪽은 한 글자도 바꾸지 않는다. 검사한 SQL과 실행하는 SQL이 달라지면 검사가 의미 없어지기 때문이다.
     */
    private sliceStatement(input: string, statement: AstNode): string {
        // 파서가 알려 주는 위치는 "글자 수"가 아니라 "UTF-8 바이트 수"다.
        // 한글은 한 글자가 3바이트라, 글자 수로 자르면 한글이 들어간 SQL이 중간에서 잘린다.
        const bytes = Buffer.from(input, 'utf8');
        const start = (statement.stmt_location as number | undefined) ?? 0;
        const length = statement.stmt_len as number | undefined;

        // 문장이 하나뿐이고 세미콜론이 없으면 파서가 길이를 주지 않는다(0) → 끝까지가 문장이다
        const end = length ? start + length : bytes.length;

        return bytes.subarray(start, end).toString('utf8').trim().replace(/;$/, '');
    }

    /**
     * 트리의 모든 노드를 빠짐없이 돌며 검사한다.
     * 서브쿼리·CTE·함수 인자 안쪽까지 전부 들어가므로, 숨겨 둔 테이블이나 함수도 찾아낸다.
     * SELECT를 만나면 CTE 범위를 계산해야 해서 checkSelect에 넘긴다.
     */
    private walk(value: unknown, visibleCtes: ReadonlySet<string>): void {
        if (Array.isArray(value)) {
            for (const item of value) {
                this.walk(item, visibleCtes);
            }
            return;
        }

        if (value === null || typeof value !== 'object') {
            return;
        }

        for (const [key, child] of Object.entries(value)) {
            const isNode = child !== null && typeof child === 'object' && !Array.isArray(child);

            if (isNode && key === 'SelectStmt') {
                this.checkSelect(child as AstNode, visibleCtes);
                continue;
            }

            if (isNode) {
                this.checkNode(key, child as AstNode, visibleCtes);
            }

            this.walk(child, visibleCtes);
        }
    }
}
