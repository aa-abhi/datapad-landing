/* SQL Formatter — UI. Everything runs in the browser; the SQL never leaves the page.
   It is stored on this device only if the user ticks "Remember here". */
(function () {
  var S = window.SQLF, esc = S.esc;
  var $ = function (id) { return document.getElementById(id); };
  var MAX_LIVE = 200000, MAX_HL = 150000, MAX_TOTAL = 2000000, LH = 20.8;
  var TABS = ['format', 'explain', 'map', 'issues', 'schema'];
  var state = { tab: 'format', formatted: '', timer: 0, last: null, issues: [], focusMark: null, filter: 'all', maxed: false, params: {}, starts: [0], text: '' };
  var inp = $('inp'), hl = $('hl'), gutter = $('gutter'), app = $('app'), ws = $('ws');

  /* ───────────── storage (every access guarded: it can be blocked) ───────────── */
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function lsDel(k) { try { localStorage.removeItem(k); } catch (e) {} }

  /* ───────────── examples ───────────── */
  var SCHEMA_EX = "CREATE TABLE customers (id INT PRIMARY KEY, name TEXT, email TEXT, deleted_at TIMESTAMP, region_id INT);\nCREATE TABLE orders (id INT PRIMARY KEY, customer_id INT, total NUMERIC(10,2), items INT, status TEXT, created_at TIMESTAMP);\nCREATE TABLE regions (id INT PRIMARY KEY, name TEXT);";
  var SAMPLES = [
    { id: 'cte', name: 'Retention CTEs (BigQuery)', dialect: 'bigquery', tab: 'map', sql:
"with signups as (select user_id, date_trunc(created_at, month) as cohort, country from `proj.app.users` where created_at >= date_sub(current_date(), interval 12 month) and country in ('IN','US','GB')), activity as (select user_id, date_trunc(event_ts, month) as active_month, count(*) as events from `proj.app.events` where event_name = 'session_start' group by 1,2) select s.cohort, date_diff(a.active_month, s.cohort, month) as months_since_signup, count(distinct s.user_id) as users, sum(a.events) / count(distinct s.user_id) as events_per_user, row_number() over (partition by s.cohort order by count(distinct s.user_id) desc) as rn from signups s left join activity a on a.user_id = s.user_id group by 1,2 order by 1,2" },
    { id: 'schema', name: 'Schema check (typos, join types)', dialect: 'postgres', tab: 'issues', schema: SCHEMA_EX, sql:
"select c.id, c.full_name, o.total, o.stauts, count(*) as n\nfrom customers c\njoin orders o on o.customer_id = c.email\nleft join regions r on r.id = c.region_id\nwhere o.created_at > '2024-01-01' and c.deleted_at is null\ngroup by c.id, c.full_name, o.total, o.stauts" },
    { id: 'pitfalls', name: 'Query with common mistakes', dialect: 'postgres', tab: 'issues', sql:
"select *, o.total/o.items as avg_item from customers c left join orders o on o.customer_id=c.id, regions r where o.status='paid' and c.deleted_at = null and lower(c.email) like '%@gmail.com' and c.id not in (select customer_id from blocked) limit 50" },
    { id: 'messy', name: 'Messy one-liner', dialect: 'standard', sql:
"SELECT d.name AS department,COUNT(e.id) AS headcount,ROUND(AVG(e.salary),2) AS avg_salary,MAX(e.hired_on) AS last_hire,CASE WHEN AVG(e.salary)>100000 THEN 'high' WHEN AVG(e.salary)>60000 THEN 'mid' ELSE 'low' END AS band FROM departments d INNER JOIN employees e ON e.department_id=d.id AND e.active=1 WHERE e.hired_on BETWEEN '2020-01-01' AND '2024-12-31' AND (d.region='EMEA' OR d.region='APAC') GROUP BY d.name HAVING COUNT(e.id)>=5 ORDER BY avg_salary DESC" },
    { id: 'params', name: 'Query with parameters', dialect: 'bigquery', sql:
"select user_id, count(*) as n from `proj.app.events` where event_date between @start_date and @end_date and country = @country and event_name in unnest(@events) group by 1 having count(*) > @min_events order by n desc limit 100" },
    { id: 'dml', name: 'UPDATE and DELETE without WHERE', dialect: 'standard', tab: 'issues', sql:
"update accounts set status = 'closed', closed_at = now(); delete from sessions; insert into audit_log (actor, action, at) select user_id, 'bulk-close', now() from accounts where status = 'closed'" },
    { id: 'dbt', name: 'dbt model with Jinja', dialect: 'snowflake', sql:
"{{ config(materialized='incremental', unique_key='order_id') }}\nselect o.order_id, o.customer_id, o.amount::number(12,2) as amount, c.segment from {{ ref('stg_orders') }} o join {{ ref('dim_customers') }} c using (customer_id) {% if is_incremental() %} where o.updated_at > (select max(updated_at) from {{ this }}) {% endif %} qualify row_number() over (partition by o.order_id order by o.updated_at desc) = 1" }
  ];
  var sel = $('samples');
  SAMPLES.forEach(function (s) { var o = document.createElement('option'); o.value = s.id; o.textContent = s.name; sel.appendChild(o); });

  /* ───────────── options and presets ───────────── */
  var optIds = { dialect: 'o-dialect', preset: 'o-preset', kwCase: 'o-case', indent: 'o-indent', commas: 'o-commas', width: 'o-width' };
  var DEFAULTS = { dialect: 'standard', preset: 'default', kwCase: 'upper', indent: '4', commas: 'trailing', width: '80', explicitAs: false, cteGap: false };
  var PRESETS = {
    default: { kwCase: 'upper', indent: '4', commas: 'trailing', width: '80', explicitAs: false, cteGap: false },
    dbt: { kwCase: 'lower', indent: '4', commas: 'trailing', width: '80', explicitAs: true, cteGap: true },
    leading: { kwCase: 'upper', indent: '2', commas: 'leading', width: '100', explicitAs: false, cteGap: false },
    compact: { kwCase: 'upper', indent: '2', commas: 'trailing', width: '120', explicitAs: false, cteGap: false }
  };
  function setSel(id, v) { var el = $(id); if (Array.prototype.some.call(el.options, function (o) { return o.value === String(v); })) el.value = String(v); }
  function applyOpts(o) {
    Object.keys(optIds).forEach(function (k) { setSel(optIds[k], o[k] != null ? o[k] : DEFAULTS[k]); });
    $('o-as').checked = !!o.explicitAs; $('o-gap').checked = !!o.cteGap;
  }
  function getOpts() {
    return { dialect: $('o-dialect').value, kwCase: $('o-case').value, indent: $('o-indent').value, commas: $('o-commas').value, width: +$('o-width').value, explicitAs: $('o-as').checked, cteGap: $('o-gap').checked };
  }
  function saveOpts() {
    var o = {}; Object.keys(optIds).forEach(function (k) { o[k] = $(optIds[k]).value; }); o.explicitAs = $('o-as').checked; o.cteGap = $('o-gap').checked;
    lsSet('sqlf_opts', JSON.stringify(o));
  }
  (function () { var saved = {}; try { saved = JSON.parse(lsGet('sqlf_opts') || '{}') || {}; } catch (e) {} applyOpts(saved); })();

  /* ───────────── UI preferences: layout, split, focus ───────────── */
  var ui = { layout: 'cols', a: 0.5 };
  try { var u = JSON.parse(lsGet('sqlf_ui') || '{}'); if (u.layout === 'rows' || u.layout === 'cols') ui.layout = u.layout; if (u.a > 0.2 && u.a < 0.8) ui.a = u.a; } catch (e) {}
  function applySplit() {
    ws.dataset.layout = ui.layout;
    var a = ui.a, t = 'minmax(0,' + a + 'fr) 10px minmax(0,' + (1 - a) + 'fr)';
    ws.style.gridTemplateColumns = ui.layout === 'cols' ? t : '';
    ws.style.gridTemplateRows = ui.layout === 'rows' ? t : '';
    $('split').setAttribute('aria-orientation', ui.layout === 'cols' ? 'vertical' : 'horizontal');
  }
  function saveUi() { lsSet('sqlf_ui', JSON.stringify(ui)); }
  applySplit();
  $('b-layout').addEventListener('click', function () { ui.layout = ui.layout === 'cols' ? 'rows' : 'cols'; ui.a = ui.layout === 'rows' ? 0.4 : 0.5; applySplit(); saveUi(); syncScroll(); });
  (function () {
    var sp = $('split'), dragging = false;
    sp.addEventListener('pointerdown', function (e) { dragging = true; sp.setPointerCapture(e.pointerId); sp.classList.add('drag'); e.preventDefault(); });
    sp.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      var r = ws.getBoundingClientRect(), a = ui.layout === 'cols' ? (e.clientX - r.left) / r.width : (e.clientY - r.top) / r.height;
      ui.a = Math.min(0.8, Math.max(0.2, a)); applySplit();
    });
    function end() { if (dragging) { dragging = false; sp.classList.remove('drag'); saveUi(); syncScroll(); } }
    sp.addEventListener('pointerup', end); sp.addEventListener('pointercancel', end);
    sp.addEventListener('keydown', function (e) {
      var k = e.key, step = 0.03, d = 0;
      if (k === 'ArrowLeft' || k === 'ArrowUp') d = -step; else if (k === 'ArrowRight' || k === 'ArrowDown') d = step; else if (k === 'Home') { ui.a = 0.5; applySplit(); saveUi(); e.preventDefault(); return; } else return;
      ui.a = Math.min(0.8, Math.max(0.2, ui.a + d)); applySplit(); saveUi(); e.preventDefault();
    });
  })();
  function setFocus(which) {
    var cur = ws.dataset.focus;
    ws.dataset.focus = cur === which ? '' : which;
    $('f-in').setAttribute('aria-pressed', ws.dataset.focus === 'in'); $('f-out').setAttribute('aria-pressed', ws.dataset.focus === 'out');
    syncScroll();
  }
  $('f-in').addEventListener('click', function () { setFocus('in'); });
  $('f-out').addEventListener('click', function () { setFocus('out'); });

  /* maximise: the workspace covers the whole window; everything behind it is inert */
  function setMax(on) {
    state.maxed = on;
    app.classList.toggle('max', on); document.body.classList.toggle('has-max', on);
    var b = $('b-max'); b.setAttribute('aria-pressed', on ? 'true' : 'false'); $('max-l').textContent = on ? 'Exit' : 'Maximise';
    $('b-fs').hidden = !(on && document.fullscreenEnabled);
    Array.prototype.forEach.call(document.querySelectorAll('body > header, body > footer, main > :not(#app)'), function (el) { if (on) { el.setAttribute('inert', ''); el.setAttribute('aria-hidden', 'true'); } else { el.removeAttribute('inert'); el.removeAttribute('aria-hidden'); } });
    if (!on && document.fullscreenElement && document.exitFullscreen) document.exitFullscreen();
    if (on) inp.focus({ preventScroll: true }); else app.scrollIntoView({ block: 'start' });
    syncScroll();
  }
  $('b-max').addEventListener('click', function () { setMax(!state.maxed); });
  $('b-fs').addEventListener('click', function () {
    if (document.fullscreenElement) document.exitFullscreen(); else if (app.requestFullscreen) app.requestFullscreen().catch(function () {});
  });

  /* ───────────── tabs ───────────── */
  function setTab(name, focus) {
    state.tab = name;
    TABS.forEach(function (n) {
      var on = n === name;
      $('t-' + n).setAttribute('aria-selected', on ? 'true' : 'false'); $('t-' + n).tabIndex = on ? 0 : -1; $('p-' + n).hidden = !on;
    });
    $('fmt-actions').hidden = name !== 'format';
    if (focus) $('t-' + name).focus();
  }
  TABS.forEach(function (n) { $('t-' + n).addEventListener('click', function () { setTab(n); }); });
  document.querySelector('[role=tablist]').addEventListener('keydown', function (e) {
    var i = TABS.indexOf(state.tab), n = TABS.length;
    if (e.key === 'ArrowRight') { setTab(TABS[(i + 1) % n], true); e.preventDefault(); }
    else if (e.key === 'ArrowLeft') { setTab(TABS[(i + n - 1) % n], true); e.preventDefault(); }
  });

  /* ───────────── editor: highlight layer, gutter, cursor ───────────── */
  function computeStarts(t) { var a = [0], i = -1; while ((i = t.indexOf('\n', i + 1)) >= 0) a.push(i + 1); return a; }
  function lineOf(pos) { var s = state.starts, lo = 0, hi = s.length - 1; while (lo < hi) { var m = (lo + hi + 1) >> 1; if (s[m] <= pos) lo = m; else hi = m - 1; } return lo; }
  function marks() {
    var out = [], len = inp.value.length;
    state.issues.forEach(function (i) { [i.pos].concat(i.also || []).forEach(function (p) { if (p && p[0] < len) out.push({ s: p[0], e: Math.min(len, Math.max(p[1], p[0] + 1)), cls: 'm-' + i.sev }); }); });
    if (state.focusMark) out.push({ s: state.focusMark.s, e: Math.min(len, state.focusMark.e), cls: 'm-focus' });
    return out;
  }
  function renderHL() {
    var t = inp.value; state.text = t; state.starts = computeStarts(t);
    var tail = /\n$/.test(t) || !t ? ' ' : '';
    if (t.length > MAX_HL) hl.textContent = t + tail; else hl.innerHTML = S.highlight(t, $('o-dialect').value, marks()) + tail;
    renderGutter(); syncScroll();
  }
  function renderGutter() {
    var n = state.starts.length, sev = {}, rank = { error: 3, warn: 2, info: 1 }, titles = {};
    state.issues.forEach(function (i) { [i.pos].concat(i.also || []).forEach(function (p) { if (!p) return; var l = lineOf(p[0]); if (!sev[l] || rank[i.sev] > rank[sev[l]]) sev[l] = i.sev; (titles[l] = titles[l] || []).push(i.title); }); });
    var h = '';
    for (var k = 0; k < n; k++) h += '<div' + (sev[k] ? ' data-sev="' + sev[k] + '" title="' + esc(titles[k].join(' · ')) + '"' : '') + '>' + (k + 1) + '</div>';
    gutter.innerHTML = h; markCursorLine();
  }
  function markCursorLine() {
    var l = lineOf(inp.selectionStart || 0), old = gutter.querySelector('.cur'); if (old) old.classList.remove('cur');
    var el = gutter.children[l]; if (el) el.classList.add('cur');
    var col = (inp.selectionStart || 0) - state.starts[l] + 1, sel = inp.selectionEnd - inp.selectionStart;
    $('cur').textContent = 'Ln ' + (l + 1) + ', Col ' + col + (sel > 0 ? ' · ' + sel + ' selected' : '');
  }
  function syncScroll() { hl.scrollTop = inp.scrollTop; hl.scrollLeft = inp.scrollLeft; gutter.scrollTop = inp.scrollTop; }
  inp.addEventListener('scroll', syncScroll);
  ['keyup', 'click', 'select', 'focus'].forEach(function (ev) { inp.addEventListener(ev, markCursorLine); });

  function locate(pos) {
    if (!pos) return;
    if (ws.dataset.focus === 'out') setFocus('out');
    inp.focus({ preventScroll: true }); inp.setSelectionRange(pos[0], pos[1]);
    var l = lineOf(pos[0]), col = pos[0] - state.starts[l];
    inp.scrollTop = Math.max(0, l * LH - inp.clientHeight / 3); inp.scrollLeft = Math.max(0, col * 7.8 - inp.clientWidth / 3);
    state.focusMark = { s: pos[0], e: pos[1] }; renderHL();
    if (window.matchMedia('(max-width:980px)').matches) $('pane-in').scrollIntoView({ block: 'nearest' });
    clearTimeout(locate.t); locate.t = setTimeout(function () { state.focusMark = null; renderHL(); }, 2400);
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-loc]');
    if (b) { var p = b.getAttribute('data-loc').split(',').map(Number); locate(p); }
  });
  gutter.addEventListener('click', function (e) {
    var d = e.target.closest('div[data-sev]'); if (!d) return;
    var idx = Array.prototype.indexOf.call(gutter.children, d), hit = null, hp = null;
    state.issues.forEach(function (i) { [i.pos].concat(i.also || []).forEach(function (p) { if (!hit && p && lineOf(p[0]) === idx) { hit = i; hp = p; } }); });
    if (hit) { setTab('issues'); locate(hp); }
  });
  gutter.style.pointerEvents = 'auto';

  /* ───────────── rendering of results ───────────── */
  function rich(t) { return esc(t).replace(/\u0001/g, '<code>').replace(/\u0002/g, '</code>'); }
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }
  function fixBtn(edit) { return edit ? '<button type="button" class="loc fix" data-fix="' + edit.s + ',' + edit.e + ',' + encodeURIComponent(edit.text) + '" title="' + esc(edit.label || 'Apply fix') + '">' + esc(edit.label || 'Apply fix') + '</button>' : ''; }
  /* edits are applied from the end so earlier positions stay valid */
  function applyEdits(list) {
    var v = inp.value;
    list.slice().sort(function (a, b) { return b.s - a.s; }).forEach(function (e) { if (e.s <= v.length) v = v.slice(0, e.s) + e.text + v.slice(e.e); });
    inp.value = v; state.issues = []; run();
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-fix]'), all = e.target.closest && e.target.closest('[data-fixall]');
    if (b) { var a = b.getAttribute('data-fix').split(','); applyEdits([{ s: +a[0], e: +a[1], text: decodeURIComponent(a.slice(2).join(',')) }]); }
    else if (all && state.last) applyEdits(state.last.exp.issues.filter(function (i) { return i.edit; }).map(function (i) { return i.edit; }));
  });
  function locBtn(pos, label) { return pos ? '<button type="button" class="loc" data-loc="' + pos[0] + ',' + pos[1] + '">' + (label || 'Show in SQL') + '</button>' : ''; }
  function showOut(html, pre) { $('out').hidden = !pre; $('out-alt').hidden = !!pre; if (pre) $('out').innerHTML = html; else $('out-alt').innerHTML = html; }
  function emptyHtml() {
    return '<div class="empty"><b>Nothing to show yet.</b> Paste SQL on the left, or try an example:<div class="chips">' +
      SAMPLES.map(function (s) { return '<button type="button" class="chip" data-sample="' + esc(s.id) + '">' + esc(s.name) + '</button>'; }).join('') + '</div></div>';
  }

  function renderExplain(exp) {
    if (!exp.statements.length) return emptyHtml();
    var multi = exp.statements.length > 1;
    return '<div class="exp">' + exp.statements.map(function (s) {
      var h = '';
      if (multi) h += '<div class="stmt-h stmt-nav">Statement ' + s.index + ' of ' + exp.statements.length + ' · ' + esc(s.kind) + locBtn(s.range, 'Show in SQL') + '</div>';
      var bad = s.issues.filter(function (i) { return i.sev !== 'info'; }).length;
      h += '<div class="sumcard"><p>' + rich(s.summary) + '</p><div class="stats"><span class="stat cx">' + esc(s.complexity) + '</span>' +
        s.statsLabel.map(function (l) { return '<span class="stat">' + esc(l) + '</span>'; }).join('') +
        (exp.schema && exp.schema.tables ? '<span class="stat" style="color:var(--acc);border-color:rgba(0,212,255,.35)">checked against your schema</span>' : '') +
        (s.issues.length ? '<span class="stat" style="color:var(--orange);border-color:rgba(255,159,67,.35)">' + plural(s.issues.length, 'finding') + '</span>' : '<span class="stat" style="color:var(--pri)">no findings</span>') + '</div></div>';
      if (s.steps.length) {
        h += '<div><h3>How it runs</h3><ol class="steps">' + s.steps.map(function (st) {
          return '<li><div><div class="st-t">' + esc(st.title) + '</div><div class="st-b">' + rich(st.body) + '</div>' +
            (st.bullets.length ? '<ul class="st-l">' + st.bullets.map(function (b) { return '<li>' + rich(b) + '</li>'; }).join('') + '</ul>' : '') + '</div></li>';
        }).join('') + '</ol></div>';
      }
      var two = '';
      if (s.tables.length) {
        two += '<div><h3>Tables</h3><table class="kv"><tbody>' + s.tables.map(function (t) {
          return '<tr><td class="m">' + esc(t.name) + (t.alias && t.alias !== t.name ? ' <span style="color:var(--t3)">' + esc(t.alias) + '</span>' : '') +
            '</td><td><span class="role ' + (t.role === 'written' ? 'w' : t.cte ? 'c' : '') + '">' + (t.role === 'written' ? 'written' : t.cte ? 'CTE' : t.role === 'joined' ? 'joined' : 'read') + '</span></td></tr>';
        }).join('') + '</tbody></table></div>';
      }
      if (s.joins.length) {
        two += '<div><h3>Joins</h3><table class="kv"><tbody>' + s.joins.map(function (j) {
          return '<tr><td class="m">' + esc(j.type) + ' ' + esc(j.table) + '</td><td>' + (j.on ? '<span class="m" style="font:11.5px var(--mono);color:var(--t2)">' + esc(j.on.length > 70 ? j.on.slice(0, 69) + '…' : j.on) + '</span>' : '<span style="color:var(--orange)">no condition</span>') + '</td></tr>';
        }).join('') + '</tbody></table></div>';
      }
      if (two) h += '<div class="two">' + two + '</div>';
      if (s.columns.length) {
        h += '<div><h3>Output columns</h3><table class="kv"><thead><tr><th>Column</th><th>What it is</th></tr></thead><tbody>' + s.columns.slice(0, 80).map(function (c) {
          return '<tr><td class="m">' + esc(c.name) + (c.type ? '<span class="ty">' + esc(c.type) + '</span>' : '') + '</td><td>' + rich(c.meaning) + (c.deps && c.deps.length ? '<span class="deps">uses ' + esc(c.deps.join(', ')) + '</span>' : '') + '</td></tr>';
        }).join('') + '</tbody></table>' + (s.columns.length > 80 ? '<p class="caveat">+ ' + (s.columns.length - 80) + ' more columns</p>' : '') + '</div>';
      }
      if (bad) h += '<p class="caveat">See the Issues tab for ' + plural(bad, 'finding') + ' that need a look.</p>';
      return h;
    }).join('') + '<p class="caveat">Explanations are generated from the text of the query by fixed rules.' + (exp.schema && exp.schema.tables ? '' : ' Add a schema (Schema tab) to also check names and types.') + '</p></div>';
  }

  var KIND_COLOR = { table: '#00d4ff', cte: '#a78bfa', sub: '#ff9f43', filter: '#ff9f43', func: '#ff7ab8', result: '#00ff88', target: '#ff4466' };
  var KIND_NAME = { table: 'table', cte: 'cte', sub: 'subquery', filter: 'subquery', func: 'function', result: 'result', target: 'written' };
  function mapSvg(g) {
    var nodes = {}, level = {}, W = 176, H = 46, GX = 96, GY = 18, PAD = 14;
    g.nodes.forEach(function (n) { nodes[n.id] = n; });
    var incoming = {}; g.edges.forEach(function (e) { (incoming[e.to] = incoming[e.to] || []).push(e.from); });
    function lv(id, seen) { if (level[id] != null) return level[id]; if (seen[id]) return 0; seen[id] = 1; var m = 0; (incoming[id] || []).forEach(function (f) { m = Math.max(m, lv(f, seen) + 1); }); delete seen[id]; return (level[id] = m); }
    g.nodes.forEach(function (n) { lv(n.id, {}); });
    var cols = [], max = 0; g.nodes.forEach(function (n) { var l = level[n.id]; (cols[l] = cols[l] || []).push(n); max = Math.max(max, l); });
    var tall = Math.max.apply(null, cols.map(function (c) { return c ? c.length : 0; }));
    var width = PAD * 2 + (max + 1) * W + max * GX, height = PAD * 2 + tall * H + (tall - 1) * GY;
    var pos = {};
    cols.forEach(function (c, l) { if (!c) return; var off = (height - PAD * 2 - (c.length * H + (c.length - 1) * GY)) / 2; c.forEach(function (n, i) { pos[n.id] = { x: PAD + l * (W + GX), y: PAD + off + i * (H + GY) }; }); });
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '" viewBox="0 0 ' + width + ' ' + height + '" role="img" aria-label="Query lineage map">';
    g.edges.forEach(function (e, i) {
      var a = pos[e.from], b = pos[e.to]; if (!a || !b) return;
      var x1 = a.x + W, y1 = a.y + H / 2, x2 = b.x, y2 = b.y + H / 2, mx = (x1 + x2) / 2;
      svg += '<path class="ed' + (e.dashed ? ' dash' : '') + '" data-f="' + esc(e.from) + '" data-t="' + esc(e.to) + '" d="M' + x1 + ' ' + y1 + ' C' + mx + ' ' + y1 + ' ' + mx + ' ' + y2 + ' ' + x2 + ' ' + y2 + '"/>';
      if (e.label) svg += '<text class="el" data-f="' + esc(e.from) + '" data-t="' + esc(e.to) + '" x="' + mx + '" y="' + ((y1 + y2) / 2 - 5) + '" text-anchor="middle">' + esc(e.label) + '</text>';
    });
    g.nodes.forEach(function (n) {
      var p = pos[n.id], c = KIND_COLOR[n.kind] || '#8a8aa0', label = n.label.length > 22 ? n.label.slice(0, 21) + '…' : n.label;
      svg += '<g class="nd" data-id="' + esc(n.id) + '" tabindex="0"><title>' + esc(n.label) + '</title><rect x="' + p.x + '" y="' + p.y + '" width="' + W + '" height="' + H + '" rx="10" fill="' + c + '" fill-opacity=".10" stroke="' + c + '"/>' +
        '<text class="kind" x="' + (p.x + 12) + '" y="' + (p.y + 17) + '">' + esc(KIND_NAME[n.kind] || n.kind) + '</text><text x="' + (p.x + 12) + '" y="' + (p.y + 34) + '">' + esc(label) + '</text></g>';
    });
    return svg + '</svg>';
  }
  function renderMap(exp) {
    var graphs = exp.statements.filter(function (s) { return s.graph; });
    if (!exp.statements.length) return emptyHtml();
    if (!graphs.length) return '<div class="empty"><b>Nothing to map yet.</b> The map appears when a query reads from more than one place, for example a join, a CTE or a subquery. Try the <button type="button" class="chip" data-sample="cte">Retention CTEs</button> example.</div>';
    var multi = exp.statements.length > 1;
    return '<div class="map">' + graphs.map(function (s) {
      return (multi ? '<div class="stmt-h">Statement ' + s.index + ' · ' + esc(s.kind) + '</div>' : '') + '<div class="map-h"><div class="legend">' +
        '<span><i style="background:#00d4ff"></i>table</span><span><i style="background:#a78bfa"></i>CTE</span><span><i style="background:#ff9f43"></i>subquery</span><span><i style="background:#ff7ab8"></i>function</span><span><i style="background:#00ff88"></i>result</span><span>dashed = filter / scalar subquery</span></div></div>' +
        '<div class="mapbox">' + mapSvg(s.graph) + '</div>';
    }).join('') + '<p class="caveat" style="margin:0">Arrows show data flowing from sources into the CTEs, subqueries and final result. Hover a box to highlight what it feeds.</p></div>';
  }
  /* hovering a box lights up everything upstream and downstream of it */
  function mapHover(box, id) {
    var edges = [].slice.call(box.querySelectorAll('.ed')), labels = [].slice.call(box.querySelectorAll('.el')), nodes = [].slice.call(box.querySelectorAll('.nd'));
    box.classList.toggle('hov', !!id);
    if (!id) { [].concat(edges, labels, nodes).forEach(function (el) { el.classList.remove('on'); }); return; }
    var onN = {}, onE = {}, seen = {};
    (function go(i, dir) {
      if (seen[dir + i]) return; seen[dir + i] = 1; onN[i] = 1;
      edges.forEach(function (e) {
        var f = e.getAttribute('data-f'), t = e.getAttribute('data-t');
        if (dir === 'down' && f === i) { onE[f + '>' + t] = 1; go(t, dir); }
        if (dir === 'up' && t === i) { onE[f + '>' + t] = 1; go(f, dir); }
      });
    })(id, 'down');
    (function up(i) {
      if (seen['u' + i]) return; seen['u' + i] = 1; onN[i] = 1;
      edges.forEach(function (e) { if (e.getAttribute('data-t') === i) { onE[e.getAttribute('data-f') + '>' + i] = 1; up(e.getAttribute('data-f')); } });
    })(id);
    nodes.forEach(function (n) { n.classList.toggle('on', !!onN[n.getAttribute('data-id')]); });
    edges.concat(labels).forEach(function (e) { e.classList.toggle('on', !!onE[e.getAttribute('data-f') + '>' + e.getAttribute('data-t')]); });
  }
  $('p-map').addEventListener('mouseover', function (e) {
    var box = e.target.closest && e.target.closest('.mapbox'); if (!box) return;
    var nd = e.target.closest('.nd'); mapHover(box, nd ? nd.getAttribute('data-id') : '');
  });
  $('p-map').addEventListener('mouseout', function (e) { var box = e.target.closest && e.target.closest('.mapbox'); if (box && !(e.relatedTarget && box.contains(e.relatedTarget))) mapHover(box, ''); });
  $('p-map').addEventListener('focusin', function (e) { var nd = e.target.closest && e.target.closest('.nd'), box = nd && nd.closest('.mapbox'); if (box) mapHover(box, nd.getAttribute('data-id')); });
  $('p-map').addEventListener('focusout', function (e) { var box = e.target.closest && e.target.closest('.mapbox'); if (box) mapHover(box, ''); });

  function renderIssues(exp) {
    if (!exp.statements.length) return emptyHtml();
    if (!exp.issues.length) return '<div class="clean"><b>No findings.</b> None of the checks matched this query. That is not a guarantee it is correct: the checks only see the SQL text' + (exp.schema && exp.schema.tables ? ' and your schema' : ', not your schema or data') + '.</div>';
    var multi = exp.statements.length > 1, f = state.filter, c = { error: 0, warn: 0, info: 0 };
    exp.issues.forEach(function (i) { c[i.sev]++; });
    var chips = [['all', 'All ' + exp.issues.length], ['error', 'Likely bugs ' + c.error], ['warn', 'Warnings ' + c.warn], ['info', 'Notes ' + c.info]].filter(function (x) { return x[0] === 'all' || c[x[0]]; });
    var list = exp.issues.filter(function (i) { return f === 'all' || i.sev === f; });
    var fixable = exp.issues.filter(function (i) { return i.edit; }).length;
    return '<div class="iss-bar" role="group" aria-label="Filter findings">' + (fixable > 1 ? '<button type="button" class="loc fix" data-fixall="1" style="margin:0 6px 0 0">Fix all (' + fixable + ')</button>' : '') + chips.map(function (x) { return '<button type="button" class="fchip" data-filter="' + x[0] + '" aria-pressed="' + (f === x[0]) + '">' + esc(x[1]) + '</button>'; }).join('') + '</div>' +
      '<ul class="iss-list">' + list.map(function (i) {
        return '<li class="iss ' + i.sev + '"><div class="iss-h"><span class="sev ' + i.sev + '">' + (i.sev === 'error' ? 'Likely bug' : i.sev === 'warn' ? 'Warning' : 'Note') + '</span><b>' + esc(i.title) + '</b><span class="where">' + (multi ? 'Statement ' + i.stmt + ' · ' : '') + esc(i.where) + '</span>' + (i.also && i.also.length ? '<span class="where" style="margin-left:0">+' + i.also.length + ' more place' + (i.also.length > 1 ? 's' : '') + '</span>' : '') + fixBtn(i.edit) + locBtn(i.pos) + '</div>' +
          '<p>' + esc(i.detail) + '</p>' + (i.fix ? '<p class="fix"><i>FIX</i>' + esc(i.fix) + '</p>' : '') + (i.at ? '<code class="at">' + esc(i.at) + '</code>' : '') + '</li>';
      }).join('') + '</ul><p class="caveat">Findings come from fixed rules over the query text. Confirm with EXPLAIN on your own database before changing anything important.</p>';
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-filter]');
    if (b) { state.filter = b.getAttribute('data-filter'); if (state.last) $('p-issues').innerHTML = renderIssues(state.last.exp); }
  });

  /* ───────────── parameters ───────────── */
  function paramKey(name) { return name; }
  function renderParams(exp) {
    var box = $('params'), list = exp.params || [];
    if (!list.length) { box.hidden = true; return; }
    box.hidden = false; $('params-s').textContent = 'Parameters (' + list.length + ')';
    var old = {}; Array.prototype.forEach.call($('params-f').querySelectorAll('input'), function (i) { old[i.getAttribute('data-p')] = i.value; });
    Object.keys(old).forEach(function (k) { state.params[k] = old[k]; });
    $('params-f').innerHTML = list.map(function (p, i) {
      return '<div class="prow"><label for="pv' + i + '" title="' + esc(p.name) + '">' + esc(p.name) + '</label><input id="pv' + i + '" data-p="' + esc(p.name) + '" value="' + esc(state.params[p.name] || '') + '" placeholder="value" autocomplete="off" spellcheck="false"/></div>';
    }).join('');
  }
  function fillParams(text) {
    var toks = S.tokenize(text, $('o-dialect').value).tokens, q = 0, out = '', pos = 0, quote = $('p-quote').checked;
    toks.forEach(function (t) {
      if (t.t !== 'param') return;
      var key = t.v === '?' ? '?' + (++q) : t.v, v = (state.params[key] || '').trim();
      if (!v) return;
      var raw = !quote || /^-?\d+(\.\d+)?$/.test(v) || /^(null|true|false)$/i.test(v) || /^'[\s\S]*'$/.test(v) || /^(date|timestamp|interval)\s+'/i.test(v) || /^[\[({]/.test(v) || /^\w+\s*\(/.test(v);
      out += text.slice(pos, t.s) + (raw ? v : "'" + v.replace(/'/g, "''") + "'"); pos = t.e;
    });
    return out + text.slice(pos);
  }
  $('params-f').addEventListener('input', function (e) { var i = e.target; if (i.getAttribute('data-p')) state.params[i.getAttribute('data-p')] = i.value; });
  $('b-pcopy').addEventListener('click', function () { var b = this; if (!state.formatted) return; copyText(fillParams(state.formatted)).then(function () { flash(b, 'Copied'); }, function () { flash(b, 'Copy failed'); }); });

  /* ───────────── copy as code ───────────── */
  function wrapAs(kind, q) {
    switch (kind) {
      case 'py': return 'query = """\n' + q.replace(/\\/g, '\\\\').replace(/"""/g, '\\"\\"\\"') + '\n"""';
      case 'js': return 'const query = `\n' + q.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${') + '\n`;';
      case 'java': return 'String query = """\n    ' + q.replace(/\\/g, '\\\\').replace(/"""/g, '\\"""').split('\n').join('\n    ') + '\n    """;';
      case 'go': return 'query := `' + q.replace(/`/g, '` + "`" + `') + '`';
      case 'json': return JSON.stringify(q);
      case 'sh': return "'" + q.replace(/'/g, "'\\''") + "'";
      case 'md': return '```sql\n' + q + '\n```';
    }
    return q;
  }
  $('b-as').addEventListener('change', function () {
    var kind = this.value, sel = this; this.value = '';
    if (!kind || !state.formatted) return;
    copyText(wrapAs(kind, state.formatted)).then(function () { flash($('b-copy'), 'Copied as ' + kind); }, function () { flash($('b-copy'), 'Copy failed'); });
  });

  /* ───────────── main run ───────────── */
  var cnt = $('iss-cnt');
  function setButtons(on) { ['b-copy', 'b-as', 'b-apply', 'b-min', 'b-dl'].forEach(function (id) { $(id).disabled = !on; }); }
  function run() {
    var sql = inp.value, o = getOpts(), schemaText = $('schema').value;
    $('in-meta').textContent = sql.length.toLocaleString() + ' chars · ' + (sql ? sql.split('\n').length : 0) + ' lines';
    persist();
    if (!sql.trim()) {
      state.formatted = ''; state.last = null; state.issues = [];
      showOut(emptyHtml(), false); $('p-explain').innerHTML = $('p-issues').innerHTML = $('p-map').innerHTML = emptyHtml();
      cnt.textContent = '0'; cnt.className = 'cnt'; $('notes').hidden = true; $('f-stats').textContent = ''; $('params').hidden = true; setButtons(false); renderHL(); updateSchemaMsg(null);
      return;
    }
    setButtons(true);
    if (sql.length > MAX_TOTAL) { showOut('<div class="err">This input is over ' + (MAX_TOTAL / 1e6) + ' million characters, which is more than the browser can format comfortably. Split it into smaller files.</div>', false); return; }
    try {
      var t0 = performance.now(), res = S.format(sql, o), exp = S.explain(sql, { dialect: o.dialect, schema: schemaText }), ms = Math.round(performance.now() - t0);
      state.formatted = res.text; state.last = { res: res, exp: exp }; state.issues = exp.issues;
      showOut(S.highlight(res.text, o.dialect), true);
      $('p-explain').innerHTML = renderExplain(exp); $('p-issues').innerHTML = renderIssues(exp); $('p-map').innerHTML = renderMap(exp);
      renderParams(exp); updateSchemaMsg(exp);
      var n = exp.issues.length, errs = exp.issues.filter(function (i) { return i.sev === 'error'; }).length, warns = exp.issues.filter(function (i) { return i.sev === 'warn'; }).length;
      cnt.textContent = String(n); cnt.className = 'cnt' + (errs ? ' e' : warns ? ' w' : n ? '' : ' ok');
      var warnList = res.warnings.concat(exp.warnings.filter(function (w) { return res.warnings.indexOf(w) < 0; })), notes = $('notes');
      var typo = exp.issues.filter(function (i) { return i.id === 'typo-keyword'; }), nh = '';
      typo.slice(0, 3).forEach(function (t) { nh += '<span>⚠ ' + esc(t.title) + '. ' + fixBtn(t.edit) + ' ' + locBtn(t.pos) + '</span>'; });
      warnList.slice(0, 4).forEach(function (w) { nh += '<span>⚠ ' + esc(w) + '. The result is a best effort.</span>'; });
      if (nh) { notes.hidden = false; notes.innerHTML = nh; } else notes.hidden = true;
      $('f-stats').textContent = plural(exp.statements.length, 'statement') + ' · ' + (res.text ? res.text.split('\n').length : 0) + ' lines · ' + ms + ' ms';
    } catch (e) {
      state.formatted = ''; state.issues = [];
      showOut('<div class="err">Could not format this SQL (' + esc(e && e.message || 'unexpected error') + '). Your text is unchanged. If you think it is valid, please tell us which dialect it is written for.</div>', false);
      $('p-explain').innerHTML = $('p-issues').innerHTML = $('p-map').innerHTML = '<div class="err">Could not analyse this SQL.</div>';
      if (window.console) console.error(e);
    }
    renderHL();
  }
  function schedule() {
    clearTimeout(state.timer);
    state.timer = setTimeout(run, inp.value.length > MAX_LIVE ? 900 : 220);
  }
  function updateSchemaMsg(exp) {
    var m = $('sch-msg'), c = $('sch-cnt'), txt = $('schema').value.trim();
    if (!txt) { m.textContent = ''; m.className = ''; c.hidden = true; return; }
    var info = exp && exp.schema ? exp.schema : S.parseSchema(txt, $('o-dialect').value);
    var t = info ? (info.tables != null ? info.tables : info.nTables) : 0, cols = info ? (info.columns != null ? info.columns : info.nCols) : 0;
    if (t) { m.textContent = plural(t, 'table') + ' · ' + plural(cols, 'column') + ' understood'; m.className = 'ok'; c.hidden = false; c.textContent = String(t); c.className = 'cnt ok'; }
    else { m.textContent = 'No tables found. Use CREATE TABLE statements or "name: col type, col" lines.'; m.className = 'bad'; c.hidden = true; }
  }

  /* ───────────── remember on this device (opt-in) ───────────── */
  var remBox = $('o-rem');
  function persist() {
    if (!remBox.checked) return;
    if (inp.value.length < 500000) lsSet('sqlf_sql', inp.value);
    lsSet('sqlf_schema', $('schema').value);
  }
  remBox.addEventListener('change', function () {
    if (remBox.checked) { lsSet('sqlf_rem', '1'); persist(); } else { lsDel('sqlf_rem'); lsDel('sqlf_sql'); lsDel('sqlf_schema'); }
  });
  if (lsGet('sqlf_rem') === '1') { remBox.checked = true; inp.value = lsGet('sqlf_sql') || ''; $('schema').value = lsGet('sqlf_schema') || ''; }

  /* ───────────── actions ───────────── */
  function flash(btn, text) {
    var old = btn.dataset.l || btn.textContent; btn.dataset.l = old; btn.textContent = text; btn.classList.add('ok');
    clearTimeout(btn._t); btn._t = setTimeout(function () { btn.textContent = old; btn.classList.remove('ok'); }, 1400);
  }
  function copyText(t) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(t);
    return new Promise(function (ok, no) {
      var ta = document.createElement('textarea'); ta.value = t; ta.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy') ? ok() : no(); } catch (e) { no(e); } document.body.removeChild(ta);
    });
  }
  function applyFormatted(btn) { if (!state.formatted) return; inp.value = state.formatted; run(); if (btn) flash(btn, 'Applied'); }
  $('b-copy').addEventListener('click', function () { if (!state.formatted) return; var b = this; copyText(state.formatted).then(function () { flash(b, 'Copied'); }, function () { flash(b, 'Copy failed'); }); });
  $('b-apply').addEventListener('click', function () { applyFormatted(this); });
  $('b-min').addEventListener('click', function () { if (!inp.value.trim()) return; inp.value = S.minify(inp.value, getOpts()); run(); flash(this, 'Minified'); });
  $('b-dl').addEventListener('click', function () {
    if (!state.formatted) return;
    var blob = new Blob([state.formatted + '\n'], { type: 'text/plain;charset=utf-8' }), a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'query.sql'; document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  });
  $('b-clear').addEventListener('click', function () { inp.value = ''; state.params = {}; run(); inp.focus(); });
  $('b-file').addEventListener('click', function () { $('file').click(); });
  $('file').addEventListener('change', function () { if (this.files[0]) readFile(this.files[0]); this.value = ''; });
  function readFile(f) {
    if (f.size > 5 * 1024 * 1024) { $('f-stats').textContent = 'File too large (5 MB max).'; return; }
    var r = new FileReader(); r.onload = function () { inp.value = String(r.result || ''); run(); }; r.readAsText(f);
  }
  function loadSample(id) {
    var s = SAMPLES.filter(function (x) { return x.id === id; })[0]; if (!s) return;
    setSel('o-dialect', s.dialect); saveOpts(); inp.value = s.sql; state.params = {};
    if (s.schema) $('schema').value = s.schema;
    run(); setTab(s.tab || 'format');
  }
  sel.addEventListener('change', function () { if (this.value) loadSample(this.value); this.value = ''; });
  document.addEventListener('click', function (e) { var c = e.target.closest && e.target.closest('[data-sample]'); if (c) loadSample(c.getAttribute('data-sample')); });

  /* options: a preset fills the others; touching any other control makes it "Custom" */
  $('o-preset').addEventListener('change', function () {
    var p = PRESETS[this.value]; if (!p) return;
    Object.keys(optIds).forEach(function (k) { if (p[k] != null) setSel(optIds[k], p[k]); });
    $('o-as').checked = p.explicitAs; $('o-gap').checked = p.cteGap; saveOpts(); run();
  });
  ['o-case', 'o-indent', 'o-commas', 'o-width', 'o-as', 'o-gap'].forEach(function (id) {
    $(id).addEventListener('change', function () { var pr = $('o-preset'); pr.value = 'custom'; saveOpts(); run(); });
  });
  $('o-dialect').addEventListener('change', function () { saveOpts(); run(); });

  $('schema').addEventListener('input', function () { schedule(); });
  $('b-sex').addEventListener('click', function () { $('schema').value = SCHEMA_EX; run(); });
  $('b-sclr').addEventListener('click', function () { $('schema').value = ''; run(); });

  inp.addEventListener('input', function () { state.issues = []; state.focusMark = null; renderHL(); markCursorLine(); $('in-meta').textContent = inp.value.length.toLocaleString() + ' chars · ' + inp.value.split('\n').length + ' lines'; schedule(); });
  inp.addEventListener('keydown', function (e) {
    var mod = e.metaKey || e.ctrlKey;
    if (mod && e.key === 'Enter') { e.preventDefault(); run(); setTab('format'); if (state.formatted) copyText(state.formatted).then(function () { flash($('b-copy'), 'Copied'); }, function () {}); }
    else if (mod && e.shiftKey && (e.key === 'F' || e.key === 'f')) { e.preventDefault(); run(); applyFormatted($('b-apply')); }
    else if (mod && e.key === '/') { e.preventDefault(); toggleComment(); }
  });
  /* Ctrl+/ comments or uncomments the selected lines */
  function toggleComment() {
    var v = inp.value, s = inp.selectionStart, e = inp.selectionEnd, a = v.lastIndexOf('\n', s - 1) + 1, b = v.indexOf('\n', e > s && v[e - 1] === '\n' ? e - 1 : e); if (b < 0) b = v.length;
    var lines = v.slice(a, b).split('\n'), all = lines.every(function (l) { return !l.trim() || /^\s*--/.test(l); });
    var out = lines.map(function (l) { return !l.trim() ? l : all ? l.replace(/^(\s*)--\s?/, '$1') : l.replace(/^(\s*)/, '$1-- '); }).join('\n');
    inp.setRangeText(out, a, b, 'select'); inp.dispatchEvent(new Event('input'));
  }
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && state.maxed && !document.fullscreenElement) { setMax(false); }
    else if (e.altKey && (e.code === 'KeyM')) { e.preventDefault(); setMax(!state.maxed); }
  });
  document.addEventListener('fullscreenchange', function () { $('b-fs').setAttribute('aria-pressed', !!document.fullscreenElement); });

  /* drag a .sql file onto the input */
  var pane = $('pane-in');
  ['dragenter', 'dragover'].forEach(function (ev) { pane.addEventListener(ev, function (e) { e.preventDefault(); pane.classList.add('drag'); }); });
  ['dragleave', 'drop'].forEach(function (ev) { pane.addEventListener(ev, function (e) { e.preventDefault(); pane.classList.remove('drag'); }); });
  pane.addEventListener('drop', function (e) { var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if (f) readFile(f); });
  if (window.ResizeObserver) new ResizeObserver(syncScroll).observe(inp);

  var yr = $('yr'); if (yr) yr.textContent = new Date().getFullYear();
  setTab('format');
  run();
})();
