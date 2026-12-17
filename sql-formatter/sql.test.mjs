// Regression tests for the SQL formatter and explainer.  Run: node --test sql-formatter/sql.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import './sql-core.js';
import './sql-explain.js';
const S = globalThis.SQLF;
const fmt = (q, o) => S.format(q, o).text;
const ids = (q, d) => S.explain(q, { dialect: d }).issues.map((i) => i.id);

/* token stream with whitespace and keyword case removed: formatting must never add, drop or reorder tokens */
function sig(sql, dialect, keepComments = true) {
  const toks = S.tokenize(sql, dialect).tokens.filter((t) => !(t.t === 'punct' && t.v === ';'));
  const code = toks.filter((t) => t.t !== 'lc' && t.t !== 'bc').map((t) => (t.t === 'word' ? t.v.toLowerCase() : t.v));
  const comments = keepComments ? toks.filter((t) => t.t === 'lc' || t.t === 'bc').map((t) => t.v.trim()) : [];
  return { code, comments };
}

const CORPUS = [
  ['standard', "select a,b,count(*) as n, sum(x)/nullif(y,0) r from t left join u on t.id=u.id and t.k=u.k where a=1 and (b=2 or c in (1,2,3)) and d between 1 and 5 group by a,b having count(*)>1 order by n desc limit 10"],
  ['standard', "with a as (select id, row_number() over (partition by user_id order by created_at desc) rn from events), b as (select * from a where rn=1) select b.id, case when b.x>1 then 'big' when b.x>0 then 'small' else 'none' end as size from b join c on c.id=b.id where b.id not in (select id from banned) union all select 1,2"],
  ['standard', "insert into t (a,b) values (1,2),(3,4); update t set a=1, b=2 where id=3; delete from t where id in (select id from u)"],
  ['bigquery', "select * except (a,b), arr[offset(0)] as first, [1,2,3] as nums, cast(x as date) as d, safe_cast(y as int64), date '2020-01-01', -1 as neg, a - 1, t.* from `proj.ds.tbl` t, unnest(t.items) as i where t.d >= date_sub(current_date(), interval 7 day) and regexp_contains(name, r'^a.*')"],
  ['bigquery', "select array<struct<a int64, b string>>[(1,'x')] as v, struct(1 as a) s, extract(year from d), date_trunc(d, month) from t qualify row_number() over (partition by k order by d) = 1"],
  ['standard', "create table x (id int primary key, name varchar(20) not null, created timestamp default now()); create or replace table y as select 1 as a"],
  ['standard', "select a, -- first\n b, c -- last\nfrom t -- tbl\nwhere x = 1 /* inline */ and y = 2"],
  ['standard', "merge into t using s on t.id=s.id when matched then update set a=s.a when not matched then insert (id,a) values (s.id,s.a)"],
  ['postgres', "select v->>'name', data #>> '{a,b}', x::int, y::text[], $1, e'a\\nb', $$body$$, a || b from t where j @> '{}' and name ilike '%x%' returning id"],
  ['snowflake', "select v:name::string as n, flatten(input => x) f, t.$1 from t qualify rank() over (order by n) = 1 // c"],
  ['mysql', "select `a`, 'it''s', \"x\", # hash comment\n b from `t` where a regexp '^x' limit 5 offset 10"],
  ['tsql', "select top 10 [a b], @p, #tmp.x from dbo.t with (nolock) cross apply f(x) a where [a b] > 1 order by 1 offset 5 rows fetch next 10 rows only"],
  ['standard', "select {{ col }} from {{ ref('x') }} where d > '{{ var(\"d\") }}' {% if x %} and 1=1 {% endif %}"],
  ['standard', "select sum(case when status='a' and amount>100 then amount*1.18 else 0 end) over (partition by customer_id, region order by created_at desc rows between unbounded preceding and current row) as running, concat(first_name, ' ', last_name, ' ', middle_name, ' ', suffix, ' ', title, ' ', company_name, ' ', x) as n from (select id, x from raw.events where dt > '2024-01-01' and kind in ('a','b','c','d','e','f','g','h','i','j','k','l','m','n')) a join (select 1 id) z on z.id=a.id"],
  ['standard', "select a from t where x is not null and y is distinct from z and exists (select 1 from u where u.a=t.a) and not (b = 1 or c = 2) and d like 'a%' escape '!' and e not between 1 and 2"],
  ['standard', "select 1; ; select 2 -- end\n; -- tail"],
  ['standard', "select a from t where (a = 1"],
  ['standard', "select count(distinct a), count(*) filter (where b > 1), string_agg(x, ',' order by y) within group (order by z) from t group by rollup (a, b)"],
  ['standard', "select * from t1 inner join t2 using (id) natural join t3 full outer join t4 on 1=1 right join (select 1) s on true"],
  ['standard', "select 1e-3, .5, 0x1F, 1.5e+10, a<>b, a!=b, a<=>b, a>=b, -a, +b, a--1"],
  ['standard', "with recursive r(n) as (select 1 union all select n+1 from r where n<10) select * from r"],
];

