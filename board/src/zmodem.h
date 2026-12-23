// The receiving side of ZMODEM, as much of it as taking one file needs. Plain C++, no Arduino in it, so the same code
// runs on the board and, for its checks, on a computer against a real sender (tools/zrx_host.cpp with lrzsz's sz).
//
// How it is used: feed() every byte that arrives, tick() now and then with the clock; what is to go back to the
// sender is handed to `send`, the file's bytes to `data` as they come (with where in the file they belong), and
// `done` says how the session ended. Both checks are understood (16 and 32 bit), and every way a sender ends a
// piece. A piece that fails its check is asked for again from where the file stands, which is all the error
// recovery ZMODEM has.
//
// `wantOnly`: the monitor's full report is hundreds of kilobytes of waveforms after a few kilobytes of vitals. With
// wantOnly set, once that many bytes are in, the sender is told to carry on from the END of the file (ZRPOS at its
// size: the same request a receiver makes to resume a broken transfer), so it finishes at once and calls the
// transfer a success. A sender that gives no size is simply heard out.
#pragma once
#include <stdint.h>
#include <stddef.h>
#include <string.h>

class ZReceiver {
 public:
  typedef void (*SendFn)(const uint8_t *, size_t, void *);
  typedef void (*DataFn)(uint32_t at, const uint8_t *, size_t, void *);
  typedef void (*FileFn)(const char *name, uint32_t size, void *);
  typedef void (*DoneFn)(bool ok, const char *why, void *);

  SendFn send = nullptr; DataFn data = nullptr; FileFn file = nullptr; DoneFn done = nullptr; void *ctx = nullptr;
  uint32_t wantOnly = 0;            // 0: the whole file

  // a sender has connected: say we are ready, and keep saying so until it starts
  void begin(uint32_t now) { reset(); active = true; clock = lastRx = lastTx = now; started = now; bad = asked = 0; sendRinit(); }
  bool busy() const { return active; }
  uint32_t got() const { return received; }       // bytes of the file taken so far
  uint32_t size() const { return fileSize; }      // what the sender said its size is (0: not said)
  bool inFile() const { return haveFile; }
  uint32_t bad = 0, asked = 0;                    // pieces that failed their check, and times the sender was asked to send again

  void feed(uint8_t c, uint32_t now) {
    if (!active) return;
    clock = lastRx = now;
    // five CANs in a row, at any time: the sender gave up
    if (c == 0x18) { if (++cans >= 5) { finish(false, "The sender stopped the transfer."); return; } } else cans = 0;
    switch (st) {
      case S_IDLE: idle(c); break;
      case S_HEX: hexByte(c); break;
      case S_BIN: binByte(c); break;
      case S_DATA: dataByte(c); break;
      case S_OO: if (c == 'O' && ++oo >= 2) finish(true, ""); break;
    }
  }

  // Patience. Twice the real monitor has taught this (2026-12-22, 2026-12-23):
  //  - Before a file, a sender is told we are ready every ten seconds, as every ZMODEM receiver does (every three, as this
  //    first did, piles requests up in a sender that is slow to start).
  //  - INSIDE a file, a silence is NOT answered with "send again from here" for a long time. The monitor sends the vitals
  //    (the first block, about 5 KB), then falls silent while it gets the rest of the report ready. Asked to send again
  //    after ten seconds of that, it starts over, falls silent again, is asked again, and so on for ever: the count
  //    stood at the first block while the monitor "kept trying". So a silence in a file is waited out for `patience`
  //    (a minute and a half), and asked about only then, and only three times. A piece that fails its check is still
  //    asked for at once: that is not silence.
  //  - Once the sender has been sent to the end of its file (`wantOnly`), there is nothing more we want from it: if it
  //    says nothing for fifteen seconds, or has not finished within a minute, the transfer is taken as done.
  uint32_t patience = 90000;
  void tick(uint32_t now) {
    if (!active) return;
    clock = now;
    if (st == S_OO && now - lastRx > 1500) { finish(true, ""); return; }        // the "OO" is a courtesy: not every sender sends it
    if (skipping) { if (now - lastRx > 15000 || now - skippedAt > 60000) finish(true, ""); return; }
    const uint32_t wait = haveFile ? patience : 10000;
    if (now - lastRx < wait || now - lastTx < wait) return;
    if (++retries > (haveFile ? 3 : 6)) { finish(false, haveFile ? "The sender went quiet." : "The sender did not answer."); return; }
    if (!haveFile) sendRinit();
    else { st = S_IDLE; bn = 0; tail = 0; esc = false; asked++; sendPos(ZRPOS, expect); }   // it will start again with a header: be ready for one
  }
  // for the screen, to see from outside how a receive stands: how a piece last ended (h i j k, as the sender marks it),
  // the last header's kind, and how long since anything came
  char lastEnd = '-'; int lastHdr = -1;
  uint32_t quiet(uint32_t now) const { return active ? now - lastRx : 0; }

