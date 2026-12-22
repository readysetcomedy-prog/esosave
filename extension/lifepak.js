// ESO Save: reads the vitals out of a LIFEPAK 15 transmission, shared by the extension (a global, ESOSAVE_LIFEPAK), the
// board's test page and its checks (a module). The layout is in CLAUDE.md, "Monitor import from the LIFEPAK 15".
// Only the first block's event log (section 923) is read: that is where the monitor's own Vital Signs lines and its NIBP
// readings are, in the vitals-only report and in the full one alike. Nothing is guessed: a value the monitor marked as
// not valid (its "---") comes back as null, and bytes that do not fit the layout end the reading with what was read so far.
(function (root) {
  function decodeVitals(input) {
    const d = input instanceof Uint8Array ? input : new Uint8Array(input);
    const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
    const u16 = (o) => v.getUint16(o, true), u32 = (o) => v.getUint32(o, true);
    if (d.length < 24) return { ok: false, error: 'too short to be a transmission', rows: [] };
    const blockLen = u32(2), tableLen = u32(10);
    if (u16(8) !== 0 || tableLen < 16 || 8 + tableLen > d.length) return { ok: false, error: 'not a transmission: no table of sections', rows: [] };
    let sec = null;
    for (let o = 22; o + 10 <= 8 + tableLen - 2; o += 10) { const id = u16(o), len = u32(o + 2), off = u32(o + 6); if (id === 923 && len >= 16 && off + 1 + len <= d.length) sec = { at: off + 1, len }; }
    if (!sec) return { ok: false, error: 'no event log in it', rows: [], blockLen };
    const end = sec.at + sec.len - 2, two = (n) => String(n).padStart(2, '0');
    // one level of [tag][u16 length][value]
    const tlvs = (from, to) => { const out = []; let o = from; while (o + 3 <= to) { const len = u16(o + 1); if (o + 3 + len > to) break; out.push({ tag: d[o], at: o + 3, len }); o += 3 + len; } return out; };
    const val = (o, okAt) => d[okAt] ? u16(o) : null;
    const events = [];
    for (const r of tlvs(sec.at + 14, end)) {
      if (r.len < 18 || ![0x12, 0x13, 0x14, 0x1a].includes(r.tag)) continue;
      const o = r.at, e = { tag: r.tag, index: u16(o), tick: u32(o + 10), time: `${u16(o + 2)}-${two(d[o + 4])}-${two(d[o + 5])}T${two(d[o + 6])}:${two(d[o + 7])}:${two(d[o + 8])}`, at: o + 18, end: o + r.len };
      if (u16(o + 2) < 2000 || u16(o + 2) > 2100 || d[o + 4] < 1 || d[o + 4] > 12 || d[o + 6] > 23 || d[o + 7] > 59) continue; // not a date: not one of these
      events.push(e);
    }
    const nibpAt = new Map();
    for (const e of events) if (e.tag === 0x1a && e.end - e.at >= 17) { const o = e.at + 1; nibpAt.set(e.index, { sys: val(o, o + 2), dia: val(o + 4, o + 6), mean: val(o + 8, o + 10), pulse: val(o + 12, o + 14) }); }
    const firstRhythm = new Set(events.filter(e => e.tag === 0x13).map(e => e.index));
    const rows = [];
    let start = null, stop = null;
    for (const e of events) {
      if (e.tag === 0x14) { if (d[e.at] === 4 && !start) start = e.time; if (d[e.at] === 3) stop = e.time; continue; }
      if (e.tag !== 0x12) continue;
      const row = { time: e.time, tick: e.tick, kind: 'Vital Signs', hr: null, spo2: null, pulse: null, bp: null };
      for (const t of tlvs(e.at, e.end)) {
        if (t.tag === 0x01 && t.len >= 3) row.hr = val(t.at, t.at + 2);
        else if (t.tag === 0x02 && t.len >= 5) { row.spo2 = val(t.at, t.at + 4); row.pulse = val(t.at + 2, t.at + 4); }
        else if (t.tag === 0xfc && t.len >= 2) { const ref = u16(t.at); if (nibpAt.has(ref)) { row.bp = nibpAt.get(ref); row.kind = 'NIBP'; } else if (firstRhythm.has(ref)) row.kind = 'Initial Rhythm'; }
      }
      rows.push(row);
    }
    return { ok: true, start, stop, rows, blockLen };
  }
  // ---- the waveforms (the full report only: the vitals-only report has none)
  // A transmission is a chain of blocks, each `[u16][u32 its length][u16]` with its own table of sections. In a block that
  // carries waveform:
  //   section 2    the code table the waveform is packed with: 9-byte entries `[bits in all][bits of prefix][1][i16 value]
  //                [u32 code]`. A code as long as its prefix stands for its value; a longer one is the prefix and then the
  //                value itself in the bits that are left (signed). Read from each byte's top bit down.
  //   section 916  how many pieces, then for each its first and last sample number (first pair 3 bytes after the count,
  //                the rest 11 bytes apart). A sample number counts from power-on at the piece's own rate.
  //   section 922  the pieces: `[2 bytes: what it is][u32 rate in thousandths of a hertz][u16 low corner x100][u16 high
  //                corner][01 02 01][u32 length]` and the packed bits. What comes out is the first sample itself and then
  //                each sample's step from the one before.
  // The long code (eight 1s) is NOT what the table says of it (16 more bits). Found by test on a real report, where every
  // piece must come to its 625 samples and end where the next begins: it is followed by 13 bits that give the sample
  // ITSELF, not a step: `100` and the sample in ten bits (0 to 1023), or `10100` and eight bits that are the sample plus
  // 256 (-256 to -1). It is used when a step is too big for eight bits, which is movement more often than heartbeat. The
  // few other forms seen (bigger swings still) are not understood: the trace holds its level there and the piece is
  // marked rough. A piece starts from its own first sample, so nothing wrong lasts past its five seconds.
  // What it is: 10 13 is the ECG (lead II on the one monitor seen), 01 00 the SpO2 wave. The ECG runs the whole call at 125 a
  // second (1-30 Hz, as the monitor shows it), in pieces of five seconds; "Initial Rhythm" also has eight seconds at 500.
  // Each piece is found without unpacking it: `read()` does that, for the pieces that are wanted.
  function waves(input) {
    const d = input instanceof Uint8Array ? input : new Uint8Array(input);
    const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
    const u16 = (o) => v.getUint16(o, true), u32 = (o) => v.getUint32(o, true);
    const out = [];
    for (let b = 0; b + 24 <= d.length;) {
      const blockLen = u32(b + 2), tableLen = u32(b + 10);
      if (blockLen < 24 || b + blockLen > d.length || tableLen < 16 || 8 + tableLen > blockLen) break;
      const sec = {};
      for (let o = b + 22; o + 10 <= b + 8 + tableLen - 2; o += 10) { const len = u32(o + 2), off = u32(o + 6); if (len >= 16 && off + 1 + len <= blockLen) sec[u16(o)] = { at: b + off + 1, len }; }
      const tbl = sec[2], idx = sec[916], wav = sec[922];
      if (tbl && wav && wav.len > 33) {
        const codes = new Map();
        for (let o = tbl.at + 14; o + 9 <= tbl.at + tbl.len - 2; o += 9) { if (!d[o]) break; codes.set(d[o + 1] * 0x100000000 + u32(o + 5), { bits: d[o], value: v.getInt16(o + 3, true) }); }
        const spans = [];
        if (idx && idx.len > 16) { const n = d[idx.at + 14]; for (let i = 0; i < n; i++) { const o = idx.at + 17 + 11 * i; if (o + 8 > idx.at + idx.len - 2) break; spans.push([u32(o), u32(o + 4)]); } }
        let i = 0;
        for (let o = wav.at + 14; o + 17 <= wav.at + wav.len - 2; i++) {
          const len = u32(o + 13), from = o + 17;
          if (from + len > wav.at + wav.len - 2 || d[o + 10] !== 1 || d[o + 11] !== 2) break;
          const rate = u32(o + 2) / 1000, span = spans[i];
          if (span && rate > 0) out.push({
            kind: d[o] === 0x10 ? 'ecg' : d[o] === 0x01 && d[o + 1] === 0x00 ? 'spo2' : 'other', lead: d[o] === 0x10 && d[o + 1] === 0x13 ? 'II' : '', what: [d[o], d[o + 1]],
            rate, low: u16(o + 6) / 100, high: u16(o + 8), first: span[0], last: span[1], from: span[0] / rate, to: (span[1] + 1) / rate,   // seconds since power-on
            read: () => unpack(d, from, len, codes, span[1] - span[0] + 1),
          });
          o = from + len;
        }
      }
      b += blockLen;
    }
    return out;
  }
  function unpack(d, from, len, codes, want) {
    const out = []; let p = from * 8, rough = false; const end = (from + len) * 8;
    const bit = () => { const x = (d[p >> 3] >> (7 - (p & 7))) & 1; p++; return x; };
    const bits = (k) => { let x = 0; for (let j = 0; j < k; j++) x = x * 2 + bit(); return x; };
    let level = 0;
    while (out.length < want) {
      let code = 0, n = 0, hit = null;
      while (n < 16 && p < end && !hit) { code = code * 2 + bit(); n++; hit = codes.get(n * 0x100000000 + code); }
      if (!hit) break;                                   // the bits ran out, or a code the table does not have
      const more = hit.bits - n;
      if (more === 16) {                                 // the long code: the sample itself, in 13 bits
        if (p + 13 > end) break;
        const r = bits(13);
        if (r >> 10 === 0b100) level = r & 0x3ff; else if (r >> 8 === 0b10100) level = (r & 0xff) - 256; else rough = true;
      } else if (more > 0) { if (p + more > end) break; let x = bits(more); if (x >= 2 ** (more - 1)) x -= 2 ** more; level = out.length ? level + x : x; }
      else level = out.length ? level + hit.value : hit.value;
      out.push(level);
    }
    if (out.length < want) rough = true;
    return { samples: out, rough };
  }
  // The ECG between two moments (seconds since power-on), from the pieces that run the whole call (the slowest rate there is):
  // { rate, lead, from, samples, rough } with a gap, if there is one, filled with nulls. Null when the transmission has no ECG there.
  function ecgBetween(list, from, to) {
    const ecg = list.filter(w => w.kind === 'ecg'); if (!ecg.length) return null;
    const rate = Math.min(...ecg.map(w => w.rate)), pieces = ecg.filter(w => w.rate === rate && w.to > from && w.from < to).sort((a, b) => a.first - b.first);
    if (!pieces.length) return null;
    const a = Math.round(from * rate), b = Math.round(to * rate), samples = new Array(b - a).fill(null); let rough = false;
    for (const w of pieces) { const x = w.read(); rough = rough || x.rough; for (let i = 0; i < x.samples.length; i++) { const at = w.first + i - a; if (at >= 0 && at < samples.length) samples[at] = x.samples[i]; } }
    if (!samples.some(x => x !== null)) return null;
    return { rate, lead: pieces[0].lead, from: a / rate, samples, rough };
  }
  root.ESOSAVE_LIFEPAK = { decodeVitals, waves, ecgBetween };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.ESOSAVE_LIFEPAK;
})(typeof globalThis !== 'undefined' ? globalThis : this);