test('formatter never adds, drops or reorders tokens, and is idempotent', () => {
  for (const [d, q] of CORPUS) {
    for (const opts of [{}, { kwCase: 'lower', commas: 'leading', indent: 2, width: 60 }, { kwCase: 'preserve', indent: 'tab', width: 120 }]) {
      const o = { dialect: d, ...opts };
      const out = fmt(q, o);
      assert.deepEqual(sig(out, d), sig(q, d), `tokens changed (${d}, ${JSON.stringify(opts)}):\n${q}\n→\n${out}`);
      const again = fmt(out, o);
      assert.equal(again, out, `not idempotent (${d}, ${JSON.stringify(opts)}):\n${out}\n→\n${again}`);
    }
  }
});

test('line comments never swallow following code', () => {
  for (const [d, q] of CORPUS) {
    const out = fmt(q, { dialect: d });
    const t = S.tokenize(out, d).tokens;
    assert.deepEqual(t.filter((x) => x.t === 'lc').length, S.tokenize(q, d).tokens.filter((x) => x.t === 'lc').length, 'comment count changed:\n' + out);
  }
});

test('minify keeps tokens, drops comments', () => {
  for (const [d, q] of CORPUS) {
    const m = S.minify(q, { dialect: d });
    assert.deepEqual(sig(m, d, false), sig(q, d, false), `minify changed tokens:\n${q}\n→\n${m}`);
    assert.ok(!/\n/.test(m), 'minified output is one line');
  }
});

test('golden: layout of a typical analytics query', () => {
  assert.equal(
    fmt("select a,b,count(*) as n from t left join u on t.id=u.id and t.k=u.k where a=1 and (b=2 or c in (1,2,3)) group by a,b having count(*)>1 order by n desc limit 10"),
`SELECT
    a,
    b,
    COUNT(*) AS n
FROM t
LEFT JOIN u
    ON t.id = u.id
    AND t.k = u.k
WHERE a = 1
    AND (b = 2 OR c IN (1, 2, 3))
GROUP BY a, b
HAVING COUNT(*) > 1
ORDER BY n DESC
LIMIT 10`);
});

test('golden: CTEs, CASE and set operations', () => {
  assert.equal(
    fmt("with a as (select id from t) select case when x > 1 then 'big' else 'small' end as size, id from a union all select 1, 2"),
`WITH a AS (
    SELECT id
    FROM t
)
SELECT
    CASE WHEN x > 1 THEN 'big' ELSE 'small' END AS size,
    id
FROM a

UNION ALL

SELECT
    1,
    2`);
});

test('keyword casing leaves identifiers and ambiguous words alone', () => {
  const out = fmt("select key, value, date, time, first, last, current, action, year from kv where key = 'a' order by date desc nulls last", {});
  for (const w of ['key,', 'value,', 'date,', 'time,', 'first,', 'last,', 'current,', 'action,', 'year']) assert.ok(out.includes(w), `"${w}" must stay lower case:\n${out}`);
  assert.ok(/NULLS LAST/.test(out));
  assert.ok(/CAST\(x AS DATE\)/.test(fmt('select cast(x as date)')));
  assert.ok(/x AS date/.test(fmt('select x as date from t')), 'alias named date stays as written');
  assert.ok(/UNBOUNDED PRECEDING AND CURRENT ROW/.test(fmt('select sum(x) over (order by y rows between unbounded preceding and current row) from t')));
});

