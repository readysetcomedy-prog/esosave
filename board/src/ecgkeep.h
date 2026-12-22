// What of a whole report the board keeps for its ECG, picked out AS IT COMES IN, in memory.
//
// Why (the real monitor, 2026-12-22, board 0.4.0): kept whole, a report was written to the flash while the monitor was
// still sending, and the receive crawled (3 percent in ten minutes). A report is hundreds of kilobytes, far more than
// the board's memory, but nearly all of it is ECG nobody asked for: ESO Save draws ten seconds at each blood pressure.
// So nothing is written while the monitor sends. The report goes past, block by block; the lines with a blood pressure
// are known from its first block; and only the five-second pieces of lead II that touch one of them (six seconds
// either side) are kept, a few hundred bytes each. When the report has ended they are put together as ONE block in the
// monitor's own layout (extension/lifepak.js reads it like any other), to follow the first block in what is handed on.
//
// Plain C++ with no board in it: run on a computer against real reports by tools/ecgkeep_host.cpp.
#pragma once
#include <stdint.h>
#include <stddef.h>
#include <string.h>

class EcgKeep {
 public:
  // `store`: where the kept pieces go (each: its first and last sample number, then the piece as the monitor packed it)
  void begin(uint8_t *storeAt, size_t room, uint32_t fileAt) {
    store = storeAt; cap = room; used = 0; count = 0; wins = 0; lastWant = 0; beyond = false; dead = false;
    blkAt = fileAt; at = fileAt; st = B_HEAD; headN = 0; tmplN = 0; sec2N = 0;
  }
  // The lines wanted, out of the first block's event log: every blood pressure reading (tag 1a) and every Vital Signs
  // line that points at one (tag 12 carrying fc), by the monitor's own clock count (500 a second).
  void windows(const uint8_t *b, size_t len) {
    if (len < 24) return;
    const uint32_t table = u32(b + 10); if (table < 16 || 8 + (size_t)table > len) return;
    size_t secAt = 0, secLen = 0;
    for (size_t o = 22; o + 10 <= 8 + table - 2; o += 10) if (u16(b + o) == 923) { secLen = u32(b + o + 2); secAt = u32(b + o + 6) + 1; }
    if (secLen < 16 || secAt + secLen > len) return;
    for (size_t o = secAt + 14; o + 3 <= secAt + secLen - 2;) {
      const size_t l = u16(b + o + 1); if (o + 3 + l > secAt + secLen - 2) break;
      const uint8_t *v = b + o + 3;
      if (l >= 18) {
        bool want = b[o] == 0x1a;
        if (b[o] == 0x12) for (size_t q = 18; q + 3 <= l;) { const size_t tl = u16(v + q + 1); if (q + 3 + tl > l) break; if (v[q] == 0xfc) want = true; q += 3 + tl; }
        if (want && wins < MAXW) { win[wins++] = u32(v + 10); if (u32(v + 10) > lastWant) lastWant = u32(v + 10); }
      }
      o += 3 + l;
    }
    if (!wins) beyond = true;                        // no blood pressure in the call: no ECG is wanted at all
  }
  // the report's bytes, in order, from where begin() was told the next block starts
  void feed(uint32_t fileAt, const uint8_t *p, size_t n) {
    if (dead || fileAt != at) return;
    for (size_t i = 0; i < n; i++) one(p[i]);
  }
  bool past() const { return beyond || dead; }       // nothing further on is wanted: the rest of the report can be passed over
  int pieces() const { return count; }
  size_t bytes() const { return used; }
  // The kept pieces as one block, handed to `write` a part at a time; false if there is nothing, or a write failed.
  template <typename W> bool finish(W write) {
    if (!count || !tmplN || !sec2N) return false;
    const uint32_t table = u32(tmpl + 10), headLen = 8 + table;
    const uint32_t l916 = 14 + 3 + 11 * (uint32_t)count + 2; uint32_t body = 0;
    { size_t o = 0; for (int k = 0; k < count; k++) { const uint32_t len = 17 + u32(store + o + 8 + 13); body += len; o += 8 + len; } }
    const uint32_t l922 = 14 + body + 2, p2 = headLen, p916 = p2 + (uint32_t)sec2N, p922 = p916 + l916, blockLen = p922 + l922;
    uint8_t t[sizeof(tmpl)]; memcpy(t, tmpl, headLen); put32(t + 2, blockLen);
    for (size_t o = 22; o + 10 <= 8 + table - 2; o += 10) {
      const uint16_t id = u16(t + o); if (o == 22 && id == 0) continue;            // the table's own line
      uint32_t len = 0, off = 0;
      if (id == 2) { len = (uint32_t)sec2N; off = p2 - 1; } else if (id == 916) { len = l916; off = p916 - 1; } else if (id == 922) { len = l922; off = p922 - 1; }
      put32(t + o + 2, len); put32(t + o + 6, off);
    }
    if (!write(t, headLen) || !write(sec2, sec2N)) return false;
    uint8_t h[14] = { 0x94, 0x03, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0 }; put32(h + 2, l916); if (!write(h, 14)) return false;
    { uint8_t c[3] = { (uint8_t)count, 2, 1 }; if (!write(c, 3)) return false; }
    { size_t o = 0; for (int k = 0; k < count; k++) { uint8_t e[11]; memcpy(e, store + o, 8); e[8] = 2; e[9] = 1; e[10] = (uint8_t)(k + 1); if (!write(e, 11)) return false; o += 8 + 17 + u32(store + o + 8 + 13); } }
    const uint8_t zero[2] = { 0, 0 }; if (!write(zero, 2)) return false;
    h[0] = 0x9a; put32(h + 2, l922); if (!write(h, 14)) return false;
    { size_t o = 0; for (int k = 0; k < count; k++) { const uint32_t len = 17 + u32(store + o + 8 + 13); if (!write(store + o + 8, len)) return false; o += 8 + len; } }
    return write(zero, 2);
  }

