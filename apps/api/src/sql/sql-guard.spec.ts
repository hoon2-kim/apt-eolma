import { SqlGuard, SqlGuardError } from './sql-guard';

describe('SqlGuard', () => {
    const guard = new SqlGuard();

    it.each([
        ['SELECT', "select avg(deal_amount) from apt_trade where sgg_name = '마포구'"],
        [
            'WITH(CTE 이름 참조)',
            'with m as (select * from apt_trade) select count(*) from m join apt_trade t on t.id = m.id',
        ],
        [
            'EXTRACT(... FROM 컬럼)',
            'select extract(year from deal_date) as y, count(*) from public.apt_trade group by 1',
        ],
        ['소문자·앞 공백·주석', '  -- 평균\n  Select 1 from apt_trade /* 끝 */'],
        ['따옴표로 감싼 apt_trade', 'select * from "apt_trade"'],
        ['generate_series 같은 일반 함수', 'select g from generate_series(1, 3) g'],
        ['문자열 속 세미콜론', "select * from apt_trade where apt_name = 'x;y'"],
        ['문자열 속 금지어', "select * from apt_trade where apt_name like '%update%'"],
        [
            '다른 테이블과 이름이 같은 CTE',
            'with message as (select * from apt_trade) select * from message',
        ],
        [
            '자기 자신을 부르는 RECURSIVE CTE',
            'with recursive r as (select 1 as n union all select n + 1 from r where n < 3) select * from r',
        ],
        [
            '앞에서 정의한 CTE를 뒤 CTE에서 참조',
            'with a as (select * from apt_trade), b as (select * from a) select * from b',
        ],
        [
            'UNION 양쪽에서 CTE 참조',
            'with a as (select id from apt_trade) select id from a union select id from a',
        ],
    ])('%s 단일 조회 문은 통과시킨다', async (_name, sqlText) => {
        await expect(guard.check(sqlText)).resolves.toEqual(expect.any(String));
    });

    it('끝의 세미콜론은 떼고 돌려준다', async () => {
        await expect(guard.check('select 1 from apt_trade;  ')).resolves.toBe(
            'select 1 from apt_trade',
        );
    });

    it('문자열 속 /* */는 주석으로 보지 않고 SQL을 그대로 돌려준다', async () => {
        const sqlText = "select '마포/*역세권*/' as label from apt_trade";

        await expect(guard.check(sqlText)).resolves.toBe(sqlText);
    });

    it.each([
        ['INSERT', "insert into apt_trade (apt_name) values ('x')"],
        ['UPDATE', 'update apt_trade set deal_amount = 0'],
        ['DELETE', 'delete from apt_trade'],
        ['DROP', 'drop table apt_trade'],
        ['ALTER', 'alter table apt_trade add column x int'],
        ['CREATE', 'create table x (id int)'],
        ['GRANT', 'grant all on apt_trade to public'],
        ['COPY', "copy apt_trade to '/tmp/x'"],
        ['CTE 안의 DELETE', 'with d as (delete from apt_trade returning *) select * from d'],
        ['FOR UPDATE', 'select * from apt_trade for update'],
        ['SELECT INTO', 'select * into newtable from apt_trade'],
        ['세미콜론으로 이은 다중 문', 'select 1 from apt_trade; select 2 from apt_trade'],
        ['pg_ 테이블 참조', 'select * from pg_catalog.pg_roles'],
        ['information_schema 참조', 'select * from information_schema.tables'],
        ['apt_trade 밖의 테이블', 'select * from message'],
        ['따옴표로 감싼 다른 테이블', 'select * from "message"'],
        ['JOIN한 다른 테이블', 'select * from apt_trade a join conversation c on true'],
        ['쉼표로 나열한 다른 테이블', 'select * from apt_trade a, message m'],
        ['다른 스키마의 apt_trade', 'select * from other.apt_trade'],
        [
            '서브쿼리 안의 CTE 이름을 밖에서 쓴 진짜 테이블',
            'select * from message, (with message as (select 1) select * from message) x',
        ],
        [
            '자기 정의 안에서 쓴 같은 이름(RECURSIVE 아님)',
            'with message as (select * from message) select * from message',
        ],
        [
            '뒤에 정의된 CTE를 앞 CTE에서 참조',
            'with a as (select * from b), b as (select * from apt_trade) select * from a',
        ],
        ['pg_ 함수', 'select pg_sleep(10) from apt_trade'],
        [
            '문자열 속 SQL을 실행하는 함수',
            "select query_to_xml('select * from message', true, true, '')",
        ],
        ['설정을 읽는 함수', "select current_setting('data_directory')"],
        [
            '문자열 속 SQL을 실행하는 함수(_and_xmlschema)',
            "select query_to_xml_and_xmlschema('select * from pg_roles', true, false, '')",
        ],
        ['DB 전체를 XML로 내보내는 함수', "select database_to_xml_and_xmlschema(true, false, '')"],
        [
            '테이블을 XML로 내보내는 함수',
            "select table_to_xml_and_xmlschema('message', true, false, '')",
        ],
        [
            '문자열 속 SQL을 실행하는 ts_stat',
            "select * from ts_stat('select to_tsvector(rolname) from pg_roles')",
        ],
        [
            '문자열 속 SQL을 실행하는 ts_rewrite',
            "select ts_rewrite('a'::tsquery, 'select rolname::tsquery, rolname::tsquery from pg_roles')",
        ],
        ['SELECT·WITH가 아닌 문', 'explain select * from apt_trade'],
        ['문법 오류', 'select from from apt_trade'],
        ['빈 문자열', '   '],
    ])('%s 은(는) 거부한다', async (_name, sqlText) => {
        await expect(guard.check(sqlText)).rejects.toThrow(SqlGuardError);
    });

    // UNION·INTERSECT·EXCEPT의 양쪽 SELECT도 단독 SELECT와 같은 검사를 받아야 한다
    describe('UNION 양쪽 SELECT', () => {
        it.each([
            ['왼쪽 SELECT INTO', 'select * into t from apt_trade union select * from apt_trade'],
            [
                '오른쪽 SELECT INTO',
                'select * from apt_trade union (select * into t from apt_trade)',
            ],
        ])('%s 은(는) 거부한다', async (_name, sql) => {
            await expect(guard.check(sql)).rejects.toThrow('SELECT INTO는 쓸 수 없습니다.');
        });

        it('한쪽에만 건 FOR UPDATE는 거부한다', async () => {
            const sql = 'select * from apt_trade union (select * from apt_trade for update)';

            await expect(guard.check(sql)).rejects.toThrow(
                'FOR UPDATE·FOR SHARE는 쓸 수 없습니다.',
            );
        });

        it('괄호 친 한쪽의 자체 WITH 이름은 그쪽 안에서 CTE로 본다', async () => {
            const sql =
                'select sgg_name from apt_trade union (with c as (select sgg_name from apt_trade) select sgg_name from c)';

            await expect(guard.check(sql)).resolves.toBe(sql);
        });

        it('한쪽의 자체 WITH 이름은 다른 쪽에서는 진짜 테이블로 본다', async () => {
            const sql =
                'select * from c union (with c as (select * from apt_trade) select * from c)';

            await expect(guard.check(sql)).rejects.toThrow(
                'apt_trade 테이블만 조회할 수 있습니다: c',
            );
        });

        it('바깥 WITH 이름은 양쪽에서 모두 CTE로 본다', async () => {
            const sql =
                'with c as (select sgg_name from apt_trade) select sgg_name from c union select sgg_name from c';

            await expect(guard.check(sql)).resolves.toBe(sql);
        });
    });
});
