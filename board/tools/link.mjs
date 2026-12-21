// The tablet's side of the link to the ESO Save board (the board's side, and the frames, are in src/main.cpp).
export const UUIDS = { svc: '7e5a0001-0947-411f-9225-84a1af6b1f7c', info: '7e5a0002-0947-411f-9225-84a1af6b1f7c', ctrl: '7e5a0003-0947-411f-9225-84a1af6b1f7c', data: '7e5a0004-0947-411f-9225-84a1af6b1f7c' };
export function crc32(u8) {
  let c = 0xffffffff;
  for (let i = 0; i < u8.length; i++) { c ^= u8[i]; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
  return (~c) >>> 0;
}
// Takes the board's frames one at a time and puts the transmission back together. feed() answers nothing until it is
// over, then { file } or { error }: a piece out of turn, a size or a check that does not match, is an error, never a guess.
export function collector() {
  let head = null, parts = [], got = 0, next = 0;
  const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  return {
    feed(b) {
      if (!b || !b.length) return null;
      if (b[0] === 0x7f) return { error: b[1] === 1 ? 'The board holds no transmission.' : 'The board could not send it.' };
      if (b[0] === 0x01 && b.length >= 13) { head = { id: u32(b, 1), size: u32(b, 5), crc: u32(b, 9) }; parts = []; got = 0; next = 0; return null; }
      if (!head) return null; // a piece of something whose start was not heard: waited out
      if (b[0] === 0x02 && b.length >= 3) {
        const n = b[1] | (b[2] << 8);
        if (n !== next) return { error: `A piece went missing on the way (piece ${next} of the transmission). Try again.` };
        next++; parts.push(b.slice(3)); got += b.length - 3; return null;
      }
      if (b[0] === 0x03 && b.length >= 3) {
        const file = new Uint8Array(got); let o = 0; for (const p of parts) { file.set(p, o); o += p.length; }
        if ((b[1] | (b[2] << 8)) !== next || got !== head.size) return { error: `Only ${got} of ${head.size} bytes came across. Try again.` };
        if (crc32(file) !== head.crc) return { error: 'What came across does not match what the board sent. Try again.' };
        return { file, id: head.id };
      }
      return null;
    },
  };
}
// Asks a connected board (a Web Bluetooth GATT server) for its newest transmission. Answers { info, file, id }.
export async function pull(server, wait = 20000) {
  const svc = await server.getPrimaryService(UUIDS.svc);
  const info = new TextDecoder().decode(await (await svc.getCharacteristic(UUIDS.info)).readValue());
  const data = await svc.getCharacteristic(UUIDS.data), ctrl = await svc.getCharacteristic(UUIDS.ctrl), c = collector();
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { data.removeEventListener('characteristicvaluechanged', on); reject(new Error('The board did not send anything.')); }, wait);
    const on = (e) => { const v = e.target.value, r = c.feed(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)); if (!r) return; clearTimeout(t); data.removeEventListener('characteristicvaluechanged', on); if (r.error) reject(new Error(r.error)); else resolve({ info, ...r }); };
    data.addEventListener('characteristicvaluechanged', on);
    data.startNotifications().then(() => ctrl.writeValue(new Uint8Array([0x01]))).catch((e) => { clearTimeout(t); reject(e); });
  });
}