 private:
  enum { ZPAD = '*', ZDLE = 0x18, ZBIN = 'A', ZHEX = 'B', ZBIN32 = 'C' };
  enum { ZRQINIT = 0, ZRINIT = 1, ZSINIT = 2, ZACK = 3, ZFILE = 4, ZSKIP = 5, ZNAK = 6, ZABORT = 7, ZFIN = 8, ZRPOS = 9, ZDATA = 10, ZEOF = 11, ZFERR = 12, ZCAN = 16 };
  enum { ZCRCE = 'h', ZCRCG = 'i', ZCRCQ = 'j', ZCRCW = 'k' };
  enum State { S_IDLE, S_HEX, S_BIN, S_DATA, S_OO };

  bool active = false; State st = S_IDLE;
  uint32_t lastRx = 0, lastTx = 0, started = 0, clock = 0; int retries = 0, cans = 0, oo = 0;
  // looking for a header
  int pads = 0; bool sawDle = false;
  // a header being read
  uint8_t hb[16]; int hn = 0, hwant = 0; bool crc32hdr = false, esc = false; uint8_t hexHi = 0; bool hexHalf = false;
  // a piece of data being read
  uint8_t buf[1100]; size_t bn = 0; bool dataCrc32 = false; int tail = 0, tailWant = 0; uint8_t endType = 0; uint8_t crcb[4];
  int frame = 0;                    // which frame the data belongs to (ZFILE, ZSINIT or ZDATA)
  int eol = 0;                      // what is left of a hex header's line end, to be passed over
  // the file
  bool haveFile = false, skipping = false; uint32_t fileSize = 0, received = 0, expect = 0, skippedAt = 0, lastDataAt = 0xffffffff;

  void reset() { st = S_IDLE; retries = cans = oo = pads = hn = eol = 0; sawDle = hexHalf = esc = false; bn = 0; tail = 0; haveFile = skipping = false; fileSize = received = expect = 0; frame = 0; lastDataAt = 0xffffffff; lastEnd = '-'; lastHdr = -1; }
  void finish(bool ok, const char *why) { active = false; if (done) done(ok, why, ctx); }

  // ---- the two checks
  static uint16_t crc16(const uint8_t *p, size_t n, uint16_t c = 0) {
    for (size_t i = 0; i < n; i++) { c ^= (uint16_t)p[i] << 8; for (int k = 0; k < 8; k++) c = (c & 0x8000) ? (uint16_t)((c << 1) ^ 0x1021) : (uint16_t)(c << 1); }
    return c;
  }
  static uint32_t crc32(const uint8_t *p, size_t n, uint32_t c = 0xffffffff) {
    for (size_t i = 0; i < n; i++) { c ^= p[i]; for (int k = 0; k < 8; k++) c = (c >> 1) ^ (0xedb88320u & (0u - (c & 1u))); }
    return c;
  }

  // ---- what we say: always a hex header
  void hexHeader(uint8_t type, const uint8_t h[4]) {
    static const char D[] = "0123456789abcdef";
    uint8_t raw[5] = { type, h[0], h[1], h[2], h[3] }; uint16_t c = crc16(raw, 5);
#ifdef ZRX_TRACE
    fprintf(stderr, "  -> type %d  %02x %02x %02x %02x\n", type, h[0], h[1], h[2], h[3]);
#endif
    uint8_t out[24]; size_t n = 0;
    out[n++] = ZPAD; out[n++] = ZPAD; out[n++] = ZDLE; out[n++] = ZHEX;
    for (int i = 0; i < 5; i++) { out[n++] = D[raw[i] >> 4]; out[n++] = D[raw[i] & 15]; }
    out[n++] = D[(c >> 12) & 15]; out[n++] = D[(c >> 8) & 15]; out[n++] = D[(c >> 4) & 15]; out[n++] = D[c & 15];
    out[n++] = '\r'; out[n++] = '\n';
    if (type != ZFIN && type != ZACK) out[n++] = 0x11;   // XON, as every ZMODEM does after a header
    lastTx = clock;
    if (send) send(out, n, ctx);
  }
  void sendRinit() { const uint8_t h[4] = { 0, 0, 0, 0x01 | 0x02 | 0x20 }; hexHeader(ZRINIT, h); }   // full duplex, may write while receiving, 32-bit check understood
  void sendPos(uint8_t type, uint32_t pos) { const uint8_t h[4] = { (uint8_t)pos, (uint8_t)(pos >> 8), (uint8_t)(pos >> 16), (uint8_t)(pos >> 24) }; hexHeader(type, h); }

