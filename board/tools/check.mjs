// node board/tools/check.mjs [file]   reads a transmission and prints its vitals; with no file, checks the made-up sample
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';
import { decodeVitals } from './lifepak.mjs';
import { collector, crc32, pull, UUIDS } from './link.mjs';
const file = process.argv[2], r = decodeVitals(readFileSync(file || join(dirname(fileURLToPath(import.meta.url)), 'sample.bin')));
const line = (x) => `${x.time.slice(11)}  ${x.kind.padEnd(14)} HR ${String(x.hr ?? '---').padStart(3)}  SpO2 ${String(x.spo2 ?? '---').padStart(3)}/${String(x.pulse ?? '---').padStart(3)}  ${x.bp ? `NIBP ${x.bp.sys ?? '--'}/${x.bp.dia ?? '--'} (${x.bp.mean ?? '--'}) ${x.bp.pulse ?? '--'}` : ''}`;
if (!r.ok) { console.log('could not be read:', r.error); process.exit(1); }
console.log(`power on ${r.start}, off ${r.stop}, ${r.rows.length} lines`); for (const x of r.rows) console.log(line(x));
if (!file) {
  assert.equal(r.start, '2026-12-21T09:00:00'); assert.equal(r.stop, '2026-12-21T09:40:00'); assert.equal(r.rows.length, 10);
  { const { tick, ...first } = r.rows[0]; assert.ok(tick > 0, 'a line carries the monitor\'s own clock count'); assert.deepEqual(first, { time: '2026-12-21T09:04:00', kind: 'Vital Signs', hr: null, spo2: 97, pulse: 84, bp: null }, 'no ECG yet: no heart rate'); }
  assert.deepEqual(r.rows[1], { time: '2026-12-21T09:05:30', tick: 165000, kind: 'NIBP', hr: 82, spo2: 97, pulse: 83, bp: { sys: 142, dia: 88, mean: 106, pulse: 82 } });
  assert.deepEqual(r.rows[6].bp, { sys: null, dia: 80, mean: 98, pulse: 74 }, 'a pressure with no systolic');
  assert.deepEqual([r.rows[9].hr, r.rows[9].spo2, r.rows[9].pulse], [72, null, null], 'the probe off: no SpO2');
  assert.equal(decodeVitals(new Uint8Array(10)).ok, false); assert.equal(decodeVitals(new Uint8Array(4000)).ok, false, 'not a transmission');
  console.log('sample: as made');
  // ---- the link: the board's frames (as src/main.cpp makes them, for the room a connection gives) put back together
  const sample = new Uint8Array(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'sample.bin')));
  const frames = (file, mtu) => { const room = Math.min(240, mtu - 6), out = [], le = (v, n) => Array.from({ length: n }, (_, i) => (v >>> (8 * i)) & 255); let n = 0;
    out.push(Uint8Array.from([1, ...le(1, 4), ...le(file.length, 4), ...le(crc32(file), 4)]));
    for (let at = 0; at < file.length; at += room, n++) out.push(Uint8Array.from([2, ...le(n, 2), ...file.slice(at, at + room)]));
    out.push(Uint8Array.from([3, ...le(n, 2)])); return out; };
  const through = (list) => { const c = collector(); let r = null; for (const f of list) { r = c.feed(f); if (r) break; } return r; };
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926, 'the usual crc32');
  for (const mtu of [23, 185, 247]) { const r = through(frames(sample, mtu)); assert.ok(r && r.file && r.file.length === sample.length && r.file.every((b, i) => b === sample[i]), 'whole, at ' + mtu); assert.equal(decodeVitals(r.file).rows.length, 10); }
  { const f = frames(sample, 185); f.splice(3, 1); assert.match(through(f).error, /A piece went missing/); }
  { const f = frames(sample, 185); f[2] = f[2].slice(); f[2][10] ^= 1; assert.match(through(f).error, /does not match what the board sent/); }
  { const f = frames(sample, 185); f.splice(f.length - 2, 1); assert.match(through(f).error, /Only \d+ of 1083 bytes|A piece went missing/); }
  assert.match(through([Uint8Array.from([0x7f, 1])]).error, /holds no transmission/);
  // a stand-in for the browser's own Bluetooth: a board that answers the way the real one does
  const fakeServer = (mtu, opts = {}) => { const subs = new Set(); let asked = 0;
    const ch = { [UUIDS.info]: { readValue: async () => new DataView(new TextEncoder().encode('ESO Save board 0.1.0; files=1; newest=1083 bytes; sample=1').buffer) },
      [UUIDS.data]: { addEventListener: (_, fn) => subs.add(fn), removeEventListener: (_, fn) => subs.delete(fn), startNotifications: async () => {} },
      [UUIDS.ctrl]: { writeValue: async (v) => { if (v[0] !== 1 || opts.silent) return; asked++; setTimeout(() => { for (const f of frames(sample, mtu)) for (const fn of [...subs]) fn({ target: { value: new DataView(f.buffer) } }); }, 5); } } };
    return { asked: () => asked, getPrimaryService: async (u) => { assert.equal(u, UUIDS.svc); return { getCharacteristic: async (c) => ch[c] }; } }; };
  { const s = fakeServer(185), r = await pull(s); assert.match(r.info, /^ESO Save board 0\.1\.0/); assert.equal(r.file.length, 1083); assert.equal(decodeVitals(r.file).rows[1].bp.sys, 142); assert.equal(s.asked(), 1); }
  await assert.rejects(pull(fakeServer(185, { silent: true }), 200), /did not send anything/);
  console.log('link: whole at every size, and a lost or changed piece is refused');
}
