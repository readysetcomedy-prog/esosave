// node board/tools/ecgkeep_check.mjs whole.bin kept.bin   the strips ESO Save would draw are the same from both
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { decodeVitals, waves, ecgBetween } from './lifepak.mjs';
const [a, b] = process.argv.slice(2).map(f => readFileSync(f)), va = decodeVitals(a), vb = decodeVitals(b), wa = waves(a), wb = waves(b);
assert.deepEqual(vb.rows, va.rows, 'the same lines of vitals');
let strips = 0, none = 0;
for (const r of va.rows.filter(r => r.bp && (r.bp.sys != null || r.bp.dia != null))) {
  const t = r.tick / 500, ea = ecgBetween(wa, t - 5, t + 5), eb = ecgBetween(wb, t - 5, t + 5);
  if (!ea) { assert.equal(eb, null, 'no ECG at ' + r.time + ' in the whole report: none in what is kept'); none++; continue; }
  assert.ok(eb, 'an ECG at ' + r.time); assert.deepEqual(eb.samples, ea.samples, 'the same ten seconds at ' + r.time); assert.equal(eb.rough, ea.rough); strips++;
}
console.log(`${strips} strips the same from both, ${none} lines with no ECG in either; the whole report ${a.length} bytes, what is kept ${b.length} bytes (${wb.length} pieces of ${wa.length})`);