 private:
  enum { MAXW = 48, MAXP = 250, W = 3000 };          // six seconds either side, in clock counts
  enum State { B_HEAD, B_TABLE, B_UPTO, B_PHEAD, B_PBODY, B_SKIP };
  uint8_t *store = nullptr; size_t cap = 0, used = 0; int count = 0;
  uint32_t win[MAXW]; int wins = 0; uint32_t lastWant = 0; bool beyond = false, dead = false;
  uint32_t blkAt = 0, at = 0, blkLen = 0, table = 0; State st = B_HEAD;
  uint8_t head[2304]; size_t headN = 0;
  uint32_t s2 = 0, s2len = 0, s916 = 0, s916len = 0, s922 = 0, s922len = 0, secEnd = 0;
  int pieceI = 0, pieceN = 0; uint8_t ph[17]; int phN = 0; uint32_t bodyLeft = 0; bool keeping = false; size_t usedAt = 0;
  uint8_t tmpl[320]; size_t tmplN = 0; uint8_t sec2[320]; size_t sec2N = 0;

  static uint16_t u16(const uint8_t *b) { return (uint16_t)(b[0] | (b[1] << 8)); }
  static uint32_t u32(const uint8_t *b) { return (uint32_t)b[0] | ((uint32_t)b[1] << 8) | ((uint32_t)b[2] << 16) | ((uint32_t)b[3] << 24); }
  static void put32(uint8_t *b, uint32_t v) { b[0] = (uint8_t)v; b[1] = (uint8_t)(v >> 8); b[2] = (uint8_t)(v >> 16); b[3] = (uint8_t)(v >> 24); }