test('dialect specifics: quoting, comments and strings', () => {
  assert.ok(fmt("select `a b`, 'x' from `p.d.t`", { dialect: 'bigquery' }).includes('`p.d.t`'));
  assert.ok(fmt('select [a b] from [dbo].[t]', { dialect: 'tsql' }).includes('[a b]'));
  assert.ok(fmt('select $$a;b$$ from t; select 2', { dialect: 'postgres' }).includes('$$a;b$$'), 'dollar-quoted string with a semicolon');
  assert.equal(fmt("select 'a;b' from t; select 2").split('\n\n').length, 2, 'semicolon inside a string does not split statements');
  assert.ok(fmt("select 1 # note\n, 2", { dialect: 'mysql' }).includes('# note'));
  assert.ok(fmt("select {{ ref('x') }} from {{ this }}").includes("{{ ref('x') }}"));
});

test('unbalanced input produces warnings instead of throwing', () => {
  const r = S.format('select a from t where (a = 1 and (b = 2');
  assert.ok(r.warnings.length >= 1);
  assert.ok(r.text.length > 0);
  assert.ok(S.format("select 'unterminated from t").warnings.some((w) => /Unterminated/.test(w)));
  assert.doesNotThrow(() => S.format(')))((( ;;; ,, select from where'));
});

test('fuzz: random token soup never throws and keeps tokens', () => {
  let seed = 12345; const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const bits = ['select', 'from', 'where', 'a', 'b.c', '(', ')', ',', 'join', 'on', 'left', 'group by', 'order by', 'case', 'when', 'then', 'else', 'end', 'and', 'or', '1', "'x'", '=', '*', 'as', 'with', 'union all', '[', ']', 'over', 'partition by', 'limit', 'insert into', 'values', 'update', 'set', '--c\n', '/*b*/', 'not', 'in', 'between', 'is null', 'distinct', '::', 'int'];
  for (let n = 0; n < 3000; n++) {
    const q = Array.from({ length: 4 + Math.floor(rnd() * 40) }, () => bits[Math.floor(rnd() * bits.length)]).join(' ');
    let out;
    assert.doesNotThrow(() => { out = fmt(q); S.explain(q); S.minify(q); S.highlight(q); }, q);
    const noComma = (x) => ({ ...x, code: x.code.filter((t) => t !== ',') }); // stray trailing commas in a list are dropped on purpose
    assert.deepEqual(noComma(sig(out)), noComma(sig(q)), `fuzz changed tokens:\n${q}\n→\n${out}`);
  }
});

test('explain: summary, steps and tables', () => {
  const r = S.explain("select c.name, sum(o.total) as revenue from customers c join orders o on o.customer_id = c.id where o.status = 'paid' group by c.name order by revenue desc limit 5");
  const s = r.statements[0];
  assert.equal(s.kind, 'SELECT');
  assert.deepEqual(s.tables.map((t) => t.name).sort(), ['customers', 'orders']);
  assert.ok(s.steps.map((x) => x.title).join(',').includes('FROM,INNER JOIN') || s.steps.map((x) => x.title).includes('JOIN'));
  const col = s.columns.find((c) => c.name === 'revenue');
  assert.match(col.meaning, /total of/);
  assert.equal(r.issues.filter((i) => i.sev !== 'info').length, 0, 'a correct aggregate query raises no warnings');
});

