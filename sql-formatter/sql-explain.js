/* SQL Explainer — structural parse of the clause tree, plain-English description and lint checks.
   Rule based and deterministic: it describes what the SQL says, it never sees data or a schema.
   Text values use \u0001 … \u0002 to mark code spans; the UI turns them into <code>. */
(function (root) {
  var S = root.SQLF;
  var AGGS = S.AGGS, KEYWORDS = S.KEYWORDS, FUNCS = S.FUNCS, TYPES = S.TYPES;
  var isParen = S.isParen, startsQuery = S.startsQuery, splitClauses = S.splitClauses, splitCommas = S.splitCommas, splitBool = S.splitBool;
  var OPEN = '\u0001', CLOSE = '\u0002';

  function isWd(x, u) { return !!(x && x.t === 'word' && (u === undefined || x.u === u)); }
  function isPu(x, v) { return !!(x && x.t === 'punct' && x.v === v); }
  function code(t) { return OPEN + t + CLOSE; }
  function plural(n, w, w2) { return n + ' ' + (n === 1 ? w : (w2 || w + 's')); }
  function clean(items) {
    return items.filter(function (x) { return x.t !== 'lc' && x.t !== 'bc'; }).map(function (x) { return x.k ? Object.assign({}, x, { items: clean(x.items) }) : x; });
  }
  var flatFmt = new S.Formatter({ kwCase: 'preserve' }); flatFmt.flat = true;
  function txt(items) {
    var t = flatFmt.inline(items);
    if (t === null) t = items.map(function (x) { return x.v || (x.k === 'group' ? x.open + txt(x.items) + x.close : x.k === 'case' ? 'CASE ' + txt(x.items) + ' END' : ''); }).join(' ');
    return t.replace(/\s+/g, ' ').trim();
  }
  function short(t, n) { n = n || 90; return t.length > n ? t.slice(0, n - 1) + '…' : t; }
  function snippet(items) { return short(txt(items), 110); }
  function norm(t) { return t.replace(/[`"\[\]]/g, '').replace(/\s+/g, ' ').toLowerCase(); }

  /* ───────────── walking helpers ───────────── */
  /* visit every node below `items`; cb(node, parentItems, idx); descend into query groups only when deep */
  function walk(items, cb, deep) {
    for (var i = 0; i < items.length; i++) {
      var n = items[i];
      if (cb(n, items, i) === false) continue;
      if (n.k === 'group' || n.k === 'case') { if (n.k === 'group' && startsQuery(n) && !deep) continue; walk(n.items, cb, deep); }
    }
  }
  function hasWindow(items) { var f = false; walk(items, function (n) { if (isWd(n, 'OVER')) f = true; }); return f; }
  function hasAgg(items) {
    var f = false;
    walk(items, function (n, arr, i) {
      if (n.t === 'word' && AGGS[n.u] && isParen(arr[i + 1]) && !isWd(arr[i + 2], 'OVER') && !isWd(arr[i + 2], 'FILTER')) f = true;
      if (n.t === 'word' && AGGS[n.u] && isParen(arr[i + 1]) && isWd(arr[i + 2], 'FILTER') && !isWd(arr[i + 4], 'OVER')) f = true;
    });
    return f;
  }
  function hasSubquery(items) { var f = false; walk(items, function (n) { if (startsQuery(n)) f = true; }); return f; }
  var NOT_REF = { LOCALTIME: 1, SESSION_USER: 1, CURRENT_USER: 1, DAYOFWEEK: 1, DAYOFYEAR: 1, ISOWEEK: 1, ISOYEAR: 1, MONDAY: 1, TUESDAY: 1, WEDNESDAY: 1, THURSDAY: 1, FRIDAY: 1, SATURDAY: 1, SUNDAY: 1, MICROSECOND: 1, NANOSECOND: 1, NULL: 1, TRUE: 1, FALSE: 1, CURRENT_DATE: 1, CURRENT_TIMESTAMP: 1, CURRENT_TIME: 1, LOCALTIMESTAMP: 1, SYSDATE: 1, DATE: 1, TIMESTAMP: 1, INTERVAL: 1, YEAR: 1, MONTH: 1, DAY: 1, HOUR: 1, MINUTE: 1, SECOND: 1, WEEK: 1, QUARTER: 1, MILLISECOND: 1, EPOCH: 1, DISTINCT: 1, ALL: 1, ESCAPE: 1, NULLS: 1, FIRST: 1, LAST: 1, CURRENT: 1, ROW: 1, ROWS: 1, UNBOUNDED: 1, PRECEDING: 1, FOLLOWING: 1, RANGE: 1, TOP: 1, ONLY: 1, VALUE: 1, STRUCT: 1, ZONE: 1, TIME: 1 };
  /* column-like references: a, a.b, a.b.c (outside function names, keywords and types) */
  function refs(items, inOver) {
    var out = [];
    (function go(arr, skipAll) {
      for (var i = 0; i < arr.length; i++) {
        var n = arr[i], prev = arr[i - 1];
        if (n.k === 'group' || n.k === 'case') { if (n.k === 'group' && startsQuery(n)) continue; go(n.items, skipAll); continue; }
        if (n.t !== 'word' && n.t !== 'qid') continue;
        if (n.t === 'word' && (KEYWORDS[n.u] || NOT_REF[n.u] || TYPES[n.u] && !isPu(arr[i + 1], '.'))) continue;
        if (n.t === 'word' && isParen(arr[i + 1])) continue;
        if (isWd(prev, 'AS') || isPu(prev, '.') || isPu(prev, ':') || (prev && prev.t === 'op' && prev.v === '::')) continue;
        if (arr[i + 1] && arr[i + 1].t === 'op' && (arr[i + 1].v === '=>' || arr[i + 1].v === '->')) continue;
        if (isWd(prev, 'OVER')) continue;
        if (isWd(prev, 'INTERVAL') || (prev && (prev.t === 'num' || prev.t === 'str') && NOT_REF[n.u || ''])) continue;
        var q = [n.v], j = i;
        while (isPu(arr[j + 1], '.') && arr[j + 2] && (arr[j + 2].t === 'word' || arr[j + 2].t === 'qid')) { q.push(arr[j + 2].v); j += 2; }
        i = j;
        out.push({ q: q.length > 1 ? q.slice(0, -1).join('.') : '', name: q[q.length - 1], full: q.join('.'), s: n.s, e: arr[j].e });
      }
    })(items);
    return out;
  }
  /* references that sit outside aggregate and window function calls */
  function plainRefs(items) {
    var stripped = [];
    (function strip(arr) {
      var out = [];
      for (var i = 0; i < arr.length; i++) {
        var n = arr[i];
        if (n.t === 'word' && isParen(arr[i + 1]) && (AGGS[n.u] || isWd(arr[i + 2], 'OVER'))) { i += 1; if (isWd(arr[i + 1], 'OVER')) i += 2; if (isWd(arr[i + 1], 'FILTER')) i += 2; continue; }
        if (n.k === 'group' || n.k === 'case') { out.push(Object.assign({}, n, { items: strip(n.items) })); continue; }
        out.push(n);
      }
      return out;
    })(items).forEach(function (x) { stripped.push(x); });
    return refs(stripped);
  }

  /* ───────────── parsing ───────────── */
  var ALIAS_STOP = { ON: 1, USING: 1, WHERE: 1, GROUP: 1, ORDER: 1, LIMIT: 1, HAVING: 1, JOIN: 1, LEFT: 1, RIGHT: 1, INNER: 1, FULL: 1, CROSS: 1, NATURAL: 1, UNION: 1, WINDOW: 1, QUALIFY: 1, OFFSET: 1, FETCH: 1, TABLESAMPLE: 1, WITH: 1, FOR: 1, PIVOT: 1, UNPIVOT: 1, LATERAL: 1 };
  function parseSource(items) {
    items = items.slice();
    var src = { kind: 'table', name: '', alias: '', node: null, text: txt(items), items: items.slice() };
    if (isWd(items[0], 'LATERAL')) { src.lateral = true; items.shift(); }
    var i = 0;
    if (items[0] && isParen(items[0])) {
      if (startsQuery(items[0])) { src.kind = 'subquery'; src.node = parseStatement(items[0].items, 'subquery'); }
      else { src.kind = 'func'; src.name = '(' + txt(items[0].items) + ')'; }
      i = 1;
    } else {
      var parts = [];
      while (items[i] && (items[i].t === 'word' || items[i].t === 'qid' || items[i].t === 'tpl' || items[i].t === 'param')) {
        parts.push(items[i].v); i++;
        if (isPu(items[i], '.') && items[i + 1]) { parts.push('.'); i++; } else break;
      }
      src.name = parts.join('').replace(/\.$/, '');
      if (isParen(items[i]) && !isWd(items[i - 1], 'AS')) { src.kind = 'func'; src.args = items[i]; i++; }
    }
    var rest = items.slice(i);
    /* BigQuery: UNNEST(x) AS a WITH OFFSET AS pos  |  T-SQL: t WITH (NOLOCK) */
    for (var k = 0; k < rest.length; k++) {
      var r = rest[k];
      if (isWd(r, 'AS') && rest[k + 1] && (rest[k + 1].t === 'word' || rest[k + 1].t === 'qid')) { src.alias = rest[k + 1].v; break; }
      if ((r.t === 'word' && !ALIAS_STOP[r.u] && !KEYWORDS[r.u]) || r.t === 'qid') { src.alias = r.v; break; }
      if (r.t === 'word' && ALIAS_STOP[r.u]) break;
    }
    src.cleanName = src.name.replace(/[`"\[\]]/g, '');
    src.ref = src.alias || (src.cleanName.split('.').pop());
    return src;
  }

  function parseItems(rest) {
    return splitCommas(rest).map(function (p) {
      var it = { items: p, text: txt(p), alias: '', kind: 'expression' }, n = p.length, last = p[n - 1], prev = p[n - 2];
      if (n >= 3 && isWd(prev, 'AS') && (last.t === 'word' || last.t === 'qid' || last.t === 'str')) { it.alias = last.v; it.core = p.slice(0, n - 2); }
      else if (n >= 2 && (last.t === 'qid' || (last.t === 'word' && !KEYWORDS[last.u] && !NOT_REF[last.u])) && (prev.k || prev.t === 'num' || prev.t === 'str' || prev.t === 'qid' || prev.t === 'param' || (prev.t === 'word' && !KEYWORDS[prev.u]) )
        && !(prev.t === 'punct')) { it.alias = last.v; it.core = p.slice(0, n - 1); }
      else it.core = p;
      var c = it.core;
      it.alias = it.alias.replace(/^['"`\[]|['"`\]]$/g, '');
      var lastTwo = c.length >= 2 && isPu(c[c.length - 2], '.') && c[c.length - 1].t === 'op' && c[c.length - 1].v === '*';
      if ((c.length === 1 && c[0].t === 'op' && c[0].v === '*') || lastTwo || (c.length >= 2 && c[0].t === 'op' && c[0].v === '*')) it.kind = 'star';
      else if (hasWindow(c)) it.kind = 'window';
      else if (hasAgg(c)) it.kind = 'aggregate';
      else if (hasSubquery(c)) it.kind = 'subquery';
      else if (c.length && isIdentPath(c)) it.kind = 'column';
      var tl = p.length, w3 = function (x) { return x && (x.t === 'qid' || (x.t === 'word' && !KEYWORDS[x.u] && !NOT_REF[x.u] && !TYPES[x.u])); };
      it.suspect = !isWd(p[tl - 2], 'AS') && tl >= 3 && w3(p[tl - 1]) && w3(p[tl - 2]) && w3(p[tl - 3]) && !isPu(p[tl - 4], '.') ? true : false;
      it.outName = it.alias || (it.kind === 'column' ? c[c.length - 1].v.replace(/[`"\[\]]/g, '') : '');
      return it;
    });
  }
  function isIdentPath(c) {
    for (var i = 0; i < c.length; i++) { if (i % 2 === 0 ? !(c[i].t === 'word' || c[i].t === 'qid') : !isPu(c[i], '.')) return false; }
    return c.length % 2 === 1 && !(c.length === 1 && c[0].t === 'word' && (NOT_REF[c[0].u] || KEYWORDS[c[0].u]));
  }

  function newBlock(op) { return { op: op || '', distinct: false, top: '', items: [], from: [], joins: [], seq: [], where: null, groupBy: null, groupAll: false, having: null, qualify: null, windows: null, orderBy: null, limit: null, offset: null, sub: null }; }

  function parseStatement(items, label) {
    var cl = splitClauses(items), node = { type: 'query', label: label || 'query', ctes: [], blocks: [], dml: null }, blk = null, pendingOp = '', pendingTok = null;
    for (var ci = 0; ci < cl.length; ci++) {
      var c = cl[ci], body = c.body;
      if (!body.length && /^(WHERE|HAVING|QUALIFY|GROUP BY|ORDER BY|LIMIT|OFFSET|FETCH|WINDOW)$/.test(c.kw)) continue;
      switch (c.kw) {
        case 'WITH':
          splitCommas(body).forEach(function (p) {
            var gi = -1; for (var k = p.length - 1; k >= 0; k--) if (p[k].k === 'group') { gi = k; break; }
            var name = p[0] && p[0].v ? p[0].v.replace(/[`"\[\]]/g, '') : '?';
            node.ctes.push({ name: name, nameTok: p[0] && p[0].v ? p[0] : null, node: gi >= 0 && startsQuery(p[gi]) ? parseStatement(p[gi].items, 'CTE ' + name) : null, recursive: c.words.length > 1 });
          });
          break;
        case 'SELECT': {
          blk = newBlock(pendingOp); blk.opTok = pendingTok; pendingOp = ''; pendingTok = null; node.blocks.push(blk);
          var i = 0;
          while (i < body.length) {
            if (isWd(body[i], 'DISTINCT')) { blk.distinct = true; i++; } else if (isWd(body[i], 'ALL')) i++;
            else if (isWd(body[i], 'TOP') && body[i + 1]) { blk.top = txt([body[i + 1]]); i += 2; }
            else if (isWd(body[i], 'AS') && (isWd(body[i + 1], 'STRUCT') || isWd(body[i + 1], 'VALUE'))) { blk.asStruct = body[i + 1].u; i += 2; }
            else break;
          }
          blk.items = parseItems(body.slice(i)); blk.trailComma = body.length && isPu(body[body.length - 1], ',') ? body[body.length - 1] : null; break;
        }
        case 'UNION': case 'INTERSECT': case 'EXCEPT': case 'MINUS':
          pendingOp = c.words.map(function (w) { return w.u; }).join(' '); pendingTok = c.words[0];
          if (body.length === 1 && isParen(body[0]) && startsQuery(body[0])) { blk = newBlock(pendingOp); pendingOp = ''; blk.sub = parseStatement(body[0].items, 'subquery'); node.blocks.push(blk); }
          break;
        case '':
          if (body.length === 1 && isParen(body[0]) && startsQuery(body[0])) { blk = newBlock(pendingOp); pendingOp = ''; blk.sub = parseStatement(body[0].items, 'subquery'); node.blocks.push(blk); }
          break;
        case 'FROM': if (blk) { splitCommas(body).forEach(function (p) { var s = parseSource(p); blk.from.push(s); blk.seq.push({ src: s, join: null }); }); } else { node.dmlFrom = splitCommas(body).map(parseSource); } break;
        case 'COMMA': if (blk) { var cs2 = parseSource(body); blk.from.push(cs2); blk.seq.push({ src: cs2, join: null }); } break;
        case 'JOIN': if (blk) {
          var onI = -1; for (var j = 0; j < body.length; j++) if (isWd(body[j], 'ON') || (isWd(body[j], 'USING') && isParen(body[j + 1]))) { onI = j; break; }
          var srcItems = onI < 0 ? body : body.slice(0, onI), js = parseSource(srcItems);
          var jn = { type: c.words.map(function (w) { return w.u; }).join(' '), src: js, on: null, using: null };
          if (onI >= 0) { if (body[onI].u === 'ON') jn.on = body.slice(onI + 1); else jn.using = body[onI + 1]; }
          blk.joins.push(jn); blk.seq.push({ src: js, join: jn });
        } break;
        case 'WHERE': if (blk) blk.where = body; else if (node.dml) node.dml.where = body; break;
        case 'GROUP BY': if (blk) { blk.groupBy = splitCommas(body); blk.groupAll = body.length === 1 && isWd(body[0], 'ALL') || body.some(function (x) { return isWd(x, 'ROLLUP') || isWd(x, 'CUBE') || isWd(x, 'GROUPING'); }); } break;
        case 'HAVING': if (blk) blk.having = body; break;
        case 'QUALIFY': if (blk) blk.qualify = body; break;
        case 'WINDOW': if (blk) blk.windows = body; break;
        case 'ORDER BY': if (blk) blk.orderBy = splitCommas(body); break;
        case 'LIMIT': if (blk) blk.limit = body; break;
        case 'OFFSET': if (blk) blk.offset = body; break;
        case 'FETCH': if (blk) blk.limit = body; break;
        case 'INSERT': node.type = 'insert'; node.dml = { kind: 'INSERT', words: c.words.map(function (w) { return w.u; }).join(' '), target: body, cols: null, rows: null, query: null }; break;
        case 'VALUES': if (node.dml) node.dml.rows = splitCommas(body); else node.type = 'values'; break;
        case 'UPDATE': node.type = 'update'; node.dml = { kind: 'UPDATE', target: body, set: null, where: null }; break;
        case 'SET': if (node.dml && node.dml.kind === 'UPDATE') node.dml.set = splitCommas(body); else if (node.dml && node.dml.kind === 'MERGE') (node.dml.actions = node.dml.actions || []).push({ set: splitCommas(body) }); break;
        case 'DELETE': node.type = 'delete'; node.dml = { kind: 'DELETE', target: [], where: null }; if (body.length) node.dmlFrom = [parseSource(body)]; break;
        case 'MERGE': node.type = 'merge'; node.dml = { kind: 'MERGE', target: body, actions: [] }; break;
        case 'USING': if (node.dml && node.dml.kind === 'MERGE') node.dml.using = parseSource(body); else if (node.dml) node.dml.using = parseSource(body); break;
        case 'ON': if (node.dml) node.dml.on = body; break;
        case 'WHEN': if (node.dml) (node.dml.actions = node.dml.actions || []).push({ text: txt(body) }); break;
        case 'CREATE': node.type = 'create'; node.dml = { kind: 'CREATE', body: body, endsAs: !!c.endsAs }; break;
        case 'DROP': case 'ALTER': case 'TRUNCATE': node.type = c.kw.toLowerCase(); node.dml = { kind: c.kw, body: body }; break;
        default: break;
      }
    }
    if (node.dml && node.dml.kind === 'DELETE') node.dml.target = node.dmlFrom || [];
    if (node.dml && node.blocks.length && (node.type === 'insert' || node.type === 'create')) node.dml.query = node;
    if (node.type === 'query' && !node.blocks.length && !node.ctes.length) node.type = 'other';
    node.raw = items;
    return node;
  }

  /* ───────────── English ───────────── */
  var CMP = { '=': 'equals', '==': 'equals', '<>': 'is not', '!=': 'is not', '>': 'is greater than', '<': 'is less than', '>=': 'is at least', '<=': 'is at most' };
  function stripParens(items) { while (items.length === 1 && isParen(items[0]) && !startsQuery(items[0])) items = items[0].items; return items; }
  function argsOf(g) { return splitCommas(g.items); }

  function windowPhrase(spec) {
    if (!spec) return '';
    if (spec.k !== 'group') return ' over the window ' + code(txt([spec]));
    var it = spec.items, ps = [], ob = [], frame = '', i = 0, mode = '';
    for (i = 0; i < it.length; i++) {
      if (isWd(it[i], 'PARTITION') && isWd(it[i + 1], 'BY')) { mode = 'p'; i++; continue; }
      if (isWd(it[i], 'ORDER') && isWd(it[i + 1], 'BY')) { mode = 'o'; i++; continue; }
      if (isWd(it[i], 'ROWS') || isWd(it[i], 'RANGE') || isWd(it[i], 'GROUPS')) { mode = 'f'; }
      if (mode === 'p') ps.push(it[i]); else if (mode === 'o') ob.push(it[i]); else if (mode === 'f') frame += (frame ? ' ' : '') + txt([it[i]]);
    }
    var out = '';
    if (ps.length) out += ', restarting for each ' + splitCommas(ps).map(function (p) { return code(txt(p)); }).join(', ');
    if (ob.length) out += ', ordered by ' + splitCommas(ob).map(orderPhrase).join(', ');
    if (frame) out += ' (' + frameText(frame) + ')';
    return out || ' over all rows';
  }
  function frameText(f) {
    var u = f.toUpperCase();
    if (/UNBOUNDED PRECEDING AND CURRENT ROW/.test(u)) return 'cumulative up to the current row';
    if (/UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING/.test(u)) return 'across the whole partition';
    var m = /(\d+) PRECEDING AND CURRENT ROW/.exec(u); if (m) return 'the current row and the ' + m[1] + ' before it';
    return f.toLowerCase();
  }
  function orderPhrase(p) {
    var last = p[p.length - 1], desc = isWd(last, 'DESC'), asc = isWd(last, 'ASC'), core = (desc || asc) ? p.slice(0, -1) : p, nulls = '';
    var m = p.length > 2 && isWd(p[p.length - 2], 'NULLS') ? p[p.length - 1].u : '';
    if (m) { core = core.slice(0, -2); desc = isWd(p[p.length - 3], 'DESC'); asc = isWd(p[p.length - 3], 'ASC'); if (desc || asc) core = core.slice(0, -1); nulls = ', nulls ' + m.toLowerCase(); }
    return code(txt(core)) + (desc ? ' (high to low)' : ' (low to high)') + nulls;
  }
  function caseText(cs) {
    var arms = [], cur = null, els = null, head = [];
    cs.items.forEach(function (it) {
      if (isWd(it, 'WHEN')) { cur = { c: [], t: [], mode: 'c' }; arms.push(cur); return; }
      if (isWd(it, 'THEN') && cur) { cur.mode = 't'; return; }
      if (isWd(it, 'ELSE')) { els = []; cur = null; return; }
      if (els && !cur) { els.push(it); return; }
      if (!cur) { head.push(it); return; }
      (cur.mode === 'c' ? cur.c : cur.t).push(it);
    });
    var parts = arms.slice(0, 4).map(function (a) { return (head.length ? code(txt(head)) + ' = ' + term(a.c) : cond(a.c)) + ' → ' + term(a.t); });
    if (arms.length > 4) parts.push('… ' + (arms.length - 4) + ' more');
    return 'a conditional value (' + parts.join('; ') + (els ? '; otherwise ' + term(els) : '') + ')';
  }
  /* aggregate with a single CASE inside: "total of x where cond" */
  function condAgg(word, arg) {
    var a = stripParens(arg);
    if (a.length === 1 && a[0].k === 'case') {
      var cs = a[0], w = [], t = [], mode = '', hasElse = false, elseItems = [], whens = 0;
      cs.items.forEach(function (it) {
        if (isWd(it, 'WHEN')) { whens++; mode = 'c'; return; } if (isWd(it, 'THEN')) { mode = 't'; return; } if (isWd(it, 'ELSE')) { mode = 'e'; hasElse = true; return; }
        (mode === 'c' ? w : mode === 't' ? t : elseItems).push(it);
      });
      var elseNull = !hasElse || (elseItems.length === 1 && (isWd(elseItems[0], 'NULL') || (elseItems[0].t === 'num' && +elseItems[0].v === 0)));
      if (whens === 1 && elseNull) return { cond: w, val: t };
    }
    return null;
  }
  function fnPhrase(name, g, win) {
    var a = argsOf(g), w = win ? windowPhrase(win) : '', first = a[0] || [];
    var star = first.length === 1 && first[0].t === 'op' && first[0].v === '*';
    var dist = isWd(first[0], 'DISTINCT');
    function agg(label, noun) {
      var ca = condAgg(name, first);
      if (ca) return label + ' ' + term(ca.val) + ' where ' + cond(ca.cond) + w;
      return label + ' ' + (dist ? 'distinct ' + term(first.slice(1)) : term(first)) + w;
    }
    switch (name) {
      case 'COUNT': {
        var cc = condAgg(name, first);
        if (cc) return 'the number of rows where ' + cond(cc.cond) + w;
        if (star || (first.length === 1 && first[0].t === 'num')) return 'the number of rows' + w;
        if (dist) return 'the number of distinct ' + term(first.slice(1)) + ' values' + w;
        return 'the number of rows with a value in ' + term(first) + w;
      }
      case 'SUM': return agg(win ? (/ordered by/.test(w) ? 'the running total of' : 'the total of') : 'the total of');
      case 'AVG': return agg('the average of');
      case 'MIN': return agg('the smallest');
      case 'MAX': return agg('the largest');
      case 'MEDIAN': return agg('the median of');
      case 'STDDEV': case 'STDDEV_SAMP': case 'STDDEV_POP': return agg('the standard deviation of');
      case 'COUNTIF': case 'COUNT_IF': return 'the number of rows where ' + cond(first) + w;
      case 'STRING_AGG': case 'LISTAGG': case 'GROUP_CONCAT': return 'a text list joining ' + term(first) + w;
      case 'ARRAY_AGG': return 'an array collecting ' + term(first) + w;
      case 'ANY_VALUE': return 'any one value of ' + term(first) + w;
      case 'APPROX_COUNT_DISTINCT': return 'an approximate count of distinct ' + term(first) + w;
      case 'ROW_NUMBER': return 'a row number (1, 2, 3…)' + w;
      case 'RANK': return 'the rank (ties share a rank, gaps follow)' + w;
      case 'DENSE_RANK': return 'the dense rank (ties share a rank, no gaps)' + w;
      case 'NTILE': return 'the bucket number (1 to ' + term(first) + ')' + w;
      case 'PERCENT_RANK': case 'CUME_DIST': return 'the relative rank (0 to 1)' + w;
      case 'LAG': return 'the value of ' + term(first) + ' from ' + (a[1] ? term(a[1]) + ' row(s)' : 'the previous row') + ' earlier' + w;
      case 'LEAD': return 'the value of ' + term(first) + ' from ' + (a[1] ? term(a[1]) + ' row(s)' : 'the next row') + ' later' + w;
      case 'FIRST_VALUE': return 'the first value of ' + term(first) + w;
      case 'LAST_VALUE': return 'the last value of ' + term(first) + w;
      case 'COALESCE': return 'the first non-null of ' + a.map(term).join(', ');
      case 'IFNULL': case 'NVL': case 'ISNULL': return term(first) + ', or ' + term(a[1] || []) + ' when empty';
      case 'NULLIF': return term(first) + ', or empty when it equals ' + term(a[1] || []);
      case 'IF': case 'IIF': return term(a[1] || []) + ' when ' + cond(first) + ', otherwise ' + term(a[2] || []);
      case 'SAFE_DIVIDE': return term(first) + ' ÷ ' + term(a[1] || []) + ' (empty instead of an error when the divisor is 0)';
      case 'DATE_TRUNC': case 'TIMESTAMP_TRUNC': case 'DATETIME_TRUNC': case 'TRUNC': {
        var unit = a.map(function (p) { return txt(p).replace(/['"]/g, ''); }).filter(function (t) { return /^(year|quarter|month|week|day|hour|minute|second)/i.test(t); })[0] || (a[1] ? txt(a[1]) : '');
        var target = /^(year|quarter|month|week|day|hour|minute|second)/i.test(txt(first).replace(/['"]/g, '')) && a[1] ? a[1] : first;
        return term(target) + ' cut down to the start of its ' + unit.toLowerCase();
      }
      case 'DATE': case 'DATETIME': case 'TIMESTAMP': return 'the ' + name.toLowerCase() + ' of ' + term(first);
      case 'CAST': case 'SAFE_CAST': case 'TRY_CAST': {
        var asI = -1; for (var i = 0; i < first.length; i++) if (isWd(first[i], 'AS')) asI = i;
        return asI > 0 ? term(first.slice(0, asI)) + ' as ' + txt(first.slice(asI + 1)).toLowerCase() + (name === 'CAST' ? '' : ' (empty if it cannot convert)') : code(name + '(' + txt(g.items) + ')');
      }
      case 'EXTRACT': { var fi = -1; for (var k = 0; k < first.length; k++) if (isWd(first[k], 'FROM')) fi = k; return fi > 0 ? 'the ' + txt(first.slice(0, fi)).toLowerCase() + ' of ' + term(first.slice(fi + 1)) : code(name + '(' + txt(g.items) + ')'); }
      case 'DATE_SUB': case 'DATE_ADD': case 'TIMESTAMP_SUB': case 'TIMESTAMP_ADD': case 'DATEADD': {
        var iv = a[1] ? txt(a[1]).replace(/^INTERVAL\s+/i, '') : '';
        return term(first) + (/SUB/.test(name) ? ' minus ' : ' plus ') + code(iv);
      }
      case 'DATE_DIFF': case 'DATEDIFF': case 'TIMESTAMP_DIFF': return 'the difference between ' + term(first) + ' and ' + term(a[1] || []) + (a[2] ? ' in ' + txt(a[2]).replace(/['"]/g, '').toLowerCase() + 's' : '');
      case 'CURRENT_DATE': return 'today';
      case 'CURRENT_TIMESTAMP': case 'NOW': case 'GETDATE': return 'the current time';
      case 'LOWER': return term(first) + ' in lower case';
      case 'UPPER': return term(first) + ' in upper case';
      case 'TRIM': return term(first) + ' without surrounding spaces';
      case 'LENGTH': case 'LEN': case 'CHAR_LENGTH': return 'the length of ' + term(first);
      case 'ROUND': return term(first) + ' rounded' + (a[1] ? ' to ' + term(a[1]) + ' decimals' : '');
      case 'FLOOR': return term(first) + ' rounded down';
      case 'CEIL': case 'CEILING': return term(first) + ' rounded up';
      case 'ABS': return 'the absolute value of ' + term(first);
      case 'CONCAT': return a.map(term).join(' joined with ');
      case 'SUBSTR': case 'SUBSTRING': return 'part of ' + term(first) + ' starting at ' + term(a[1] || []);
      case 'REGEXP_CONTAINS': case 'REGEXP_LIKE': return term(first) + ' matches the pattern ' + term(a[1] || []);
      case 'ROW_NUMBER_': return '';
      default: return null;
    }
  }
  function term(items) {
    items = stripParens(items);
    if (!items.length) return '';
    var f = items[0];
    if (items.length === 1 && f.k === 'case') return caseText(f);
    if (f.t === 'word' && isParen(items[1])) {
      var win = null, ok = false;
      if (items.length === 2) ok = true;
      else if (isWd(items[2], 'OVER') && items[3] && items.length === 4) { win = items[3]; ok = true; }
      else if (isWd(items[2], 'FILTER') && items.length === 3 + 1) ok = true;
      if (ok) { var p = fnPhrase(f.u, items[1], win); if (p !== null) return p; }
    }
    if (f.t === 'word' && !isParen(items[1]) && items.length === 1 && NOT_REF[f.u] && f.u === 'CURRENT_DATE') return 'today';
    if (items.length === 1 && f.t === 'str') return code(f.v);
    return code(txt(items));
  }
  function cond(items) {
    items = stripParens(items);
    var parts = splitBool(items);
    if (parts.length > 1) {
      return parts.map(function (p, i) {
        var inner = stripParens(p.items), sub = splitBool(inner).length > 1 && inner !== p.items;
        var t = cond(p.items); if (splitBool(p.items).length === 1 && p.items.length === 1 && isParen(p.items[0]) && splitBool(stripParens(p.items)).length > 1) t = '(' + t + ')';
        return (i ? (p.op === 'OR' ? ' or ' : ' and ') : '') + t;
      }).join('');
    }
    var i, n = items.length;
    var neg = false;
    for (i = 0; i < n; i++) if (isWd(items[i], 'EXISTS') && isParen(items[i + 1])) return (i && isWd(items[i - 1], 'NOT') ? 'no row exists in ' : 'a row exists in ') + '(' + brief(parseStatement(items[i + 1].items, 'subquery')) + ')';
    if (n === 2 && isWd(items[0], 'NOT')) return 'not (' + cond(items.slice(1)) + ')';
    for (i = 0; i < n; i++) {
      var it = items[i];
      if (it.t === 'op' && CMP[it.v]) {
        var L = items.slice(0, i), R = items.slice(i + 1);
        if (R.length === 1 && isWd(R[0], 'NULL')) return term(L) + ' ' + (it.v === '=' ? 'equals' : 'is not') + ' NULL ' + code('(this is never true in SQL — use IS NULL)');
        var rp = R.length === 1 && isParen(R[0]) && startsQuery(R[0]) ? 'the result of (' + brief(parseStatement(R[0].items, 'subquery')) + ')' : (isAnyAll(R) ? txt(R) : term(R));
        return term(L) + ' ' + CMP[it.v] + ' ' + rp;
      }
      if (isWd(it, 'IS')) {
        var L2 = items.slice(0, i), R2 = items.slice(i + 1), not = isWd(R2[0], 'NOT'); if (not) R2 = R2.slice(1);
        if (isWd(R2[0], 'NULL')) return term(L2) + (not ? ' has a value (is not NULL)' : ' is empty (NULL)');
        if (isWd(R2[0], 'TRUE')) return term(L2) + (not ? ' is not true' : ' is true');
        if (isWd(R2[0], 'FALSE')) return term(L2) + (not ? ' is not false' : ' is false');
        if (isWd(R2[0], 'DISTINCT')) return term(L2) + (not ? ' is the same as ' : ' differs from ') + term(R2.slice(2)) + ' (treating NULLs as equal)';
      }
      var nt = isWd(it, 'NOT') && /^(IN|LIKE|ILIKE|BETWEEN|REGEXP|RLIKE)$/.test((items[i + 1] || {}).u || '');
      var w = nt ? items[i + 1] : it;
      if (w.t === 'word' && /^(IN|LIKE|ILIKE|BETWEEN|REGEXP|RLIKE)$/.test(w.u) && (nt || !isWd(items[i - 1], 'NOT'))) {
        var Lh = items.slice(0, i), Rh = items.slice(i + (nt ? 2 : 1)), neg2 = nt;
        if (w.u === 'IN') {
          var g = Rh[0];
          if (g && isParen(g) && startsQuery(g)) return term(Lh) + (neg2 ? ' is not one of' : ' is one of') + ' the values returned by (' + brief(parseStatement(g.items, 'subquery')) + ')';
          if (g && isParen(g)) { var vals = argsOf(g); return term(Lh) + (neg2 ? ' is none of ' : ' is one of ') + vals.slice(0, 6).map(term).join(', ') + (vals.length > 6 ? ' … (' + vals.length + ' values)' : ''); }
        }
        if (w.u === 'BETWEEN') {
          var ai = -1; for (var k = 0; k < Rh.length; k++) if (isWd(Rh[k], 'AND')) { ai = k; break; }
          if (ai > 0) return term(Lh) + (neg2 ? ' is outside ' : ' is between ') + term(Rh.slice(0, ai)) + ' and ' + term(Rh.slice(ai + 1)) + (neg2 ? '' : ' (inclusive)');
        }
        if (w.u === 'LIKE' || w.u === 'ILIKE') {
          var pat = Rh[0] && Rh[0].t === 'str' ? Rh[0].v.replace(/^[a-z]*'|'$/gi, '') : null, ic = w.u === 'ILIKE' ? ' (ignoring case)' : '';
          if (pat !== null && Rh.length === 1) {
            var inner2 = pat.replace(/^%|%$/g, '');
            if (!/[%_]/.test(inner2)) {
              var s0 = /^%/.test(pat), e0 = /%$/.test(pat);
              var verb = s0 && e0 ? 'contains' : s0 ? 'ends with' : e0 ? 'starts with' : 'equals';
              return term(Lh) + (neg2 ? ' does not ' + ({ contains: 'contain', 'ends with': 'end with', 'starts with': 'start with', equals: 'equal' }[verb]) : ' ' + (verb === 'equals' ? 'equals' : verb)) + ' ' + code("'" + inner2 + "'") + ic;
            }
          }
          return term(Lh) + (neg2 ? ' does not match' : ' matches') + ' the pattern ' + term(Rh) + ic;
        }
        return term(Lh) + (neg2 ? ' does not match ' : ' matches ') + term(Rh);
      }
    }
    var t = term(items);
    return /^\u0001[^\u0001]*\u0002$/.test(t) ? t + ' is true' : t;
  }
  function isAnyAll(R) { return R.length >= 2 && R[0].t === 'word' && /^(ANY|ALL|SOME)$/.test(R[0].u); }

  /* ───────────── descriptions of sources ───────────── */
  function srcName(s) {
    if (s.kind === 'subquery') return 'a subquery' + (s.alias ? ' ' + code(s.alias) : '');
    if (s.kind === 'func') return code(s.name || s.text) + (s.alias ? ' as ' + code(s.alias) : '');
    return code(s.cleanName) + (s.alias && s.alias !== s.cleanName ? ' (as ' + code(s.alias) + ')' : '');
  }
  var JOIN_TEXT = [
    [/CROSS/, 'pairs every row with every row of', 'CROSS JOIN multiplies the two row counts'],
    [/FULL/, 'keeps all rows from both sides, matching where it can, with', 'FULL JOIN keeps unmatched rows from both sides'],
    [/LEFT.*(SEMI)|SEMI/, 'keeps rows that have a match in', 'SEMI JOIN returns left rows only'],
    [/ANTI/, 'keeps rows that have no match in', 'ANTI JOIN returns left rows without a match'],
    [/LEFT/, 'keeps every row so far and attaches matching rows from', 'LEFT JOIN keeps unmatched left rows (right columns become NULL)'],
    [/RIGHT/, 'keeps every row of the joined table and attaches matching rows so far from', 'RIGHT JOIN keeps unmatched right rows'],
    [/NATURAL/, 'joins on all columns with the same name in', 'NATURAL JOIN matches on every same-named column'],
    [/APPLY/, 'runs a per-row lookup against', 'APPLY runs once per row'],
    [/./, 'keeps only the rows that match in', 'INNER JOIN keeps only matching rows']
  ];
  function joinInfo(type) { for (var i = 0; i < JOIN_TEXT.length; i++) if (JOIN_TEXT[i][0].test(type)) return JOIN_TEXT[i]; return JOIN_TEXT[JOIN_TEXT.length - 1]; }
  function joinLabel(type) { return (type || 'JOIN').replace(/\bOUTER\b\s*/, '').trim() || 'JOIN'; }

  function sourceBrief(s) {
    if (s.kind === 'subquery' && s.node) return 'a subquery that ' + brief(s.node);
    return srcName(s);
  }
  /* one-line "what this query does" */
  function brief(node) {
    if (!node) return 'runs a query';
    var b = node.blocks[0]; if (!b) return 'runs a query';
    if (b.sub) return brief(b.sub);
    var parts = [];
    var srcs = b.seq.map(function (x) { return x.src; });
    var names = srcs.slice(0, 3).map(function (s) { return s.kind === 'subquery' ? 'a subquery' : srcName(s); });
    var agg = b.items.some(function (i) { return i.kind === 'aggregate'; }) || (b.groupBy && b.groupBy.length);
    parts.push((agg ? 'summarises ' : 'reads ') + (names.join(', ') || 'no table') + (srcs.length > 3 ? ' and ' + (srcs.length - 3) + ' more' : ''));
    if (b.where) { var cs = splitBool(stripParens(b.where)); parts.push('keeping rows where ' + cond(cs[0].items) + (cs.length > 1 ? ' (+' + (cs.length - 1) + ' more condition' + (cs.length > 2 ? 's' : '') + ')' : '')); }
    if (b.groupBy && b.groupBy.length && !b.groupAll) parts.push('one row per ' + b.groupBy.slice(0, 3).map(function (g) { var t = txt(g), it = /^\d+$/.test(t) ? b.items[+t - 1] : null; return code(it ? (it.outName || it.text) : t); }).join(', '));
    if (b.items.some(function (i) { return i.kind === 'window'; })) parts.push('with window calculations');
    if (node.blocks.length > 1) parts.push('combined with ' + (node.blocks.length - 1) + ' more result set(s)');
    return parts.join(', ');
  }

  /* ───────────── whole-statement analysis ───────────── */

  /* ───────────── optional schema (pasted DDL) ───────────── */
  function lc(x) { return String(x || '').replace(/[`"\[\]]/g, '').toLowerCase(); }
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  var CONSTRAINT_START = /^(PRIMARY|FOREIGN|UNIQUE|CONSTRAINT|CHECK|INDEX|KEY|LIKE|EXCLUDE|PERIOD|FULLTEXT|SPATIAL)$/;
  var COL_STOP = /^(NOT|NULL|DEFAULT|PRIMARY|REFERENCES|UNIQUE|CHECK|COLLATE|GENERATED|AUTO_INCREMENT|AUTOINCREMENT|OPTIONS|COMMENT|IDENTITY|CONSTRAINT|ENCODE|DISTKEY|SORTKEY)$/;
  /* accepts CREATE TABLE statements, "name(col type, …)" and "name: col, col type" lines */
  S.parseSchema = function (text, dialect) {
    if (!text || !String(text).trim()) return null;
    var schema = { tables: {}, short: {}, nTables: 0, nCols: 0, warnings: [] };
    function add(name, cols) {
      var key = lc(name); if (!key || !cols.length) return;
      var t = { name: name.replace(/[`"\[\]]/g, ''), cols: cols, key: key };
      if (!has(schema.tables, key)) schema.nTables++;
      schema.tables[key] = t; schema.nCols += cols.length;
      var last = key.split('.').pop();
      schema.short[last] = has(schema.short, last) && schema.short[last] !== key ? '*' : key;
    }
    var rest = [];
    String(text).split('\n').forEach(function (line) {
      var m = /^\s*([A-Za-z0-9_.`"\[\]-]+)\s*:\s*(.+?)\s*$/.exec(line);
      if (m && line.indexOf('(') < 0) add(m[1], m[2].split(',').map(function (x) { var q = x.trim().split(/\s+/); return { name: q[0].replace(/[`"\[\]]/g, ''), type: q.slice(1).join(' ') }; }).filter(function (c) { return c.name; }));
      else rest.push(line);
    });
    var tk = S.tokenize(rest.join('\n'), dialect);
    S.splitStatements(tk.tokens).forEach(function (st) {
      var toks = st.filter(function (t) { return t.t !== 'lc' && t.t !== 'bc' && !(t.t === 'punct' && t.v === ';'); });
      if (!toks.length) return;
      var items = clean(S.buildTree(toks, schema.warnings)), gi = -1, k;
      for (k = 0; k < items.length; k++) if (isParen(items[k]) && !startsQuery(items[k])) { gi = k; break; }
      if (gi < 1) return;
      if (!(items.some(function (x) { return isWd(x, 'TABLE'); }) || gi <= 3)) return;
      var idx = gi - 1, parts = [];
      while (idx >= 0 && (items[idx].t === 'word' || items[idx].t === 'qid')) { parts.unshift(items[idx].v); if (isPu(items[idx - 1], '.')) idx -= 2; else break; }
      if (!parts.length) return;
      var cols = [];
      splitCommas(items[gi].items).forEach(function (p) {
        var f = p[0]; if (!f || (f.t !== 'word' && f.t !== 'qid')) return;
        if (f.t === 'word' && CONSTRAINT_START.test(f.u)) {
          var hard = /^(PRIMARY|FOREIGN|CONSTRAINT|CHECK|EXCLUDE|PERIOD|FULLTEXT|SPATIAL|LIKE)$/.test(f.u);
          if (hard && (f.u !== 'LIKE' || p.length > 1)) return;
          /* UNIQUE / KEY / INDEX are constraints unless they look like a column "key varchar(20)" */
          if (!hard && p[1] && (p[1].k || (p[1].t === 'word' && /^(KEY|INDEX)$/.test(p[1].u)) || (p[1].t === 'word' && p[2] && p[2].k && !S.TYPES[p[1].u]))) return;
        }
        var type = [], j = 1; while (j < p.length && !(p[j].t === 'word' && COL_STOP.test(p[j].u))) { type.push(p[j]); j++; }
        cols.push({ name: f.v.replace(/[`"\[\]]/g, ''), type: type.length ? txt(type) : '' });
      });
      add(parts.join('.'), cols);
    });
    return schema;
  };
  function findTable(schema, name) {
    var k = lc(name); if (!schema || !k) return null;
    if (has(schema.tables, k)) return schema.tables[k];
    var last = k.split('.').pop();
    if (has(schema.short, last) && schema.short[last] !== '*') return schema.tables[schema.short[last]];
    var hit = null; Object.keys(schema.tables).forEach(function (t) { if (t.slice(-(k.length + 1)) === '.' + k) hit = hit === null ? schema.tables[t] : false; });
    return hit || null;
  }
  function family(t) {
    t = String(t || '').toUpperCase();
    if (/^(INT|INTEGER|BIGINT|SMALLINT|TINYINT|INT64|SERIAL|BIGSERIAL|FLOAT|DOUBLE|REAL|NUMERIC|DECIMAL|NUMBER|BIGNUMERIC|MONEY)/.test(t)) return 'number';
    if (/^(CHAR|VARCHAR|NVARCHAR|NCHAR|TEXT|STRING|CLOB|UUID|CITEXT)/.test(t)) return 'text';
    if (/^(DATE|DATETIME|TIMESTAMP|TIME)/.test(t)) return 'date/time';
    if (/^BOOL/.test(t)) return 'boolean';
    return '';
  }
  function lev(a, b) {
    var m = a.length, n = b.length, d = [], i, j;
    for (i = 0; i <= m; i++) d[i] = [i];
    for (j = 1; j <= n; j++) d[0][j] = j;
    for (i = 1; i <= m; i++) for (j = 1; j <= n; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
    return d[m][n];
  }
  function nearest(word, list) {
    var best = null, bd = 99; word = lc(word);
    list.forEach(function (w) { var d = lev(word, lc(w)); if (d < bd) { bd = d; best = w; } });
    return best !== null && bd <= Math.max(1, Math.min(3, Math.floor(word.length / 3))) ? best : null;
  }
  /* what each source in a SELECT block exposes: {map: alias→entry, order: [entry], unknown: some source has unknown columns} */
  function buildScope(b, ctx) {
    var sc = { map: {}, order: [], unknown: false };
    b.seq.forEach(function (x) {
      var s = x.src, key = lc(s.alias || (s.cleanName || '').split('.').pop() || ''), cols = null, tbl = null;
      if (s.kind === 'table') {
        var k = lc(s.cleanName);
        if (has(ctx.cteCols, k)) cols = ctx.cteCols[k];
        else if (ctx.schema) { tbl = findTable(ctx.schema, s.cleanName); cols = tbl ? tbl.cols : null; }
      } else if (s.kind === 'subquery' && s.node) cols = outputCols(s.node, ctx);
      var e = { key: key, src: s, cols: cols, table: tbl, set: null };
      if (cols) { e.set = {}; cols.forEach(function (c) { e.set[lc(c.name)] = c; }); } else sc.unknown = true;
      if (key && !sc.map[key]) sc.map[key] = e;
      sc.order.push(e);
    });
    return sc;
  }
  /* output columns of a query (names + types when known), or null when a star cannot be expanded */
  function outputCols(node, ctx) {
    var b = node.blocks[0]; if (!b) return null;
    if (b.sub) return outputCols(b.sub, ctx);
    if (b._cols !== undefined) return b._cols;
    b._cols = null;
    var sc = buildScope(b, ctx), out = [], ok = true;
    b.items.forEach(function (it) {
      if (it.kind === 'star') {
        var q = /^(.+?)\s*\.\s*\*/.exec(txt(it.core || it.items)), except = {}, m = /EXCEPT\s*\(([^)]*)\)/i.exec(it.text);
        if (m) m[1].split(',').forEach(function (x) { except[lc(x.trim())] = 1; });
        var ents = q ? [sc.map[lc(q[1].split('.').pop())]] : sc.order;
        ents.forEach(function (e) { if (!e || !e.cols) { ok = false; return; } e.cols.forEach(function (c) { if (!has(except, lc(c.name))) out.push({ name: c.name, type: c.type || '' }); }); });
        return;
      }
      var type = '';
      if (it.kind === 'column' && it.outName) { var r = refs(it.core)[0], res = r ? resolveRef(r, sc) : null; if (res && res.col) type = res.col.type || ''; }
      out.push({ name: it.outName || '', type: type });
    });
    b._cols = ok ? out : null;
    return b._cols;
  }
  function resolveRef(r, sc) {
    var parts = r.full.replace(/[`"\[\]]/g, '').split('.'), first = parts[0].toLowerCase();
    if (parts.length >= 2 && sc.map[first]) { var e = sc.map[first]; return { entry: e, name: parts[1], col: e.set ? e.set[parts[1].toLowerCase()] : undefined }; }
    if (parts.length === 1) { var hits = sc.order.filter(function (e) { return e.set && has(e.set, first); }); if (hits.length === 1) return { entry: hits[0], name: parts[0], col: hits[0].set[first] }; return { hits: hits }; }
    return null;
  }
  function allColNames(sc) { var out = []; sc.order.forEach(function (e) { if (e.cols) e.cols.forEach(function (c) { out.push(c.name); }); }); return out; }

  /* checks that need column lists: unknown tables / columns, ambiguous columns, mismatched join key types */
  function schemaChecks(b, ctx, scope, sc) {
    b.seq.forEach(function (x) {
      var s = x.src; if (s.kind !== 'table') return;
      if (has(ctx.cteCols, lc(s.cleanName)) || findTable(ctx.schema, s.cleanName)) return;
      var near = nearest(s.cleanName.split('.').pop(), Object.keys(ctx.schema.short).filter(function (k) { return ctx.schema.short[k] !== '*'; }));
      addIssue(ctx, 'warn', 'unknown-table', 'Table ' + s.cleanName + ' is not in your schema', 'The schema you pasted has no table called ' + s.cleanName + '.' + (near ? ' Did you mean ' + near + '?' : ''), 'Check the name, or add the table to the schema box.', s.items, scope);
    });
    var aliasSet = {}; b.items.forEach(function (it) { if (it.alias) aliasSet[lc(it.alias)] = 1; });
    var win = {}; if (b.windows) splitCommas(b.windows).forEach(function (p) { if (p[0]) win[lc(p[0].v)] = 1; });
    var targets = [];
    b.items.forEach(function (it) { if (it.kind !== 'star') targets.push(it.core || it.items); });
    if (b.where) targets.push(b.where);
    b.joins.forEach(function (j) { if (j.on) targets.push(j.on); });
    [b.having, b.qualify].forEach(function (c) { if (c) targets.push(c); });
    (b.groupBy || []).concat(b.orderBy || []).forEach(function (g) { targets.push(g); });
    var parents = ctx.scopes.slice(0, -1);
    function outerHas(first) { return parents.some(function (p) { return p.unknown || p.map[first] || p.order.some(function (e) { return e.set && has(e.set, first); }); }); }
    targets.forEach(function (items) {
      refs(items).forEach(function (r) {
        var parts = r.full.replace(/[`"\[\]]/g, '').split('.'), first = parts[0].toLowerCase(), loc = { t: r.full, i: [{ s: r.s, e: r.e }] };
        if (parts.length === 1) {
          if (aliasSet[first] || win[first] || /^\d+$/.test(first) || sc.unknown) return;
          var hits = sc.order.filter(function (e) { return e.set && has(e.set, first); });
          if (hits.length === 1) return;
          if (hits.length > 1) { addIssue(ctx, 'warn', 'ambiguous-column', 'Column ' + r.full + ' is ambiguous', r.full + ' exists in ' + hits.map(function (h) { return h.key || h.src.cleanName; }).join(' and ') + ', so the database cannot tell which one you mean.', 'Prefix it with the table alias.', loc, scope); return; }
          if (outerHas(first)) return;
          var nr = nearest(r.full, allColNames(sc));
          addIssue(ctx, 'error', 'unknown-column', 'Column ' + r.full + ' not found', 'None of the tables in this query has a column called ' + r.full + '.' + (nr ? ' Did you mean ' + nr + '?' : ''), 'Check the spelling, or the table it should come from.', loc, scope);
          return;
        }
        var e = sc.map[first];
        if (!e) {
          for (var k = parents.length - 1; k >= 0 && !e; k--) e = parents[k].map[first];
          if (!e) {
            if (sc.unknown || outerHas(first) || sc.order.some(function (en) { return en.set && has(en.set, first); })) return;
            addIssue(ctx, 'error', 'unknown-alias', 'No table or alias called ' + parts[0], 'The query refers to ' + r.full + ' but nothing in FROM / JOIN is called ' + parts[0] + '.', 'Check the alias spelling.', loc, scope);
            return;
          }
        }
        if (e.set && !has(e.set, parts[1].toLowerCase())) {
          var nc = nearest(parts[1], (e.cols || []).map(function (c) { return c.name; }));
          addIssue(ctx, 'error', 'unknown-column', 'Column ' + r.full + ' not found', (e.table ? 'Table ' + e.table.name : 'The source ' + (e.key || '')) + ' has no column called ' + parts[1] + '.' + (nc ? ' Did you mean ' + nc + '?' : ''), 'Check the spelling.', loc, scope);
        }
      });
    });
    b.joins.forEach(function (j) {
      if (!j.on) return;
      splitBool(j.on).forEach(function (p) {
        var it = stripParens(p.items), eq = -1;
        for (var k = 0; k < it.length; k++) if (it[k].t === 'op' && it[k].v === '=') { eq = k; break; }
        if (eq < 1) return;
        var L = it.slice(0, eq), R = it.slice(eq + 1);
        if (!isIdentPath(L) || !isIdentPath(R)) return;
        var a = resolveRef(refs(L)[0], sc), c = resolveRef(refs(R)[0], sc);
        if (!(a && a.col && c && c.col)) return;
        var fa = family(a.col.type), fc = family(c.col.type);
        if (fa && fc && fa !== fc) addIssue(ctx, 'warn', 'join-type-mismatch', 'Join compares ' + fa + ' with ' + fc, txt(L) + ' is ' + a.col.type + ' but ' + txt(R) + ' is ' + c.col.type + '. The database converts one side, which can silently change matches and stops indexes from being used.', 'Cast one side explicitly, or fix the column type.', p.items, scope);
      });
    });
  }

  /* ───────────── lineage graph ───────────── */
  function gNode(ctx, id, label, kind) { if (!ctx.graph.nodes[id]) { ctx.graph.nodes[id] = { id: id, label: label, kind: kind }; ctx.graph.order.push(id); } }
  function gEdge(ctx, from, to, label, dashed) {
    var key = from + '>' + to + '>' + (label || '');
    if (from === to || ctx.graph.seen[key]) return; ctx.graph.seen[key] = 1;
    ctx.graph.edges.push({ from: from, to: to, label: label || '', dashed: !!dashed });
  }
  function nestedId(ctx, scope, label, kind, edgeLabel, dashed) {
    var id = 'sub:' + (++ctx.gseq); gNode(ctx, id, label, kind); gEdge(ctx, id, scope.id || 'result', edgeLabel, dashed); return id;
  }


  /* ───────────── syntax-level checks: typos, stray commas, impossible values ───────────── */
  var STARTERS = { SELECT: 1, WITH: 1, INSERT: 1, UPDATE: 1, DELETE: 1, MERGE: 1, CREATE: 1, DROP: 1, ALTER: 1, TRUNCATE: 1, VALUES: 1, EXPLAIN: 1, SET: 1, DECLARE: 1, BEGIN: 1, COMMIT: 1, ROLLBACK: 1, USE: 1, SHOW: 1, DESCRIBE: 1, DESC: 1, GRANT: 1, REVOKE: 1, CALL: 1, EXEC: 1, EXECUTE: 1, REPLACE: 1, ANALYZE: 1, VACUUM: 1, COPY: 1, PRAGMA: 1, TABLE: 1, IF: 1, FOR: 1, WHILE: 1, RETURN: 1, LOCK: 1, GO: 1, PRINT: 1, COMMENT: 1, RENAME: 1, CACHE: 1, OPTIMIZE: 1, LOAD: 1, UNLOAD: 1, EXPORT: 1, ASSERT: 1, RAISE: 1, LOOP: 1, ELSE: 1, END: 1, SAVEPOINT: 1, RELEASE: 1, START: 1, FLUSH: 1, KILL: 1, LIST: 1, GET: 1, PUT: 1, REFRESH: 1 };
  var REPEATABLE = /^(SELECT|FROM|WHERE|AND|OR|GROUP|ORDER|HAVING|JOIN|ON|AS|THEN|ELSE|WHEN|LIMIT|BY|UNION|INTO|VALUES|SET|BETWEEN|LIKE)$/;
  var TARGETS_START = ['SELECT', 'WITH', 'INSERT', 'UPDATE', 'DELETE', 'MERGE', 'CREATE', 'DROP', 'ALTER', 'TRUNCATE', 'VALUES', 'EXPLAIN'];
  var TARGETS_CLAUSE = ['FROM', 'WHERE', 'GROUP', 'ORDER', 'HAVING', 'LIMIT', 'UNION', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'QUALIFY', 'OFFSET', 'SELECT'];
  function knownWord(u) { return KEYWORDS[u] || FUNCS[u] || TYPES[u] || S.AGGS[u] || STARTERS[u] || /^(BY|ON|AS|IS|IN|OR|ASC|DESC|ALL|ANY|SOME|OUTER|FULL|NATURAL|USING|WINDOW|OVER|PARTITION|ROWS|RANGE|UNNEST|OFFSET|FETCH|TABLE|VIEW|INDEX|IF|EXISTS|TEMP|TEMPORARY|RECURSIVE|MATERIALIZED|LATERAL|NULLS|FIRST|LAST|ONLY|TOP|PERCENT|TIES|KEY|COLUMN|ADD|RENAME|TO)$/.test(u); }
  function nearestKeyword(word, list) {
    var u = word.toUpperCase(), best = null, bd = 9;
    if (u.length < 3) return null;
    list.forEach(function (k) { if (Math.abs(k.length - u.length) > 2) return; var d = lev(u, k); if (d < bd) { bd = d; best = k; } });
    var thr = u.length <= 5 ? 1 : 2;
    return best && bd <= thr && bd < u.length / 2 + 0.01 ? best : null;
  }
  function caseLike(orig, kw) { return orig === orig.toLowerCase() ? kw.toLowerCase() : kw; }
  function isOperand(t) { return !!t && (t.t === 'word' ? !(KEYWORDS[t.u] && !/^(NULL|TRUE|FALSE)$/.test(t.u)) : (t.t === 'qid' || t.t === 'num' || t.t === 'str' || t.t === 'param' || (t.k === 'group'))); }
  function schemaHasName(schema, name) {
    if (!schema) return false; var k = lc(name);
    if (has(schema.tables, k) || has(schema.short, k)) return true;
    return Object.keys(schema.tables).some(function (t) { return schema.tables[t].cols.some(function (c) { return lc(c.name) === k; }); });
  }
  /* finds keyword typos; returns {items: copy of the tree with them corrected, typos: [{tok, kw}]} so the rest of the
     analysis can proceed "as if the user meant it" */
  function findTypos(items, schema) {
    var typos = [];
    function fixTok(tok, kw) { typos.push({ tok: tok, kw: kw, was: tok.v }); return Object.assign({}, tok, { v: caseLike(tok.v, kw), u: kw }); }
    function go(arr, top) {
      var out = [];
      for (var i = 0; i < arr.length; i++) {
        var n = arr[i], prev = arr[i - 1], next = arr[i + 1], cur = n;
        if (n.t === 'word' && prev && prev.t === 'word' && prev.u === n.u && REPEATABLE.test(n.u)) { typos.push({ tok: n, prevTok: prev, kw: n.u, was: n.v, dup: true }); continue; }
        if (n.t === 'word' && !knownWord(n.u) && !schemaHasName(schema, n.v)) {
          if (i === 0 && top && !isPu(next, '.') && !isParen(next)) {
            var k0 = nearestKeyword(n.v, TARGETS_START); if (k0) cur = fixTok(n, k0);
          } else if (i === 0 && !top && next && (next.t === 'word' || (next.t === 'op' && next.v === '*')) && !isPu(next, '.')) {
            if (nearestKeyword(n.v, ['SELECT']) === 'SELECT') cur = fixTok(n, 'SELECT');
          } else if (i > 0 && isOperand(prev) && next && !isPu(next, '.') && !isPu(next, ',') && !isParen(next) && !(next.t === 'op' && /^(=|<|>|<=|>=|<>|!=|\+|-|\*|\/|\|\|)$/.test(next.v) && false)) {
            var k1 = nearestKeyword(n.v, TARGETS_CLAUSE);
            /* an alias would be followed by a comma or a clause keyword, not by another operand */
            if (k1 && (isOperand(next) || (next.t === 'word' && !KEYWORDS[next.u]) || (next.t === 'op' && next.v === '*') || ((k1 === 'GROUP' || k1 === 'ORDER') && isWd(next, 'BY')))) cur = fixTok(n, k1);
          }
        }
        if (n.k === 'group' || n.k === 'case') { var kids = go(n.items, false); cur = Object.assign({}, n, { items: kids }); }
        out.push(cur);
      }
      return out;
    }
    var fixed = go(items, true);
    return { items: fixed, typos: typos };
  }
  var DATE_RE = /^'(\d{4})-(\d{2})-(\d{2})(?:[ T][\d:.]+Z?)?'$/;
  function validDate(y, m, d) { var dt = new Date(Date.UTC(y, m - 1, d)); return m >= 1 && m <= 12 && dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d; }
  function litVal(t) {
    if (!t) return null;
    if (t.t === 'num') return { k: 'n', v: +t.v };
    var m = t.t === 'str' && DATE_RE.exec(t.v); if (m) return { k: 'd', v: Date.UTC(+m[1], +m[2] - 1, +m[3]) };
    return null;
  }
  function syntaxChecks(items, ctx, typos, node) {
    var scope = { label: 'statement', depth: 0 }, d = ctx.dialect;
    typos.forEach(function (t) {
      if (t.dup) { addIssue(ctx, 'error', 'double-keyword', 'Repeated keyword ' + t.kw, t.kw + ' appears twice in a row. The analysis below ignores the repeat.', 'Remove the duplicate.', [t.prevTok, t.tok], scope, { s: t.prevTok.e, e: t.tok.e, text: '', label: 'Remove the duplicate' }); return; }
      addIssue(ctx, 'error', 'typo-keyword', '"' + t.was + '" looks like a misspelled ' + t.kw, '"' + t.was + '" is not a SQL keyword, so the database will treat it as a name and fail. The analysis below reads it as ' + t.kw + '.', 'Replace it with ' + t.kw + '.', { t: t.was, i: [t.tok] }, scope, { s: t.tok.s, e: t.tok.e, text: caseLike(t.was, t.kw), label: 'Change to ' + caseLike(t.was, t.kw) });
    });
    var firstTok = items[0];
    if (!typos.filter(function (t) { return !t.dup; }).length && firstTok && firstTok.t === 'word' && !STARTERS[firstTok.u] && !isParen(items[1]) && node.type === 'other')
      addIssue(ctx, 'warn', 'unknown-start', 'Statement does not start with a SQL keyword', '"' + firstTok.v + '" is not a keyword that starts a statement (SELECT, WITH, INSERT, UPDATE, DELETE, CREATE …), so this was not recognised as a query.', 'Check the first word, or whether part of the statement is missing.', [firstTok], scope);
    if (node.type === 'other' && !typos.filter(function (t) { return !t.dup; }).length) {
      var cl = splitClauses(items).map(function (c) { return c.kw; });
      if (cl.indexOf('FROM') >= 0 && cl.indexOf('SELECT') < 0) addIssue(ctx, 'error', 'no-select', 'FROM without SELECT', 'A query needs a SELECT before FROM.', 'Add SELECT and the columns you want.', items.slice(0, 3), scope);
    }
    (function scan(arr) {
      for (var i = 0; i < arr.length; i++) {
        var n = arr[i], prev = arr[i - 1];
        if (n.k === 'group' || n.k === 'case') { scan(n.items); continue; }
        if (n.t === 'op' && n.v === '==') addIssue(ctx, 'warn', 'double-equals', '"==" is not SQL', 'SQL compares with a single "=". Most databases reject "==".', 'Use =.', [n], scope, { s: n.s, e: n.e, text: '=', label: 'Change to =' });
        if (n.t === 'qid' && /^"/.test(n.v) && prev && ((prev.t === 'op' && /^(=|<>|!=|<|>|<=|>=)$/.test(prev.v)) || isWd(prev, 'LIKE') || isWd(prev, 'ILIKE')) && /^(standard|postgres|snowflake|tsql|sqlite)$/.test(d)) {
          var inner = n.v.slice(1, -1).replace(/""/g, '"');
          addIssue(ctx, 'warn', 'double-quoted-string', 'Double quotes are an identifier here, not a string', n.v + ' is read as a column or table name in ' + S.DIALECTS[d].name + ', so this compares against a column called ' + inner + '.', "Use single quotes for text values.", [n], scope, { s: n.s, e: n.e, text: "'" + inner.replace(/'/g, "''") + "'", label: 'Use single quotes' });
        }
        if (n.t === 'str') {
          var m = DATE_RE.exec(n.v);
          if (m && !validDate(+m[1], +m[2], +m[3])) addIssue(ctx, 'error', 'invalid-date', 'Impossible date ' + n.v, 'There is no ' + m[0].slice(1, 11) + ' in the calendar, so the query fails or silently matches nothing.', 'Check the month and day.', [n], scope);
        }
        if (isWd(n, 'BETWEEN')) {
          var j = i + 1, and = -1;
          while (j < arr.length) { if (isWd(arr[j], 'AND')) { and = j; break; } j++; }
          if (and > i + 1 && arr[and + 1]) {
            var lo = litVal(arr[i + 1]), hi = litVal(arr[and + 1]), L = arr[i + 1], H = arr[and + 1];
            if (lo && hi && lo.k === hi.k && and === i + 2 && lo.v > hi.v)
              addIssue(ctx, 'error', 'reversed-range', 'BETWEEN range is back to front', L.v + ' is greater than ' + H.v + ', and BETWEEN needs the smaller value first, so no row can match.', 'Swap the two values.', [L, H], scope, { s: L.s, e: H.e, text: H.v + ' AND ' + L.v, label: 'Swap the values' });
            var col = arr[i - 1];
            if (col && (col.t === 'word' || col.t === 'qid') && /(_at|_ts|_time|timestamp|datetime)$/i.test(col.v.replace(/[`"\[\]]/g, '')) && arr[and + 1].t === 'str' && /^'\d{4}-\d{2}-\d{2}'$/.test(arr[and + 1].v))
              addIssue(ctx, 'info', 'between-end-of-day', 'BETWEEN with a date on a timestamp column', col.v + ' looks like a timestamp, and ' + arr[and + 1].v + ' means midnight at the start of that day, so rows later on that day are left out.', "Use col >= start AND col < the day after the end.", { t: txt(arr.slice(i - 1, and + 2)), i: arr.slice(i - 1, and + 2) }, scope);
          }
        }
      }
    })(items);
    (function deep(arr) { arr.forEach(function (n) { if (n.k === 'group' || n.k === 'case') { if (n.k === 'group') { /* nothing extra at group level */ } } }); })(items);
  }

  function analyseNode(node, ctx, scope) {
    /* scope: {label, depth} ; ctx collects stats, tables, issues */
    scope = scope || { label: 'main query', depth: 0 };
    if (!scope.id) scope.id = 'result';
    node.ctes.forEach(function (c) {
      ctx.stats.ctes++;
      var cid = 'cte:' + lc(c.name);
      gNode(ctx, cid, c.name, 'cte');
      ctx.cteCols[lc(c.name)] = null; /* known as a CTE before its body is read (recursive CTEs) */
      if (c.node) { analyseNode(c.node, ctx, { label: 'CTE ' + c.name, depth: scope.depth + 1, isCte: true, id: cid }); ctx.cteCols[lc(c.name)] = outputCols(c.node, ctx); }
    });
    /* unused CTE detection */
    node.ctes.forEach(function (c, ci) {
      var used = false, re = new RegExp('(^|[^A-Za-z0-9_$])' + c.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^A-Za-z0-9_$]|$)', 'i');
      var later = node.ctes.slice(ci + 1).map(function (x) { return x.node ? x.node.raw : []; }).concat([node.raw.filter(function (x) { return true; })]);
      /* search the raw tokens of later CTEs and of the main statement (minus the WITH clause itself) */
      node.ctes.slice(ci + 1).forEach(function (x) { if (x.node && re.test(txtAll(x.node.raw))) used = true; });
      node.blocks.forEach(function (b) { if (mentions(b, re)) used = true; });
      if (!used && node.blocks.length) addIssue(ctx, 'warn', 'unused-cte', 'CTE ' + c.name + ' is never used', 'The CTE is defined in the WITH clause but nothing refers to it.', 'Remove it, or use it in the main query.', { t: c.name, i: c.nameTok ? [c.nameTok] : [] }, scope);
    });
    node.blocks.forEach(function (b, bi) {
      if (b.sub) { analyseNode(b.sub, ctx, { label: 'subquery', depth: scope.depth + 1 }); return; }
      analyseBlock(b, node, ctx, scope, bi);
    });
    if (node.blocks.length > 1) {
      node.blocks.slice(1).forEach(function (b) {
        ctx.stats.unions++;
        if (/^(UNION|UNION DISTINCT)$/.test(b.op)) addIssue(ctx, 'info', 'union-distinct', 'UNION removes duplicates', 'UNION (without ALL) sorts or hashes the combined result to drop duplicate rows, which costs time on large sets.', 'Use UNION ALL when duplicates cannot occur or do not matter.', { t: b.op, i: b.opTok ? [b.opTok] : [] }, scope);
      });
      var widths = node.blocks.map(function (b) { return b.items.some(function (i) { return i.kind === 'star'; }) ? -1 : b.items.length; });
      var known = widths.filter(function (w) { return w >= 0; });
      if (known.length > 1 && known.some(function (w) { return w !== known[0]; })) addIssue(ctx, 'error', 'setop-width', 'Set operation with different column counts', 'The parts of the UNION / INTERSECT / EXCEPT return ' + known.join(', ') + ' columns, but each part must return the same number.', 'Line the column lists up, in the same order.', '', scope);
    }
  }
  function txtAll(items) { return items.map(function (x) { return x.k ? txtAll(x.items) : x.v || ''; }).join(' '); }
  function mentions(b, re) {
    var found = false;
    b.seq.forEach(function (x) { if (re.test(x.src.cleanName || '') || (x.src.node && re.test(txtAll(x.src.node.raw))) || (x.src.args && re.test(txtAll([x.src.args])))) found = true; });
    [b.where, b.having, b.qualify].forEach(function (c) { if (c && re.test(txtAll(c))) found = true; });
    b.items.forEach(function (i) { if (re.test(txtAll(i.items))) found = true; });
    b.joins.forEach(function (j) { if (j.on && re.test(txtAll(j.on))) found = true; });
    return found;
  }
  /* `at` is a text snippet, a list of tree items (the finding is then located in the source), or {t: text, i: items} */
  function addIssue(ctx, sev, id, title, detail, fix, at, scope, edit) {
    var pos = null, text = '';
    if (Array.isArray(at)) { pos = S.span(at); text = snippet(at); }
    else if (at && typeof at === 'object') { pos = S.span(at.i || []); text = at.t || snippet(at.i || []); }
    else text = at ? String(at) : '';
    var key = id + '|' + title + '|' + text + '|' + (scope ? scope.label : ''), prev = ctx.seen[key];
    if (prev) { if (pos && (!prev.pos || pos[0] !== prev.pos[0]) && !(prev.also || []).some(function (p) { return p[0] === pos[0]; })) (prev.also = prev.also || []).push(pos); return; }
    var issue = { sev: sev, id: id, title: title, detail: detail, fix: fix || '', at: text ? short(text, 140) : '', pos: pos, also: null, edit: edit || null, where: scope ? scope.label : '' };
    ctx.seen[key] = issue; ctx.issues.push(issue);
  }

  var FUNC_ON_COL = /^(DATE|DATE_TRUNC|TIMESTAMP_TRUNC|DATETIME_TRUNC|YEAR|MONTH|DAY|HOUR|LOWER|UPPER|TRIM|LTRIM|RTRIM|CAST|SAFE_CAST|SUBSTR|SUBSTRING|COALESCE|IFNULL|NVL|ISNULL|TO_CHAR|FORMAT_DATE|FORMAT_TIMESTAMP|EXTRACT|CONCAT|LEFT|RIGHT|LENGTH|LEN|ROUND|FLOOR|CEIL|CEILING|DATE_DIFF|DATEDIFF|STRFTIME|TO_DATE|DATEPART|TIMESTAMP|DATETIME)$/;
  function analyseBlock(b, node, ctx, scope, bi) {
    var sc = ctx.schema ? buildScope(b, ctx) : null;
    if (sc) ctx.scopes.push(sc);
    try { analyseBlockInner(b, node, ctx, scope, bi); if (sc) schemaChecks(b, ctx, scope, sc); }
    finally { if (sc) ctx.scopes.pop(); }
  }
  function analyseBlockInner(b, node, ctx, scope, bi) {
    var tag = scope.label, dialect = ctx.dialect;
    var top = scope.depth === 0;
    ctx.stats.blocks++;
    b.seq.forEach(function (x) {
      var s = x.src, jl = x.join ? joinLabel(x.join.type).replace(/\s*JOIN$/, '') || 'JOIN' : '';
      if (s.kind === 'subquery' && s.node) { ctx.stats.subqueries++; analyseNode(s.node, ctx, { label: 'subquery' + (s.alias ? ' ' + s.alias : ''), depth: scope.depth + 1, id: nestedId(ctx, scope, 'subquery' + (s.alias ? ' ' + s.alias : ''), 'sub', jl, false) }); }
      else if (s.kind === 'table') {
        ctx.tables.push({ name: s.cleanName, alias: s.alias, role: x.join ? 'joined' : 'source', scope: tag, ctes: ctx.cteNames });
        var tk = lc(s.cleanName);
        if (has(ctx.cteCols, tk)) gEdge(ctx, 'cte:' + tk, scope.id, jl);
        else { gNode(ctx, 't:' + tk, s.cleanName, 'table'); gEdge(ctx, 't:' + tk, scope.id, jl); }
      } else if (s.kind === 'func') { var fid = 'f:' + lc(s.name || s.text); gNode(ctx, fid, s.name || 'function', 'func'); gEdge(ctx, fid, scope.id, jl); }
    });
    b.joins.forEach(function (j) { ctx.stats.joins++; });
    b.items.forEach(function (it) {
      if (it.kind === 'aggregate') ctx.stats.aggs++;
      if (it.kind === 'window') ctx.stats.windows++;
      walk(it.items, function (n) { if (startsQuery(n)) { ctx.stats.subqueries++; analyseNode(parseStatement(n.items, 'subquery'), ctx, { label: 'subquery in SELECT', depth: scope.depth + 1, id: nestedId(ctx, scope, 'subquery', 'filter', '', true) }); return false; } });
    });
    [b.where, b.having, b.qualify].forEach(function (c) { if (c) walk(c, function (n) { if (startsQuery(n)) { ctx.stats.subqueries++; analyseNode(parseStatement(n.items, 'subquery'), ctx, { label: 'subquery in filter', depth: scope.depth + 1, id: nestedId(ctx, scope, 'subquery', 'filter', '', true) }); return false; } }); });
    b.joins.forEach(function (j) { if (j.on) walk(j.on, function (n) { if (startsQuery(n)) { ctx.stats.subqueries++; analyseNode(parseStatement(n.items, 'subquery'), ctx, { label: 'subquery in join', depth: scope.depth + 1, id: nestedId(ctx, scope, 'subquery', 'filter', '', true) }); return false; } }); });

    if (b.trailComma && dialect !== 'bigquery') addIssue(ctx, 'error', 'trailing-comma', 'Trailing comma before FROM', 'The SELECT list ends with a comma. Only BigQuery (and a few other engines) accept that.', 'Remove the last comma.', [b.trailComma], scope, { s: b.trailComma.s, e: b.trailComma.e, text: '', label: 'Remove the comma' });
    b.items.forEach(function (it) { if (it.suspect) addIssue(ctx, 'warn', 'missing-comma', 'Possible missing comma', it.text + ' is read as a column followed by an alias, but it looks like several separate columns.', 'Put a comma between the columns.', it.items, scope); });
    var multi = b.seq.length > 1;
    /* SELECT * */
    b.items.filter(function (i) { return i.kind === 'star'; }).forEach(function (i) {
      if (multi && !/EXCEPT|REPLACE/i.test(i.text)) addIssue(ctx, 'warn', 'select-star-join', 'SELECT * across several tables', 'Star returns every column of every joined table. Same-named columns collide and new upstream columns change the result silently.', 'List the columns you need, qualified with the table alias.', i.items, scope);
      else if (top && !node.blocks[1]) addIssue(ctx, 'info', 'select-star', 'SELECT * reads every column', 'Columnar warehouses bill and scan per column, and new columns upstream change your output without warning.', 'Name the columns you need.', i.items, scope);
    });
    /* joins */
    var plainFrom = b.from.filter(function (s) { return s.kind !== 'func' && !s.lateral; });
    if (b.from.length > 1 && plainFrom.length > 1) {
      var hasWhere = !!b.where;
      addIssue(ctx, hasWhere ? 'info' : 'warn', 'comma-join', hasWhere ? 'Comma-separated tables in FROM' : 'Comma join with no WHERE: possible cartesian product', hasWhere ? 'Old-style joins put the join condition in WHERE, which is easy to forget.' : 'Listing tables with commas pairs every row with every row of the others, and there is no WHERE to relate them.', 'Use explicit JOIN … ON … so the join condition is visible.', { t: b.from.map(function (s) { return s.text; }).join(', '), i: [].concat.apply([], b.from.map(function (s) { return s.items || []; })) }, scope);
    }
    b.joins.forEach(function (j) {
      var t = j.type;
      if (!j.on && !j.using && !/CROSS|NATURAL|APPLY|LATERAL/.test(t) && j.src.kind !== 'func' && !j.src.lateral) addIssue(ctx, 'warn', 'join-no-condition', 'JOIN without ON or USING', t + ' ' + j.src.text + ' has no join condition, so every row is paired with every row.', 'Add ON … or USING (…), or write CROSS JOIN if that is intended.', { t: t + ' ' + j.src.text, i: j.src.items || [] }, scope);
      if (/CROSS/.test(t) && j.src.kind !== 'func') addIssue(ctx, 'info', 'cross-join', 'CROSS JOIN multiplies rows', 'Row count becomes (rows so far) × (rows in ' + j.src.cleanName + ').', 'Confirm the multiplication is intended.', { t: t + ' ' + j.src.text, i: j.src.items || [] }, scope);
      if (j.on) {
        var ons = splitBool(j.on);
        if (ons.some(function (p) { return p.op === 'OR'; })) addIssue(ctx, 'info', 'join-or', 'OR inside a JOIN condition', 'OR in ON usually forces a nested-loop style join and can be very slow on large tables.', 'Split into two joins or a UNION ALL.', j.on, scope);
        scanCond(j.on, ctx, scope, 'join');
        /* a join key compared to a function of a column */
      }
    });
    /* WHERE / HAVING / QUALIFY */
    if (b.where) {
      scanCond(b.where, ctx, scope, 'where');
      if (hasAgg(b.where)) addIssue(ctx, 'error', 'agg-in-where', 'Aggregate function in WHERE', 'WHERE runs before grouping, so SUM, COUNT, AVG and friends are not allowed there.', 'Move the condition to HAVING, or compute the aggregate in a subquery/CTE.', b.where, scope);
      /* LEFT JOIN undone by WHERE */
      var leftJoins = b.joins.filter(function (j) { return /^(LEFT|LEFT OUTER)\s+JOIN$|^LEFT/.test(j.type) && !/SEMI|ANTI/.test(j.type); });
      leftJoins.forEach(function (j) {
        var ref = (j.src.alias || j.src.cleanName.split('.').pop()).replace(/[`"\[\]]/g, '').toLowerCase();
        splitBool(b.where).forEach(function (p) {
          if (p.op === 'OR') return;
          var t = txt(p.items);
          var rs = refs(p.items).filter(function (r) { return r.q && norm(r.q.split('.').pop()) === ref; });
          if (rs.length && !/\bIS\s+NULL\b/i.test(t) && !/\b(COALESCE|IFNULL|NVL|ISNULL)\s*\(/i.test(t) && !/\bNOT\s+EXISTS\b/i.test(t)) addIssue(ctx, 'warn', 'left-join-filtered', 'WHERE filter turns a LEFT JOIN into an INNER JOIN', 'The filter on ' + rs[0].full + ' discards the rows where the right side is NULL, which are exactly the rows LEFT JOIN was keeping.', 'Move the condition into the JOIN … ON clause, or use an INNER JOIN if that is the intent.', p.items, scope);
        });
      });
    }
    var aggAlias = {}; b.items.forEach(function (it) { if (it.alias && (it.kind === 'aggregate' || it.kind === 'window')) aggAlias[lc(it.alias)] = 1; });
    if (b.having && !hasAgg(b.having) && !hasWindow(b.having) && !refs(b.having).some(function (r) { return aggAlias[lc(r.full)]; })) addIssue(ctx, 'info', 'having-no-agg', 'HAVING without an aggregate', 'The condition does not use an aggregate, so it can filter rows before grouping instead of after.', 'Move it to WHERE.', b.having, scope);
    if (b.having) scanCond(b.having, ctx, scope, 'having');
    /* grouping correctness */
    var aggItems = b.items.filter(function (i) { return i.kind === 'aggregate'; }), plain = b.items.filter(function (i) { return i.kind !== 'aggregate' && i.kind !== 'star' && i.kind !== 'window'; });
    if (b.groupBy && !b.groupAll && dialect !== 'sqlite' && dialect !== 'mysql') {
      var keys = {}, keyRefs = {};
      b.groupBy.forEach(function (g) {
        var t = norm(txt(g));
        if (/^\d+$/.test(t) && b.items[+t - 1]) { var tgt = b.items[+t - 1]; keys[norm(tgt.text)] = 1; keys[norm(txt(tgt.core || tgt.items))] = 1; if (tgt.alias) keys[norm(tgt.alias)] = 1; (tgt.core ? refs(tgt.core) : []).forEach(function (r) { keyRefs[norm(r.name)] = 1; }); }
        else { keys[t] = 1; refs(g).forEach(function (r) { keyRefs[norm(r.name)] = 1; }); }
      });
      b.items.forEach(function (it) {
        if (it.kind === 'aggregate' || it.kind === 'star' || it.kind === 'window') return;
        var core = norm(txt(it.core || it.items));
        if (keys[core] || (it.alias && keys[norm(it.alias)])) return;
        var rs = plainRefs(it.core || it.items);
        if (!rs.length) return;
        if (rs.every(function (r) { return keyRefs[norm(r.name)] || keys[norm(r.full)]; })) return;
        addIssue(ctx, 'warn', 'not-grouped', 'Column is neither grouped nor aggregated', it.text + ' appears in SELECT but not in GROUP BY, and is not inside an aggregate. Most databases reject this.', 'Add it to GROUP BY or wrap it in an aggregate such as MAX() / ANY_VALUE().', it.items, scope);
      });
    } else if (!b.groupBy && aggItems.length && plain.some(function (i) { return i.kind !== 'subquery' && plainRefs(i.core || i.items).length; }) && dialect !== 'sqlite') {
      var offender = plain.filter(function (i) { return plainRefs(i.core || i.items).length; })[0];
      addIssue(ctx, 'warn', 'agg-mixed', 'Aggregates mixed with plain columns and no GROUP BY', 'The query computes an aggregate but also selects ' + offender.text + ' without a GROUP BY, so it cannot be one row.', 'Add GROUP BY for the plain columns, or aggregate them.', offender.items, scope);
    }
    if (b.distinct && b.groupBy && b.groupBy.length) addIssue(ctx, 'info', 'distinct-group', 'DISTINCT together with GROUP BY', 'GROUP BY already returns one row per group, so DISTINCT is usually redundant and adds a pass over the result.', 'Drop DISTINCT.', 'SELECT DISTINCT … GROUP BY', scope);
    /* ordering */
    if (b.limit && !b.orderBy && !b.top) addIssue(ctx, 'warn', 'limit-no-order', 'LIMIT without ORDER BY', 'Without ORDER BY the database may return any rows, and a different set on each run.', 'Add an ORDER BY that gives a deterministic order.', { t: 'LIMIT ' + txt(b.limit), i: b.limit }, scope);
    if (b.top && !b.orderBy) addIssue(ctx, 'warn', 'limit-no-order', 'TOP without ORDER BY', 'TOP picks arbitrary rows unless the result is ordered.', 'Add an ORDER BY.', 'TOP ' + b.top, scope);
    if (b.orderBy && !top && !b.limit && !b.offset && !b.top && !hasLimitContext(node)) addIssue(ctx, 'info', 'order-in-subquery', 'ORDER BY inside a CTE or subquery has no effect', 'Ordering rows in an inner query is ignored by most engines and only costs a sort.', 'Remove it, or order in the outermost query (or add LIMIT if you need the top N).', { t: 'ORDER BY ' + b.orderBy.map(function (o) { return txt(o); }).join(', '), i: [].concat.apply([], b.orderBy) }, scope);
    /* division */
    if (!b._div) {
      b._div = 1;
      b.items.forEach(function (it) {
        var arr = it.core || it.items;
        if (it.kind === 'aggregate' || true) walk(arr, function (n, a, i) {
          if (n.t === 'op' && n.v === '/' && a[i + 1]) {
            var nx = a[i + 1];
            var guarded = nx.t === 'num' || (nx.t === 'word' && /^(NULLIF|SAFE_DIVIDE|GREATEST|COALESCE)$/i.test(nx.v) && isParen(a[i + 2]));
            if (!guarded && nx.t === 'word' && /^COUNT$/i.test(nx.v) && isParen(a[i + 2]) && /^(\*|1)$/.test(txt(a[i + 2].items))) guarded = true;
            if (!guarded && !(isParen(nx) && /NULLIF/i.test(txt(nx.items).slice(0, 7)))) addIssue(ctx, 'info', 'divide-zero', 'Possible division by zero', 'Dividing by ' + txt([nx].concat(isParen(a[i + 2]) ? [a[i + 2]] : [])) + ' fails (or returns infinity/NULL depending on the engine) whenever that value is 0.', 'Guard with NULLIF(denominator, 0)' + (dialect === 'bigquery' ? ' or use SAFE_DIVIDE' : '') + '.', it.items, scope);
          }
        });
      });
    }
    /* scalar subqueries in SELECT */
    b.items.forEach(function (it) { if (it.kind === 'subquery') addIssue(ctx, 'info', 'scalar-subquery', 'Subquery inside the SELECT list', 'A subquery in the SELECT list is evaluated per output row when it is correlated, which can be slow on large results.', 'Consider a JOIN or a window function.', it.items, scope); });
    /* duplicate output names */
    var names = {}, dups = [];
    var dupIt = null;
    b.items.forEach(function (it) { if (it.outName) { var k = it.outName.toLowerCase(); if (names[k]) { dups.push(it.outName); dupIt = it; } names[k] = 1; } });
    if (dups.length) addIssue(ctx, scope.depth > 0 ? 'warn' : 'info', 'dup-columns', 'Duplicate output column name' + (dups.length > 1 ? 's' : ''), 'More than one output column is called ' + dups.map(function (d) { return d; }).join(', ') + '. Subqueries and CTEs fail on this in several engines, and downstream tools pick one arbitrarily.', 'Give each column a distinct alias.', { t: dups.join(', '), i: dupIt ? dupIt.items : [] }, scope);
    /* unqualified columns in multi-table queries */
    if (multi) {
      var aliases = {}; b.items.forEach(function (it) { if (it.alias) aliases[norm(it.alias)] = 1; });
      var seen = {}, list = [];
      b.items.forEach(function (it) { plainRefs(it.core || it.items).concat(refs(it.core || it.items)).forEach(function (r) { if (!r.q && !aliases[norm(r.name)] && !seen[norm(r.name)]) { seen[norm(r.name)] = 1; list.push(r.name); } }); });
      if (list.length) addIssue(ctx, 'info', 'unqualified', 'Unqualified column names in a multi-table query', list.slice(0, 6).join(', ') + (list.length > 6 ? ' …' : '') + ' have no table prefix. If two tables share a name the query errors as ambiguous, or silently breaks when a column is added later.', 'Prefix columns with the table alias.', list.slice(0, 6).join(', '), scope);
    }
    /* dialect portability */
    portability(b, ctx, scope);
  }
  function hasLimitContext(node) { return node.blocks.some(function (b) { return b.limit || b.top || b.offset; }); }

  /* conditions: NULL comparisons, NOT IN subquery, LIKE '%x', function on column */
  /* the AND/OR-delimited piece of `arr` around index i, so a finding quotes a whole condition */
  function segment(arr, i) {
    var l = i, r = i;
    while (l > 0 && !(isWd(arr[l - 1], 'AND') || isWd(arr[l - 1], 'OR'))) l--;
    while (r < arr.length - 1 && !(isWd(arr[r + 1], 'AND') || isWd(arr[r + 1], 'OR'))) r++;
    return arr.slice(l, r + 1);
  }
  function scanCond(items, ctx, scope, where) {
    walk(items, function (n, arr, i) {
      if (n.t === 'op' && /^(=|<>|!=|==)$/.test(n.v) && (isWd(arr[i + 1], 'NULL') || isWd(arr[i - 1], 'NULL'))) addIssue(ctx, 'error', 'eq-null', 'Comparison with NULL using ' + n.v, 'Nothing equals NULL (not even NULL), so this condition is never true and matches no rows.', 'Use IS NULL / IS NOT NULL.', segment(arr, i), scope, isWd(arr[i + 1], 'NULL') ? { s: n.s, e: arr[i + 1].e, text: /^(=|==)$/.test(n.v) ? 'IS NULL' : 'IS NOT NULL', label: 'Change to ' + (/^(=|==)$/.test(n.v) ? 'IS NULL' : 'IS NOT NULL') } : null);
      if (isWd(n, 'NOT') && isWd(arr[i + 1], 'IN') && isParen(arr[i + 2]) && startsQuery(arr[i + 2])) addIssue(ctx, 'warn', 'not-in-subquery', 'NOT IN with a subquery', 'If the subquery returns even one NULL, NOT IN returns no rows at all.', 'Use NOT EXISTS, or filter NULLs out of the subquery.', segment(arr, i), scope);
      if (n.t === 'word' && (n.u === 'LIKE' || n.u === 'ILIKE') && arr[i + 1] && arr[i + 1].t === 'str' && /^[a-z]*'%/i.test(arr[i + 1].v)) addIssue(ctx, 'info', 'like-leading', 'LIKE with a leading wildcard', 'A pattern that starts with % cannot use an index or sorted storage, so every row is scanned.', 'Anchor the pattern where possible, or use a full-text / search index.', segment(arr, i), scope);
    });
    /* function wrapped around a column on one side of a comparison */
    var parts = splitBool(items);
    parts.forEach(function (p) {
      var it = stripParens(p.items), k;
      for (k = 0; k < it.length; k++) if (it[k].t === 'op' && /^(=|<|>|<=|>=|<>|!=)$/.test(it[k].v)) break;
      if (k >= it.length) return;
      var L = it.slice(0, k), R = it.slice(k + 1);
      [L, R].forEach(function (side, si) {
        var f = side[0];
        if (f && f.t === 'word' && FUNC_ON_COL.test(f.u) && isParen(side[1]) && side.length <= 3 && plainRefs(side[1].items).length && !(si === 0 ? hasColumn(R) : hasColumn(L)))
          addIssue(ctx, 'info', 'non-sargable', 'Function wrapped around a column in a filter', f.u + '(…) on a column stops the database from using an index or pruning partitions, so more data is scanned.', /DATE|TRUNC|YEAR|MONTH|DAY|EXTRACT|FORMAT/.test(f.u) ? 'Compare the raw column to a range instead, e.g. col >= start AND col < end.' : 'Compare the raw column to a transformed constant, or index the expression.', it, scope);
      });
    });
  }
  function hasColumn(items) { return refs(items).length > 0; }

  var BQ_ONLY = /^(SAFE_DIVIDE|COUNTIF|SAFE_CAST|GENERATE_DATE_ARRAY|FORMAT_DATE|PARSE_DATE|FARM_FINGERPRINT|APPROX_QUANTILES|TIMESTAMP_TRUNC|DATETIME_TRUNC|GENERATE_ARRAY|SAFE_OFFSET|SAFE_ORDINAL|ARRAY_AGG)$/;
  function portability(b, ctx, scope) {
    var d = ctx.dialect; if (d === 'standard') return;
    var name = S.DIALECTS[d].name;
    if (b.qualify && !/bigquery|snowflake/.test(d)) addIssue(ctx, 'warn', 'port-qualify', 'QUALIFY is not supported in ' + name, 'QUALIFY filters on window functions in BigQuery, Snowflake, Teradata and Databricks only.', 'Compute the window function in a subquery/CTE and filter in the outer WHERE.', 'QUALIFY ' + txt(b.qualify), scope);
    if (b.limit && d === 'tsql') addIssue(ctx, 'warn', 'port-limit', 'LIMIT is not supported in ' + name, 'SQL Server uses TOP n or OFFSET … FETCH.', 'Use SELECT TOP n … or ORDER BY … OFFSET 0 ROWS FETCH NEXT n ROWS ONLY.', 'LIMIT ' + txt(b.limit), scope);
    if (b.top && d !== 'tsql') addIssue(ctx, 'warn', 'port-top', 'TOP is only available in SQL Server', name + ' uses LIMIT.', 'Use LIMIT n at the end of the query.', 'TOP ' + b.top, scope);
    var raw = txtAll(b.items.map(function (i) { return i.items; }).reduce(function (a, c) { return a.concat(c); }, []).concat(b.where || [], b.having || []));
    if (/\bILIKE\b/i.test(raw) && /bigquery|mysql|tsql|sqlite/.test(d)) addIssue(ctx, 'warn', 'port-ilike', 'ILIKE is not supported in ' + name, 'Case-insensitive LIKE exists in PostgreSQL and Snowflake only.', 'Use LOWER(col) LIKE LOWER(pattern).', 'ILIKE', scope);
    var hasCast = false; walk(b.items.reduce(function (a, i) { return a.concat(i.items); }, []).concat(b.where || [], b.having || []), function (n) { if (n.t === 'op' && n.v === '::') hasCast = true; });
    if (hasCast && /bigquery|mysql|tsql|sqlite/.test(d)) addIssue(ctx, 'warn', 'port-cast', 'The :: cast shorthand is not supported in ' + name, 'x::type is PostgreSQL / Snowflake syntax.', 'Use CAST(x AS type).', '::', scope);
    if (d !== 'bigquery') {
      var bq = null; walk(b.items.reduce(function (a, i) { return a.concat(i.items); }, []).concat(b.where || [], b.having || []), function (n, arr, i) { if (n.t === 'word' && BQ_ONLY.test(n.u) && isParen(arr[i + 1])) bq = bq || n.u; });
      if (bq && !/^(ARRAY_AGG|TIMESTAMP_TRUNC)$/.test(bq)) addIssue(ctx, 'info', 'port-bq', bq + ' is BigQuery-specific', name + ' has no ' + bq + ' function.', 'Rewrite with the equivalent in ' + name + '.', bq, scope);
    }
  }

  /* ───────────── narrative ───────────── */
  function blockSteps(b, node, steps, prefix) {
    var n = 0;
    function add(title, body, bullets) { steps.push({ title: (prefix ? prefix + ' · ' : '') + title, body: body || '', bullets: bullets || [] }); }
    if (b.sub) { add('Nested query', 'Runs ' + brief(b.sub) + '.'); return; }
    if (b.seq.length) {
      var first = b.seq[0].src;
      var fromBody = 'Start with ' + sourceBrief(first) + '.';
      if (b.seq.length > 1 && !b.seq[1].join) fromBody = 'Start from ' + b.seq.filter(function (x) { return !x.join; }).map(function (x) { return sourceBrief(x.src); }).join(' and ') + ' (comma-separated, so every combination is paired unless WHERE relates them).';
      add('FROM', fromBody);
      b.joins.forEach(function (j) {
        var info = joinInfo(j.type), cnd = j.on ? ' where ' + cond(j.on) : (j.using ? ' using the column(s) ' + code(txt(j.using.items)) : '');
        add(joinLabel(j.type), 'This ' + info[1] + ' ' + sourceBrief(j.src) + (cnd || (/CROSS|NATURAL|APPLY/.test(j.type) ? '' : ' (no join condition given)')) + '.', [info[2]]);
      });
    } else add('FROM', 'No table: the query computes values directly.');
    if (b.where) {
      var cs = splitBool(stripParens(b.where));
      add('WHERE', cs.length > 1 ? 'Keep only rows that satisfy ' + (cs.some(function (c) { return c.op === 'OR'; }) ? 'this combination of' : 'all of') + ' these conditions:' : 'Keep only rows where ' + cond(cs[0].items) + '.', cs.length > 1 ? cs.map(function (c) { return (c.op ? c.op.toLowerCase() + ' ' : '') + cond(c.items); }) : []);
    }
    if (b.groupBy) {
      var gk = b.groupAll ? 'all non-aggregated columns' : b.groupBy.map(function (g) {
        var t = txt(g); if (/^\d+$/.test(t) && b.items[+t - 1]) return code(b.items[+t - 1].outName || b.items[+t - 1].text) + ' (column ' + t + ')'; return code(t);
      }).join(', ');
      add('GROUP BY', 'Collapse rows into one row per ' + gk + '.', b.items.filter(function (i) { return i.kind === 'aggregate'; }).map(function (i) { return (i.alias ? code(i.alias) + ' = ' : '') + term(i.core || i.items); }));
    } else if (b.items.some(function (i) { return i.kind === 'aggregate'; }) && !b.items.some(function (i) { return i.kind !== 'aggregate' && i.kind !== 'subquery' && i.kind !== 'expression'; })) {
      add('Aggregate', 'Collapse all remaining rows into a single summary row.', b.items.filter(function (i) { return i.kind === 'aggregate'; }).map(function (i) { return (i.alias ? code(i.alias) + ' = ' : '') + term(i.core || i.items); }));
    }
    if (b.having) add('HAVING', 'Keep only groups where ' + cond(b.having) + '.');
    var wins = b.items.filter(function (i) { return i.kind === 'window'; });
    if (wins.length) add('Window functions', 'Calculated across related rows without collapsing them:', wins.map(function (i) { return (i.alias ? code(i.alias) + ' = ' : '') + term(i.core || i.items); }));
    if (b.qualify) add('QUALIFY', 'Filter on the window results: keep rows where ' + cond(b.qualify) + '.');
    var cols = b.items;
    var starItems = cols.filter(function (i) { return i.kind === 'star'; });
    add('SELECT', (b.distinct ? 'Return the distinct combinations of ' : 'Return ') + plural(cols.length, 'output column') + (starItems.length ? ' (including ' + starItems.map(function (s) { return code(s.text); }).join(', ') + ')' : '') + '.', []);
    if (b.distinct) steps[steps.length - 1].bullets.push('DISTINCT removes duplicate result rows.');
    if (b.asStruct) steps[steps.length - 1].bullets.push('AS ' + b.asStruct + ' packs the columns into a single value.');
    if (b.orderBy) add('ORDER BY', 'Sort the result by ' + b.orderBy.map(function (o) { var t = txt(o); return /^\d+$/.test(t.split(' ')[0]) && b.items[+t.split(' ')[0] - 1] ? code(b.items[+t.split(' ')[0] - 1].outName || b.items[+t.split(' ')[0] - 1].text) + (/DESC/i.test(t) ? ' (high to low)' : ' (low to high)') : orderPhrase(o); }).join(', then ') + '.');
    if (b.limit || b.top) add('LIMIT', 'Return only the first ' + code(b.top || txt(b.limit)) + ' rows' + (b.offset ? ', skipping the first ' + code(txt(b.offset)) : '') + '.');
    else if (b.offset) add('OFFSET', 'Skip the first ' + code(txt(b.offset)) + ' rows.');
  }

  function explainQuery(node, ctx) {
    var steps = [], multi = node.blocks.length > 1;
    node.ctes.forEach(function (c, i) {
      steps.push({ title: 'CTE ' + c.name, body: c.node ? c.name + ' ' + (c.recursive ? '(recursive) ' : '') + brief(c.node) + '.' : 'Defines ' + code(c.name) + '.', bullets: [] });
    });
    node.blocks.forEach(function (b, bi) {
      if (bi > 0) steps.push({ title: b.op || 'UNION', body: b.op === 'UNION ALL' ? 'Append the rows of the next part below, keeping duplicates.' : /^UNION/.test(b.op) ? 'Append the rows of the next part and drop duplicate rows.' : /^INTERSECT/.test(b.op) ? 'Keep only rows that also appear in the next part.' : 'Remove the rows that also appear in the next part.', bullets: [] });
      blockSteps(b, node, steps, multi ? 'Part ' + (bi + 1) : '');
    });
    return steps;
  }
  function columnList(node, ctx) {
    var b = node.blocks[0]; if (!b) return [];
    if (b.sub) return columnList(b.sub, ctx);
    var sc = buildScope(b, ctx), rows = [];
    b.items.forEach(function (i) {
      if (i.kind === 'star') {
        var q = /^(.+?)\s*\.\s*\*/.exec(txt(i.core || i.items)), ents = q ? [sc.map[lc(q[1].split('.').pop())]] : sc.order;
        var except = {}, m = /EXCEPT\s*\(([^)]*)\)/i.exec(i.text); if (m) m[1].split(',').forEach(function (x) { except[lc(x.trim())] = 1; });
        if (ents.every(function (e) { return e && e.cols; })) {
          ents.forEach(function (e) { e.cols.forEach(function (c) { if (!has(except, lc(c.name))) rows.push({ name: c.name, kind: 'column', text: i.text, type: c.type || '', via: i.text, meaning: 'From ' + code((e.key || (e.src && e.src.cleanName)) || 'source') + (m ? ' (via ' + i.text + ')' : ''), deps: [] }); }); });
          return;
        }
        rows.push({ name: '(unnamed)', kind: 'star', text: i.text, type: '', meaning: 'Every column' + (q ? ' of ' + code(q[1]) : '') + ' (add a schema to list them)', deps: [] });
        return;
      }
      var res = i.kind === 'column' ? (function () { var r = refs(i.core)[0]; return r ? resolveRef(r, sc) : null; })() : null;
      var deps = i.kind === 'column' ? [] : (function () { var seen = {}, out = []; refs(i.core || i.items).forEach(function (r) { var k = lc(r.full); if (!seen[k]) { seen[k] = 1; out.push(r.full); } }); return out.slice(0, 6); })();
      rows.push({ name: i.outName || '(unnamed)', kind: i.kind, text: i.text, type: res && res.col ? res.col.type || '' : '', deps: deps, meaning: i.kind === 'column' && !i.alias ? 'Column straight from the source' : term(i.core || i.items) });
    });
    return rows;
  }

  function summarise(node, st) {
    if (node.type === 'query') {
      var b = node.blocks[0] || {};
      var s = node.blocks.length > 1 ? 'This is a read-only query that combines ' + node.blocks.length + ' result sets (' + node.blocks.slice(1).map(function (x) { return x.op || 'UNION'; }).join(', ') + '). The first ' : 'This is a read-only query that ';
      var main = node.blocks[node.blocks.length - 1];
      return s + brief(node) + (main && main.orderBy ? ', sorted' : '') + (main && (main.limit || main.top) ? ' and capped to the top ' + code(txt(main.limit || [{ t: 'word', v: main.top }])) + ' rows' : '') + '.' + (node.ctes.length ? ' It is built from ' + plural(node.ctes.length, 'CTE') + ': ' + node.ctes.map(function (c) { return code(c.name); }).join(', ') + '.' : '');
    }
    var d = node.dml;
    if (node.type === 'insert') {
      var tgt = parseSource(d.target.filter(function (x) { return !isParen(x); }));
      var colsG = d.target.filter(isParen)[0];
      return 'Adds rows to ' + code(tgt.cleanName) + (colsG ? ' (columns ' + colsG.items.filter(function (x) { return !isPu(x, ','); }).map(function (x) { return code(x.v); }).join(', ') + ')' : '') + (d.rows ? ' from ' + plural(d.rows.length, 'literal row') + '.' : d.query ? ' from a query that ' + brief(node) + '.' : '.');
    }
    if (node.type === 'update') { var t2 = parseSource(d.target); return 'Changes existing rows in ' + code(t2.cleanName) + (d.set ? ': ' + d.set.map(function (p) { return code(txt(p)); }).join(', ') : '') + (d.where ? ', only where ' + cond(d.where) : ', for every row (there is no WHERE)') + '.'; }
    if (node.type === 'delete') { var t3 = d.target[0]; return 'Deletes rows from ' + (t3 && t3.cleanName ? code(t3.cleanName) : 'the table') + (d.where ? ' where ' + cond(d.where) : ' — every row (there is no WHERE)') + '.'; }
    if (node.type === 'merge') return 'Upserts into ' + code(parseSource(d.target).cleanName) + ' from ' + (d.using ? srcName(d.using) : 'a source') + (d.on ? ', matching on ' + cond(d.on) : '') + '.';
    if (node.type === 'create') { var nm = txt(d.body.filter(function (x) { return !isParen(x) && !isWd(x, 'AS'); }).filter(function (x) { return !(x.t === 'word' && /^(OR|REPLACE|TABLE|VIEW|TEMP|TEMPORARY|IF|NOT|EXISTS|MATERIALIZED|EXTERNAL|UNLOGGED)$/.test(x.u)); })); return 'Creates ' + txt(d.body.filter(function (x) { return x.t === 'word' && /^(TABLE|VIEW|MATERIALIZED|TEMP|TEMPORARY)$/.test(x.u); })).toLowerCase() + ' ' + code(nm) + (d.endsAs ? ' from a query that ' + brief(node) + '.' : '.'); }
    if (node.type === 'drop') return 'Permanently removes ' + txt(d.body.filter(function (x) { return x.t === 'word' && /^(TABLE|VIEW|SCHEMA|DATABASE|INDEX|FUNCTION)$/.test(x.u); })).toLowerCase() + ' ' + code(txt(d.body.filter(function (x) { return !(x.t === 'word' && /^(TABLE|VIEW|SCHEMA|DATABASE|INDEX|FUNCTION|IF|EXISTS)$/.test(x.u)); }))) + '.';
    if (node.type === 'truncate') return 'Empties ' + code(txt(d.body)) + ' — every row is deleted.';
    if (node.type === 'alter') return 'Changes the structure of ' + code(txt(d.body.slice(0, 3))) + '.';
    return 'A statement the explainer does not recognise in detail; it is still formatted above.';
  }

  S.explain = function (sql, opts) {
    opts = opts || {};
    var tk = S.tokenize(sql, opts.dialect), warns = tk.warnings.slice(), res = { statements: [], warnings: warns, issues: [], stats: {}, params: [], schema: null };
    var schema = opts.schema && typeof opts.schema === 'string' ? S.parseSchema(opts.schema, opts.dialect) : (opts.schema || null);
    if (schema) { res.schema = { tables: schema.nTables, columns: schema.nCols, warnings: schema.warnings }; if (!schema.nTables) schema = null; }
    opts = { dialect: opts.dialect, _schema: schema };
    var q = 0, seenP = {};
    tk.tokens.forEach(function (t) {
      if (t.t !== 'param') return;
      var key = t.v === '?' ? '?' + (++q) : t.v;
      if (seenP[key]) { seenP[key].count++; return; }
      seenP[key] = { name: key, token: t.v, kind: t.v === '?' ? 'positional' : /^\$\d+$/.test(t.v) ? 'numbered' : 'named', count: 1 };
      res.params.push(seenP[key]);
    });
    var stmts = S.splitStatements(tk.tokens);
    var total = { ctes: 0, joins: 0, subqueries: 0, windows: 0, aggs: 0, unions: 0, blocks: 0 }, allTables = [];
    stmts.forEach(function (st) {
      var toks = st.filter(function (t) { return t.t !== 'lc' && t.t !== 'bc' && !(t.t === 'punct' && t.v === ';'); });
      if (!toks.length) return;
      var items = clean(S.buildTree(toks, warns));
      try {
        res.statements.push(analyseStatement(items, toks, sql, opts, total, res.statements.length + 1));
      } catch (e) {
        if (S.debug) throw e;
        res.statements.push({ index: res.statements.length + 1, type: 'other', kind: 'STATEMENT', sql: '', summary: 'This statement could not be analysed in detail (it may be incomplete or use syntax the explainer does not know). The formatted output is unaffected.', steps: [], columns: [], tables: [], joins: [], issues: [], complexity: 'Simple', stats: {}, statsLabel: [] });
      }
    });
    warns.forEach(function (w) {
      var m = /position (\d+)/.exec(w), at = m ? +m[1] : null, msg = w.replace(/ at position \d+$/, '');
      var target = res.statements.filter(function (st) { return st.range && at != null && at >= st.range[0] && at <= st.range[1]; })[0] || res.statements[0];
      if (!target) return;
      target.issues.push({ sev: 'error', id: 'syntax', title: msg.replace(/^Missing closing bracket for the "(.)"$/, 'Unclosed $1 bracket'), detail: /Unmatched/.test(w) ? 'There is a closing bracket with no matching opening bracket.' : /Unterminated/.test(w) ? 'A quote or comment is opened but never closed, so everything after it is swallowed.' : /CASE/.test(w) ? 'Every CASE needs a matching END.' : 'A bracket is opened but never closed.', fix: 'Add the missing ' + (/Unterminated/.test(w) ? 'closing quote or */' : /CASE/.test(w) ? 'END' : 'bracket') + '.', at: '', pos: at != null ? [at, at + 1] : null, also: null, edit: null, where: 'syntax' });
    });
    var rank = { error: 0, warn: 1, info: 2 };
    res.statements.forEach(function (s) { s.issues.sort(function (a, b) { return rank[a.sev] - rank[b.sev]; }); s.issues.forEach(function (i) { i.stmt = s.index; res.issues.push(i); }); });
    res.issues.sort(function (a, b) { return rank[a.sev] - rank[b.sev] || a.stmt - b.stmt; });
    res.stats = total;
    return res;
  };

  function analyseStatement(items, toks, sql, opts, total, index) {
    var tf = findTypos(items, opts._schema), node = parseStatement(tf.items, 'main query');
    {
      var ctx = { stats: { ctes: 0, joins: 0, subqueries: 0, windows: 0, aggs: 0, unions: 0, blocks: 0 }, tables: [], issues: [], seen: {}, dialect: opts.dialect || 'standard', cteNames: [], cteCols: {}, scopes: [], gseq: 0, graph: { nodes: {}, order: [], edges: [], seen: {} }, schema: opts._schema || null };
      syntaxChecks(tf.items, ctx, tf.typos, node);
      gNode(ctx, 'result', node.type === 'query' ? 'Result' : (node.type === 'other' ? 'Result' : node.type.toUpperCase()), 'result');
      var o = { index: index, type: node.type, kind: ({ query: 'SELECT', values: 'VALUES', insert: 'INSERT', update: 'UPDATE', delete: 'DELETE', merge: 'MERGE', create: 'CREATE', drop: 'DROP', alter: 'ALTER', truncate: 'TRUNCATE', other: 'STATEMENT' })[node.type] || 'STATEMENT', sql: S.format(sql.slice(toks[0].s, toks[toks.length - 1].e), opts).text };
      if (node.type === 'query') {
        analyseNode(node, ctx);
        o.steps = explainQuery(node, ctx); o.columns = columnList(node, ctx);
      } else {
        o.steps = []; o.columns = [];
        if (node.dml && node.dml.kind === 'DELETE' && !node.dml.where && !node.blocks.length) addIssue(ctx, 'error', 'dml-no-where', 'DELETE without WHERE', 'This removes every row in the table.', 'Add a WHERE clause (and run it as a SELECT first to see what it matches).', items, { label: 'statement', depth: 0 });
        if (node.type === 'update' && !(node.dml.where)) addIssue(ctx, 'error', 'dml-no-where', 'UPDATE without WHERE', 'This changes every row in the table.', 'Add a WHERE clause (and run it as a SELECT first to see what it matches).', items, { label: 'statement', depth: 0 });
        if (node.type === 'truncate' || node.type === 'drop') addIssue(ctx, 'warn', 'destructive', node.type.toUpperCase() + ' is destructive', 'This ' + (node.type === 'drop' ? 'removes the object and its data' : 'deletes every row') + ' and usually cannot be rolled back.', 'Double-check the target and the environment first.', items, { label: 'statement', depth: 0 });
        if (node.type === 'update' && node.dml.where) scanCond(node.dml.where, ctx, { label: 'statement', depth: 0 }, 'where');
        if (node.type === 'delete' && node.dml.where) scanCond(node.dml.where, ctx, { label: 'statement', depth: 0 }, 'where');
        if (node.blocks.length) { analyseNode(node, ctx, { label: 'source query', depth: 0 }); o.steps = explainQuery(node, ctx); o.columns = columnList(node, ctx); }
        else if (node.dml && node.dml.where) { o.steps.push({ title: 'WHERE', body: 'Only rows where ' + cond(node.dml.where) + ' are affected.', bullets: [] }); }
        if (node.dml && node.dml.rows) o.steps.push({ title: 'VALUES', body: plural(node.dml.rows.length, 'row') + ' of literal values are inserted.', bullets: [] });
        if (node.type === 'update' && node.dml.set) o.steps.unshift({ title: 'SET', body: 'Assign new values:', bullets: node.dml.set.map(function (p) { var eq = p.findIndex(function (x) { return x.t === 'op' && x.v === '='; }); return eq > 0 ? code(txt(p.slice(0, eq))) + ' becomes ' + term(p.slice(eq + 1)) : code(txt(p)); }) });
      }
      o.summary = summarise(node, ctx.stats);
      var real = tf.typos.filter(function (t) { return !t.dup; });
      if (real.length) o.summary = 'Reading "' + real[0].was + '" as ' + real[0].kw + (real.length > 1 ? ' (and ' + (real.length - 1) + ' more typo' + (real.length > 2 ? 's' : '') + ')' : '') + ': ' + o.summary;
      else if (node.type === 'other' && ctx.issues.length) o.summary = 'This was not recognised as a SQL statement, so it could not be explained. See the Issues tab for why.';
      /* tables: de-duplicate, mark CTE references */
      var cteSet = {}; (function collect(n) { n.ctes.forEach(function (c) { cteSet[c.name.toLowerCase()] = 1; if (c.node) collect(c.node); }); })(node);
      var seenT = {};
      ctx.tables.forEach(function (t) { var key = t.name.toLowerCase() + '|' + t.alias; if (seenT[key]) return; seenT[key] = 1; t.isCte = !!cteSet[t.name.toLowerCase()]; (o.tables = o.tables || []).push({ name: t.name, alias: t.alias, role: t.role, cte: t.isCte, scope: t.scope }); });
      o.tables = o.tables || [];
      if (node.dml && (node.type === 'insert' || node.type === 'update' || node.type === 'delete' || node.type === 'merge')) {
        var tgt = node.type === 'delete' ? (node.dmlFrom || [])[0] : parseSource(node.dml.target.filter(function (x) { return !isParen(x); }));
        if (tgt && tgt.cleanName) o.tables.unshift({ name: tgt.cleanName, alias: tgt.alias, role: 'written', cte: false, scope: 'target' });
      }
      o.joins = []; (function gather(n) { n.blocks.forEach(function (b) { if (b.sub) gather(b.sub); b.joins.forEach(function (j) { o.joins.push({ type: joinLabel(j.type), table: j.src.kind === 'subquery' ? 'subquery' + (j.src.alias ? ' ' + j.src.alias : '') : j.src.cleanName || j.src.text, alias: j.src.alias, on: j.on ? txt(j.on) : (j.using ? 'USING ' + txt(j.using.items) : ''), note: joinInfo(j.type)[2] }); }); }); n.ctes.forEach(function (c) { if (c.node) gather(c.node); }); })(node);
      o.issues = ctx.issues;
      if (node.dml && (node.type === 'insert' || node.type === 'update' || node.type === 'delete' || node.type === 'merge') && o.tables[0] && o.tables[0].role === 'written') {
        gNode(ctx, 'w:' + lc(o.tables[0].name), o.tables[0].name, 'target'); gEdge(ctx, 'result', 'w:' + lc(o.tables[0].name), 'writes');
      }
      o.graph = ctx.graph.order.length > 2 ? { nodes: ctx.graph.order.map(function (id) { return ctx.graph.nodes[id]; }), edges: ctx.graph.edges } : null;
      o.range = [toks[0].s, toks[toks.length - 1].e];
      var sc = ctx.stats.joins + ctx.stats.ctes + ctx.stats.subqueries * 1.5 + ctx.stats.windows + ctx.stats.unions;
      o.complexity = sc <= 2 ? 'Simple' : sc <= 7 ? 'Moderate' : 'Complex';
      o.stats = ctx.stats; o.statsLabel = [];
      if (o.tables.length) o.statsLabel.push(plural(new Set(o.tables.filter(function (t) { return !t.cte; }).map(function (t) { return t.name.toLowerCase(); })).size, 'table'));
      if (ctx.stats.joins) o.statsLabel.push(plural(ctx.stats.joins, 'join'));
      if (ctx.stats.ctes) o.statsLabel.push(plural(ctx.stats.ctes, 'CTE'));
      if (ctx.stats.subqueries) o.statsLabel.push(plural(ctx.stats.subqueries, 'subquery', 'subqueries'));
      if (ctx.stats.windows) o.statsLabel.push(plural(ctx.stats.windows, 'window function'));
      if (ctx.stats.aggs) o.statsLabel.push(plural(ctx.stats.aggs, 'aggregate'));
      if (ctx.stats.unions) o.statsLabel.push(plural(ctx.stats.unions, 'set operation'));
      Object.keys(total).forEach(function (k) { total[k] += ctx.stats[k] || 0; });
      return o;
    }
  }
  S.explainTerms = { term: term, cond: cond };
})(typeof globalThis !== 'undefined' ? globalThis : window);
