/* Doc Check — text-based checks (dates, amounts, IDs, required elements, cross-file).
   Pure functions: no DOM access, so they also run under Node for testing.
   A check returns { status: 'checked' | 'needs', flags: [...] }.
   A flag is { sev: 'high'|'medium'|'low'|'info', title, detail, verify }. */
(function (root) {
  var DC = root.DC = root.DC || {};
  var DAY = 86400000;

  /* ───────────── helpers ───────────── */
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function fmtDate(d) { return d.toISOString().slice(0, 10); }
  function fmtNum(n) { return n.toLocaleString('en-IN', { maximumFractionDigits: 2 }); }
  function flag(sev, title, detail, verify, extra) {
    var f = { sev: sev, title: title, detail: detail || '', verify: verify || '' };
    if (extra) for (var k in extra) f[k] = extra[k];
    return f;
  }
  DC.util = { esc: esc, fmtDate: fmtDate, fmtNum: fmtNum, flag: flag };

  /* ───────────── 5. date logic ───────────── */
  var MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
  function mkDate(y, m, d) {
    if (y < 100) y += y < 70 ? 2000 : 1900;
    if (y < 1900 || y > 2100) return null;
    var dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? dt : null;
  }
  var RE_NUM = /\b(\d{1,2})([\/\-.])(\d{1,2})\2(\d{4}|\d{2}(?![\d]))\b/g;
  var RE_ISO = /\b(\d{4})([\/\-.])(\d{1,2})\2(\d{1,2})\b/g;
  var RE_DMY = /\b(\d{1,2})(?:st|nd|rd|th)?[\s\-,.]+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)[\s\-,.]+(\d{4}|\d{2}(?!\d))\b/gi;
  var RE_MDY = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/gi;

  var ROLE_FUTURE_OK = /(due|expir|valid\s*(?:till|until|upto|up to|through|from)|renew|next|maturity|deadline|scheduled|appointment|follow[\s-]*up|effective|inception|policy\s*period|commenc|starts?\s*on|travel date|departure|delivery)/;
  var ROLE_DOB = /(date of birth|d\.?o\.?b|born)/;
  var ROLE_END = /(discharge|d\.?o\.?d\b|check[\s-]*out|\bto\b|till|until|up\s*to|upto|\bend)/;
  var ROLE_START = /(admission|admitted|d\.?o\.?a\b|check[\s-]*in|service date|date of service|treatment|procedure|surgery|visit|commenc|\bfrom\b|\bstart|effective)/;
  var ROLE_BILL = /(invoice|bill(?:ed)?\b|receipt|issued|generated|printed|statement)/;
  function roleOf(ctx) {
    var groups = [['future', ROLE_FUTURE_OK], ['dob', ROLE_DOB], ['end', ROLE_END], ['start', ROLE_START], ['bill', ROLE_BILL]];
    var best = null, bestIdx = -1;
    groups.forEach(function (g) {
      var re = new RegExp(g[1].source, 'g'), m, last = -1;
      while ((m = re.exec(ctx))) { last = m.index + m[0].length; if (m.index === re.lastIndex) re.lastIndex++; }
      if (last > bestIdx) { bestIdx = last; best = g[0]; }
    });
    return best;
  }

  function extractDates(lines) {
    var out = [];
    lines.forEach(function (line, li) {
      var low = line.toLowerCase();
      function push(idx, raw, date, invalid) {
        var ctx = low.slice(Math.max(0, idx - 45), idx);
        if (ctx.replace(/[\s:\-]/g, '').length < 3 && li > 0) ctx = lines[li - 1].toLowerCase().slice(-45) + ' ' + ctx;
        // a date is the "end" of a range only if the label sits right before it
        out.push({ date: date, raw: raw, invalid: !!invalid, role: roleOf(ctx), line: li, idx: idx });
      }
      var m;
      RE_NUM.lastIndex = 0;
      while ((m = RE_NUM.exec(line))) {
        if (m[2] === '.' && m[4].length < 4) continue;
        var a = +m[1], b = +m[3], y = +m[4], d = mkDate(y, b, a);
        if (!d && a <= 12 && b > 12) d = mkDate(y, a, b); // mm/dd/yyyy
        if (!d && (a > 31 || b > 31 || (a === 0 || b === 0))) continue;
        push(m.index, m[0], d, !d);
      }
      RE_ISO.lastIndex = 0;
      while ((m = RE_ISO.exec(line))) {
        var d2 = mkDate(+m[1], +m[3], +m[4]);
        if (d2 || (+m[3] <= 12 && +m[4] <= 31)) push(m.index, m[0], d2, !d2);
      }
      RE_DMY.lastIndex = 0;
      while ((m = RE_DMY.exec(line))) {
        var mo = MONTHS[m[2].toLowerCase().slice(0, 4) === 'sept' ? 'sept' : m[2].toLowerCase().slice(0, 3)];
        var d3 = mkDate(+m[3], mo, +m[1]);
        push(m.index, m[0], d3, !d3);
      }
      RE_MDY.lastIndex = 0;
      while ((m = RE_MDY.exec(line))) {
        var mo2 = MONTHS[m[1].toLowerCase().slice(0, 4) === 'sept' ? 'sept' : m[1].toLowerCase().slice(0, 3)];
        var d4 = mkDate(+m[3], mo2, +m[2]);
        push(m.index, m[0], d4, !d4);
      }
    });
    // de-duplicate overlaps (e.g. ISO pattern re-matching part of a numeric date)
    var seen = {};
    return out.filter(function (x) { var k = x.line + ':' + x.idx; if (seen[k]) return false; seen[k] = 1; return true; });
  }
  DC.extractDates = extractDates;

  function checkDates(doc, opts) {
    var today = (opts && opts.today) || new Date();
    var flags = [];
    var dates = doc.dates = extractDates(doc.lines);
    if (!dates.length) return { status: 'checked', flags: [flag('info', 'No dates found in the text', '', 'Date logic could not be tested.')] };
    var valid = dates.filter(function (x) { return x.date; });

    dates.filter(function (x) { return x.invalid; }).slice(0, 3).forEach(function (x) {
      flags.push(flag('medium', 'Impossible calendar date', '"' + x.raw + '" is not a real date.', 'Check the original for an altered or mistyped date.'));
    });
    valid.forEach(function (x) {
      var tooFar = x.date.getTime() > today.getTime() + DAY;
      if (x.role === 'dob') {
        if (tooFar) flags.push(flag('high', 'Date of birth is in the future', fmtDate(x.date) + ' is after today.', 'Confirm the date against an identity record.'));
        else if (today.getUTCFullYear() - x.date.getUTCFullYear() > 120) flags.push(flag('low', 'Implausible age', 'Date of birth ' + fmtDate(x.date) + ' implies an age above 120.', 'Confirm against an identity record.'));
      } else if (tooFar && x.role !== 'future' && (x.role === 'bill' || x.role === 'start' || x.role === 'end')) {
        flags.push(flag('medium', 'Future-dated document or event', '"' + x.raw + '" (' + x.role + ' date) is after today (' + fmtDate(today) + ').', 'Confirm the issue date with the issuer; check the file received-date.'));
      }
    });

    // reversed ranges: an end-role date earlier than the nearest preceding start-role date
    var starts = valid.filter(function (x) { return x.role === 'start'; });
    var ends = valid.filter(function (x) { return x.role === 'end'; });
    ends.forEach(function (e) {
      var prev = starts.filter(function (s) { return s.line < e.line || (s.line === e.line && s.idx < e.idx); }).pop();
      if (prev && e.date < prev.date) flags.push(flag('high', 'Date range runs backwards', 'End ' + fmtDate(e.date) + ' is before start ' + fmtDate(prev.date) + '.', 'One of the two dates was likely altered or misread. Compare with the source record.'));
    });

    // bill dated before the service began / before discharge
    var bills = valid.filter(function (x) { return x.role === 'bill'; });
    var firstStart = starts.length ? starts.reduce(function (a, b) { return b.date < a.date ? b : a; }) : null;
    var bill = bills.length ? bills[0] : null;
    if (bill && firstStart && bill.date < firstStart.date) {
      flags.push(flag('medium', 'Invoice dated before the service began', 'Bill/invoice date ' + fmtDate(bill.date) + ' precedes service start ' + fmtDate(firstStart.date) + '.', 'Confirm the invoice date with the issuer; advance billing is unusual.'));
    }
    var discharge = ends.filter(function (x) { return /discharge|check[\s-]*out/.test(doc.lines[x.line].toLowerCase().slice(Math.max(0, x.idx - 45), x.idx)); })[0];
    if (bill && discharge && bill.date < discharge.date && bill.line !== discharge.line) {
      flags.push(flag('low', 'Bill issued before discharge', 'Bill date ' + fmtDate(bill.date) + ' is before discharge ' + fmtDate(discharge.date) + '.', 'A final bill should not predate the end of the stay. Check whether this is an interim bill.'));
    }
    var plain = valid.filter(function (x) { return !x.role; })[0];
    doc.docDate = bill ? bill.date : (plain ? plain.date : null);
    return { status: 'checked', flags: flags };
  }

  /* ───────────── 6. amount math ───────────── */
  var AMT = /(?:(?:₹|rs\.?|inr|usd|eur|gbp|\$|€|£)\s*)?(\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)(?![\d])/gi;
  var KW_TOTAL = /\b(grand\s*total|total\s*(?:amount|payable|due|bill|invoice|value)?|net\s*(?:amount\s*)?payable|amount\s*(?:payable|due)|balance\s*due|invoice\s*total|bill\s*amount|net\s*total)\b/i;
  var KW_NOT_TOTAL = /\b(total\s*(?:tax|gst|discount|qty|quantity|items?|units?|cgst|sgst|igst|vat)|sub\s*-?\s*total|total\s*before)\b/i;
  var KW_SUB = /\b(sub\s*-?\s*total|taxable\s*(?:value|amount)|total\s*before\s*tax|total\s*taxable)\b/i;
  var KW_TAX = /\b(gst|cgst|sgst|igst|utgst|vat|tax|cess|service\s*charge|surcharge)\b/i;
  var KW_DISC = /\b(discount|rebate|concession|waiver|less)\b/i;
  var KW_ROUND = /\b(round(?:ing)?[\s-]*off|roundoff|rounding)\b/i;
  var KW_SKIP = /\b(page|phone|tel|mob(?:ile)?|contact|gstin|gst\s*no|pan|invoice\s*(?:no|number|#)|bill\s*no|receipt\s*no|date|time|address|pin\s*code|pincode|account|a\/c|ifsc|paid|received|advance|deposit|tendered|change|balance|ref|utr|txn|transaction|hsn|sac|cin|www|http|@|in words|rupees|only)\b/i;

  function amountsIn(line) {
    var clean = line.replace(/\d+(?:\.\d+)?\s*%/g, ' ').replace(/\b\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}\b/g, ' ');
    var out = [], m;
    AMT.lastIndex = 0;
    while ((m = AMT.exec(clean))) {
      var raw = m[1].replace(/,/g, '');
      if (!/\./.test(raw) && raw.length > 9) continue;       // phone / ID numbers
      var v = parseFloat(raw);
      if (isFinite(v)) out.push(v);
    }
    return out;
  }

  var SMALL = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
  var SCALE = { thousand: 1e3, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, crore: 1e7, crores: 1e7, million: 1e6, billion: 1e9 };
  var FILLER = { rupees: 1, rupee: 1, rs: 1, inr: 1, only: 1, and: 1, dollars: 1, dollar: 1, usd: 1, indian: 1, us: 1, euro: 1, euros: 1, pounds: 1, of: 1, the: 1, amount: 1, in: 1, words: 1, sum: 1, total: 1 };
  function parseWords(str) {
    var toks = str.toLowerCase().replace(/[^a-z\s\-]/g, ' ').replace(/-/g, ' ').split(/\s+/).filter(Boolean);
    var total = 0, cur = 0, seen = 0;
    for (var i = 0; i < toks.length; i++) {
      var w = toks[i];
      if (SMALL[w] !== undefined) { cur += SMALL[w]; seen++; }
      else if (w === 'hundred') { cur = (cur || 1) * 100; seen++; }
      else if (SCALE[w]) { total += (cur || 1) * SCALE[w]; cur = 0; seen++; }
      else if (!FILLER[w]) return null;
    }
    return seen ? total + cur : null;
  }
  function wordsToNumber(str) {
    var low = str.toLowerCase(), pm = /\b(paise|paisa|cents?)\b/.exec(low), main = low, frac = 0;
    if (pm) {
      var before = low.slice(0, pm.index);
      var k = Math.max(before.lastIndexOf(' and '), before.lastIndexOf('rupees'), before.lastIndexOf('dollars'));
      main = k >= 0 ? before.slice(0, k) : '';
      var f = parseWords(k >= 0 ? before.slice(k) : before);
      if (f === null) return null;
      frac = f / 100;
    }
    var v = parseWords(main);
    if (v === null && !(pm && !main.trim())) return null;
    return (v || 0) + frac;
  }
  DC.wordsToNumber = wordsToNumber;

  function checkAmounts(doc) {
    if (doc.docType === 'bank_statement') return { status: 'needs', flags: [flag('info', 'Bank statements are not reconciled', 'Running balances and debit/credit columns need a statement-specific check.', '')] };
    var lines = doc.lines, flags = [];
    var totalLine = null, subLine = null, items = [], taxes = [], discs = [], hadRound = false, wordsText = null;
    lines.forEach(function (line) {
      var am = amountsIn(line);
      var low = line.toLowerCase();
      if (/in\s*words|\bonly\b/.test(low) && /(rupees|dollars|lakh|crore|thousand|hundred|million|paise)/.test(low)) {
        var mw = line.match(/(?:in\s*words)?\s*[:\-]?\s*((?:[A-Za-z\-,&]+\s+){2,}?only)/i) || line.match(/((?:[A-Za-z\-,&]+\s+){2,}only)/i);
        if (mw) wordsText = mw[1].replace(/^.*?(rupees|rs\.?|inr|dollars?)\s*:?\s*/i, function (full, cur) { return /^(rupees|rs|inr|dollars?)$/i.test(cur.replace(/\./, '')) && full.length < 14 ? '' : full; });
        return;
      }
      if (!am.length) return;
      var last = am[am.length - 1];
      if (KW_ROUND.test(low)) { hadRound = true; return; }
      if (KW_SUB.test(low)) { subLine = last; return; }
      if (KW_TOTAL.test(low) && !KW_NOT_TOTAL.test(low)) { totalLine = last; return; }
      if (KW_TAX.test(low) && !/\b(tax\s*invoice|gstin|gst\s*no)\b/.test(low)) { taxes.push(last); return; }
      if (KW_DISC.test(low)) { discs.push(last); return; }
      if (KW_SKIP.test(low) || /\d{9,}/.test(line)) return;
      if (!/[a-z]{3,}/i.test(line)) return;
      items.push(last);
    });
    doc.printedTotal = totalLine;
    if (totalLine === null && !items.length) return { status: 'needs', flags: [flag('info', 'No amounts recognised', '', 'Amount checks need a readable total or line items.')] };

    var tol = function (v) { return Math.max(1.01, Math.abs(v) * 0.002); };
    var sumItems = items.reduce(function (a, b) { return a + b; }, 0);
    var sumTax = taxes.reduce(function (a, b) { return a + b; }, 0);
    var sumDisc = discs.reduce(function (a, b) { return a + b; }, 0);

    if (subLine !== null && totalLine !== null && (taxes.length || discs.length)) {
      var calc = subLine + sumTax - sumDisc;
      if (Math.abs(calc - totalLine) > tol(totalLine) + (hadRound ? 1 : 0)) {
        flags.push(flag('medium', 'Subtotal + tax − discount ≠ printed total',
          'Subtotal ' + fmtNum(subLine) + ' + tax ' + fmtNum(sumTax) + ' − discount ' + fmtNum(sumDisc) + ' = ' + fmtNum(calc) + ', but total reads ' + fmtNum(totalLine) + '.',
          'Check for an altered figure. Confirm that every tax or discount line was captured.'));
      }
    }
    if (items.length >= 2) {
      var ref = null, refName = '';
      if (subLine !== null) { ref = subLine; refName = 'subtotal'; }
      else if (totalLine !== null && !taxes.length && !discs.length) { ref = totalLine; refName = 'total'; }
      else if (totalLine !== null && taxes.length) { ref = totalLine - sumTax + sumDisc; refName = 'total less tax'; }
      if (ref !== null && Math.abs(sumItems - ref) > tol(ref) + (hadRound ? 1 : 0)) {
        var wide = Math.abs(sumItems - ref) > Math.abs(ref) * 0.5;
        flags.push(flag(wide ? 'low' : 'medium', 'Line items do not add up to the ' + refName,
          items.length + ' lines sum to ' + fmtNum(sumItems) + ', but the ' + refName + ' is ' + fmtNum(ref) + ' (difference ' + fmtNum(Math.abs(sumItems - ref)) + ').',
          wide ? 'The gap is large, so a column was probably misread. Compare against the page.' : 'A line may be missing, edited, or read from a different column. Compare against the page.'));
      }
    }
    if (wordsText && totalLine !== null) {
      var wv = wordsToNumber(wordsText);
      doc.wordsValue = wv;
      if (wv !== null && Math.abs(wv - totalLine) > 0.51) {
        flags.push(flag('high', 'Amount in words ≠ numeric total', 'Words read "' + wordsText.trim() + '" = ' + fmtNum(wv) + '; numeric total is ' + fmtNum(totalLine) + '.', 'Classic sign of an edited amount. Verify with the issuer.'));
      }
    }
    var note = null;
    if (!flags.length && totalLine !== null && items.length < 2 && subLine === null) note = flag('info', 'Total found, but not enough lines to reconcile', 'Printed total ' + fmtNum(totalLine) + '.', '');
    return { status: 'checked', flags: note ? [note] : flags };
  }

  /* ───────────── 7. ID format validation ───────────── */
  var B36 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  function gstinCheckChar(s14) {
    var sum = 0;
    for (var i = 0; i < 14; i++) {
      var v = B36.indexOf(s14[i]); if (v < 0) return null;
      var p = v * (i % 2 === 0 ? 1 : 2);
      sum += Math.floor(p / 36) + (p % 36);
    }
    return B36[(36 - (sum % 36)) % 36];
  }
  var VD = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
  var VP = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];
  function verhoeff(num) {
    var c = 0, rev = num.split('').reverse();
    for (var i = 0; i < rev.length; i++) c = VD[c][VP[i % 8][+rev[i]]];
    return c === 0;
  }
  function ibanOk(s) {
    var t = s.replace(/\s/g, '').toUpperCase();
    if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(t)) return false;
    var r = (t.slice(4) + t.slice(0, 4)).replace(/[A-Z]/g, function (c) { return c.charCodeAt(0) - 55; });
    var rem = 0;
    for (var i = 0; i < r.length; i++) rem = (rem * 10 + +r[i]) % 97;
    return rem === 1;
  }
  DC.validators = { gstinCheckChar: gstinCheckChar, verhoeff: verhoeff, ibanOk: ibanOk };

  var PAN_TYPES = 'ABCFGHLJPTK';
  var GST_STATES = /^(0[1-9]|[12]\d|3[0-8]|97|99)$/;
  function mask(s) { return s.length > 4 ? '•'.repeat(s.length - 4) + s.slice(-4) : s; }

  function checkIds(doc) {
    var text = doc.text, flags = [], found = 0, m;
    doc.ids = doc.ids || { gstin: [], pan: [] };

    var reG = /\bGST(?:IN|N|\s*(?:no|number|reg\w*|id))?\.?\s*[:#\-]?\s*([A-Z0-9]{9,17})\b/gi;
    while ((m = reG.exec(text))) {
      var g = m[1].toUpperCase(); found++;
      if (!/\d/.test(g)) continue;  // matched a word like "GST ... REGISTERED"
      if (g.length !== 15) flags.push(flag('medium', 'GSTIN has the wrong length', g + ' has ' + g.length + ' characters (expected 15).', 'Check the original for a dropped or added character.'));
      else if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/.test(g)) flags.push(flag('medium', 'GSTIN format invalid', g + ' does not follow the 15-character GSTIN pattern.', 'Verify on the tax portal.'));
      else if (!GST_STATES.test(g.slice(0, 2))) flags.push(flag('medium', 'GSTIN has an invalid state code', g + ' starts with "' + g.slice(0, 2) + '".', 'Verify on the tax portal.'));
      else if (gstinCheckChar(g.slice(0, 14)) !== g[14]) flags.push(flag('medium', 'GSTIN checksum fails', g + ' has a wrong check character (expected ' + gstinCheckChar(g.slice(0, 14)) + ').', 'A typo or fabricated number. Verify on the tax portal.'));
      else if (PAN_TYPES.indexOf(g[5]) < 0) flags.push(flag('low', 'GSTIN embeds an invalid PAN type', g + ': 4th PAN character "' + g[5] + '" is not a recognised holder type.', 'Verify on the tax portal.'));
      else doc.ids.gstin.push(g);
    }
    var reP = /\bPAN(?:\s*(?:no|number|card))?\.?\s*[:#\-]?\s*([A-Z0-9]{8,11})\b/gi;
    while ((m = reP.exec(text))) {
      var p = m[1].toUpperCase(); found++;
      if (!/\d/.test(p)) continue;
      if (!/^[A-Z]{5}\d{4}[A-Z]$/.test(p)) flags.push(flag('medium', 'PAN format invalid', p + ' does not match AAAAA9999A.', 'Verify against the PAN card.'));
      else if (PAN_TYPES.indexOf(p[3]) < 0) flags.push(flag('medium', 'PAN has an invalid holder type', p + ': 4th character "' + p[3] + '" is not a recognised type.', 'Verify against the PAN card.'));
      else doc.ids.pan.push(p);
    }
    var reI = /\bIFS?C(?:\s*code)?\.?\s*[:#\-]?\s*([A-Z0-9]{8,12})\b/gi;
    while ((m = reI.exec(text))) {
      var f = m[1].toUpperCase(); found++;
      if (!/\d/.test(f) && f.length > 8) continue;
      if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(f)) flags.push(flag('medium', 'IFSC format invalid', f + ' should be 4 letters, a zero, then 6 alphanumerics.', 'Check the branch code on the bank website.'));
    }
    var reA = /\b(?:aadhaar|aadhar|uidai)(?:\s*(?:no|number|card))?\.?\s*[:#\-]?\s*((?:\d[\s\-]?){12})\b/gi;
    while ((m = reA.exec(text))) {
      var a = m[1].replace(/\D/g, ''); found++;
      if (!/^[2-9]/.test(a) || !verhoeff(a)) flags.push(flag('medium', 'Aadhaar number fails its checksum', mask(a) + ' is not a valid Aadhaar number.', 'Check against the ID card.'));
    }
    var reB = /\bIBAN\s*[:#\-]?\s*([A-Z]{2}\d{2}(?:\s?[A-Z0-9]{2,4}){3,8})/gi;
    while ((m = reB.exec(text))) {
      found++;
      if (!ibanOk(m[1])) flags.push(flag('medium', 'IBAN checksum fails', mask(m[1].replace(/\s/g, '')) + ' is not a valid IBAN.', 'Check for a typo or fabricated account.'));
    }
    var reT = /\b(phone|mobile|mob|tel|contact|ph|cell)\b\.?\s*(?:no\.?|number)?\s*[:#\-]?\s*(\+?\d[\d\s\-()]{6,16}\d)/gi;
    while ((m = reT.exec(text))) {
      var label = m[1].toLowerCase(), digits = m[2].replace(/\D/g, ''), core = digits;
      found++;
      if (core.length === 12 && core.indexOf('91') === 0) core = core.slice(2);
      if (core.length === 11 && core[0] === '0') core = core.slice(1);
      if (core.length < 7 || core.length > 15) flags.push(flag('low', 'Phone number has an odd length', m[2].trim() + ' has ' + digits.length + ' digits.', 'Check the number with the contact.'));
      else if (/^(\d)\1+$/.test(core) || core === '1234567890' || core === '0123456789') flags.push(flag('low', 'Placeholder-looking phone number', m[2].trim() + ' looks made up.', 'Check the number with the contact.'));
      else if (core.length === 10 && /^(mobile|mob|cell)$/.test(label) && !/^[6-9]/.test(core)) flags.push(flag('low', 'Mobile number does not start 6–9', m[2].trim() + ' is not a valid Indian mobile number.', 'Check the number with the contact.'));
    }
    var reE = /[^\s<>()\[\],;:"']+@[^\s<>()\[\],;:"']+/g;
    while ((m = reE.exec(text))) {
      var em = m[0].replace(/[.,;:]+$/, ''); found++;
      if (!/^[A-Za-z0-9._%+\-]+@[A-Za-z0-9\-]+(\.[A-Za-z0-9\-]+)*\.[A-Za-z]{2,}$/.test(em)) flags.push(flag('low', 'Malformed email address', em + ' is not a valid address.', 'Ask the sender to confirm their address.'));
    }
    if (!found) return { status: 'checked', flags: [flag('info', 'No tax, bank, phone or email identifiers found', '', 'Nothing to validate.')] };
    return { status: 'checked', flags: dedupeFlags(flags) };
  }

  function dedupeFlags(list) {
    var seen = {};
    return list.filter(function (f) { var k = f.title + '|' + f.detail; if (seen[k]) return false; seen[k] = 1; return true; });
  }
  DC.dedupeFlags = dedupeFlags;

  /* ───────────── 8. required elements (rule sheet) ───────────── */
  function detectType(rules, text) {
    var low = text.toLowerCase(), best = null, bestScore = 1;
    rules.types.forEach(function (t) {
      var s = (t.detect || []).filter(function (k) { return low.indexOf(k.toLowerCase()) >= 0; }).length;
      if (s > bestScore) { best = t; bestScore = s; }
    });
    return best ? best.id : 'generic';
  }
  DC.detectType = detectType;

  function hasElement(el, low, doc) {
    if (el.builtin === 'date') return !!(doc.dates && doc.dates.some(function (d) { return d.date; })) || /\b\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}\b/.test(low);
    return (el.any || []).some(function (k) {
      if (k.length <= 3 && /^[a-z]+$/i.test(k)) return new RegExp('\\b' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(low);
      return low.indexOf(k.toLowerCase()) >= 0;
    });
  }

  function checkRules(doc, rules, typeId) {
    var types = rules.types, generic = types.filter(function (t) { return t.id === 'generic'; })[0];
    var type = types.filter(function (t) { return t.id === typeId; })[0] || generic;
    doc.docType = type ? type.id : 'generic';
    if (!type) return { status: 'needs', flags: [] };
    var low = doc.text.toLowerCase();
    var els = type.elements.slice();
    if (type.id !== 'generic' && generic) generic.elements.forEach(function (g) { if (!els.some(function (e) { return e.id === g.id; })) els.push(g); });
    var missing = [], visualMiss = [];
    els.forEach(function (el) {
      if (hasElement(el, low, doc)) return;
      (el.visual ? visualMiss : missing).push(el);
    });
    var flags = [];
    if (missing.length) {
      var sev = missing.length >= 3 ? 'medium' : 'low';
      flags.push(flag(sev, missing.length + ' expected element' + (missing.length > 1 ? 's' : '') + ' not found in a "' + type.name + '"',
        missing.map(function (e) { return e.label; }).join(' · '),
        'Keyword-based on the text layer. Look at the page — an element can be present as an image.'));
    }
    if (visualMiss.length) flags.push(flag('info', 'No text mention of: ' + visualMiss.map(function (e) { return e.label; }).join(', '), '', 'Stamps and signatures are usually images — check visually.'));
    if (!flags.length) flags.push(flag('info', 'All expected elements found for "' + type.name + '"', '', ''));
    return { status: 'checked', flags: flags };
  }

  /* ───────────── cross-file: invoice numbers, names ───────────── */
  var RE_INVNO = /(?:invoice|inv|bill|receipt|voucher|credit\s*note)\s*(?:no|number|num|#|id)\.?\s*[:#\-]?\s*([A-Z0-9][A-Z0-9\-\/]{2,24})/i;
  var RE_NAME = /\b(patient|customer|client|insured|account\s*holder|beneficiary|candidate|student|employee)(?:'s)?\s*(?:name)?\s*[:\-]\s*([A-Za-z][A-Za-z .'\-]{2,40})/i;
  var TITLES = /^(mr|mrs|ms|miss|dr|shri|smt|sri|mx|prof)\.?$/i;
  function nameTokens(n) {
    return n.toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(function (t) { return t.length > 1 && !TITLES.test(t); });
  }
  function jaccard(a, b) {
    var A = {}, B = {}, i, inter = 0, uni = 0;
    a.forEach(function (x) { A[x] = 1; }); b.forEach(function (x) { B[x] = 1; });
    for (i in A) { uni++; if (B[i]) inter++; }
    for (i in B) if (!A[i]) uni++;
    return uni ? inter / uni : 1;
  }
  DC.jaccard = jaccard;

  function crossFileText(docs, opts) {
    var res = {};
    docs.forEach(function (d) { res[d.id] = []; });
    var readable = docs.filter(function (d) { return d.text && d.text.length > 30; });
    readable.forEach(function (d) {
      var m = d.text.match(RE_INVNO);
      d.invoiceNo = m && /\d/.test(m[1]) ? m[1].toUpperCase() : null;
      var n = d.text.match(RE_NAME);
      d.personName = n ? n[2].replace(/\s{2,}.*/, '').replace(/\s+(age|sex|gender|dob|date|phone|mob\w*|id|uhid|no|invoice|bill|address|email|ref|mr|ms)\b.*$/i, '').trim() : null;
    });
    for (var i = 0; i < readable.length; i++) {
      for (var j = i + 1; j < readable.length; j++) {
        var a = readable[i], b = readable[j];
        if (a.invoiceNo && a.invoiceNo === b.invoiceNo) {
          var diffs = [];
          if (a.printedTotal != null && b.printedTotal != null && Math.abs(a.printedTotal - b.printedTotal) > 0.5) diffs.push('total ' + fmtNum(a.printedTotal) + ' vs ' + fmtNum(b.printedTotal));
          if (a.docDate && b.docDate && +a.docDate !== +b.docDate) diffs.push('date ' + fmtDate(a.docDate) + ' vs ' + fmtDate(b.docDate));
          var ga = (a.ids && a.ids.gstin[0]) || null, gb = (b.ids && b.ids.gstin[0]) || null;
          if (ga && gb && ga !== gb) diffs.push('seller GSTIN ' + ga + ' vs ' + gb);
          if (diffs.length) {
            var fl = flag('high', 'Same invoice number, conflicting details', 'Invoice ' + a.invoiceNo + ' appears in "' + a.name + '" and "' + b.name + '" with ' + diffs.join('; ') + '.', 'One version was probably altered or re-issued. Ask the issuer which is authentic.');
            res[a.id].push(fl); res[b.id].push(fl);
          }
        }
        if (opts && opts.bundle && a.personName && b.personName) {
          var ta = nameTokens(a.personName), tb = nameTokens(b.personName);
          if (ta.length && tb.length && jaccard(ta, tb) < 0.34) {
            var fn = flag('low', 'Person name differs across files', '"' + a.personName.trim() + '" in "' + a.name + '" vs "' + b.personName.trim() + '" in "' + b.name + '".', 'Confirm these documents belong to the same person (spelling variants are common).');
            res[b.id].push(fn);
          }
        }
      }
    }
    return res;
  }
  DC.crossFileText = crossFileText;

  DC.checks = { dates: checkDates, amounts: checkAmounts, ids: checkIds, rules: checkRules };
  if (typeof module !== 'undefined' && module.exports) module.exports = DC;
})(typeof window !== 'undefined' ? window : globalThis);