test('lint: the classic mistakes are caught', () => {
  assert.ok(ids('select * from a where x = null').includes('eq-null'));
  assert.ok(ids('select a from t where b not in (select b from u)').includes('not-in-subquery'));
  assert.ok(ids('select a, count(*) from t group by b').includes('not-grouped'));
  assert.ok(ids('select a, count(*) from t').includes('agg-mixed'));
  assert.ok(ids('select a from t where count(*) > 1').includes('agg-in-where'));
  assert.ok(ids('select * from a join b').includes('join-no-condition'));
  assert.ok(ids('select a from t limit 5').includes('limit-no-order'));
  assert.ok(ids('select a from t, u').includes('comma-join'));
  assert.ok(ids('select a from t union select a from u').includes('union-distinct'));
  assert.ok(ids("select a from t where lower(name) = 'x'").includes('non-sargable'));
  assert.ok(ids("select a from t where n like '%x'").includes('like-leading'));
  assert.ok(ids('select a / b from t').includes('divide-zero'));
  assert.ok(ids('with x as (select 1 a), y as (select 2 b) select * from y').includes('unused-cte'));
  assert.ok(ids('select a.x from a left join b on b.id = a.id where b.y = 1').includes('left-join-filtered'));
  assert.ok(ids('delete from t').includes('dml-no-where'));
  assert.ok(ids('update t set a = 1').includes('dml-no-where'));
  assert.ok(ids('drop table t').includes('destructive'));
  assert.ok(ids('select a from t union all select a, b from u').includes('setop-width'));
});

test('lint: correct SQL stays quiet (no false alarms)', () => {
  const quiet = (q, d) => assert.deepEqual(S.explain(q, { dialect: d }).issues.filter((i) => i.sev !== 'info').map((i) => i.id), [], q);
  quiet('select a, count(*) from t group by a');
  quiet('select a, count(*) as n from t group by 1 order by n desc limit 3');
  quiet('select a from t where x is null and y is not null');
  quiet('select a.x from a left join b on b.id = a.id where b.id is null');
  quiet('select a.x from a left join b on b.id = a.id and b.y = 1');
  quiet('select a, sum(b) over (partition by a) from t');
  quiet('select a from t where b in (select b from u) order by a limit 5');
  quiet('select a, max(b) from t group by a having max(b) > 1');
  quiet("select date_trunc(d, month) m, count(*) from t group by 1");
  quiet('select a from t where not exists (select 1 from u where u.a = t.a)');
  quiet('insert into t (a) values (1)');
  quiet('update t set a = 1 where id = 2');
  quiet('select a / nullif(b, 0) from t');
});

test('lint: dialect portability only when a dialect is chosen', () => {
  assert.ok(!ids('select a from t qualify row_number() over (order by a) = 1', 'standard').includes('port-qualify'));
  assert.ok(ids('select a from t qualify row_number() over (order by a) = 1', 'postgres').includes('port-qualify'));
  assert.ok(!ids('select a from t qualify row_number() over (order by a) = 1', 'bigquery').includes('port-qualify'));
  assert.ok(ids('select a from t limit 5', 'tsql').includes('port-limit'));
  assert.ok(ids('select x::int from t', 'bigquery').includes('port-cast'));
});

test('explain: English for conditions, windows and conditional aggregates', () => {
  const t = (q) => S.explain(q).statements[0].steps.map((s) => s.body + ' ' + s.bullets.join(' ')).join('\n').replace(/[\u0001\u0002]/g, '');
  assert.match(t("select a from t where created_at >= date_sub(current_date(), interval 7 day)"), /created_at is at least today minus 7 day/);
  assert.match(t("select a from t where name like 'ab%'"), /starts with 'ab'/);
  assert.match(t("select a from t where x between 1 and 5"), /between 1 and 5 \(inclusive\)/);
  assert.match(t("select a from t where x is not null"), /has a value/);
  assert.match(t("select row_number() over (partition by u order by ts desc) rn from t"), /row number.*restarting for each u.*ordered by ts \(high to low\)/);
  assert.match(t("select sum(case when s = 'paid' then amt else 0 end) paid from t"), /total of amt where s equals 'paid'/);
  assert.match(t("select count(distinct u) from t"), /number of distinct u values/);
});

