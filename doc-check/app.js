/* Doc Check — pipeline + UI. Everything runs in the browser; files never leave the page. */
(function () {
  var DC = window.DC, esc = DC.util.esc, flag = DC.util.flag;
  var $ = function (id) { return document.getElementById(id); };
  var SEV = { high: 3, medium: 2, low: 1, info: 0 };
  var CHECKS = [
    ['meta', '1', 'File metadata'], ['reuse', '2', 'Reuse'], ['pdf', '3', 'PDF edit traces'], ['tamper', '4', 'Image tampering'],
    ['dates', '5', 'Date logic'], ['amounts', '6', 'Amount math'], ['ids', '7', 'ID formats'], ['rules', '8', 'Required elements']
  ];
  var MAX_BYTES = 40 * 1024 * 1024, MAX_PAGES = 24, MAX_FILES = 20, state = { docs: [], opts: { ocr: false, bundle: true }, rules: null, seq: 0, busy: false };

  /* ───────────── rules persistence ───────────── */
  function loadRules() {
    try { var s = localStorage.getItem('dc_rules'); if (s) { var r = JSON.parse(s); if (r && r.types) return r; } } catch (e) {}
    return JSON.parse(JSON.stringify(DC.DEFAULT_RULES));
  }
  function saveRules(r) { try { localStorage.setItem('dc_rules', JSON.stringify(r)); } catch (e) {} }
  state.rules = loadRules();

  /* ───────────── loading libs ───────────── */
  /* Pinned CDN builds with Subresource Integrity. Update the hash whenever a version changes:
     curl -fsSL <url> | openssl dgst -sha384 -binary | openssl base64 -A */
  var CDN = {
    pdf: { src: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js', sri: 'sha384-/1qUCSGwTur9vjf/z9lmu/eCUYbpOTgSjmpbMQZ1/CtX2v/WcAIKqRv+U1DUCG6e' },
    pdfWorker: { src: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js', sri: 'sha384-SnzOobpRMLXZ52iJvZm/C0fYw0OQemTXzTjIsdsfMcrCtCEe9qgzxTd3RSklO5x2' },
    exif: { src: 'https://cdn.jsdelivr.net/npm/exifr@7.1.3/dist/full.umd.js', sri: 'sha384-KrOocIA+lZcNUz2MDavnT/FuX+CbTREJihUi0bp8QUSwhE2AkGTNpv2b7yMbBkx5' },
    ocr: { src: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js', sri: 'sha384-GJqSu7vueQ9qN0E9yLPb3Wtpd7OrgK8KmYzC8T1IysG1bcvxvIO4qtYR/D3A991F' }
  };
  function loadScript(lib) {
    return new Promise(function (res, rej) {
      var s = document.createElement('script'); s.src = lib.src; s.integrity = lib.sri; s.crossOrigin = 'anonymous';
      s.onload = res; s.onerror = function () { rej(new Error('Could not load ' + lib.src)); };
      document.head.appendChild(s);
    });
  }
  var libs = {};
  function need(name, test) {
    if (test()) return Promise.resolve();
    return libs[name] || (libs[name] = loadScript(CDN[name]).catch(function (e) { delete libs[name]; throw e; }));
  }
  function ensurePdf() {
    return need('pdf', function () { return window.pdfjsLib; }).then(function () {
      if (window.pdfjsLib.GlobalWorkerOptions.workerSrc) return;
      // Workers cannot carry an integrity attribute, so fetch the worker with SRI and run it from a blob.
      return fetch(CDN.pdfWorker.src, { integrity: CDN.pdfWorker.sri, mode: 'cors' }).then(function (r) { if (!r.ok) throw new Error('worker ' + r.status); return r.blob(); })
        .then(function (blob) { window.pdfjsLib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(blob); });
    });
  }
  function ensureExif() { return need('exif', function () { return window.exifr; }).catch(function () {}); }
  function ensureOcr() { return need('ocr', function () { return window.Tesseract; }); }

  /* ───────────── file → doc ───────────── */
  function renderPdfPage(page, scale) {
    var vp = page.getViewport({ scale: scale }), c = document.createElement('canvas');
    c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    return page.render({ canvasContext: c.getContext('2d', { willReadFrequently: true }), viewport: vp }).promise.then(function () { return { canvas: c, viewport: vp }; });
  }
  function decodeImage(file) {
    return new Promise(function (res, rej) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        var sc = Math.min(1, 4096 / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
        c.width = Math.round(img.naturalWidth * sc); c.height = Math.round(img.naturalHeight * sc);
        var x = c.getContext('2d', { willReadFrequently: true }); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url); res(c);
      };
      img.onerror = function () { URL.revokeObjectURL(url); rej(new Error('Could not decode image')); };
      img.src = url;
    });
  }
  function thumb(canvas, w) {
    var sc = Math.min(1, w / canvas.width), c = document.createElement('canvas');
    c.width = Math.round(canvas.width * sc); c.height = Math.round(canvas.height * sc);
    var x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(canvas, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.78);
  }

  function ocrCanvas(canvas, onProgress) {
    return ensureOcr().then(function () {
      return window.Tesseract.recognize(canvas, 'eng', { logger: function (m) { if (m.status === 'recognizing text' && onProgress) onProgress(Math.round(m.progress * 100)); } });
    }).then(function (r) { return (r.data.text || '').split('\n').map(function (s) { return s.trim(); }).filter(Boolean); });
  }

  function processFile(file, setStatus) {
    var doc = { id: 'f' + (++state.seq), name: file.name, size: file.size, kind: 'other', lines: [], text: '', results: {}, pages: 0, regionsPages: {}, forced: null };
    return file.arrayBuffer().then(function (buf) {
      doc.buf = buf; doc.kind = DC.sniff(new Uint8Array(buf));
      if (file.size > MAX_BYTES) throw new Error('File is larger than 40 MB.');
      if (doc.kind === 'other') throw new Error('Unsupported file type. Use PDF, JPG, PNG or WebP.');
      doc.raw = DC.latin1(buf);
      setStatus('Reading ' + file.name + '…');
      return doc.kind === 'pdf' ? readPdf(doc, setStatus) : readImage(doc, file);
    }).then(function () {
      var needOcr = state.opts.ocr && doc.lines.join('\n').length < 30 && doc.ocrCanvases && doc.ocrCanvases.length;
      if (!needOcr) return;
      var chain = Promise.resolve(), lines = [];
      doc.ocrCanvases.slice(0, 3).forEach(function (c, i) {
        chain = chain.then(function () { setStatus('OCR ' + file.name + ' (page ' + (i + 1) + ')…'); return ocrCanvas(c, function (p) { setStatus('OCR ' + file.name + ' · ' + p + '%'); }); })
          .then(function (l) { lines = lines.concat(l); });
      });
      return chain.then(function () { doc.lines = lines; doc.ocr = true; }).catch(function (e) { doc.ocrError = e.message; });
    }).then(function () {
      doc.text = doc.lines.join('\n');
      return DC.sha256(doc.buf);
    }).then(function (h) {
      doc.hash = h;
      if (doc.canvas1) doc.dhash = DC.dHash(doc.canvas1);
      runTextChecks(doc);
      return runFileChecks(doc);
    }).then(function () { finalize(doc); return doc; })
      .catch(function (e) { doc.error = e.message || String(e); return doc; })
      .then(function (d) { delete d.buf; delete d.raw; delete d.pdf; delete d.canvas1; delete d.ocrCanvases; return d; });
  }

  function readPdf(doc, setStatus) {
    return ensurePdf().then(function () {
      return window.pdfjsLib.getDocument({ data: new Uint8Array(doc.buf.slice(0)) }).promise.catch(function (e) {
        throw new Error(e && e.name === 'PasswordException' ? 'This PDF is password-protected. Remove the password and upload it again.' : 'This PDF could not be opened (' + ((e && e.message) || 'corrupt file') + ').');
      });
    }).then(function (pdf) {
      doc.pages = pdf.numPages; doc.pdf = pdf;
      var n = Math.min(pdf.numPages, MAX_PAGES), chain = Promise.resolve(), hidden = [], hiddenChecked = 0, overlaps = [], fonts = [], chars = 0, hasImg = false;
      doc.ocrCanvases = [];
      return pdf.getMetadata().catch(function () { return { info: {} }; }).then(function (md) {
        doc.pdfInfo = md.info || {};
        for (var p = 1; p <= n; p++) (function (p) {
          chain = chain.then(function () { return pdf.getPage(p); }).then(function (page) {
            return page.getTextContent().then(function (tc) {
              doc.lines = doc.lines.concat(DC.groupLines(tc.items));
              chars += tc.items.reduce(function (a, it) { return a + it.str.trim().length; }, 0);
              if (p > 6) return;
              setStatus('Inspecting page ' + p + ' of ' + doc.name + '…');
              return renderPdfPage(page, 1.5).then(function (r) {
                if (p === 1) { doc.canvas1 = r.canvas; doc.preview = thumb(r.canvas, 760); }
                if (p <= 3) doc.ocrCanvases.push(r.canvas);
                var h = DC.hiddenText(page, r.viewport, r.canvas, tc.items, p);
                hidden = hidden.concat(h.hidden); hiddenChecked += h.checked;
                var o = DC.overlapsAndFonts(tc.items, r.viewport, p, r.canvas.width, r.canvas.height);
                overlaps = overlaps.concat(o.overlaps); fonts = fonts.concat(o.fontOutliers);
              });
            });
          });
        })(p);
        return chain;
      }).then(function () {
        doc.trace = { hidden: { hidden: hidden, checked: hiddenChecked }, overlaps: overlaps, fontOutliers: fonts, scanned: chars < 20 };
        return DC.pdfRevisions(doc, window.pdfjsLib);
      }).then(function (rev) { doc.trace.rev = rev; doc.trace.capped = pdf.numPages > MAX_PAGES ? pdf.numPages : 0; pdf.destroy(); });
    });
  }

  function readImage(doc, file) {
    return Promise.all([decodeImage(file), ensureExif()]).then(function (r) {
      doc.canvas1 = r[0]; doc.pages = 1; doc.preview = thumb(r[0], 760); doc.ocrCanvases = [r[0]];
      doc.imgSize = file.name && (r[0].width + '×' + r[0].height);
      if (window.exifr) return window.exifr.parse(doc.buf.slice(0), { tiff: true, xmp: true, exif: true, ifd0: true, mergeOutput: true, reviveValues: true }).catch(function () { return null; });
    }).then(function (exif) {
      doc.exif = exif || null;
      if (doc.kind === 'jpeg') return DC.ela(doc.canvas1).then(function (e) { doc.elaRes = e; if (e) doc.elaImg = e.heat.toDataURL('image/png'); });
    });
  }

  /* ───────────── checks ───────────── */
  function runTextChecks(doc) {
    var r = doc.results, readable = doc.text.length >= 30;
    var needs = function (why, first) { return { status: 'needs', flags: first ? [flag('info', 'Needs a readable text layer', why, 'Date, amount, ID and element checks were skipped.')] : [] }; };
    var why = doc.kind === 'pdf' ? 'This PDF has no extractable text. Turn on OCR in Options to read scans.' : 'Images have no text layer. Turn on OCR in Options to read them.';
    if (!readable) { r.dates = needs(why, true); r.amounts = needs(why); r.ids = needs(why); r.rules = needs(why); doc.docType = 'generic'; return; }
    doc.docType = doc.forced || DC.detectType(state.rules, doc.text);
    r.dates = DC.checks.dates(doc);
    r.amounts = DC.checks.amounts(doc);
    r.ids = DC.checks.ids(doc);
    r.rules = DC.checks.rules(doc, state.rules, doc.docType);
  }

  function runFileChecks(doc) {
    var r = doc.results;
    doc.meta = DC.buildMeta(doc, doc.pdfInfo, doc.exif);
    r.meta = DC.checkMeta(doc);
    if (doc.kind === 'pdf') {
      var t = doc.trace;
      r.pdf = DC.checkPdfTraces(doc, { rev: t.rev, hidden: t.hidden, overlaps: t.overlaps, fontOutliers: t.fontOutliers, scanned: t.scanned });
      r.tamper = DC.checkTamper(doc, null);
    } else {
      r.pdf = { status: 'needs', flags: [flag('info', 'Not applicable to images', 'Edit-trace checks look inside PDF files.', '')] };
      r.tamper = DC.checkTamper(doc, doc.elaRes);
    }
    if (doc.trace && doc.trace.capped) r.pdf.flags.push(flag('info', 'Only the first ' + MAX_PAGES + ' of ' + doc.trace.capped + ' pages were analysed', 'Hidden-text and overlap checks cover pages 1–6.', ''));
    else if (doc.pages > 6 && doc.kind === 'pdf') r.pdf.flags.push(flag('info', 'Hidden-text and overlap checks cover pages 1–6', '', ''));
    r.reuse = { status: 'checked', flags: [] };
    return Promise.resolve();
  }

  function finalize(doc) {
    CHECKS.forEach(function (c) { if (!doc.results[c[0]]) doc.results[c[0]] = { status: 'needs', flags: [] }; });
  }

  function crossFile() {
    var ok = state.docs.filter(function (d) { return !d.error; });
    ok.forEach(function (d) { d.results.reuse = { status: 'checked', flags: [] }; d.xtext = []; });
    var reuse = DC.checkReuse(ok);
    ok.forEach(function (d) { d.results.reuse.flags = reuse[d.id] || []; if (ok.length < 2) d.results.reuse.flags.push(flag('info', 'Upload two or more files to compare', 'Reuse is checked across the files in this session.', '')); });
    var xt = DC.crossFileText(ok, { bundle: state.opts.bundle });
    ok.forEach(function (d) {
      var base = (d.results.ids.flags || []).filter(function (f) { return !f.cross; });
      var add = (xt[d.id] || []).map(function (f) { f.cross = true; return f; });
      d.results.ids = { status: d.results.ids.status, flags: base.concat(add) };
    });
  }

  /* ───────────── report helpers ───────────── */
  function allFlags(doc) {
    var out = [];
    CHECKS.forEach(function (c) { ((doc.results[c[0]] || {}).flags || []).forEach(function (f) { out.push({ f: f, check: c }); }); });
    return out.sort(function (a, b) { return SEV[b.f.sev] - SEV[a.f.sev]; });
  }
  function topSev(doc) {
    var m = 'clear';
    allFlags(doc).forEach(function (x) { if (x.f.sev !== 'info' && (m === 'clear' || SEV[x.f.sev] > SEV[m])) m = x.f.sev; });
    return m;
  }
  function checkStatus(doc, id) {
    var r = doc.results[id]; if (!r) return 'needs';
    if (r.flags.some(function (f) { return f.sev !== 'info'; })) return 'flagged';
    return r.status === 'needs' ? 'needs' : 'checked';
  }
  function fmtSize(n) { return n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }

  /* ───────────── render ───────────── */
  var LABEL = { high: 'High', medium: 'Medium', low: 'Low', clear: 'No cues', info: 'Note' };
  function renderSummary() {
    var ok = state.docs.filter(function (d) { return !d.error; }), c = { high: 0, medium: 0, low: 0 };
    ok.forEach(function (d) { allFlags(d).forEach(function (x) { if (c[x.f.sev] !== undefined) c[x.f.sev]++; }); });
    var el = $('summary');
    if (!state.docs.length) { el.hidden = true; return; }
    el.hidden = false;
    el.innerHTML = '<div class="sum-tile"><b>' + state.docs.length + '</b><span>files</span></div>' +
      ['high', 'medium', 'low'].map(function (s) { return '<div class="sum-tile s-' + s + '"><b>' + c[s] + '</b><span>' + s + ' cues</span></div>'; }).join('') +
      '<div class="sum-actions"><button class="btn" id="exp-csv">Export CSV</button><button class="btn" id="exp-json">Export JSON</button><button class="btn ghost" id="clear-all">Clear</button></div>';
    $('exp-csv').onclick = exportCsv; $('exp-json').onclick = exportJson;
    $('clear-all').onclick = function () { state.docs = []; render(); };
  }

  function regionBoxes(doc, list) {
    var h = '';
    list.forEach(function (x, i) {
      (x.f.regions || []).forEach(function (r) {
        if (!r || r.page !== 1) return;
        h += '<i class="box" data-f="' + i + '" style="left:' + (r.x * 100).toFixed(2) + '%;top:' + (r.y * 100).toFixed(2) + '%;width:' + Math.max(r.w * 100, 1).toFixed(2) + '%;height:' + Math.max(r.h * 100, 1).toFixed(2) + '%"></i>';
      });
    });
    return h;
  }

  function metaTable(doc) {
    var f = (doc.meta && doc.meta.fields) || {}, keys = Object.keys(f);
    var rows = keys.map(function (k) { return '<tr><td>' + esc(k) + '</td><td>' + esc(f[k]) + '</td></tr>'; });
    if (doc.trace && doc.trace.rev) rows.push('<tr><td>PDF revisions</td><td>' + (doc.trace.rev.extra + 1) + (doc.trace.rev.linearized ? ' (linearized)' : '') + '</td></tr>');
    if (doc.hash) rows.push('<tr><td>SHA-256</td><td class="mono">' + doc.hash + '</td></tr>');
    return rows.length ? '<table class="kv">' + rows.join('') + '</table>' : '<p class="dim">No metadata found.</p>';
  }

  function extracted(doc) {
    var bits = [];
    if (doc.dates && doc.dates.length) bits.push('<b>Dates</b> ' + doc.dates.slice(0, 8).map(function (d) { return esc(d.raw) + (d.role ? ' <em>(' + d.role + ')</em>' : ''); }).join(' · '));
    if (doc.printedTotal != null) bits.push('<b>Printed total</b> ' + DC.util.fmtNum(doc.printedTotal) + (doc.wordsValue != null ? ' · words = ' + DC.util.fmtNum(doc.wordsValue) : ''));
    if (doc.ids && (doc.ids.gstin.length || doc.ids.pan.length)) bits.push('<b>Valid IDs</b> ' + doc.ids.gstin.concat(doc.ids.pan).map(esc).join(' · '));
    if (doc.invoiceNo) bits.push('<b>Invoice no.</b> ' + esc(doc.invoiceNo));
    if (doc.personName) bits.push('<b>Name</b> ' + esc(doc.personName));
    return bits.length ? '<p class="extr">' + bits.join('<br>') + '</p>' : '';
  }

  function docCard(doc) {
    if (doc.error) return '<article class="doc err"><header><div class="dh-main"><h3>' + esc(doc.name) + '</h3><span class="dim">' + fmtSize(doc.size) + '</span></div><span class="sev s-high">Could not read</span></header><p class="dim pad">' + esc(doc.error) + '</p></article>';
    var list = allFlags(doc), sev = topSev(doc);
    var chips = CHECKS.map(function (c) { var s = checkStatus(doc, c[0]); return '<span class="chip c-' + s + '" title="' + esc(c[2]) + '">' + c[1] + ' ' + esc(c[2]) + '<u>' + (s === 'flagged' ? 'flagged' : s === 'needs' ? 'n/a' : 'ok') + '</u></span>'; }).join('');
    var types = state.rules.types.map(function (t) { return '<option value="' + t.id + '"' + (t.id === doc.docType ? ' selected' : '') + '>' + esc(t.name) + '</option>'; }).join('');
    var flagsHtml = list.length ? list.map(function (x, i) {
      return '<li class="flag s-' + x.f.sev + '" data-f="' + i + '"><div class="fh"><span class="sev s-' + x.f.sev + '">' + LABEL[x.f.sev] + '</span><b>' + esc(x.f.title) + '</b><span class="tag">' + x.check[1] + ' · ' + esc(x.check[2]) + '</span></div>' +
        (x.f.detail ? '<p>' + esc(x.f.detail) + '</p>' : '') + (x.f.verify ? '<p class="verify">→ ' + esc(x.f.verify) + '</p>' : '') + '</li>';
    }).join('') : '<li class="flag s-info"><p>Nothing to report.</p></li>';
    var prev = doc.preview ? '<div class="prev"><div class="pv-tabs">' + '<button class="on" data-pv="orig">Page</button>' + (doc.elaImg ? '<button data-pv="ela">Error-level map</button>' : '') + '</div><div class="pv-img" data-doc="' + doc.id + '"><img src="' + doc.preview + '" alt="Preview of ' + esc(doc.name) + '"/>' + (doc.elaImg ? '<img class="ela" src="' + doc.elaImg + '" alt="Error level analysis heatmap" hidden/>' : '') + regionBoxes(doc, list) + '</div></div>' : '';
    return '<article class="doc" data-doc="' + doc.id + '"><header><div class="dh-main"><h3>' + esc(doc.name) + '</h3><span class="dim">' + doc.kind.toUpperCase() + ' · ' + fmtSize(doc.size) + (doc.pages > 1 ? ' · ' + doc.pages + ' pages' : '') + (doc.ocr ? ' · OCR' : '') + '</span></div>' +
      '<label class="typesel">Type <select data-type="' + doc.id + '">' + types + '</select></label><span class="sev s-' + sev + '">' + LABEL[sev] + '</span></header>' +
      '<div class="chips">' + chips + '</div>' +
      '<div class="doc-body">' + prev + '<div class="flags"><ul>' + flagsHtml + '</ul>' + extracted(doc) + '<details><summary>File details</summary>' + metaTable(doc) + '</details></div></div></article>';
  }

  function render() {
    renderSummary();
    $('results').innerHTML = state.docs.map(docCard).join('');
    $('empty').hidden = !!state.docs.length;
  }

  /* ───────────── events ───────────── */
  document.addEventListener('click', function (e) {
    var pv = e.target.closest && e.target.closest('[data-pv]');
    if (pv) {
      var wrap = pv.closest('.prev'), ela = pv.dataset.pv === 'ela';
      wrap.querySelectorAll('.pv-tabs button').forEach(function (b) { b.classList.toggle('on', b === pv); });
      var imgs = wrap.querySelectorAll('.pv-img img'); imgs[0].hidden = ela; if (imgs[1]) imgs[1].hidden = !ela;
      return;
    }
    var fl = e.target.closest && e.target.closest('li.flag[data-f]');
    if (fl) {
      var card = fl.closest('.doc'), id = fl.dataset.f;
      card.querySelectorAll('.box').forEach(function (b) { b.classList.toggle('on', b.dataset.f === id && !b.classList.contains('on')); });
      card.querySelectorAll('li.flag').forEach(function (l) { l.classList.toggle('sel', l === fl && !l.classList.contains('sel')); });
    }
  });
  document.addEventListener('change', function (e) {
    var sel = e.target.closest && e.target.closest('select[data-type]');
    if (!sel) return;
    var doc = state.docs.filter(function (d) { return d.id === sel.dataset.type; })[0]; if (!doc) return;
    doc.forced = sel.value; doc.docType = sel.value; if (doc.text.length >= 30) { doc.results.amounts = DC.checks.amounts(doc); doc.results.rules = DC.checks.rules(doc, state.rules, doc.forced); } render();
  });

  function setBusy(msg) { var s = $('status'); s.hidden = !msg; s.textContent = msg || ''; }
  var queue = Promise.resolve(), pending = 0;
  function addFiles(files) {
    files = Array.prototype.slice.call(files || []);
    if (!files.length) return;
    var room = MAX_FILES - state.docs.length - pending;
    if (files.length > room) { setBusy(''); $('limit').textContent = 'Limit is ' + MAX_FILES + ' files per session — ' + Math.max(room, 0) + ' more accepted, the rest skipped. Clear to start over.'; $('limit').hidden = false; files = files.slice(0, Math.max(room, 0)); }
    else $('limit').hidden = true;
    files.forEach(function (f) {
      pending++;
      queue = queue.then(function () { return processFile(f, setBusy); }).then(function (d) { state.docs.push(d); crossFile(); render(); })
        .catch(function (e) { $('limit').textContent = 'Something went wrong: ' + e.message; $('limit').hidden = false; })
        .then(function () { pending--; if (!pending) setBusy(''); });
    });
  }
  var dz = $('drop');
  ['dragenter', 'dragover'].forEach(function (ev) { dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.add('over'); }); });
  ['dragleave', 'drop'].forEach(function (ev) { dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.remove('over'); }); });
  dz.addEventListener('drop', function (e) { addFiles(e.dataTransfer.files); });
  $('pick').addEventListener('change', function (e) { addFiles(e.target.files); e.target.value = ''; });
  $('opt-ocr').addEventListener('change', function (e) { state.opts.ocr = e.target.checked; });
  $('opt-bundle').addEventListener('change', function (e) { state.opts.bundle = e.target.checked; crossFile(); render(); });

  /* rule sheet editor */
  var dlg = $('rules-dlg');
  $('rules-btn').onclick = function () { $('rules-txt').value = JSON.stringify(state.rules, null, 2); $('rules-err').textContent = ''; dlg.showModal(); };
  $('rules-close').onclick = function () { dlg.close(); };
  $('rules-reset').onclick = function () { $('rules-txt').value = JSON.stringify(DC.DEFAULT_RULES, null, 2); $('rules-err').textContent = ''; };
  $('rules-dl').onclick = function () { download('doc-check-rules.json', $('rules-txt').value, 'application/json'); };
  $('rules-save').onclick = function () {
    try {
      var r = JSON.parse($('rules-txt').value);
      if (!r.types || !Array.isArray(r.types) || !r.types.length) throw new Error('"types" must be a non-empty array.');
      r.types.forEach(function (t) {
        if (!t.id || !t.name) throw new Error('Every type needs an id and a name.');
        if (!Array.isArray(t.elements)) throw new Error('Type "' + t.id + '" needs an "elements" array.');
        if (t.detect && (!Array.isArray(t.detect) || t.detect.some(function (k) { return typeof k !== 'string'; }))) throw new Error('"detect" in "' + t.id + '" must be a list of strings.');
        t.elements.forEach(function (el) { if (!el.id || !el.label || (!el.builtin && (!Array.isArray(el.any) || el.any.some(function (k) { return typeof k !== 'string'; })))) throw new Error('Element in "' + t.id + '" needs id, label and an "any" list of strings.'); });
      });
      if (!r.types.some(function (t) { return t.id === 'generic'; })) throw new Error('Keep a type with id "generic".');
      state.rules = r; saveRules(r); dlg.close();
      state.docs.forEach(function (d) { if (!d.error && d.text.length >= 30) { d.docType = d.forced || DC.detectType(r, d.text); d.results.amounts = DC.checks.amounts(d); d.results.rules = DC.checks.rules(d, r, d.docType); } });
      render();
    } catch (e) { $('rules-err').textContent = e.message; }
  };

  /* export */
  function download(name, text, type) {
    var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: type })); a.download = name; document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  function exportJson() {
    var rep = state.docs.map(function (d) {
      return { file: d.name, kind: d.kind, size: d.size, sha256: d.hash || null, docType: d.docType || null, error: d.error || null, risk: d.error ? null : topSev(d),
        checks: CHECKS.map(function (c) { var r = d.results && d.results[c[0]]; return { id: c[0], name: c[2], status: r ? checkStatus(d, c[0]) : 'n/a', flags: r ? r.flags.map(function (f) { return { severity: f.sev, title: f.title, detail: f.detail, verify: f.verify }; }) : [] }; }) };
    });
    download('doc-check-report.json', JSON.stringify({ generated: new Date().toISOString(), note: 'Review cues, not proof of fraud.', files: rep }, null, 2), 'application/json');
  }
  function exportCsv() {
    var q = function (s) { s = String(s == null ? '' : s); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    var rows = [['file', 'check', 'severity', 'title', 'detail', 'verify']];
    state.docs.forEach(function (d) { if (d.error) return rows.push([d.name, '', 'error', d.error, '', '']); allFlags(d).forEach(function (x) { rows.push([d.name, x.check[2], x.f.sev, x.f.title, x.f.detail, x.f.verify]); }); });
    download('doc-check-flags.csv', rows.map(function (r) { return r.map(q).join(','); }).join('\n'), 'text/csv');
  }

  var yr = $('yr'); if (yr) yr.textContent = new Date().getFullYear();
  render();
})();
