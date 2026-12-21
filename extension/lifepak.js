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
      const o = r.at, e = { tag: r.tag, index: u16(o), time: `${u16(o + 2)}-${two(d[o + 4])}-${two(d[o + 5])}T${two(d[o + 6])}:${two(d[o + 7])}:${two(d[o + 8])}`, at: o + 18, end: o + r.len };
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
      const row = { time: e.time, kind: 'Vital Signs', hr: null, spo2: null, pulse: null, bp: null };
      for (const t of tlvs(e.at, e.end)) {
        if (t.tag === 0x01 && t.len >= 3) row.hr = val(t.at, t.at + 2);
        else if (t.tag === 0x02 && t.len >= 5) { row.spo2 = val(t.at, t.at + 4); row.pulse = val(t.at + 2, t.at + 4); }
        else if (t.tag === 0xfc && t.len >= 2) { const ref = u16(t.at); if (nibpAt.has(ref)) { row.bp = nibpAt.get(ref); row.kind = 'NIBP'; } else if (firstRhythm.has(ref)) row.kind = 'Initial Rhythm'; }
      }
      rows.push(row);
    }
    return { ok: true, start, stop, rows, blockLen };
  }
  root.ESOSAVE_LIFEPAK = { decodeVitals };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.ESOSAVE_LIFEPAK;
})(typeof globalThis !== 'undefined' ? globalThis : this);