test('explain: multiple statements and DML', () => {
  const r = S.explain('select 1; update t set a = 1 where id = 2; insert into t (a) values (1), (2)');
  assert.deepEqual(r.statements.map((s) => s.kind), ['SELECT', 'UPDATE', 'INSERT']);
  assert.match(r.statements[2].steps.map((s) => s.body).join(' '), /2 rows/);
});

test('dbt / jinja: statement tags get their own line and expressions stay intact', () => {
  const q = "{{ config(materialized='incremental') }}\nselect a from {{ ref('x') }} t {% if is_incremental() %} where t.u > (select max(u) from {{ this }}) {% endif %} order by a";
  const out = fmt(q, { dialect: 'snowflake' });
  assert.equal(out, `{{ config(materialized='incremental') }}
SELECT a
FROM {{ ref('x') }} t
{% if is_incremental() %}
WHERE t.u > (SELECT MAX(u) FROM {{ this }})
{% endif %}
ORDER BY a`);
  assert.equal(fmt(out, { dialect: 'snowflake' }), out, 'idempotent');
  const r = S.explain(q, { dialect: 'snowflake' });
  assert.ok(r.statements[0].steps.some((s) => s.title === 'WHERE'), 'WHERE inside an if-block is still explained');
  assert.ok(!r.statements[0].steps.some((s) => /endif/.test(s.body)), 'tags do not leak into the explanation');
});

test('options: explicit AS and blank lines between CTEs', () => {
  assert.equal(fmt('select a b, count(*) c, x + interval 1 day d, y::int z, t.* from t', { explicitAs: true }),
`SELECT
    a AS b,
    COUNT(*) AS c,
    x + INTERVAL 1 DAY AS d,
    y::INT AS z,
    t.*
FROM t`);
  assert.equal(fmt('select a as b from t', { explicitAs: true }), 'SELECT a AS b\nFROM t', 'existing AS is not doubled');
  assert.equal(fmt('with a as (select 1), b as (select 2) select 1', { cteGap: true }), 'WITH a AS (\n    SELECT 1\n),\n\nb AS (\n    SELECT 2\n)\nSELECT 1');
  const out = fmt('select a b from t', { explicitAs: true });
  assert.equal(fmt(out, { explicitAs: true }), out, 'idempotent');
});

const SCHEMA = `CREATE TABLE customers (id INT PRIMARY KEY, name TEXT, email TEXT, region_id INT);
CREATE TABLE orders (id INT, customer_id INT, total NUMERIC(10,2), status TEXT, PRIMARY KEY (id), FOREIGN KEY (customer_id) REFERENCES customers(id));
regions: id int, name text`;

test('schema: DDL, constraints and name: col lines are understood', () => {
  const sc = S.parseSchema(SCHEMA);
  assert.equal(sc.nTables, 3);
  assert.deepEqual(sc.tables.orders.cols.map((c) => c.name), ['id', 'customer_id', 'total', 'status'], 'constraints are not columns');
  assert.equal(sc.tables.orders.cols[2].type, 'NUMERIC(10, 2)');
  assert.deepEqual(S.parseSchema('create table kv (key varchar(20), value text, unique key k (key))').tables.kv.cols.map((c) => c.name), ['key', 'value'], 'a column named key survives');
  assert.equal(S.parseSchema('   '), null);
});