  // ---- finding a header: ZPAD (one or more), ZDLE, then which kind
  void idle(uint8_t c) {
    if (c == ZPAD) { pads++; sawDle = false; return; }
    if (pads && c == ZDLE) { sawDle = true; return; }
    if (pads && sawDle) {
      if (c == ZHEX) { st = S_HEX; hn = 0; hexHalf = false; hwant = 7; }
      else if (c == ZBIN) { st = S_BIN; hn = 0; esc = false; crc32hdr = false; hwant = 7; }
      else if (c == ZBIN32) { st = S_BIN; hn = 0; esc = false; crc32hdr = true; hwant = 9; }
    }
    pads = 0; sawDle = false;
  }
  static int hexVal(uint8_t c) { if (c >= '0' && c <= '9') return c - '0'; if (c >= 'a' && c <= 'f') return c - 'a' + 10; if (c >= 'A' && c <= 'F') return c - 'A' + 10; return -1; }
  void hexByte(uint8_t c) {
    int v = hexVal(c & 0x7f); if (v < 0) { st = S_IDLE; return; }
    if (!hexHalf) { hexHi = (uint8_t)v; hexHalf = true; return; }
    hexHalf = false; hb[hn++] = (uint8_t)((hexHi << 4) | v);
    if (hn < hwant) return;
    st = S_IDLE;
    if (crc16(hb, 5) == (uint16_t)((hb[5] << 8) | hb[6])) header(hb[0], hb + 1, false, true); else nak();
  }
  // one byte of ZDLE-escaped stream; answers false while it is only half of an escape, and sets `end` for a piece's end
  bool unescape(uint8_t c, uint8_t &out, uint8_t &end) {
    end = 0;
    if (!esc) {
      if (c == ZDLE) { esc = true; return false; }
      if (c == 0x11 || c == 0x13 || c == 0x91 || c == 0x93) return false;   // flow control put in by the line: not data
      out = c; return true;
    }
    esc = false;
    if (c == ZCRCE || c == ZCRCG || c == ZCRCQ || c == ZCRCW) { end = c; return true; }
    if (c == 'l') { out = 0x7f; return true; }
    if (c == 'm') { out = 0xff; return true; }
    if ((c & 0x60) == 0x40) { out = c ^ 0x40; return true; }
    return false;                                                          // not an escape ZMODEM has: dropped, the check will catch it
  }
  void binByte(uint8_t c) {
    uint8_t v = 0, end = 0; if (!unescape(c, v, end)) return;
    if (end) { st = S_IDLE; return; }
    hb[hn++] = v;
    if (hn < hwant) return;
    st = S_IDLE;
    bool ok = crc32hdr ? (crc32(hb, 5) ^ 0xffffffffu) == ((uint32_t)hb[5] | ((uint32_t)hb[6] << 8) | ((uint32_t)hb[7] << 16) | ((uint32_t)hb[8] << 24))
                       : crc16(hb, 5) == (uint16_t)((hb[5] << 8) | hb[6]);
    if (ok) header(hb[0], hb + 1, crc32hdr, false); else nak();
  }
  void nak() { bad++; if (haveFile) { asked++; sendPos(ZRPOS, expect); } else { const uint8_t h[4] = { 0, 0, 0, 0 }; hexHeader(ZNAK, h); } }
  static uint32_t pos(const uint8_t *h) { return (uint32_t)h[0] | ((uint32_t)h[1] << 8) | ((uint32_t)h[2] << 16) | ((uint32_t)h[3] << 24); }
  // a hex header ends with a carriage return and a line feed, which are not part of the data that follows it
  void startData(int forFrame, bool crc32, bool afterHex) { frame = forFrame; dataCrc32 = crc32; st = S_DATA; bn = 0; tail = 0; esc = false; eol = afterHex ? 2 : 0; }