  void one(uint8_t b) {
    const uint32_t o = at - blkAt;                   // where in the block this byte is
    at++;
    switch (st) {
      case B_HEAD:
        head[headN++] = b;
        if (headN == 22) {
          blkLen = u32(head + 2); table = u32(head + 10);
          if (blkLen < 24) { dead = true; return; }                                   // not a block: where the next one starts cannot be known
          st = (table >= 16 && 8 + table <= blkLen && 8 + (size_t)table <= sizeof(tmpl)) ? B_TABLE : B_SKIP;
        }
        break;
      case B_TABLE:
        head[headN++] = b;
        if (headN == 8 + table) {
          s2 = s916 = s922 = 0; s2len = s916len = s922len = 0;
          for (size_t q = 22; q + 10 <= 8 + table - 2; q += 10) {
            const uint16_t id = u16(head + q); const uint32_t len = u32(head + q + 2), off = u32(head + q + 6) + 1;
            if (len < 16 || off + len > blkLen) continue;
            if (id == 2) { s2 = off; s2len = len; } else if (id == 916) { s916 = off; s916len = len; } else if (id == 922) { s922 = off; s922len = len; }
          }
          // the code table and the index have to come before the waveform, and fit, for the pieces to be judged as they pass
          const bool ok = s2 && s916 && s922 && s922len > 33 && s2 + s2len <= s922 && s916 + s916len <= s922 && (size_t)s922 + 14 <= sizeof(head) && s2len <= sizeof(sec2) && s2 >= headN && s916 >= headN;
          st = ok ? B_UPTO : B_SKIP;
        }
        break;
      case B_UPTO:
        head[headN++] = b;
        if (headN == s922 + 14) {
          pieceN = head[s916 + 14]; if ((uint32_t)(17 + 11 * pieceN) > s916len) pieceN = (int)((s916len - 17) / 11);
          if (!tmplN) { tmplN = 8 + table; memcpy(tmpl, head, tmplN); }
          if (!sec2N) { sec2N = s2len; memcpy(sec2, head + s2, sec2N); }
          pieceI = 0; phN = 0; secEnd = s922 + s922len - 2; st = B_PHEAD;
        }
        break;
      case B_PHEAD:
        if (pieceI >= pieceN || o + 17 > secEnd + (uint32_t)phN) { st = B_SKIP; break; }
        ph[phN++] = b;
        if (phN == 17) {
          const uint32_t len = u32(ph + 13), rate = u32(ph + 2);
          if (ph[10] != 1 || ph[11] != 2 || o + 1 + len > secEnd) { st = B_SKIP; break; }
          const uint8_t *sp = head + s916 + 17 + 11 * pieceI; const uint32_t first = u32(sp), last = u32(sp + 4);
          keeping = false;
          if (ph[0] == 0x10 && rate == 125000) {                                      // lead II as it runs the whole call: 125 a second is 4 clock counts a sample
            const uint64_t from = (uint64_t)first * 4, to = ((uint64_t)last + 1) * 4;
            if (wins && from > (uint64_t)lastWant + W) beyond = true;                 // past the last line wanted
            for (int k = 0; k < wins && !keeping; k++) if (from < (uint64_t)win[k] + W && to + W > (uint64_t)win[k]) keeping = true;
            if (keeping && (count >= MAXP || used + 8 + 17 + (size_t)len > cap)) keeping = false;   // no more room: what is kept so far stays
          }
          usedAt = used;
          if (keeping) { put32(store + used, first); put32(store + used + 4, last); memcpy(store + used + 8, ph, 17); used += 25; }
          bodyLeft = len; st = B_PBODY;
          if (!len) pieceDone();
        }
        break;
      case B_PBODY:
        if (keeping) store[used++] = b;
        if (--bodyLeft == 0) pieceDone();
        break;
      case B_SKIP: break;
    }
    if (o + 1 == blkLen && st != B_HEAD) nextBlock(); else if (st == B_HEAD && headN >= 22 && o + 1 == blkLen) nextBlock();
  }
  void pieceDone() { if (keeping) count++; keeping = false; pieceI++; phN = 0; st = B_PHEAD; }
  void nextBlock() { if (st == B_PBODY && keeping) used = usedAt; blkAt += blkLen; st = B_HEAD; headN = 0; keeping = false; }
};

// A report as it arrives, from its first byte: the first block into the holding area (it is the vitals, and is kept by
// itself as it always was), and everything after it past the picker, which keeps its pieces in the room left behind the
// first block. Pieces arrive in order, a thousand bytes or so at a time.
class EcgIntake {
 public:
  EcgKeep keep; uint32_t len = 0, first = 0; bool picking = false;   // bytes of the first block held; its length once known; the picker is running
  void begin(uint8_t *holding, size_t room) { buf = holding; cap = room; len = 0; first = 0; picking = false; }
  void data(uint32_t at, const uint8_t *p, size_t n) {
    while (n) {
      if (!first) {                                    // the first bytes: how long the first block is
        const size_t take = at < cap ? (n < cap - at ? n : cap - at) : 0; if (!take) return;
        memcpy(buf + at, p, take); if (at + take > len) len = (uint32_t)(at + take);
        if (len < 6) return;
        const uint32_t block = (uint32_t)buf[2] | ((uint32_t)buf[3] << 8) | ((uint32_t)buf[4] << 16) | ((uint32_t)buf[5] << 24);
        if (block < 24 || block > cap) return;         // not a transmission as known: heard out, nothing picked (and this is asked again each time, harmlessly)
        first = block;
        if (len <= first) return;
        // this piece ran on past the first block: what is past it goes to the picker, from a copy (the picker writes where it lies)
        uint8_t over[1100]; size_t extra = len - first; if (extra > sizeof(over)) extra = sizeof(over);
        memcpy(over, buf + first, extra); len = first; start(); keep.feed(first, over, extra);
        return;
      }
      if (at < first) { const size_t take = first - at < n ? first - at : n; memcpy(buf + at, p, take); if (at + take > len) len = (uint32_t)(at + take); at += (uint32_t)take; p += take; n -= take; if (len >= first && !picking) start(); continue; }
      if (!picking) start();
      keep.feed(at, p, n); return;
    }
  }
  bool past() const { return picking && keep.past(); }
 private:
  uint8_t *buf = nullptr; size_t cap = 0;
  void start() { keep.begin(buf + first, cap - first, first); keep.windows(buf, first); picking = true; }
};