test('schema: unknown tables and columns, ambiguity, join types', () => {
  const q = (sql) => S.explain(sql, { schema: SCHEMA }).issues;
  const ids2 = (sql) => q(sql).map((i) => i.id);
  assert.ok(ids2('select c.nam from customers c').includes('unknown-column'));
  assert.match(q('select c.nam from customers c')[0].detail, /Did you mean name\?/);
  assert.ok(ids2('select * from custmers').includes('unknown-table'));
  assert.ok(ids2('select id from customers c join orders o on o.customer_id = c.id').includes('ambiguous-column'));
  assert.ok(ids2('select c.id from customers c join orders o on o.status = c.id').includes('join-type-mismatch'));
  assert.ok(ids2('select c.id from customers c where zzz = 1').includes('unknown-column'));
  /* no false alarms: aliases, CTE columns, correlated subqueries, struct-like access, unknown sources */
  const quiet = (sql) => assert.deepEqual(ids2(sql).filter((i) => /unknown|ambiguous|type-mismatch/.test(i)), [], sql);
  quiet('select c.id, count(*) as n from customers c group by c.id order by n');
  quiet('with t as (select id, name as nm from customers) select nm from t where id > 1');
  quiet('select c.id from customers c where exists (select 1 from orders o where o.customer_id = c.id)');
  quiet('select c.id from customers c join unnest(c.tags) as tag on true where tag = 1');
  quiet('select x.a from (select id as a from customers) x');
  quiet('select c.id from customers c join orders o on o.customer_id = c.id where o.total > 1');
  quiet('select date_trunc(name, month) as m from customers');
});

test('schema: star expansion and column types', () => {
  const r = S.explain('select * from customers c join regions r on r.id = c.region_id', { schema: SCHEMA }).statements[0];
  assert.deepEqual(r.columns.map((c) => c.name), ['id', 'name', 'email', 'region_id', 'id', 'name']);
  assert.equal(r.columns[0].type, 'INT');
  const cte = S.explain('with a as (select id, name from customers) select * from a').statements[0];
  assert.deepEqual(cte.columns.map((c) => [c.name, c.type]), [['id', ''], ['name', '']], 'CTE columns are known even without a schema, but typed only with one');
  const cte2 = S.explain('with a as (select id, name from customers) select * from a', { schema: SCHEMA }).statements[0];
  assert.deepEqual(cte2.columns.map((c) => [c.name, c.type]), [['id', 'INT'], ['name', 'TEXT']]);
  const unk = S.explain('select * from mystery').statements[0];
  assert.equal(unk.columns.length, 1, 'an unknown table cannot be expanded');
});

test('findings carry source positions and merge repeats', () => {
  const sql = "select a from t where x = null and y = null";
  const r = S.explain(sql);
  const eq = r.issues.filter((i) => i.id === 'eq-null');
  assert.equal(eq.length, 2, 'different conditions stay separate');
  assert.equal(sql.slice(...eq[0].pos), 'x = null');
  const dup = S.explain('select c.zz, c.zz from customers c group by c.zz', { schema: SCHEMA }).issues.filter((i) => i.id === 'unknown-column');
  assert.equal(dup.length, 1);
  assert.ok(dup[0].also && dup[0].also.length >= 1, 'repeats of the same finding become extra places');
});

test('lineage graph and parameters', () => {
  const g = S.explain('with a as (select * from t1), b as (select * from t2) select * from a left join b on a.id = b.id where a.x in (select x from t3)').statements[0].graph;
  const edge = (f, t) => g.edges.some((e) => e.from === f && e.to === t);
  assert.ok(edge('t:t1', 'cte:a') && edge('t:t2', 'cte:b') && edge('cte:a', 'result') && edge('cte:b', 'result'));
  assert.ok(g.edges.some((e) => e.dashed && e.to === 'result'), 'filter subquery is a dashed edge');
  assert.equal(S.explain('select 1').statements[0].graph, null, 'trivial queries have no map');
  const p = S.explain('select * from t where a = @start and b = :name and c = ? and d = ? and e = $1').params;
  assert.deepEqual(p.map((x) => x.name), ['@start', ':name', '?1', '?2', '$1']);
});

test('highlight marks overlay token classes', () => {
  const h = S.highlight('select a from t', 'standard', [{ s: 7, e: 8, cls: 'm-error' }]);
  assert.match(h, /<span class="m-error">a<\/span>/);
  assert.match(h, /<span class="t-k">select<\/span>/);
  assert.equal(S.highlight('select <b>', 'standard', [{ s: 0, e: 6, cls: 'x' }]).includes('<b>'), false, 'html is escaped under marks');
});

