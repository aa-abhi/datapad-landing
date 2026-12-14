// Regression tests for the pure text checks.  Run: node --test doc-check/checks.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import './rules.js';
import './checks-text.js';
const DC = globalThis.DC;
const doc = (t) => ({ id: 'x', name: 'x', text: t, lines: t.split('\n') });
const NOW = { today: new Date('2026-12-14') };
const titles = (r) => r.flags.map((f) => f.title);

const GOOD = `ABC Traders
Phone: 9876543210  Email: info@abc.in
Invoice No: INV-1
Invoice Date: 10/11/2026
GSTIN: 27AAPFU0939F1ZV
Widget A 2 500.00 1,000.00
Widget B 1 250.00 250.00
Subtotal 1,250.00
CGST 9% 112.50
SGST 9% 112.50
Total 1,475.00
Amount in words: Rupees One Thousand Four Hundred Seventy Five only`;

test('clean invoice raises nothing', () => {
  const d = doc(GOOD);
  for (const k of ['dates', 'amounts', 'ids']) assert.deepEqual(titles(DC.checks[k](d, NOW)), [], k);
});
test('words parser', () => {
  assert.equal(DC.wordsToNumber('One Lakh Twenty Three Thousand Four Hundred and Fifty Six and Fifty paise'), 123456.5);
  assert.equal(DC.wordsToNumber('Five Hundred only'), 500);
  assert.equal(DC.wordsToNumber('Five Hundrd only'), null);
});
test('amounts: tampered total and words', () => {
  const t = titles(DC.checks.amounts(doc(GOOD.replace('Total 1,475.00', 'Total 1,975.00'))));
  assert.ok(t.includes('Amount in words ≠ numeric total'));
  assert.ok(t.includes('Subtotal + tax − discount ≠ printed total'));
});
test('amounts: bank statements are not reconciled', () => {
  const d = doc(GOOD); d.docType = 'bank_statement';
  assert.equal(DC.checks.amounts(d).status, 'needs');
});
test('dates', () => {
  assert.ok(titles(DC.checks.dates(doc('Invoice Date: 31/02/2026'), NOW)).includes('Impossible calendar date'));
  assert.ok(titles(DC.checks.dates(doc('Admission date: 05/12/2026\nDischarge date: 01/12/2026'), NOW)).includes('Date range runs backwards'));
  assert.ok(titles(DC.checks.dates(doc('Invoice date: 01/03/2027'), NOW)).includes('Future-dated document or event'));
  assert.deepEqual(titles(DC.checks.dates(doc('Policy valid from 01/03/2027'), NOW)), []);
  assert.deepEqual(titles(DC.checks.dates(doc('Due date: 01/03/2027'), NOW)), []);
});
test('ids', () => {
  assert.equal(DC.validators.gstinCheckChar('27AAPFU0939F1Z'), 'V');
  assert.ok(titles(DC.checks.ids(doc('GSTIN: 27AAPFU0939F1ZX'))).includes('GSTIN checksum fails'));
  assert.ok(titles(DC.checks.ids(doc('PAN: ABCDE1234'))).includes('PAN format invalid'));
  assert.ok(titles(DC.checks.ids(doc('IFSC: HDFC1234567'))).includes('IFSC format invalid'));
  assert.equal(DC.validators.verhoeff('234123412346'), true);
  assert.equal(DC.validators.verhoeff('234123412347'), false);
  assert.equal(DC.validators.ibanOk('GB82 WEST 1234 5698 7654 32'), true);
  assert.equal(DC.validators.ibanOk('GB82 WEST 1234 5698 7654 33'), false);
});
test('required elements', () => {
  const d = doc(GOOD); DC.checks.dates(d, NOW);
  assert.equal(DC.detectType(DC.DEFAULT_RULES, GOOD), 'invoice');
  assert.ok(DC.checks.rules(d, DC.DEFAULT_RULES, 'invoice').flags.every((f) => f.sev === 'info' || f.sev === 'low'));
  const bare = doc('Hello world, nothing to see here at all in this text'); DC.checks.dates(bare, NOW);
  assert.ok(DC.checks.rules(bare, DC.DEFAULT_RULES, 'invoice').flags.some((f) => f.sev === 'medium'));
});
test('cross-file invoice conflict', () => {
  const a = doc(GOOD), b = doc(GOOD.replace('1,475.00', '1,975.00')); a.id = 'a'; b.id = 'b';
  for (const d of [a, b]) { DC.checks.dates(d, NOW); DC.checks.amounts(d); DC.checks.ids(d); }
  const r = DC.crossFileText([a, b], { bundle: true });
  assert.ok(r.a.some((f) => f.title === 'Same invoice number, conflicting details'));
});
test('cross-file name mismatch ignores trailing columns', () => {
  const a = doc('Patient Name: Ravi Kumar Age: 40 years of record text here'), b = doc('Patient Name: Ravi Kumar Sex: M of record text here ok'); a.id = 'a'; b.id = 'b';
  assert.deepEqual(DC.crossFileText([a, b], { bundle: true }).b, []);
});
