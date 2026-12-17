/* SQL Formatter — tokenizer, tree builder, clause splitter, formatter, minifier, highlighter.
   Pure functions, no DOM. Exposed as SQLF.* (browser global or globalThis in tests). */
(function (root) {
  var S = root.SQLF = root.SQLF || {};

  /* ───────────── dialects ───────────── */
  var DIALECTS = {
    standard:  { name: 'Standard SQL', backtick: true,  hash: false, slash: false, bracket: false, dollar: true,  bslash: false, triple: false },
    bigquery:  { name: 'BigQuery',     backtick: true,  hash: true,  slash: false, bracket: false, dollar: false, bslash: true,  triple: true  },
    postgres:  { name: 'PostgreSQL',   backtick: false, hash: false, slash: false, bracket: false, dollar: true,  bslash: false, triple: false },
    mysql:     { name: 'MySQL',        backtick: true,  hash: true,  slash: false, bracket: false, dollar: false, bslash: true,  triple: false },
    snowflake: { name: 'Snowflake',    backtick: false, hash: false, slash: true,  bracket: false, dollar: true,  bslash: true,  triple: false },
    tsql:      { name: 'SQL Server',   backtick: false, hash: false, slash: false, bracket: true,  dollar: false, bslash: false, triple: false },
    sqlite:    { name: 'SQLite',       backtick: true,  hash: false, slash: false, bracket: true,  dollar: false, bslash: false, triple: false }
  };
  S.DIALECTS = DIALECTS;

  /* ───────────── vocabulary ───────────── */
  function set(s) { var o = {}; s.split(/\s+/).forEach(function (w) { if (w) o[w] = 1; }); return o; }
  /* words that are always keywords */
  var KEYWORDS = set('SELECT FROM WHERE GROUP BY ORDER HAVING LIMIT OFFSET UNION ALL INTERSECT EXCEPT MINUS DISTINCT AS ON USING JOIN INNER LEFT RIGHT FULL OUTER CROSS NATURAL LATERAL WITH RECURSIVE AND OR NOT IN IS NULL LIKE ILIKE RLIKE REGEXP SIMILAR BETWEEN EXISTS CASE WHEN THEN ELSE END ASC DESC NULLS INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE VIEW REPLACE IF DROP ALTER ADD PRIMARY FOREIGN REFERENCES CONSTRAINT UNIQUE DEFAULT TRUNCATE MERGE MATCHED OVER PARTITION UNBOUNDED PRECEDING FOLLOWING WINDOW QUALIFY FETCH TOP INTERVAL TRUE FALSE ESCAPE COLLATE ANY SOME CAST FILTER WITHIN RETURNING BEGIN COMMIT ROLLBACK DECLARE UNNEST PIVOT UNPIVOT TABLESAMPLE GRANT REVOKE MATERIALIZED NOLOCK ROLLUP CUBE GROUPING TEMP TEMPORARY SAFE_CAST TRY_CAST');
  /* ambiguous words: only keywords right after one of the listed words (otherwise they are probably column names) */
  var CTX_KW = {
    KEY: 'PRIMARY FOREIGN UNIQUE', ROW: 'CURRENT', ROWS: 'ORDER', RANGE: 'ORDER', GROUPS: 'ORDER', FIRST: 'NULLS FETCH', LAST: 'NULLS', NEXT: 'FETCH', ONLY: 'ROWS ROW',
    ZONE: 'TIME', TIME: 'AT', AT: 'DATE', COLUMN: 'ADD DROP ALTER RENAME', INDEX: 'CREATE UNIQUE DROP', SCHEMA: 'CREATE DROP ALTER', DATABASE: 'CREATE DROP ALTER',
    FUNCTION: 'CREATE REPLACE DROP TEMP TEMPORARY', PROCEDURE: 'CREATE REPLACE DROP', CHECK: 'CONSTRAINT', EXCLUDE: 'CURRENT', OPTIONS: 'AS', CLUSTER: 'PARTITION', FOR: 'FETCH UPDATE',
    RETURNS: '', ACTION: 'NO', CASCADE: 'DELETE UPDATE', RESTRICT: 'DELETE UPDATE', TRIGGER: 'CREATE DROP'
  };
  Object.keys(CTX_KW).forEach(function (k) { CTX_KW[k] = set(CTX_KW[k]); });
  var FUNCS = set('COUNT SUM AVG MIN MAX COALESCE NULLIF IFNULL NVL NVL2 IF IIF ISNULL CONVERT ROW_NUMBER RANK DENSE_RANK NTILE LAG LEAD FIRST_VALUE LAST_VALUE NTH_VALUE PERCENT_RANK CUME_DIST PERCENTILE_CONT PERCENTILE_DISC MEDIAN LOWER UPPER TRIM LTRIM RTRIM LENGTH LEN CHAR_LENGTH SUBSTR SUBSTRING CONCAT CONCAT_WS REPLACE SPLIT SPLIT_PART STRPOS POSITION INSTR LEFT RIGHT LPAD RPAD REPEAT REVERSE INITCAP ROUND FLOOR CEIL CEILING ABS MOD POWER POW SQRT LOG LOG10 LN EXP SIGN GREATEST LEAST TRUNC DATE_TRUNC DATE_ADD DATE_SUB DATE_DIFF DATEDIFF DATEADD DATEPART DATENAME TIMESTAMP_TRUNC TIMESTAMP_ADD TIMESTAMP_SUB TIMESTAMP_DIFF DATETIME_TRUNC EXTRACT NOW GETDATE SYSDATE CURRENT_DATE CURRENT_TIMESTAMP CURRENT_TIME LOCALTIMESTAMP DATE TIMESTAMP DATETIME TIME TO_DATE TO_CHAR TO_NUMBER TO_TIMESTAMP FORMAT_DATE FORMAT_TIMESTAMP PARSE_DATE PARSE_TIMESTAMP STRING_AGG ARRAY_AGG LISTAGG GROUP_CONCAT ARRAY_LENGTH ARRAY_TO_STRING ARRAY_CONTAINS JSON_EXTRACT JSON_EXTRACT_SCALAR JSON_VALUE JSON_QUERY JSON_OBJECT JSON_ARRAY PARSE_JSON TO_JSON_STRING APPROX_COUNT_DISTINCT APPROX_QUANTILES COUNTIF COUNT_IF SUM_IF SUMIF AVG_IF SAFE_DIVIDE GENERATE_ARRAY GENERATE_SERIES GENERATE_DATE_ARRAY REGEXP_REPLACE REGEXP_EXTRACT REGEXP_CONTAINS REGEXP_MATCHES REGEXP_LIKE FARM_FINGERPRINT MD5 SHA256 SHA1 HASH GENERATE_UUID RAND RANDOM ANY_VALUE LOGICAL_AND LOGICAL_OR BOOL_AND BOOL_OR BIT_AND BIT_OR STDDEV STDDEV_POP STDDEV_SAMP VARIANCE VAR_POP VAR_SAMP CORR COVAR_POP MODE LAST_DAY EOMONTH ADD_MONTHS MONTHS_BETWEEN DAYOFWEEK DAYOFMONTH WEEKOFYEAR YEAR MONTH DAY HOUR MINUTE SECOND QUARTER WEEK TYPEOF FLATTEN OBJECT_CONSTRUCT ARRAY_SIZE ARRAYS_OVERLAP ST_DISTANCE ST_GEOGPOINT SAFE_OFFSET OFFSET ORDINAL SAFE_ORDINAL');
  var TYPES = set('INT INTEGER BIGINT SMALLINT TINYINT INT64 FLOAT FLOAT64 DOUBLE REAL NUMERIC DECIMAL BIGNUMERIC NUMBER BOOL BOOLEAN STRING TEXT VARCHAR NVARCHAR CHAR NCHAR BYTES BYTEA BLOB CLOB DATE DATETIME TIMESTAMP TIMESTAMPTZ TIME JSON JSONB UUID VARIANT OBJECT ARRAY STRUCT GEOGRAPHY INTERVAL SERIAL BIGSERIAL MONEY');
  /* words that keep a space before "(" instead of behaving like a function name */
  var SPACE_PAREN = set('IN AS ON USING OVER EXISTS AND OR NOT WHEN THEN ELSE BETWEEN WHERE FROM JOIN SELECT VALUES UNION ALL ANY SOME CASE LIKE ILIKE IS SET RETURNS FILTER WITHIN GROUP BY HAVING QUALIFY ORDER LIMIT INTO TABLE PARTITION IF EXCEPT INTERSECT WINDOW RECURSIVE MATERIALIZED LATERAL CROSS APPLY TOP INSERT UPDATE DELETE MERGE WITH DISTINCT WHILE');
  var BARE_FUNCS = set('CURRENT_DATE CURRENT_TIMESTAMP CURRENT_TIME CURRENT_USER LOCALTIMESTAMP LOCALTIME SYSDATE SESSION_USER');
  var UNITS = set('YEAR QUARTER MONTH WEEK DAY HOUR MINUTE SECOND MILLISECOND MICROSECOND DAYOFWEEK DAYOFYEAR ISOWEEK ISOYEAR EPOCH');
  var AGGS = set('COUNT SUM AVG MIN MAX STRING_AGG ARRAY_AGG LISTAGG GROUP_CONCAT COUNTIF COUNT_IF SUM_IF SUMIF AVG_IF ANY_VALUE LOGICAL_AND LOGICAL_OR BOOL_AND BOOL_OR BIT_AND BIT_OR STDDEV STDDEV_POP STDDEV_SAMP VARIANCE VAR_POP VAR_SAMP CORR COVAR_POP MEDIAN MODE APPROX_COUNT_DISTINCT APPROX_QUANTILES PERCENTILE_CONT PERCENTILE_DISC OBJECT_AGG');
  S.KEYWORDS = KEYWORDS; S.FUNCS = FUNCS; S.AGGS = AGGS; S.TYPES = TYPES;

  /* ───────────── tokenizer ─────────────
     token: { t: 'word'|'qid'|'str'|'num'|'op'|'punct'|'lc'|'bc'|'param'|'tpl', v, u (upper), s, e, nl (newline before) } */
  var OPS3 = ['<=>', '->>', '#>>', '!~*'];
  var OPS2 = ['<>', '!=', '<=', '>=', '||', '::', '->', '=>', ':=', '<<', '>>', '#>', '@>', '<@', '&&', '!~', '~*', '=='];
  function isWordCh(c) { return /[A-Za-z0-9_$\u0080-￿]/.test(c); }
  function tokenize(sql, dialectId) {
    var d = DIALECTS[dialectId] || DIALECTS.standard, toks = [], warns = [], i = 0, n = sql.length, nl = false;
    function push(t, s, e) {
      var v = sql.slice(s, e), tk = { t: t, v: v, s: s, e: e, nl: nl };
      if (t === 'word') tk.u = v.toUpperCase();
      toks.push(tk); nl = false; return tk;
    }
    function lastSig() { for (var j = toks.length - 1; j >= 0; j--) if (toks[j].t !== 'lc' && toks[j].t !== 'bc') return toks[j]; return null; }
    while (i < n) {
      var c = sql[i], c2 = sql[i + 1], s = i;
      if (c === '\n') { nl = true; i++; continue; }
      if (/\s/.test(c)) { i++; continue; }
      if (c === '-' && c2 === '-') { while (i < n && sql[i] !== '\n') i++; push('lc', s, i); continue; }
      if ((c === '#' && d.hash) || (c === '/' && c2 === '/' && d.slash)) { while (i < n && sql[i] !== '\n') i++; push('lc', s, i); continue; }
      if (c === '/' && c2 === '*') {
        var end = sql.indexOf('*/', i + 2);
        if (end < 0) { warns.push('Unterminated /* comment at position ' + s); i = n; } else i = end + 2;
        push('bc', s, i); continue;
      }
      /* dbt / jinja tags: {{ ... }}  {% ... %}  {# ... #} */
      if (c === '{' && (c2 === '{' || c2 === '%' || c2 === '#')) {
        var closeTag = c2 === '{' ? '}}' : c2 + '}', te = sql.indexOf(closeTag, i + 2);
        if (te > 0) { i = te + 2; push(c2 === '#' ? 'bc' : 'tpl', s, i); continue; }
      }
      if (c === "'" || (c === '"' && (dialectId === 'bigquery' || dialectId === 'mysql' || dialectId === 'snowflake'))) {
        i = readString(sql, i, c, d, warns, s); push('str', s, i); continue;
      }
      if (c === '"') { i = readQuoted(sql, i, '"', warns, s); push('qid', s, i); continue; }
      if (c === '`' && d.backtick) { i = readQuoted(sql, i, '`', warns, s); push('qid', s, i); continue; }
      if (c === '[' && d.bracket) {
        var be = sql.indexOf(']', i + 1);
        if (be > 0 && sql.slice(i, be).indexOf('\n') < 0) { i = be + 1; push('qid', s, i); continue; }
      }
      if (c === '$' && d.dollar) {
        var m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i, i + 40));
        if (m) {
          var close2 = sql.indexOf(m[0], i + m[0].length);
          if (close2 < 0) { warns.push('Unterminated $$ string at position ' + s); i = n; } else i = close2 + m[0].length;
          push('str', s, i); continue;
        }
      }
      if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(c2 || ''))) {
        var nm = /^(0[xX][0-9A-Fa-f]+|(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?)/.exec(sql.slice(i, i + 64));
        i += nm[0].length;
        if (i < n && /[A-Za-z_]/.test(sql[i])) { while (i < n && isWordCh(sql[i])) i++; push('word', s, i); continue; }
        push('num', s, i); continue;
      }
      if (/[A-Za-z_\u0080-￿]/.test(c) || (c === '#' && dialectId === 'tsql' && /[A-Za-z_#]/.test(c2 || ''))) {
        i++; while (i < n && isWordCh(sql[i])) i++;
        var w = sql.slice(s, i);
        if (sql[i] === "'" && /^(r|b|rb|br|e|n|x|u&|f)$/i.test(w)) { i = readString(sql, i, "'", /^r/i.test(w) ? { bslash: false, triple: d.triple } : d, warns, s); push('str', s, i); continue; }
        push('word', s, i); continue;
      }
      if ((c === '@' && /[A-Za-z_@]/.test(c2 || '')) || (c === '$' && /[0-9]/.test(c2 || ''))) {
        i++; if (sql[i] === '@') i++;
        while (i < n && isWordCh(sql[i])) i++;
        push('param', s, i); continue;
      }
      if (c === ':' && /[A-Za-z_]/.test(c2 || '') && sql[i - 1] !== ':') {
        var prev = lastSig();
        var wordish = prev && (prev.t === 'word' || prev.t === 'qid' || prev.v === ')' || prev.v === ']');
        if (!wordish) { i++; while (i < n && isWordCh(sql[i])) i++; push('param', s, i); continue; }
      }
      if (c === '?') { i++; push('param', s, i); continue; }
      var t3 = sql.substr(i, 3), t2 = sql.substr(i, 2);
      if (OPS3.indexOf(t3) >= 0) { i += 3; push('op', s, i); continue; }
      if (OPS2.indexOf(t2) >= 0) { i += 2; push('op', s, i); continue; }
      if ('(),;.[]:'.indexOf(c) >= 0) { i++; push('punct', s, i); continue; }
      i++; push('op', s, i);
    }
    return { tokens: toks, warnings: warns };
  }
  function readString(sql, i, q, d, warns, start) {
    var n = sql.length; start = start == null ? i : start;
    if (d.triple && sql.substr(i, 3) === q + q + q) {
      var e = sql.indexOf(q + q + q, i + 3);
      if (e < 0) { warns.push('Unterminated string at position ' + start); return n; }
      return e + 3;
    }
    i++;
    while (i < n) {
      var c = sql[i];
      if (d.bslash && c === '\\') { i += 2; continue; }
      if (c === q) { if (sql[i + 1] === q) { i += 2; continue; } return i + 1; }
      i++;
    }
    warns.push('Unterminated string at position ' + start); return n;
  }
  function readQuoted(sql, i, q, warns, start) {
    var n = sql.length; start = start == null ? i : start; i++;
    while (i < n) {
      if (sql[i] === q) { if (sql[i + 1] === q) { i += 2; continue; } return i + 1; }
      i++;
    }
    warns.push('Unterminated quoted identifier at position ' + start); return n;
  }
  S.tokenize = tokenize;

  /* ───────────── tree ─────────────
     leaf token | {k:'group', open:'('|'[', items} | {k:'case', items} */
  function buildTree(tokens, warns) {
    var root = { items: [] }, stack = [root];
    function cur() { return stack[stack.length - 1]; }
    function closeGroup(tk, open) {
      for (var j = stack.length - 1; j > 0; j--) {
        if (stack[j].k === 'group' && stack[j].open === open) {
          while (stack.length - 1 > j) { var x = stack.pop(); x.unclosed = true; warns.push(x.k === 'case' ? 'CASE without END at position ' + x.s : 'Missing closing bracket for the "' + x.open + '" at position ' + x.s); }
          var g = stack.pop(); g.e = tk.e; return true;
        }
      }
      return false;
    }
    for (var i = 0; i < tokens.length; i++) {
      var tk = tokens[i];
      if (tk.t === 'punct' && (tk.v === '(' || tk.v === '[')) { var g = { k: 'group', open: tk.v, close: tk.v === '(' ? ')' : ']', items: [], s: tk.s, nl: tk.nl }; cur().items.push(g); stack.push(g); continue; }
      if (tk.t === 'punct' && (tk.v === ')' || tk.v === ']')) {
        if (!closeGroup(tk, tk.v === ')' ? '(' : '[')) { warns.push('Unmatched "' + tk.v + '" at position ' + tk.s); cur().items.push(tk); }
        continue;
      }
      if (tk.t === 'word' && tk.u === 'CASE') { var cs = { k: 'case', items: [], s: tk.s, nl: tk.nl }; cur().items.push(cs); stack.push(cs); continue; }
      if (tk.t === 'word' && tk.u === 'END' && cur().k === 'case') { var cc = stack.pop(); cc.e = tk.e; cc.closed = true; continue; }
      cur().items.push(tk);
    }
    while (stack.length > 1) {
      var o = stack.pop(); o.unclosed = true;
      warns.push(o.k === 'case' ? 'CASE without END at position ' + o.s : 'Missing closing bracket for the "' + o.open + '" at position ' + o.s);
    }
    return root.items;
  }
  S.buildTree = buildTree;

  function isWd(x, u) { return !!(x && x.t === 'word' && (u === undefined || x.u === u)); }
  function isPu(x, v) { return !!(x && x.t === 'punct' && x.v === v); }
  function isParen(x) { return !!(x && x.k === 'group' && x.open === '('); }
  function startsQuery(g) { if (!isParen(g)) return false; var f = g.items[0]; return !!(f && f.t === 'word' && (f.u === 'SELECT' || f.u === 'WITH')); }
  S.startsQuery = startsQuery; S.isParen = isParen;

  /* ───────────── clause splitting ───────────── */
  var JOIN_MODS = set('INNER LEFT RIGHT FULL OUTER CROSS NATURAL SEMI ANTI ASOF LATERAL STRAIGHT_JOIN');
  var SET_OPS = set('UNION INTERSECT EXCEPT MINUS');
  /* → [{kw, words:[tokens], body:[items], setop?, endsAs?}] */
  function splitClauses(items) {
    var out = [], cur = null, n = items.length, i = 0, inMerge = false, inDelete = false;
    function start(kw, words) { cur = { kw: kw, words: words, body: [] }; out.push(cur); if (kw === 'MERGE') inMerge = true; if (kw === 'DELETE') inDelete = true; return cur; }
    function nw(j) { var x = items[j]; return x && x.t === 'word' ? x.u : null; }
    function stmtStart() { return !cur || !cur.kw || cur.kw === 'WITH' || cur.kw === 'TPL' || cur.setop; }
    while (i < n) {
      var it = items[i];
      if (it.t === 'punct' && it.v === ',' && cur && cur.kw === 'JOIN' && cur.body.length) { start('COMMA', []).comma = true; i++; continue; }
      /* jinja statement tags ({% if %} … {% endif %}) sit on their own line, like a clause */
      if (it.t === 'tpl' && /^\{%/.test(it.v)) { start('TPL', [it]); i++; continue; }
      if (it.t !== 'word') { if (!cur) start('', []); cur.body.push(it); i++; continue; }
      var u = it.u, prev = i > 0 ? items[i - 1] : null, ok = true;
      if (u === 'WITH' && (!cur || cur.setop || (!cur.kw && !cur.body.length))) { var ww = [it]; if (nw(i + 1) === 'RECURSIVE') ww.push(items[++i]); start('WITH', ww); }
      else if (u === 'SELECT') start('SELECT', [it]);
      else if (u === 'FROM' && cur && cur.kw === 'DELETE' && !cur.body.length) cur.words.push(it);
      else if (u === 'FROM' && !(isWd(prev, 'DISTINCT') && i > 1 && (isWd(items[i - 2], 'IS') || isWd(items[i - 2], 'NOT')))) start('FROM', [it]);
      else if (u === 'WHERE') start('WHERE', [it]);
      else if (u === 'HAVING') start('HAVING', [it]);
      else if (u === 'QUALIFY') start('QUALIFY', [it]);
      else if (u === 'WINDOW' && cur && (cur.kw === 'FROM' || cur.kw === 'WHERE' || cur.kw === 'GROUP BY' || cur.kw === 'HAVING')) start('WINDOW', [it]);
      else if (u === 'GROUP' && nw(i + 1) === 'BY') { start('GROUP BY', [it, items[i + 1]]); i++; }
      else if (u === 'ORDER' && nw(i + 1) === 'BY') { start('ORDER BY', [it, items[i + 1]]); i++; }
      else if (u === 'LIMIT') start('LIMIT', [it]);
      else if (u === 'OFFSET' && cur && !(items[i + 1] && items[i + 1].k === 'group')) start('OFFSET', [it]);
      else if (u === 'FETCH' && (nw(i + 1) === 'FIRST' || nw(i + 1) === 'NEXT')) start('FETCH', [it]);
      else if (u === 'RETURNING') start('RETURNING', [it]);
      else if (SET_OPS[u] && !(u === 'EXCEPT' && prev && prev.t === 'op' && prev.v === '*')) {
        var sw = [it]; if (nw(i + 1) === 'ALL' || nw(i + 1) === 'DISTINCT') sw.push(items[++i]);
        start(u, sw).setop = true;
      }
      else if ((u === 'INSERT' || (u === 'REPLACE' && nw(i + 1) === 'INTO')) && stmtStart()) {
        var iw = [it]; if (nw(i + 1) === 'INTO' || nw(i + 1) === 'OVERWRITE') iw.push(items[++i]);
        else if (nw(i + 1) === 'OR' && items[i + 2]) { iw.push(items[++i], items[++i]); if (nw(i + 1) === 'INTO') iw.push(items[++i]); }
        start('INSERT', iw);
      }
      else if (u === 'VALUES' && (!cur || cur.kw !== 'SELECT')) start('VALUES', [it]);
      else if (u === 'UPDATE' && stmtStart()) start('UPDATE', [it]);
      else if (u === 'SET' && cur && (cur.kw === 'UPDATE' || cur.kw === 'WHEN')) start('SET', [it]);
      else if (u === 'DELETE' && stmtStart()) start('DELETE', [it]);
      else if (u === 'MERGE' && stmtStart()) { var mw = [it]; if (nw(i + 1) === 'INTO') mw.push(items[++i]); start('MERGE', mw); }
      else if (u === 'USING' && cur && ((cur.kw === 'MERGE') || (inDelete && cur.kw === 'DELETE'))) start('USING', [it]);
      else if (u === 'ON' && inMerge && cur && cur.kw === 'USING') start('ON', [it]);
      else if (u === 'WHEN' && inMerge && cur && cur.kw !== 'SELECT') start('WHEN', [it]);
      else if ((u === 'CREATE' || u === 'ALTER' || u === 'DROP' || u === 'TRUNCATE') && (!cur || !cur.kw)) start(u, [it]);
      else if (u === 'AS' && cur && cur.kw === 'CREATE' && (nw(i + 1) === 'SELECT' || nw(i + 1) === 'WITH' || startsQuery(items[i + 1]))) { cur.body.push(it); cur.endsAs = true; }
      else if (JOIN_MODS[u] || u === 'JOIN') {
        var j = i, jw = [];
        while (items[j] && items[j].t === 'word' && JOIN_MODS[items[j].u]) { jw.push(items[j]); j++; }
        if (isWd(items[j], 'JOIN')) { jw.push(items[j]); start('JOIN', jw); i = j; }
        else if ((u === 'CROSS' || u === 'OUTER') && nw(i + 1) === 'APPLY') { start('JOIN', [it, items[i + 1]]); i++; }
        else ok = false;
      }
      else ok = false;
      if (!ok) { if (!cur) start('', []); cur.body.push(it); }
      i++;
    }
    return out;
  }
  S.splitClauses = splitClauses;

  function splitCommas(items) {
    var parts = [[]], depth = 0;
    items.forEach(function (it, i) {
      if (it.t === 'op' && it.v === '<' && genericOpen(items, i)) depth++;
      else if (it.t === 'op' && (it.v === '>' || it.v === '>>') && depth > 0) depth = Math.max(0, depth - it.v.length);
      if (isPu(it, ',') && depth === 0) parts.push([]); else parts[parts.length - 1].push(it);
    });
    return parts.filter(function (p) { return p.length; });
  }
  S.splitCommas = splitCommas;
  /* split on top-level AND / OR (BETWEEN x AND y keeps its AND) → [{op, items}] */
  function splitBool(items) {
    var res = [], cur = [], between = 0, op = '';
    items.forEach(function (it) {
      if (isWd(it, 'BETWEEN')) { between++; cur.push(it); return; }
      if (isWd(it, 'AND') || isWd(it, 'OR')) {
        if (it.u === 'AND' && between > 0) { between--; cur.push(it); return; }
        if (!cur.length && op) { cur.push(it); return; }
        if (cur.length) res.push({ op: op, items: cur });
        cur = []; op = it.u; return;
      }
      cur.push(it);
    });
    if (cur.length || op) res.push({ op: op, items: cur });
    return res;
  }
  S.splitBool = splitBool;

  /* ───────────── formatter ───────────── */
  function Formatter(o) {
    o = o || {};
    this.o = {
      dialect: o.dialect || 'standard', kwCase: o.kwCase || 'upper',
      indent: o.indent === 'tab' ? '\t' : new Array((+o.indent || 4) + 1).join(' '),
      leading: o.commas === 'leading', width: +o.width || 80,
      explicitAs: !!o.explicitAs, cteGap: !!o.cteGap
    };
    this.spParen = false; this.ddl = false;
  }
  var P = Formatter.prototype;
  function endsLC(items) { var l = items[items.length - 1]; return !!(l && l.t === 'lc'); }
  function hasLC(items) { return items.some(function (x) { return x.t === 'lc'; }); }
  /* comments that follow each other: a line comment always ends its line, so whatever comes next starts a new one */
  function joinComments(list, nlPrefix) {
    var out = '';
    list.forEach(function (c, i) { if (i) out += list[i - 1].t === 'lc' ? '\n' + nlPrefix : ' '; out += c.v.replace(/\s+$/, ''); });
    return out;
  }
  var TABW = 4;
  P.len = function (s) { return s.indexOf('\t') < 0 ? s.length : s.replace(/\t/g, new Array(TABW + 1).join(' ')).length; };
  P.ind = function (n) { var s = ''; for (var i = 0; i < n; i++) s += this.o.indent; return s; };
  P.cw = function (w) { var c = this.o.kwCase; return c === 'preserve' ? w : (c === 'upper' ? w.toUpperCase() : w.toLowerCase()); };
  /* keyword text for a clause word token */
  P.kw = function (tk) { return this.cw(tk.t === 'word' ? tk.v : tk.v); };

  function colOf(out, col, f) { var k = out.lastIndexOf('\n'); return k < 0 ? col + f.len(out) : f.len(out.slice(k + 1)); }

  /* text for a leaf token given neighbours; decides keyword casing */
  P.word = function (tk, prev, next, parentFn, inGen) {
    if (tk.t !== 'word' || this.o.kwCase === 'preserve') return tk.v;
    var u = tk.u;
    if (prev && prev.t === 'punct' && prev.v === '.') return tk.v;
    var nextParen = isParen(next), kwLike = false;
    if (KEYWORDS[u] || BARE_FUNCS[u]) kwLike = true;
    else if (u === 'CURRENT' && next && isWd(next, 'ROW')) kwLike = true;
    else if (CTX_KW[u]) {
      var p = prev && prev.t === 'word' ? prev.u : '';
      kwLike = !!CTX_KW[u][p] || ((u === 'ROWS' || u === 'RANGE' || u === 'GROUPS') && next && next.t === 'word' && /^(BETWEEN|UNBOUNDED|CURRENT)$/.test(next.u)) || (u === 'AT' && next && isWd(next, 'TIME'));
    }
    else if (UNITS[u] && !nextParen && ((prev && (prev.t === 'num' || prev.t === 'str')) || (/^(EXTRACT|DATE_TRUNC|TIMESTAMP_TRUNC|DATETIME_TRUNC|DATE_DIFF|DATEDIFF|DATE_ADD|DATE_SUB|DATEADD|TIMESTAMP_ADD|TIMESTAMP_SUB|TIMESTAMP_DIFF|DATEPART|DATENAME|LAST_DAY)$/.test(parentFn || '') && (!prev || (prev.t === 'punct' && prev.v === ','))))) kwLike = true;
    else if (FUNCS[u] && nextParen) kwLike = true;
    else if (TYPES[u]) {
      kwLike = (prev && prev.t === 'op' && prev.v === '::') || nextParen ||
        (prev && isWd(prev, 'AS') && /^(CAST|SAFE_CAST|TRY_CAST)$/.test(parentFn || '')) || this.ddl || (inGen && prev && !(prev.t === 'punct' && prev.v === '.') && !(prev.t === 'op' && prev.v === '<')) || (inGen && prev && prev.t === 'op' && prev.v === '<') ||
        ((u === 'DATE' || u === 'TIMESTAMP' || u === 'TIME' || u === 'DATETIME' || u === 'INTERVAL') && next && next.t === 'str') ||
        ((u === 'ARRAY' || u === 'STRUCT') && next && ((next.t === 'op' && next.v === '<') || (next.k === 'group' && next.open === '[')));
    }
    if (!kwLike) return tk.v;
    return this.cw(u);
  };

  var UNARY_PREV_KW = set('SELECT WHEN THEN ELSE AND OR NOT BETWEEN IN ON WHERE HAVING BY LIMIT OFFSET SET RETURN DISTINCT ALL AS CASE USING QUALIFY');
  function isUnary(prev) {
    if (!prev) return true;
    if (prev.t === 'op') return true;
    if (prev.t === 'punct' && (prev.v === ',' || prev.v === ':')) return true;
    if (prev.t === 'word' && UNARY_PREV_KW[prev.u]) return true;
    return false;
  }
  function genericOpen(items, idx) { var p = items[idx - 1]; return !!(p && p.t === 'word' && /^(ARRAY|STRUCT|MAP|RANGE)$/.test(p.u)); }
  function genericDepth(items, idx) {
    var d = 0;
    for (var j = 0; j < idx; j++) { var t = items[j]; if (t.t === 'op' && t.v === '<' && genericOpen(items, j)) d++; else if (t.t === 'op' && (t.v === '>' || t.v === '>>') && d > 0) d = Math.max(0, d - t.v.length); }
    return d;
  }
  /* space between prev and tk? `items`/`idx` give access to the sequence for generics */
  P.sp = function (items, idx) {
    var tk = items[idx], prev = items[idx - 1], prev2 = items[idx - 2];
    if (!prev) return false;
    if (tk.t === 'lc' || tk.t === 'bc') return true;
    if (tk.t === 'punct' && (tk.v === ',' || tk.v === ';' || tk.v === '.' || tk.v === ':')) return false;
    if (prev.t === 'punct' && (prev.v === '.' || prev.v === ':')) return false;
    if (tk.t === 'op' && tk.v === '::') return false;
    if (prev.t === 'op' && prev.v === '::') return false;
    /* ARRAY<STRUCT<a INT64>> generics */
    if (tk.t === 'op' && tk.v === '<' && genericOpen(items, idx)) return false;
    if (prev.t === 'op' && prev.v === '<' && genericOpen(items, idx - 1)) return false;
    if (tk.t === 'op' && (tk.v === '>' || tk.v === '>>') && genericDepth(items, idx) > 0) return false;
    if (tk.k === 'group') {
      if (tk.open === '[') return !((prev.t === 'op' && (prev.v === '>' || prev.v === '>>') && genericDepth(items, idx - 1) > 0) || prev.t === 'word' ? !SPACE_PAREN[prev.u] && !UNARY_PREV_KW[prev.u] : (prev.t === 'qid' || prev.t === 'param' || prev.k === 'group' || (prev.t === 'punct' && prev.v === '.')));
      if (this.spParen) return true;
      if (prev.t === 'word' && !SPACE_PAREN[prev.u]) return false;
      if (prev.t === 'punct' && prev.v === '.') return false;
      return true;
    }
    if (prev.t === 'op' && tk.t === 'op') return true; /* never glue operators: '- -1' must not become the comment '--1' */
    if (prev.t === 'op' && (prev.v === '-' || prev.v === '+' || prev.v === '~' || prev.v === '!') && isUnary(prev2)) return false;
    return true;
  };

  /* single-line text, or null when the content cannot (or should not) stay on one line */
  P.inline = function (items, parentFn) {
    var out = '';
    for (var i = 0; i < items.length; i++) {
      var it = items[i], nx = items[i + 1], txt, pv = items[i - 1];
      if (it.t === 'lc') { if (this.flat) continue; return null; }
      if (it.t === 'bc') { if (this.flat) continue; if (it.v.indexOf('\n') >= 0) return null; txt = it.v; }
      else if (it.k === 'group') {
        var inner, fnName = pv && pv.t === 'word' ? pv.u : '';
        if (startsQuery(it)) { inner = this.inlineQuery(it.items); if (inner === null || (!this.flat && inner.length > 48)) return null; }
        else inner = this.inline(it.items, fnName);
        if (inner === null) return null;
        txt = it.open + inner + (it.unclosed ? '' : it.close);
      } else if (it.k === 'case') { txt = this.inlineCase(it); if (txt === null) return null; }
      else if (it.t === 'word') txt = this.word(it, pv, nx, parentFn, genericDepth(items, i) > 0);
      else txt = it.v;
      out += (out && this.sp(items, i) ? ' ' : '') + txt;
    }
    return out;
  };
  P.inlineCase = function (cs) {
    var body = this.inline(cs.items);
    if (body === null) return null;
    return this.cw('CASE') + (body ? ' ' + body : '') + (cs.closed ? ' ' + this.cw('END') : '');
  };
  P.inlineQuery = function (items) {
    var cl = splitClauses(items), out = [];
    for (var i = 0; i < cl.length; i++) {
      var c = cl[i];
      if (!this.flat && (c.kw === 'JOIN' || c.setop || c.kw === 'WITH' || c.kw === '')) return null;
      var b = this.inline(c.body);
      if (b === null) return null;
      out.push(c.words.map(this.kw, this).join(' ') + (b ? ' ' + b : ''));
    }
    return out.join(' ');
  };
  /* one-line text; falls back to the multi-line path when comments force a break (never returns nothing) */
  P.one = function (items) { var t = this.inline(items); return t !== null ? t : this.expr(items, 0, 0); };
  P.withSp = function (fn) { var old = this.spParen; this.spParen = true; try { return fn.call(this); } finally { this.spParen = old; } };

  /* expression that may span lines; `col` = column where it starts, `ind` = indent level of continuation lines */
  P.expr = function (items, ind, col, ctx) {
    ctx = ctx || {};
    var single = this.inline(items, ctx.fn);
    var hasSub = ctx.from && items.some(function (x) { return startsQuery(x); });
    if (single !== null && !hasSub && col + this.len(single) <= this.o.width) return single;
    var out = '';
    for (var i = 0; i < items.length; i++) {
      var it = items[i], nx = items[i + 1], pv = items[i - 1], txt, lead = out ? this.sp(items, i) : false;
      if (it.t === 'lc') { out += (out ? ' ' : '') + it.v; if (i < items.length - 1) out += '\n' + this.ind(ind); continue; }
      if (it.t === 'bc') { txt = it.v; }
      else if (it.k === 'group') txt = this.group(it, ind, colOf(out, col, this) + (lead ? 1 : 0), { from: ctx.from, fn: pv && pv.t === 'word' ? pv.u : '' });
      else if (it.k === 'case') txt = this.caseBlock(it, ind, colOf(out, col, this) + (lead ? 1 : 0));
      else if (it.t === 'word') txt = this.word(it, pv, nx, ctx.fn, genericDepth(items, i) > 0);
      else txt = it.v;
      if (out.slice(-1) === '\n' || out.slice(-this.o.indent.length - 1) === '\n' + this.o.indent) lead = false;
      out += (lead ? ' ' : '') + txt;
    }
    return out;
  };

  /* bracketed group */
  P.group = function (g, ind, col, ctx) {
    ctx = ctx || {};
    if (g.open === '(' && startsQuery(g)) {
      var tiny = ctx.from ? null : this.inline([g]);
      if (tiny !== null && col + this.len(tiny) <= this.o.width) return tiny;
      return '(\n' + this.query(g.items, ind + 1) + (g.unclosed ? '' : '\n' + this.ind(ind) + ')');
    }
    var s = this.inline(g.items, ctx.fn);
    if (s !== null && col + 2 + this.len(s) <= this.o.width && !ctx.forceBreak) return g.open + s + (g.unclosed ? '' : g.close);
    var parts = splitCommas(g.items), body, self = this;
    if (isWindowSpec(g.items)) body = this.windowSpec(g.items, ind + 1);
    else if (parts.length > 6 && parts.every(function (p) { return p.length === 1 && p[0].t !== 'lc' && p[0].t !== 'bc' && !p[0].k; })) body = this.fill(parts, ind + 1);
    else if (parts.length > 1) body = this.list(parts, ind + 1, { fn: ctx.fn });
    else if (splitBool(g.items).length > 1) body = this.cond(g.items, ind + 1, true);
    else body = this.ind(ind + 1) + this.expr(g.items, ind + 1, this.len(this.ind(ind + 1)), { fn: ctx.fn });
    return g.open + '\n' + body + (g.unclosed ? '' : '\n' + this.ind(ind) + g.close);
  };
  function isWindowSpec(items) {
    var f = items[0];
    return !!(f && f.t === 'word' && (f.u === 'PARTITION' || f.u === 'ORDER' || f.u === 'ROWS' || f.u === 'RANGE' || f.u === 'GROUPS'));
  }
  P.windowSpec = function (items, ind) {
    var lines = [], cur = null, self = this;
    items.forEach(function (it, i) {
      var u = it.t === 'word' ? it.u : null, nx = items[i + 1];
      if ((u === 'PARTITION' || u === 'ORDER') && isWd(nx, 'BY')) { cur = [it]; lines.push(cur); return; }
      if (u === 'BY' && cur && cur.length === 1) { cur.push(it); return; }
      if ((u === 'ROWS' || u === 'RANGE' || u === 'GROUPS') && lines.length) { cur = [it]; lines.push(cur); return; }
      if (!cur) { cur = []; lines.push(cur); }
      cur.push(it);
    });
    return lines.map(function (l) { return self.ind(ind) + self.expr(l, ind, self.len(self.ind(ind))); }).join('\n');
  };

  /* CASE ... END */
  P.caseBlock = function (cs, ind, col) {
    var one = this.inlineCase(cs);
    if (one !== null && col + this.len(one) <= this.o.width && one.length <= 64) return one;
    var head = [], arms = [], cur = null;
    cs.items.forEach(function (it) {
      var u = it.t === 'word' ? it.u : null;
      if (u === 'WHEN') { cur = { kw: 'WHEN', cond: [], then: null }; arms.push(cur); return; }
      if (u === 'THEN' && cur && cur.kw === 'WHEN' && cur.then === null) { cur.then = []; return; }
      if (u === 'ELSE') { cur = { kw: 'ELSE', cond: [] }; arms.push(cur); return; }
      if (!cur) { head.push(it); return; }
      if (cur.then) cur.then.push(it); else cur.cond.push(it);
    });
    var self = this, base = this.ind(ind + 1), bl = this.len(base), lines = [];
    var first = this.cw('CASE') + (head.length ? ' ' + this.expr(head, ind, col + 5) : '');
    arms.forEach(function (a) {
      if (a.kw === 'ELSE') { lines.push(base + self.cw('ELSE') + ' ' + self.expr(a.cond, ind + 1, bl + 5)); return; }
      var w = self.cw('WHEN') + ' ' + self.condText(a.cond, ind + 1, bl + 5);
      if (a.then === null) { lines.push(base + w); return; }
      var t = self.cw('THEN') + ' ' + self.expr(a.then, ind + 1, bl + self.len(w) + 6);
      if (!hasLC(a.cond) && !hasLC(a.then) && w.indexOf('\n') < 0 && t.indexOf('\n') < 0 && bl + self.len(w) + 1 + self.len(t) <= self.o.width) lines.push(base + w + ' ' + t);
      else lines.push(base + w + '\n' + self.ind(ind + 2) + self.expr(a.then, ind + 2, self.len(self.ind(ind + 2)) + 5).replace(/^/, self.cw('THEN') + ' '));
    });
    return first + (lines.length ? '\n' + lines.join('\n') : '') + (cs.closed ? '\n' + this.ind(ind) + this.cw('END') : '');
  };
  /* condition after a keyword on the same line; breaks onto AND/OR lines when too long */
  P.condText = function (items, ind, col) {
    var s = this.inline(items);
    if (s !== null && col + this.len(s) <= this.o.width) return s;
    if (splitBool(items).length < 2) return this.expr(items, ind, col);
    return this.cond(items, ind, false, col);
  };

  /* WHERE / HAVING / ON conditions: first part inline after the keyword, AND/OR on their own lines at `ind`+1.
     leadIndent: every line (also the first) gets the indent, used inside brackets. */
  P.cond = function (items, ind, leadIndent, firstCol) {
    var parts = splitBool(items), self = this, lines = [], I = this.ind(leadIndent ? ind : ind + 1);
    parts.forEach(function (p, i) {
      var prefix = p.op ? self.cw(p.op) + ' ' : '';
      var startCol = (i === 0 && !leadIndent) ? (firstCol || 0) : self.len(I) + prefix.length;
      var e = self.expr(p.items, (leadIndent || i > 0) ? (leadIndent ? ind : ind + 1) : ind, startCol);
      lines.push(((i === 0 && !leadIndent) ? prefix + e : I + prefix + e).replace(/\s+$/, ''));
    });
    return lines.join('\n');
  };

  /* many short literals: wrap several per line */
  P.fill = function (parts, ind) {
    var I = this.ind(ind), lines = [], line = I, self = this;
    parts.forEach(function (p, i) {
      var t = self.word(p[0], null, null) + (i < parts.length - 1 ? ',' : '');
      if (line !== I && self.len(line) + 1 + t.length > self.o.width) { lines.push(line); line = I; }
      line += (line === I ? '' : ' ') + t;
    });
    lines.push(line);
    return lines.join('\n');
  };
  /* one item per line, comma-separated, comments kept next to their items */
  P.list = function (parts, ind, ctx) {
    var self = this, I = this.ind(ind), lead = this.o.leading, lines = [], trail = [];
    parts = parts.map(function (p) { return p.slice(); });
    var isC = function (t) { return t && (t.t === 'lc' || t.t === 'bc'); };
    /* comments that sit on the same line as the previous item's comma go with that item */
    for (var k = 1; k < parts.length; k++) {
      while (parts[k].length > 1 && isC(parts[k][0]) && !parts[k][0].nl) { (trail[k - 1] = trail[k - 1] || []).push(parts[k].shift()); }
    }
    var lastReal = -1;
    parts.forEach(function (p, idx) { if (!p.every(isC)) lastReal = idx; });
    parts.forEach(function (p, idx) {
      if (p.every(isC)) { lines.push(I + joinComments(p, I)); return; }
      var tail = [];
      while (p.length > 1 && isC(p[p.length - 1])) tail.unshift(p.pop());
      var before = [];
      while (p.length > 1 && isC(p[0])) before.push(p.shift());
      var pre = lead ? (idx === 0 ? '  ' : ', ') : '';
      var e = self.expr(p, ind, self.len(I) + pre.length, ctx);
      var comma = !lead && idx < lastReal ? ',' : '';
      before.forEach(function (c) { lines.push(I + c.v); });
      var cm = tail.filter(function (c) { return !c.nl; }).concat(trail[idx] || []);
      var line = I + pre + e + comma + (cm.length ? ' ' + joinComments(cm, I) : '');
      lines.push(line);
      tail.filter(function (c) { return c.nl; }).forEach(function (c) { lines.push(I + c.v); });
    });
    return lines.join('\n');
  };

  /* ---- statements ---- */
  P.query = function (items, ind) {
    var clauses = splitClauses(items), out = [], self = this, I = this.ind(ind), inWhen = false;
    for (var ci = 0; ci < clauses.length; ci++) {
      var c = clauses[ci], kwText = c.words.map(this.kw, this).join(' '), body = c.body, txt;
      var J = inWhen && (c.kw === 'SET' || c.kw === 'VALUES') ? this.ind(ind + 1) : I, ci1 = inWhen && J !== I ? ind + 1 : ind;
      var kcol = this.len(J) + kwText.length + 1;
      if (c.kw !== 'WHEN' && c.kw !== 'SET' && c.kw !== 'VALUES' && c.kw !== 'INSERT') inWhen = false;
      if (c.kw === 'WHEN') inWhen = true;
      if (c.kw === '') { out.push(I + this.expr(body, ind, this.len(I))); continue; }
      if (c.setop) { out.push('', I + kwText, ''); if (body.length) out.push(I + this.expr(body, ind, this.len(I))); continue; }
      switch (c.kw) {
        case 'WITH': txt = this.withClause(c, ind); break;
        case 'SELECT': txt = this.selectClause(c, kwText, ind); break;
        case 'FROM': case 'USING': case 'UPDATE': {
          var parts = splitCommas(body);
          if (parts.length <= 1) txt = I + kwText + (body.length ? ' ' + this.expr(body, ind, kcol, { from: true }) : '');
          else txt = I + kwText + '\n' + this.list(parts, ind + 1, { from: true });
          break;
        }
        case 'JOIN': txt = this.joinClause(c, kwText, ind); break;
        case 'TPL': txt = I + c.words[0].v + (body.length ? '\n' + I + this.expr(body, ind, this.len(I)) : ''); break;
        case 'COMMA': txt = I + ', ' + this.expr(body, ind, this.len(I) + 2, { from: true }); break;
        case 'WHERE': case 'HAVING': case 'QUALIFY': case 'ON':
          txt = I + kwText + ' ' + this.cond(body, ind, false, kcol); break;
        case 'GROUP BY': case 'ORDER BY': {
          var gp = splitCommas(body), one = this.inline(body);
          if (one !== null && gp.length <= 4 && kcol + this.len(one) <= this.o.width) txt = I + kwText + ' ' + one;
          else txt = I + kwText + '\n' + this.list(gp, ind + 1);
          break;
        }
        case 'VALUES': case 'SET': {
          var rows = splitCommas(body);
          if (rows.length > 1) txt = J + kwText + '\n' + this.list(rows, ci1 + 1);
          else txt = J + kwText + ' ' + this.expr(body, ci1, kcol);
          break;
        }
        case 'INSERT': txt = I + kwText + (body.length ? ' ' + this.withSp(function () { return self.expr(body, ind, kcol); }) : ''); break;
        case 'CREATE': txt = this.createClause(c, kwText, ind); break;
        default: txt = I + kwText + (body.length ? ' ' + this.expr(body, ind, kcol) : '');
      }
      out.push(txt);
    }
    return out.join('\n');
  };

  /* "a b" → "a AS b" for column aliases (opt-in). Same detection rules as the explainer. */
  var UNIT_WORDS = set('YEAR QUARTER MONTH WEEK DAY HOUR MINUTE SECOND MILLISECOND MICROSECOND');
  function withAs(p) {
    var n = p.length; if (n < 2) return p;
    var last = p[n - 1], prev = p[n - 2];
    if (isWd(prev, 'AS')) return p;
    var lastOk = last.t === 'qid' || (last.t === 'word' && !KEYWORDS[last.u] && !(CTX_KW[last.u]) && !BARE_FUNCS[last.u]);
    if (!lastOk) return p;
    if (last.t === 'word' && UNIT_WORDS[last.u] && (prev.t === 'num' || prev.t === 'str')) return p;
    var prevOk = prev.k || prev.t === 'num' || prev.t === 'str' || prev.t === 'qid' || prev.t === 'param' || (prev.t === 'word' && !KEYWORDS[prev.u]);
    if (!prevOk || (prev.t === 'punct')) return p;
    var out = p.slice(0, n - 1); out.push({ t: 'word', v: 'AS', u: 'AS', s: last.s, e: last.s, nl: false }); out.push(last);
    return out;
  }
  P.selectClause = function (c, kwText, ind) {
    var I = this.ind(ind), body = c.body, mods = [], i = 0;
    while (i < body.length) {
      var t = body[i];
      if (isWd(t, 'DISTINCT') || isWd(t, 'ALL')) { mods.push(this.kw(t)); i++; continue; }
      if (isWd(t, 'TOP') && body[i + 1]) {
        var tp = [this.kw(t), this.one([body[i + 1]])]; i += 2;
        if (isWd(body[i], 'PERCENT')) { tp.push(this.kw(body[i])); i++; }
        if (isWd(body[i], 'WITH') && isWd(body[i + 1], 'TIES')) { tp.push(this.kw(body[i]), this.kw(body[i + 1])); i += 2; }
        mods.push(tp.join(' ')); continue;
      }
      if (isWd(t, 'AS') && (isWd(body[i + 1], 'STRUCT') || isWd(body[i + 1], 'VALUE'))) { mods.push(this.kw(t) + ' ' + this.kw(body[i + 1])); i += 2; continue; }
      break;
    }
    var rest = body.slice(i), head = I + kwText + (mods.length ? ' ' + mods.join(' ') : '');
    if (!rest.length) return head;
    var parts = splitCommas(rest);
    if (this.o.explicitAs) parts = parts.map(withAs);
    if (parts.length === 1 && !(rest[0] && (rest[0].t === 'lc'))) {
      var e = this.expr(parts[0], ind, this.len(head) + 1);
      if (e.indexOf('\n') < 0 && this.len(head) + 1 + this.len(e) <= this.o.width) return head + ' ' + e;
    }
    return head + '\n' + this.list(parts, ind + 1);
  };

  P.joinClause = function (c, kwText, ind) {
    var I = this.ind(ind), body = c.body, onIdx = -1;
    for (var i = 0; i < body.length; i++) if (isWd(body[i], 'ON') || (isWd(body[i], 'USING') && isParen(body[i + 1]))) { onIdx = i; break; }
    var src = onIdx < 0 ? body : body.slice(0, onIdx);
    var head = I + kwText + (src.length ? ' ' + this.expr(src, ind, this.len(I) + kwText.length + 1, { from: true }) : '');
    if (onIdx < 0) return head;
    var tail = body.slice(onIdx), kw = this.kw(tail[0]), cond = tail.slice(1), I1 = this.ind(ind + 1);
    if (tail[0].u === 'USING') return head + '\n' + I1 + kw + ' ' + this.expr(cond, ind + 1, this.len(I1) + kw.length + 1);
    var s = this.inline(cond), parts = splitBool(cond);
    if (s !== null && parts.length === 1 && !endsLC(src) && head.indexOf('\n') < 0 && this.len(head) + 2 + kw.length + this.len(s) <= this.o.width) return head + ' ' + kw + ' ' + s;
    return head + '\n' + I1 + kw + ' ' + this.cond(cond, ind, false, this.len(I1) + kw.length + 1);
  };

  P.withClause = function (c, ind) {
    var I = this.ind(ind), self = this, ctes = splitCommas(c.body), lines = [], lead = this.o.leading;
    var kwText = c.words.map(this.kw, this).join(' ');
    if (!ctes.length) return I + kwText;
    ctes.forEach(function (p, idx) {
      var gi = -1, last = idx === ctes.length - 1;
      for (var k = p.length - 1; k >= 0; k--) if (p[k].k === 'group') { gi = k; break; }
      var prefix = idx === 0 ? kwText + ' ' : (lead ? ', ' : '');
      if (gi < 0) { lines.push(I + prefix + self.one(p) + (lead || last ? '' : ',')); return; }
      var head = p.slice(0, gi), g = p[gi], after = p.slice(gi + 1);
      var headTxt = self.withSp(function () { return self.one(head); });
      var inner = startsQuery(g) ? self.query(g.items, ind + 1) : self.ind(ind + 1) + self.expr(g.items, ind + 1, self.len(self.ind(ind + 1)));
      lines.push(I + prefix + headTxt + (endsLC(head) ? '\n' + I : ' ') + g.open);
      lines.push(inner);
      lines.push((g.unclosed ? '' : I + g.close) + (lead || last ? '' : ',') + (after.length ? ' ' + self.one(after) : ''));
      if (self.o.cteGap && !last) lines.push('');
    });
    return lines.join('\n');
  };

  P.createClause = function (c, kwText, ind) {
    var I = this.ind(ind), body = c.body, self = this, kcol = this.len(I) + kwText.length + 1;
    if (c.endsAs) {
      var asI = body.length - 1;
      for (var q = body.length - 1; q >= 0; q--) if (isWd(body[q], 'AS')) { asI = q; break; }
      var head = body.slice(0, asI + 1), rest = body.slice(asI + 1);
      var h = I + kwText + ' ' + this.expr(head, ind, kcol);
      if (!rest.length) return h;
      if (rest.length === 1 && isParen(rest[0])) return h + (endsLC(head) ? '\n' + I : ' ') + this.group(rest[0], ind, this.len(h) + 1, { from: true });
      return h + '\n' + this.expr(rest, ind, this.len(I));
    }
    var gi = -1;
    for (var k = 0; k < body.length; k++) if (isParen(body[k]) && !startsQuery(body[k])) { gi = k; break; }
    var isTable = body.some(function (t) { return isWd(t, 'TABLE'); });
    if (gi >= 0 && isTable) {
      var pre = body.slice(0, gi), g = body[gi], post = body.slice(gi + 1);
      var cols = splitCommas(g.items), old = this.ddl;
      this.ddl = true;
      var listTxt = this.list(cols, ind + 1);
      this.ddl = old;
      return I + kwText + ' ' + this.one(pre) + (endsLC(pre) ? '\n' + I : ' ') + '(\n' + listTxt + (g.unclosed ? '' : '\n' + I + ')') + (post.length ? ' ' + this.one(post) : '');
    }
    return I + kwText + (body.length ? ' ' + this.expr(body, ind, kcol) : '');
  };

  /* ───────────── public API ───────────── */
  function splitStatements(tokens) {
    var stmts = [[]], depth = 0;
    tokens.forEach(function (t) {
      if (t.t === 'punct' && (t.v === '(' || t.v === '[')) depth++;
      if (t.t === 'punct' && (t.v === ')' || t.v === ']')) depth = Math.max(0, depth - 1);
      if (t.t === 'punct' && t.v === ';' && depth === 0) { stmts[stmts.length - 1].push(t); stmts.push([]); return; }
      stmts[stmts.length - 1].push(t);
    });
    return stmts.filter(function (s) { return s.length; });
  }
  S.splitStatements = splitStatements;

  function formatStatement(fmt, toks, warns) {
    var semi = toks.length && isPu(toks[toks.length - 1], ';') ? toks.pop() : null;
    var tail = [];
    while (semi && toks.length && (toks[toks.length - 1].t === 'lc' || toks[toks.length - 1].t === 'bc') && toks.some(function (t) { return t.t !== 'lc' && t.t !== 'bc'; })) tail.unshift(toks.pop());
    if (!semi && toks.length && toks.every(function (t) { return false; })) return '';
    var lead = [], k = 0;
    while (k < toks.length && (toks[k].t === 'lc' || toks[k].t === 'bc')) { lead.push(toks[k]); k++; }
    var body = toks.slice(k), items = buildTree(body, warns);
    var text = body.length ? fmt.query(items, 0) : '';
    var leadTxt = lead.map(function (c) { return c.v.replace(/\s+$/, ''); }).join('\n');
    var res = (leadTxt ? leadTxt + (text ? '\n' : '') : '') + text;
    if (semi) res += ';' + (tail.length ? ' ' + joinComments(tail, '') : '');
    if (semi && !body.length && !lead.length) return '';
    return res;
  }

  S.Formatter = Formatter;
  S.format = function (sql, opts) {
    opts = opts || {};
    var tk = tokenize(sql, opts.dialect), warns = tk.warnings.slice(), fmt = new Formatter(opts), outs = [];
    splitStatements(tk.tokens).forEach(function (st) {
      st = st.slice();
      /* a comment on the same line as the previous ";" stays on that line */
      var prevLine = outs.length ? outs[outs.length - 1].split('\n').pop() : '', pt = tokenize(prevLine, opts.dialect).tokens;
      if (outs.length && st.length && (st[0].t === 'lc' || st[0].t === 'bc') && !st[0].nl && !(pt.length && pt[pt.length - 1].t === 'lc') && st.every(function (t) { return t.t === 'lc' || t.t === 'bc'; })) {
        outs[outs.length - 1] += ' ' + st.shift().v.replace(/\s+$/, '');
        if (!st.length) return;
      }
      var t = formatStatement(fmt, st, warns); if (t) outs.push(t);
    });
    return { text: outs.join('\n\n'), warnings: warns, tokens: tk.tokens };
  };

  S.minify = function (sql, opts) {
    var tk = tokenize(sql, (opts || {}).dialect), out = '', prevTok = null;
    tk.tokens.forEach(function (t) {
      if (t.t === 'lc' || t.t === 'bc') return;
      var txt = t.v;
      if (out) {
        var l = out[out.length - 1], r = txt[0], sp = false;
        if (/[A-Za-z0-9_$@#\u0080-￿'"`\]]/.test(l) && /[A-Za-z0-9_$@#\u0080-￿'"`\[]/.test(r)) sp = true;
        if (prevTok && prevTok.t === 'op' && t.t === 'op' && /[-+<>=!|&:*\/]$/.test(prevTok.v) && /^[-+<>=!|&:*\/]/.test(txt)) sp = true;
        if (prevTok && prevTok.t === 'punct' && prevTok.v === ')' && /[A-Za-z0-9_]/.test(r)) sp = true;
        if (t.t === 'punct' && t.v === '(' && prevTok && prevTok.t === 'word' && SPACE_PAREN[prevTok.u]) sp = true;
        if (prevTok && prevTok.t === 'op' && /^[-+*\/%=<>]/.test(prevTok.v) === false && false) sp = true;
        out += (sp ? ' ' : '') + txt;
      } else out = txt;
      prevTok = t;
    });
    return out;
  };

  /* ───────────── syntax highlighting ───────────── */
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  S.esc = esc;
  /* source offsets covered by a list of tree items → [start, end] or null */
  function span(items) {
    var lo = Infinity, hi = -1;
    (function go(arr) {
      for (var i = 0; i < arr.length; i++) {
        var n = arr[i];
        if (typeof n.s === 'number' && n.s < lo) lo = n.s;
        if (typeof n.e === 'number' && n.e > hi) hi = n.e;
        if (n.items) go(n.items);
        if (n.k && n.items && n.items.length && typeof n.e !== 'number') { var l = n.items[n.items.length - 1]; if (typeof l.e === 'number' && l.e > hi) hi = l.e; }
      }
    })(items || []);
    return hi >= 0 && lo !== Infinity ? [lo, hi] : null;
  }
  S.span = span;

  /* highlight segments: [{s, e, cls}] covering every token; marks = [{s, e, cls, title}] are layered on top */
  function segments(text, dialect) {
    var tk = tokenize(text, dialect).tokens, out = [];
    for (var i = 0; i < tk.length; i++) {
      var t = tk[i], cls = null, nx = tk[i + 1], prev = tk[i - 1];
      if (t.t === 'lc' || t.t === 'bc') cls = 'c';
      else if (t.t === 'str') cls = 's';
      else if (t.t === 'num') cls = 'n';
      else if (t.t === 'param' || t.t === 'tpl') cls = 'p';
      else if (t.t === 'qid') cls = 'i';
      else if (t.t === 'word' && !(prev && prev.t === 'punct' && prev.v === '.')) {
        var u = t.u;
        if (KEYWORDS[u]) cls = 'k';
        else if (FUNCS[u] && nx && nx.t === 'punct' && nx.v === '(') cls = 'f';
        else if (TYPES[u] && prev && ((prev.t === 'op' && prev.v === '::') || isWd(prev, 'AS'))) cls = 'f';
      }
      if (cls) out.push({ s: t.s, e: t.e, cls: 't-' + cls });
    }
    return out;
  }
  S.highlight = function (text, dialect, marks) {
    var segs = segments(text, dialect);
    if (!marks || !marks.length) {
      var o = '', pos = 0;
      segs.forEach(function (g) { o += esc(text.slice(pos, g.s)) + '<span class="' + g.cls + '">' + esc(text.slice(g.s, g.e)) + '</span>'; pos = g.e; });
      return o + esc(text.slice(pos));
    }
    /* split at every boundary so token classes and marks can overlap */
    var cuts = {}; cuts[0] = 1; cuts[text.length] = 1;
    segs.concat(marks).forEach(function (g) { cuts[Math.max(0, g.s)] = 1; cuts[Math.min(text.length, g.e)] = 1; });
    var pts = Object.keys(cuts).map(Number).sort(function (a, b) { return a - b; }), html = '';
    for (var k = 0; k < pts.length - 1; k++) {
      var a = pts[k], b = pts[k + 1]; if (a === b) continue;
      var cls = [], title = '';
      segs.forEach(function (g) { if (g.s <= a && g.e >= b) cls.push(g.cls); });
      marks.forEach(function (m) { if (m.s <= a && m.e >= b) { cls.push(m.cls); if (m.title && !title) title = m.title; } });
      var piece = esc(text.slice(a, b));
      html += cls.length ? '<span class="' + cls.join(' ') + '">' + piece + '</span>' : piece;
    }
    return html;
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