  // ---- a header has arrived whole
  void header(uint8_t type, const uint8_t *h, bool crc32, bool hex) {
    if (type != ZDATA || pos(h) != lastDataAt) retries = 0;   // the same "here it is again" over and over is not progress
    if (type == ZDATA) lastDataAt = pos(h);
    lastHdr = type;
#ifdef ZRX_TRACE
    fprintf(stderr, "  <- type %d  %02x %02x %02x %02x  %s\n", type, h[0], h[1], h[2], h[3], crc32 ? "crc32" : "crc16");
#endif
    switch (type) {
      case ZRQINIT: sendRinit(); break;
      case ZSINIT: startData(ZSINIT, crc32, hex); break;
      case ZFILE: startData(ZFILE, crc32, hex); break;
      case ZDATA:
        if (!haveFile || pos(h) != expect) { sendPos(ZRPOS, expect); break; }   // not where the file stands: say where it does
        startData(ZDATA, crc32, hex); break;
      case ZEOF:
        if (haveFile && pos(h) == expect) { haveFile = false; sendRinit(); }     // the file is whole: ready for whatever is next
        break;                                                                   // an end for some other place: waited out
      case ZFIN: { const uint8_t z[4] = { 0, 0, 0, 0 }; hexHeader(ZFIN, z); st = S_OO; oo = 0; break; }
      case ZABORT: case ZFERR: case ZCAN: finish(false, "The sender stopped the transfer."); break;
      default: break;                                                            // ZACK, ZNAK and the rest need nothing from a receiver here
    }
  }

  // ---- a piece of data: bytes, then ZDLE and how it ends, then its check
  void dataByte(uint8_t c) {
    uint8_t v = 0, end = 0;
    if (eol) { if (eol == 2 && c == 0x0d) { eol = 1; return; } if ((c & 0x7f) == 0x0a) { eol = 0; return; } eol = 0; }
    if (tail) {                                                                  // the check's own bytes are escaped too
      if (!unescape(c, v, end)) return;
      if (end) { st = S_IDLE; nak(); return; }
      crcb[tailWant - tail] = v;
      if (--tail) return;
      piece();
      return;
    }
    if (!unescape(c, v, end)) return;
    if (end) { endType = end; tailWant = tail = dataCrc32 ? 4 : 2; return; }
    if (bn >= sizeof(buf)) { st = S_IDLE; nak(); return; }                       // longer than any piece may be: lost its way
    buf[bn++] = v;
  }
  void piece() {
    bool ok;
    if (dataCrc32) { uint32_t c = crc32(&endType, 1, crc32(buf, bn)) ^ 0xffffffffu; ok = c == ((uint32_t)crcb[0] | ((uint32_t)crcb[1] << 8) | ((uint32_t)crcb[2] << 16) | ((uint32_t)crcb[3] << 24)); }
    else { uint16_t c = crc16(&endType, 1, crc16(buf, bn)); ok = c == (uint16_t)((crcb[0] << 8) | crcb[1]); }
    const size_t n = bn; bn = 0; tail = 0;
    if (!ok) { st = S_IDLE; nak(); return; }
    if (frame == ZSINIT) { st = S_IDLE; sendPos(ZACK, 1); return; }               // the sender's own settings: heard, nothing needed from them
    if (frame == ZFILE) {
      // the name, a zero, then the size in digits (and things we do not need)
      buf[n < sizeof(buf) ? n : sizeof(buf) - 1] = 0;
      const char *name = (const char *)buf; size_t nl = strlen(name); uint32_t sz = 0;
      for (size_t i = nl + 1; i < n && buf[i] >= '0' && buf[i] <= '9'; i++) sz = sz * 10 + (buf[i] - '0');
      haveFile = true; skipping = false; fileSize = sz; received = 0; expect = 0;
      if (file) file(name, sz, ctx);
      st = S_IDLE; sendPos(ZRPOS, 0);
      return;
    }
    // the file's own bytes
    if (n && !skipping) { if (data) data(received, buf, n, ctx); }
    received += (uint32_t)n; expect += (uint32_t)n;
    if (wantOnly && !skipping && fileSize > wantOnly + 8192 && received >= wantOnly && expect < fileSize) {   // only when there is a lot left: a short file is simply taken whole
      // enough: the sender is sent to the end of its file, where it has nothing left to send but "that is all"
      skipping = true; skippedAt = clock; expect = fileSize; st = S_IDLE; sendPos(ZRPOS, fileSize);
      return;
    }
    lastEnd = (char)endType;
    if (endType == ZCRCG) return;                                                // more follows at once
    if (endType == ZCRCQ) { sendPos(ZACK, expect); return; }                     // more follows, and it wants to hear we are with it
    st = S_IDLE;
    if (endType == ZCRCW) sendPos(ZACK, expect);
  }
};
