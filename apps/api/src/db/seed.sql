-- 개발용 샘플 데이터. 값은 모두 가짜다(단지명 '샘플…'). 다시 실행해도 같은 행만 남는다.
delete from apt_trade where apt_name like '샘플%';

insert into apt_trade (sgg_code, sgg_name, umd_name, apt_name, exclusive_area, floor, deal_amount, deal_date, build_year)
select g.code, g.name, g.umd, '샘플' || g.name || '아파트' || a.n,
       a.area, 3 + (m.i + a.n) % 15,
       -- 구별 ㎡당 기준가(만원) × 면적 × 월 0.3% 상승 + 단지별 차이
       round(g.base * a.area * (1 + 0.003 * m.i) * (1 + 0.02 * a.n))::int,
       (date '2024-01-01' + make_interval(months => m.i) + make_interval(days => a.n * 6))::date,
       2000 + a.n * 4
from (values ('11440', '마포구', '아현동', 1400),
             ('11170', '용산구', '이촌동', 1600),
             ('11200', '성동구', '옥수동', 1350),
             ('11680', '강남구', '대치동', 2100)) as g(code, name, umd, base)
cross join generate_series(0, 23) as m(i)
cross join (values (1, 59.97), (2, 84.12), (3, 84.98), (4, 114.5)) as a(n, area);