test('syntax slips: typos are caught, fixable and the query is still explained', () => {
  const q = "sellect a, b\nfrom t\nwhere x = 1";
  const r = S.explain(q, { dialect: 'bigquery' });
  const typo = r.issues.find((i) => i.id === 'typo-keyword');
  assert.ok(typo, 'sellect is flagged');
  assert.equal(q.slice(...typo.pos), 'sellect');
  assert.deepEqual([typo.edit.text], ['select']);
  assert.match(r.statements[0].summary, /^Reading "sellect" as SELECT/);
  assert.ok(r.statements[0].steps.some((s) => s.title === 'WHERE'), 'analysis proceeds as if SELECT was meant');
  const ids3 = (sql, d) => S.explain(sql, { dialect: d }).issues.map((i) => i.id);
  assert.ok(ids3('select a from t wher x = 1').includes('typo-keyword'));
  assert.ok(ids3('select a from t where x = 1 gruop by a').includes('typo-keyword'), 'swapped letters count as one typo');
  assert.ok(ids3('select name frm users').includes('typo-keyword'));
  assert.ok(!ids3("select a from t where name = 'x' and form = 1").includes('typo-keyword'), 'a column called form is left alone');
  assert.ok(!ids3('select name from users order by name').includes('typo-keyword'));
  assert.ok(!S.explain('select format_date from t where created = 1', { schema: 'create table t (format_date date, created int)' }).issues.some((i) => i.id === 'typo-keyword'), 'schema names are never typos');
});

test('syntax slips: commas, repeats, operators, quotes, dates', () => {
  const ids3 = (sql, d) => S.explain(sql, { dialect: d }).issues.map((i) => i.id);
  assert.ok(ids3('select a, from t', 'postgres').includes('trailing-comma'));
  assert.ok(!ids3('select a, from t', 'bigquery').includes('trailing-comma'), 'BigQuery allows a trailing comma');
  assert.ok(ids3('select a b c from t').includes('missing-comma'));
  assert.ok(!ids3('select a b from t').includes('missing-comma'), 'one alias is fine');
  assert.ok(ids3('select 1 from t where x == 1').includes('double-equals'));
  assert.ok(ids3('select select a from t').includes('double-keyword'));
  assert.ok(ids3('select a from t where c = "IN"', 'postgres').includes('double-quoted-string'));
  assert.ok(!ids3('select a from t where c = "IN"', 'bigquery').includes('double-quoted-string'), 'a string in BigQuery');
  assert.ok(ids3("select a from t where d = '2026-02-30'").includes('invalid-date'));
  assert.ok(ids3("select a from t where d between '2026-12-01' and '2026-01-31'").includes('reversed-range'));
  assert.ok(ids3('select a from t where n between 10 and 1').includes('reversed-range'));
  assert.ok(!ids3("select a from t where d between '2026-10-01' and '2026-11-30'").includes('reversed-range'));
  assert.ok(ids3("select a from t where created_at between '2026-01-01' and '2026-01-31'").includes('between-end-of-day'));
  assert.ok(ids3('select a from t where (b = 1').includes('syntax'));
  assert.ok(ids3("select 'abc from t").includes('syntax'));
  assert.ok(ids3('from t where a = 1').includes('no-select'));
  const eq = S.explain('select a from t where y = null').issues.find((i) => i.id === 'eq-null');
  assert.equal(eq.edit.text, 'IS NULL');
});

test('lint: no false alarms on UNNEST / FLATTEN comma joins or HAVING on an aggregate alias', () => {
  const ids4 = (q, d) => S.explain(q, { dialect: d }).issues.map((i) => i.id);
  assert.ok(!ids4('select * from t, unnest(t.items) it where it.p > 0', 'bigquery').includes('comma-join'));
  assert.ok(!ids4('select t.id from t, lateral flatten(input => t.p) f', 'snowflake').includes('comma-join'));
  assert.ok(ids4('select a from t, u').includes('comma-join'), 'real comma joins are still caught');
  assert.ok(!ids4('select g, sum(x) total from t group by g having total > 0').includes('having-no-agg'));
  assert.ok(ids4('select g from t group by g having g > 0').includes('having-no-agg'));
});

