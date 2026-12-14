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
    ])('%s 단일 문은 통과시킨다', (_name, sqlText) => {
        expect(() => guard.check(sqlText)).not.toThrow();
    });

    it('끝의 세미콜론은 떼고 돌려준다', () => {
        expect(guard.check('select 1 from apt_trade;  ')).toBe('select 1 from apt_trade');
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
        ['세미콜론으로 이은 다중 문', 'select 1 from apt_trade; select 2 from apt_trade'],
        ['pg_ 참조', 'select * from pg_catalog.pg_roles'],
        ['information_schema 참조', 'select * from information_schema.tables'],
        ['apt_trade 밖의 테이블', 'select * from message'],
        ['JOIN한 다른 테이블', 'select * from apt_trade a join conversation c on true'],
        ['SELECT·WITH로 시작하지 않는 문', 'explain select * from apt_trade'],
        ['빈 문자열', '   '],
    ])('%s 은(는) 거부한다', (_name, sqlText) => {
        expect(() => guard.check(sqlText)).toThrow(SqlGuardError);
    });
});
