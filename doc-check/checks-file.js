/* Doc Check — file-level checks that need the browser: metadata, reuse hashes,
   PDF edit traces (revisions, hidden text) and JPEG error-level analysis. */
(function (root) {
  var DC = root.DC = root.DC || {};
  var flag = function (sev, title, detail, verify, extra) { return DC.util.flag(sev, title, detail, verify, extra); };
  var DAY = 86400000;

  /* ───────────── byte helpers ───────────── */
  function latin1(buf) {
    var u8 = new Uint8Array(buf), out = [], CH = 0x8000;
    for (var i = 0; i < u8.length; i += CH) out.push(String.fromCharCode.apply(null, u8.subarray(i, i + CH)));
    return out.join('');
  }
  DC.latin1 = latin1;

  function sniff(u8) {
    var s4 = String.fromCharCode(u8[0], u8[1], u8[2], u8[3]);
    if (s4 === '%PDF') return 'pdf';
    if (u8[0] === 0xFF && u8[1] === 0xD8) return 'jpeg';
    if (u8[0] === 0x89 && s4.slice(1) === 'PNG') return 'png';
    if (s4 === 'RIFF' && String.fromCharCode(u8[8], u8[9], u8[10], u8[11]) === 'WEBP') return 'webp';
    return 'other';
  }
  DC.sniff = sniff;

  function pdfDate(s) {
    if (!s) return null;
    if (s instanceof Date) return isNaN(s) ? null : s;
    var m = /^D?:?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?(Z|[+\-]\d{2}'?(?:\d{2})?'?)?/.exec(String(s));
    if (!m) return null;
    var d = Date.UTC(+m[1], (+m[2] || 1) - 1, +m[3] || 1, +m[4] || 0, +m[5] || 0, +m[6] || 0);
    if (m[7] && m[7] !== 'Z') {
      var t = /([+\-])(\d{2})'?(\d{2})?/.exec(m[7]);
      if (t) d -= (t[1] === '-' ? -1 : 1) * ((+t[2]) * 60 + (+t[3] || 0)) * 60000;
    }
    return new Date(d);
  }

  function pngText(u8) {
    var out = [], p = 8;
    while (p + 8 < u8.length) {
      var len = (u8[p] << 24 | u8[p + 1] << 16 | u8[p + 2] << 8 | u8[p + 3]) >>> 0;
      var type = String.fromCharCode(u8[p + 4], u8[p + 5], u8[p + 6], u8[p + 7]);
      if (type === 'tEXt' || type === 'iTXt') out.push(latin1(u8.subarray(p + 8, p + 8 + Math.min(len, 20000))).replace(/\0/g, ' '));
      if (type === 'IEND') break;
      p += 12 + len;
    }
    return out.join('\n');
  }

  function jpegQuality(u8) {
    var STD = [16,11,10,16,24,40,51,61,12,12,14,19,26,58,60,55,14,13,16,24,40,57,69,56,14,17,22,29,51,87,80,62,18,22,37,56,68,109,103,77,24,35,55,64,81,104,113,92,49,64,78,87,103,121,120,101,72,92,95,98,112,100,103,99];
    for (var i = 2; i + 4 < u8.length && i < 200000;) {
      if (u8[i] !== 0xFF) { i++; continue; }
      var mk = u8[i + 1], len = u8[i + 2] << 8 | u8[i + 3];
      if (mk === 0xDB && (u8[i + 4] >> 4) === 0) {
        var avg = 0;
        for (var k = 0; k < 64; k++) avg += u8[i + 5 + k] * 100 / STD[k];
        avg /= 64;
        return Math.round(avg <= 100 ? (200 - avg) / 2 : 5000 / avg);
      }
      if (mk === 0xDA) break;
      i += 2 + len;
    }
    return null;
  }
  DC.jpegQuality = jpegQuality;

  /* ───────────── 1. metadata ───────────── */
  var AI_NAMES = /\b(stable\s*diffusion|midjourney|dall[\s\-·]?e|adobe firefly|openai|leonardo\.ai|runwayml|nano\s*banana|ideogram|sdxl|comfyui|automatic1111|invokeai|novelai|playground\s*ai|bing image creator|google gemini|imagen \d|flux\.1)\b/i;
var AI_TRACE = /Steps:\s*\d+,\s*Sampler:|"class_type"\s*:\s*"(?:KSampler|CheckpointLoader)|negative prompt:/i;
  var IMG_EDITORS = /(photoshop|gimp|canva|pixlr|picsart|snapseed|lightroom|paint\.net|affinity|photopea|fotor|befunky|inpaint|illustrator|coreldraw|pixelmator|krita)/i;
  var PDF_EDITORS = /(pdf[\s\-]?xchange|foxit|sejda|ilovepdf|smallpdf|pdfescape|pdf24|nitro|pdfelement|wondershare|pdf editor|pdfsam|pdf-lib|pdfmerge|docfly|lightpdf|soda\s*pdf)/i;
  var OFFICE = /(microsoft.{0,12}(word|excel|powerpoint)|libreoffice|openoffice|\bwps\b|google docs|apple pages|numbers|keynote)/i;
  var SHOT = /(screenshot|screen\s*shot|snipping|snagit|lightshot|greenshot|screen\s*capture)/i;

  function buildMeta(doc, pdfInfo, exif) {
    var u8 = new Uint8Array(doc.buf), raw = doc.raw || latin1(doc.buf);
    var m = { fields: {}, created: null, modified: null, c2pa: false, aiClaim: false, xmp: '' };
    if (doc.kind === 'pdf' && pdfInfo) {
      ['Title', 'Author', 'Creator', 'Producer', 'Subject', 'Keywords'].forEach(function (k) { if (pdfInfo[k]) m.fields[k] = String(pdfInfo[k]); });
      m.created = pdfDate(pdfInfo.CreationDate); m.modified = pdfDate(pdfInfo.ModDate);
      if (pdfInfo.CreationDate) m.fields.CreationDate = pdfInfo.CreationDate;
      if (pdfInfo.ModDate) m.fields.ModDate = pdfInfo.ModDate;
    }
    if (exif) {
      ['Make', 'Model', 'Software', 'Artist', 'Copyright', 'ImageDescription', 'UserComment', 'CreatorTool', 'Creator', 'Producer'].forEach(function (k) { if (exif[k]) m.fields[k] = String(exif[k]); });
      var c = exif.DateTimeOriginal || exif.CreateDate || exif.CreationDate, md = exif.ModifyDate || exif.DateTime || exif.MetadataDate;
      if (c instanceof Date && !isNaN(c)) m.created = c;
      if (md instanceof Date && !isNaN(md)) m.modified = md;
      if (m.created) m.fields.Created = m.created.toISOString();
      if (m.modified) m.fields.Modified = m.modified.toISOString();
    }
    var xm = /<x:xmpmeta[\s\S]*?<\/x:xmpmeta>/.exec(raw);
    if (xm) {
      m.xmp = xm[0].slice(0, 60000);
      var ct = /CreatorTool>([^<]+)</.exec(m.xmp) || /xmp:CreatorTool="([^"]+)"/.exec(m.xmp);
      if (ct && !m.fields.CreatorTool) m.fields.CreatorTool = ct[1];
    }
    if (doc.kind === 'png') m.pngText = pngText(u8);
    m.c2pa = /c2pa|jumbf|caBX/.test(raw.slice(0, 4000000)) && /c2pa/i.test(raw.slice(0, 4000000));
    m.aiClaim = /trainedAlgorithmicMedia|compositeWithTrainedAlgorithmicMedia/.test(raw.slice(0, 4000000) + m.xmp);
    if (doc.kind === 'jpeg') { var q = jpegQuality(u8); if (q) m.fields.JpegQuality = '≈' + q; }
    m.text = Object.keys(m.fields).map(function (k) { return m.fields[k]; }).join(' | ') + ' ' + m.xmp + ' ' + (m.pngText || '');
    return m;
  }
  DC.buildMeta = buildMeta;

  function checkMeta(doc) {
    var m = doc.meta, flags = [], now = new Date(), isImg = doc.kind !== 'pdf';
    var hay = m.text, fieldTxt = Object.keys(m.fields).map(function (k) { return m.fields[k]; }).join(' | ');
    var soft = ['Software', 'CreatorTool', 'Creator', 'Producer', 'ImageDescription', 'UserComment'].map(function (k) { return m.fields[k] || ''; }).join(' | ');
    var softTxt = soft + ' ' + (m.pngText || '') + ' ' + (/CreatorTool[^<]*<|CreatorTool="[^"]*"/.exec(m.xmp || '') || [''])[0];
    var hit;
    if (m.aiClaim) flags.push(flag('high', 'Content Credentials declare AI generation', 'The embedded C2PA manifest marks this file as (partly) AI-generated.', 'Treat as synthetic unless the issuer explains it.'));
    else if ((hit = AI_NAMES.exec(softTxt) || AI_TRACE.exec(softTxt))) flags.push(flag('high', 'AI generator named in file metadata', '"' + hit[0] + '" appears in the metadata.', 'Confirm how the document was produced.'));
    if (m.c2pa && !m.aiClaim) flags.push(flag('info', 'Content Credentials (C2PA) manifest present', 'Signature validity is not verified here.', ''));
    if ((hit = IMG_EDITORS.exec(fieldTxt + ' ' + (m.xmp || '')))) flags.push(flag('medium', 'Edited in a graphics editor', '"' + hit[0] + '" is recorded as the creating or last-saving software.', 'A genuine system-generated or scanned document is rarely saved by a graphics editor.'));
    if ((hit = PDF_EDITORS.exec(fieldTxt))) flags.push(flag('medium', 'Saved by a PDF editing tool', '"' + hit[0] + '" appears in the PDF metadata.', 'Compare with the issuer’s original.'));
    if ((hit = OFFICE.exec(fieldTxt))) flags.push(flag('low', 'Made in an office editor', '"' + hit[0] + '" — not a system print or scan.', 'Official bills and statements normally come from the issuer’s own software.'));
    if ((hit = SHOT.exec(hay))) flags.push(flag('low', 'Looks like a screenshot', '"' + hit[0] + '" appears in the metadata.', 'Ask for the original file.'));

    if (m.created && m.created > new Date(now.getTime() + DAY)) flags.push(flag('medium', 'File creation date is in the future', m.created.toISOString().slice(0, 10) + ' is after today.', 'The clock or metadata was altered.'));
    if (m.created && m.modified) {
      var gap = m.modified - m.created;
      if (gap > DAY) flags.push(flag('medium', 'Modified ' + Math.round(gap / DAY) + ' days after creation', 'Created ' + m.created.toISOString().slice(0, 16).replace('T', ' ') + ', modified ' + m.modified.toISOString().slice(0, 16).replace('T', ' ') + ' UTC.', 'Ask what changed between the two saves.'));
      else if (gap > 60000) flags.push(flag('low', 'Modified after creation', 'Saved again ' + Math.max(1, Math.round(gap / 60000)) + ' min after it was created.', 'Often harmless, but compare with the original.'));
      else if (gap < -DAY) flags.push(flag('medium', 'Modified date precedes creation date', 'The two timestamps are inconsistent.', 'Metadata was edited or the file was rewritten by a tool.'));
    }
    if (m.created && doc.docDate) {
      var lag = doc.docDate - m.created;
      if (lag > DAY) flags.push(flag('medium', 'File created before the date printed on it', 'File was created ' + m.created.toISOString().slice(0, 10) + ', but the document is dated ' + doc.docDate.toISOString().slice(0, 10) + '.', 'A document cannot exist before it is issued — backdating is possible.'));
    }
    if (isImg && !Object.keys(m.fields).length && !m.xmp && !m.pngText) flags.push(flag('info', 'No metadata in the image', 'Stripped, a screenshot, or exported by a tool that drops EXIF.', ''));
    if (!isImg && !Object.keys(m.fields).length) flags.push(flag('info', 'PDF carries no document info', '', ''));
    return { status: 'checked', flags: flags };
  }
  DC.checkMeta = checkMeta;

  /* ───────────── 2. reuse ───────────── */
  function sha256(buf) {
    if (!root.crypto || !root.crypto.subtle) return Promise.resolve(null);
    return root.crypto.subtle.digest('SHA-256', buf).then(function (h) {
      return Array.prototype.map.call(new Uint8Array(h), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
    });
  }
  DC.sha256 = sha256;

  function dHash(canvas) {
    var mid = document.createElement('canvas'); mid.width = 72; mid.height = 64;
    var mx = mid.getContext('2d'); mx.imageSmoothingQuality = 'high'; mx.fillStyle = '#fff'; mx.fillRect(0, 0, 72, 64); mx.drawImage(canvas, 0, 0, 72, 64);
    var c = document.createElement('canvas'); c.width = 9; c.height = 8;
    var x = c.getContext('2d', { willReadFrequently: true });
    x.imageSmoothingQuality = 'high'; x.fillStyle = '#fff'; x.fillRect(0, 0, 9, 8);
    x.drawImage(mid, 0, 0, 9, 8);
    var d = x.getImageData(0, 0, 9, 8).data, g = [], bits = [], i, j;
    for (i = 0; i < 72; i++) g.push(0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]);
    for (j = 0; j < 8; j++) for (i = 0; i < 8; i++) bits.push(g[j * 9 + i] > g[j * 9 + i + 1] ? 1 : 0);
    return bits;
  }
  DC.dHash = dHash;
  function hamming(a, b) { var n = 0; for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) n++; return n; }

  function wordSet(text) {
    var seen = {}, out = [];
    (text.toLowerCase().match(/\S+/g) || []).forEach(function (w) {
      w = w.replace(/^[^a-z0-9₹$]+|[^a-z0-9]+$/g, '');
      if (w.length >= 2 && !seen[w]) { seen[w] = 1; out.push(w); }
    });
    return out;
  }
  function diffTokens(a, b) {
    var A = wordSet(a), B = wordSet(b), sa = {}, sb = {};
    A.forEach(function (x) { sa[x] = 1; }); B.forEach(function (x) { sb[x] = 1; });
    return { onlyA: A.filter(function (x) { return !sb[x]; }).slice(0, 4), onlyB: B.filter(function (x) { return !sa[x]; }).slice(0, 4) };
  }

  function checkReuse(docs) {
    var res = {};
    docs.forEach(function (d) { res[d.id] = []; });
    var ok = docs.filter(function (d) { return d.hash || d.dhash; });
    for (var i = 0; i < ok.length; i++) for (var j = i + 1; j < ok.length; j++) {
      var a = ok[i], b = ok[j], f;
      if (a.hash && a.hash === b.hash) {
        res[a.id].push(flag('high', 'Identical file also uploaded as "' + b.name + '"', 'Byte-for-byte match (SHA-256 ' + a.hash.slice(0, 12) + '…).', 'Check whether the same document is submitted twice for different purposes.'));
        res[b.id].push(flag('high', 'Identical file also uploaded as "' + a.name + '"', 'Byte-for-byte match (SHA-256 ' + b.hash.slice(0, 12) + '…).', 'Check whether the same document is submitted twice for different purposes.'));
        continue;
      }
      var ta = a.text && a.text.length > 30, tb = b.text && b.text.length > 30;
      var dist = a.dhash && b.dhash ? hamming(a.dhash, b.dhash) : 64;
      var sim = ta && tb ? DC.jaccard(wordSet(a.text), wordSet(b.text)) : null;
      if (sim !== null && sim >= 0.92) {
        var df = diffTokens(a.text, b.text);
        f = function (o, mine, theirs) { return flag('high', 'Near-identical to "' + o.name + '" in a different file', 'Text matches ' + Math.round(sim * 100) + '%; layout distance ' + dist + '/64.' + (mine.length || theirs.length ? ' Values that differ: “' + mine.join('”, “') + '” here vs “' + theirs.join('”, “') + '” there.' : ' Typical of a re-saved or re-exported copy.'), 'Confirm which copy is the original and why both exist.'); };
        res[a.id].push(f(b, df.onlyA, df.onlyB)); res[b.id].push(f(a, df.onlyB, df.onlyA));
      } else if (!(ta && tb) && dist <= 5) {
        f = function (o) { return flag('high', 'Visually near-identical to "' + o.name + '"', 'Perceptual-hash distance ' + dist + '/64 between the rendered pages.', 'Open both and compare; a re-photographed or re-compressed copy matches like this.'); };
        res[a.id].push(f(b)); res[b.id].push(f(a));
      } else if (sim !== null && dist <= 6 && sim < 0.92) {
        f = function (o) { return flag('info', 'Same layout as "' + o.name + '" but different content', 'Layout distance ' + dist + '/64, text overlap ' + Math.round(sim * 100) + '%.', 'Normal for the same issuer; also what a reused template looks like.'); };
        res[a.id].push(f(b)); res[b.id].push(f(a));
      }
    }
    return res;
  }
  DC.checkReuse = checkReuse;

  /* ───────────── 3. PDF edit traces ───────────── */
  function groupLines(items) {
    var rows = [];
    items.forEach(function (it) {
      if (!it.str) return;
      var y = it.transform[5], h = Math.max(it.height || 0, 4), row = null;
      for (var i = rows.length - 1; i >= 0 && i > rows.length - 40; i--) if (Math.abs(rows[i].y - y) < h * 0.5) { row = rows[i]; break; }
      if (!row) { row = { y: y, items: [] }; rows.push(row); }
      row.items.push(it);
    });
    rows.sort(function (a, b) { return b.y - a.y; });
    return rows.map(function (r) {
      r.items.sort(function (a, b) { return a.transform[4] - b.transform[4]; });
      var s = '', prev = null;
      r.items.forEach(function (it) {
        if (prev) { var gap = it.transform[4] - (prev.transform[4] + prev.width); s += gap > Math.max(it.height, 6) * 0.9 ? '  ' : (gap > 1 ? ' ' : ''); }
        s += it.str; prev = it;
      });
      return s.trim();
    }).filter(Boolean);
  }
  DC.groupLines = groupLines;

  function pdfPageText(pdf, maxPages) {
    var n = Math.min(pdf.numPages, maxPages || 30), chain = Promise.resolve(), lines = [];
    for (var p = 1; p <= n; p++) (function (p) {
      chain = chain.then(function () { return pdf.getPage(p); }).then(function (pg) { return pg.getTextContent(); })
        .then(function (tc) { lines = lines.concat(groupLines(tc.items)); });
    })(p);
    return chain.then(function () { return lines; });
  }
  DC.pdfPageText = pdfPageText;

  function revisions(doc, pdfjsLib) {
    var raw = doc.raw, offs = [], re = /%%EOF/g, m;
    while ((m = re.exec(raw))) offs.push(m.index + 5);
    var linear = /\/Linearized/.test(raw.slice(0, 1500));
    var extra = Math.max(0, offs.length - 1 - (linear ? 1 : 0));
    var info = { eof: offs.length, linearized: linear, extra: extra };
    if (!extra) return Promise.resolve(Object.assign(info, { diff: null }));
    var prevOff = offs[offs.length - 2];
    if (!prevOff) return Promise.resolve(Object.assign(info, { diff: null }));
    var data = new Uint8Array(doc.buf.slice(0, prevOff));
    return pdfjsLib.getDocument({ data: data }).promise.then(function (pdf) { return pdfPageText(pdf, 12); })
      .then(function (older) {
        var norm = function (s) { return s.replace(/\s+/g, ' ').trim(); };
        var A = older.map(norm), B = doc.lines.map(norm);
        var setA = {}, setB = {};
        A.forEach(function (x) { setA[x] = 1; }); B.forEach(function (x) { setB[x] = 1; });
        return Object.assign(info, { diff: { removed: A.filter(function (x) { return !setB[x]; }).slice(0, 6), added: B.filter(function (x) { return !setA[x]; }).slice(0, 6) } });
      }).catch(function () { return Object.assign(info, { diff: null, diffFailed: true }); });
  }

  function hiddenText(page, viewport, canvas, items, pageNo) {
    var ctx = canvas.getContext('2d', { willReadFrequently: true }), W = canvas.width, H = canvas.height, out = [], checked = 0;
    items.forEach(function (it) {
      var s = it.str.trim();
      if (s.length < 2 || !/[A-Za-z0-9]/.test(s)) return;
      var tx = root.pdfjsLib.Util.transform(viewport.transform, it.transform);
      if (Math.abs(tx[1]) > 0.1 * Math.abs(tx[0]) || tx[0] <= 0) return;   // rotated text: bbox maths below does not apply
      var h = Math.hypot(tx[2], tx[3]) || it.height * viewport.scale, w = it.width * viewport.scale;
      var left = Math.floor(tx[4]), top = Math.floor(tx[5] - h * 0.85), bw = Math.ceil(w), bh = Math.ceil(h * 1.0);
      if (h < 5 || bw < 4 || left < 0 || top < 0 || left + bw > W || top + bh > H) return;
      var d = ctx.getImageData(left, top, bw, bh).data, mn = 255, mx = 0;
      for (var i = 0; i < d.length; i += 4) { var l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; if (l < mn) mn = l; if (l > mx) mx = l; }
      checked++;
      if (mx - mn < 10) out.push({ str: s, region: { page: pageNo, x: left / W, y: top / H, w: bw / W, h: bh / H } });
    });
    return { hidden: out, checked: checked };
  }

  function checkPdfTraces(doc, ctx) {
    var flags = [], rev = ctx.rev, hid = ctx.hidden;
    if (rev && rev.extra) {
      var d = rev.diff;
      if (d && (d.removed.length || d.added.length)) {
        flags.push(flag('high', 'Text changed between PDF revisions', 'Saved ' + (rev.extra + 1) + '× incrementally. Earlier version → final: ' +
          (d.removed.length ? 'removed “' + d.removed.slice(0, 3).join('”, “') + '”' : '') + (d.removed.length && d.added.length ? '; ' : '') + (d.added.length ? 'added “' + d.added.slice(0, 3).join('”, “') + '”' : '') + '.',
          'Someone edited the text after the first save. Request the original issuer copy.'));
      } else {
        flags.push(flag(rev.extra > 1 ? 'medium' : 'low', 'PDF was saved ' + (rev.extra + 1) + ' times (incremental updates)', rev.diffFailed ? 'The earlier revision could not be read back.' : 'No visible text difference between revisions.', 'Incremental updates hold form fills, signatures — or edits. Compare with the original.'));
      }
    }
    if (hid && hid.checked >= 8 && hid.hidden.length / hid.checked > 0.5) {
      flags.push(flag('info', 'Searchable scan: invisible text layer', 'Most text runs have no visible ink, which is how OCR text sits behind a scanned page image.', 'Text checks read the OCR layer; confirm it matches what is printed.'));
    } else if (hid && hid.hidden.length) {
      flags.push(flag('medium', 'Text exists that is not visible on the page', hid.hidden.length + ' text run(s) have no visible ink: ' + hid.hidden.slice(0, 4).map(function (h) { return '“' + h.str.slice(0, 28) + '”'; }).join(', ') + '.',
        'The text layer disagrees with what is drawn — a white box or white text can cover an original value.', { regions: hid.hidden.slice(0, 12).map(function (h) { return h.region; }) }));
    }
    if (ctx.overlaps && ctx.overlaps.length) {
      flags.push(flag('low', 'Overlapping text', ctx.overlaps.length + ' place(s) where two different text runs sit on top of each other, e.g. “' + ctx.overlaps[0].a.slice(0, 20) + '” over “' + ctx.overlaps[0].b.slice(0, 20) + '”.', 'Typical of a value typed over another. Inspect the area.', { regions: ctx.overlaps.slice(0, 8).map(function (o) { return o.region; }) }));
    }
    if (ctx.fontOutliers && ctx.fontOutliers.length) {
      flags.push(flag('low', 'Number set in a different font from its column', ctx.fontOutliers.slice(0, 4).map(function (o) { return '“' + o.str + '”'; }).join(', ') + ' use a different font or size than most other amounts.', 'A hand-edited figure often carries a different typeface. Totals are often styled differently on purpose.', { regions: ctx.fontOutliers.slice(0, 8).map(function (o) { return o.region; }) }));
    }
    if (ctx.scanned) flags.push(flag('info', 'Pages are images with no text layer', 'This looks like a scan or print-to-PDF. Text-based checks need OCR (enable it in Options).', ''));
    return { status: ctx.scanned && !doc.text ? 'needs' : 'checked', flags: flags };
  }
  DC.checkPdfTraces = checkPdfTraces;
  DC.pdfRevisions = revisions;
  DC.hiddenText = hiddenText;

  DC.overlapsAndFonts = function (items, viewport, pageNo, W, H) {
    var T = root.pdfjsLib.Util.transform, boxes = [];
    items.forEach(function (it) {
      var s = it.str.trim(); if (s.length < 2) return;
      var tx = T(viewport.transform, it.transform), h = Math.hypot(tx[2], tx[3]) || 8, w = it.width * viewport.scale;
      if (Math.abs(tx[1]) > 0.1 * Math.abs(tx[0]) || tx[0] <= 0) return;
      boxes.push({ s: s, x: tx[4], y: tx[5] - h * 0.8, w: w, h: h * 0.8, font: it.fontName, size: Math.round(h) });
    });
    var overlaps = [];
    boxes.slice(0, 700).forEach(function (a, i) {
      for (var j = i + 1; j < Math.min(boxes.length, i + 60); j++) {
        var b = boxes[j];
        var ix = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), iy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        if (ix > 2 && iy > 2 && a.s !== b.s) {
          var inter = ix * iy, small = Math.min(a.w * a.h, b.w * b.h);
          if (small > 0 && inter / small > 0.45) overlaps.push({ a: a.s, b: b.s, region: { page: pageNo, x: Math.max(a.x, b.x) / W, y: Math.max(a.y, b.y) / H, w: ix / W, h: iy / H } });
        }
      }
    });
    var nums = boxes.filter(function (b) { return /^[\d,]+(\.\d{1,2})?$/.test(b.s) && b.s.length >= 3; });
    var outliers = [];
    if (nums.length >= 6) {
      var cnt = {}; nums.forEach(function (b) { var k = b.font + '|' + b.size; cnt[k] = (cnt[k] || 0) + 1; });
      var top = Object.keys(cnt).sort(function (a, b) { return cnt[b] - cnt[a]; })[0];
      if (cnt[top] / nums.length >= 0.7) nums.forEach(function (b) {
        if (b.font + '|' + b.size !== top) outliers.push({ str: b.s, region: { page: pageNo, x: b.x / W, y: b.y / H, w: b.w / W, h: b.h / H } });
      });
    }
    return { overlaps: overlaps, fontOutliers: outliers };
  };

  /* ───────────── 4. image tampering (ELA, JPEG only) ───────────── */
  function shrink(c, max) {
    var sc = Math.min(1, max / Math.max(c.width, c.height)); if (sc === 1) return c;
    var o = document.createElement('canvas'); o.width = Math.round(c.width * sc); o.height = Math.round(c.height * sc);
    var x = o.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(c, 0, 0, o.width, o.height); return o;
  }
  function ela(srcCanvas) {
    var maxSide = 4096, sc = Math.min(1, maxSide / Math.max(srcCanvas.width, srcCanvas.height));
    var W = Math.max(8, Math.round(srcCanvas.width * sc)), H = Math.max(8, Math.round(srcCanvas.height * sc));
    var a = document.createElement('canvas'); a.width = W; a.height = H;
    var ax = a.getContext('2d', { willReadFrequently: true }); ax.drawImage(srcCanvas, 0, 0, W, H);
    return new Promise(function (resolve) {
      a.toBlob(function (blob) {
        if (!blob) return resolve(null);
        var img = new Image(), url = URL.createObjectURL(blob);
        img.onload = function () {
          var b = document.createElement('canvas'); b.width = W; b.height = H;
          var bx = b.getContext('2d', { willReadFrequently: true }); bx.drawImage(img, 0, 0); URL.revokeObjectURL(url);
          var A = ax.getImageData(0, 0, W, H).data, B = bx.getImageData(0, 0, W, H).data;
          var heat = document.createElement('canvas'); heat.width = W; heat.height = H;
          var hx = heat.getContext('2d'), out = hx.createImageData(W, H), O = out.data;
          var BS = 16, gw = Math.ceil(W / BS), gh = Math.ceil(H / BS), sums = new Float64Array(gw * gh), cnts = new Float64Array(gw * gh);
          for (var y = 0; y < H; y++) for (var x = 0; x < W; x++) {
            var i = (y * W + x) * 4, d = Math.max(Math.abs(A[i] - B[i]), Math.abs(A[i + 1] - B[i + 1]), Math.abs(A[i + 2] - B[i + 2]));
            var g = (y / BS | 0) * gw + (x / BS | 0); sums[g] += d; cnts[g]++;
            var v = Math.min(255, d * 14);
            O[i] = v < 128 ? 0 : (v - 128) * 2; O[i + 1] = v < 128 ? v * 2 : 255 - (v - 128) * 1.2; O[i + 2] = v < 128 ? 40 + v : 60; O[i + 3] = 255;
          }
          hx.putImageData(out, 0, 0);
          var means = Array.prototype.map.call(sums, function (s, k) { return s / cnts[k]; });
          var nz = means.filter(function (v) { return v > 0.05; }).sort(function (p, q) { return p - q; });
          if (nz.length < 12) return resolve({ heat: shrink(heat, 1100), hot: 0, cluster: 0, region: null, W: W, H: H });
          var med = nz[nz.length >> 1], thr = Math.max(med * 3.2, 5);
          var hotMap = means.map(function (v) { return v > thr ? 1 : 0; }), hot = hotMap.reduce(function (p, q) { return p + q; }, 0);
          var seen = new Uint8Array(gw * gh), best = { n: 0, minx: 0, miny: 0, maxx: 0, maxy: 0 };
          for (var s = 0; s < gw * gh; s++) {
            if (!hotMap[s] || seen[s]) continue;
            var stack = [s], n = 0, mnx = gw, mny = gh, mxx = 0, mxy = 0; seen[s] = 1;
            while (stack.length) {
              var c = stack.pop(), cx = c % gw, cy = (c / gw) | 0; n++;
              mnx = Math.min(mnx, cx); mxx = Math.max(mxx, cx); mny = Math.min(mny, cy); mxy = Math.max(mxy, cy);
              [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,-1],[1,-1],[-1,1]].forEach(function (dd) {
                var nx = cx + dd[0], ny = cy + dd[1];
                if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) return;
                var q = ny * gw + nx; if (hotMap[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
              });
            }
            if (n > best.n) best = { n: n, minx: mnx, miny: mny, maxx: mxx, maxy: mxy };
          }
          resolve({ heat: shrink(heat, 1100), hot: hot / (gw * gh), cluster: best.n, W: W, H: H, med: med,
            region: best.n ? { page: 1, x: best.minx * BS / W, y: best.miny * BS / H, w: (best.maxx - best.minx + 1) * BS / W, h: (best.maxy - best.miny + 1) * BS / H } : null });
        };
        img.onerror = function () { URL.revokeObjectURL(url); resolve(null); };
        img.src = url;
      }, 'image/jpeg', 0.9);
    });
  }
  DC.ela = ela;

  DC.checkTamper = function (doc, res) {
    if (doc.kind === 'pdf') return { status: 'needs', flags: [flag('info', 'Not applicable to PDFs', 'Error-level analysis runs on JPEG images. PDFs get edit-trace checks instead.', '')] };
    if (doc.kind !== 'jpeg') return { status: 'needs', flags: [flag('info', doc.kind.toUpperCase() + ' is lossless', 'Error-level analysis only means something for JPEG. Metadata, text and reuse checks still ran.', '')] };
    if (!res) return { status: 'needs', flags: [flag('info', 'Could not analyse this image', '', '')] };
    var flags = [];
    if (res.cluster >= 8 && res.hot < 0.3) flags.push(flag('medium', 'Localised compression anomaly', 'A connected region of ' + res.cluster + ' blocks (' + Math.round(res.hot * 100) + '% of the image) re-compresses very differently from the rest.', 'Pasted or retouched areas often show this. Text-heavy images also light up, so inspect the marked area.', { regions: [res.region] }));
    else if (res.cluster >= 4 && res.hot < 0.3) flags.push(flag('low', 'Minor compression inconsistency', 'A cluster of ' + res.cluster + ' blocks stands out in the error-level map.', 'Compare with the heatmap; confirm with the original.', { regions: [res.region] }));
    else flags.push(flag('info', 'Error-level map is uniform', 'No localised recompression outlier. This does not rule out editing.', ''));
    return { status: 'checked', flags: flags };
  };
})(typeof window !== 'undefined' ? window : globalThis);
