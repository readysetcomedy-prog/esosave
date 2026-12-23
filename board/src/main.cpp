// The ESO Save board: it stands between the cardiac monitor and the tablet.
//   The monitor sends its transmission the only way it can: old Bluetooth (a serial port) and ZMODEM, as it did to the
//   owner's laptop. The board takes it (zmodem.h), keeps the first block of it (where the vitals are: the layout is in
//   CLAUDE.md), and tells the sender to carry on from the end of the file, so a full report is over in seconds too.
//   The tablet takes it over new Bluetooth (BLE): Safari has none, so the ESO Save app does (ios-app/modules/esosave-ble).
// Until a transmission has been received, what it hands over is a made-up one (sample_file.h), so the tablet's side can
// be tried with nothing but the board.
//
// What the tablet sees: a device named "ESO Save XXXX" (the last four of its address) with one service:
//   INFO  read     a line of text: the program's version, what it holds, what it is doing
//   CTRL  write    one byte: 0x01 = send the newest transmission
//   DATA  notify   the transmission, in frames:
//                    0x01 [u32 id][u32 size][u32 crc32]     it starts
//                    0x02 [u16 number][bytes]               a piece of it, numbered from 0
//                    0x03 [u16 pieces]                      all of it has gone
//                    0x7f [u8 why]                          it could not be sent (1 = nothing held)
// Numbers are little-endian, as in the monitor's own file. The tablet checks the size and the crc32 and asks again
// if they do not match. Nothing is kept secret on this link yet (no pairing): that comes before any real use.
// Both Bluetooths run on the chip's one stack (Bluedroid): that is why the BLE side is the Arduino BLE library and not
// NimBLE, which cannot run beside old Bluetooth.
#include <Arduino.h>
#include <BluetoothSerial.h>
#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <BLE2902.h>
#include <LittleFS.h>
#include <Preferences.h>
#include "sample_file.h"
#include "zmodem.h"
#include "ecgkeep.h"
#ifdef HAS_DISPLAY
#include <TFT_eSPI.h>
#include <driver/rtc_io.h>
#include <esp_sleep.h>
#include "battery.h"
#endif

#define FW_VERSION "0.4.4"
#define PAIR_PIN "0000"           // for a sender that pairs the old way and asks for a passcode (the monitor may)
#define UUID_SVC  "7e5a0001-0947-411f-9225-84a1af6b1f7c"
#define UUID_INFO "7e5a0002-0947-411f-9225-84a1af6b1f7c"
#define UUID_CTRL "7e5a0003-0947-411f-9225-84a1af6b1f7c"
#define UUID_DATA "7e5a0004-0947-411f-9225-84a1af6b1f7c"
#define KEEP_MAX 32768            // the most of a transmission that is kept: its first block (a few thousand bytes on a real call)
#define NEWEST "/newest.bin"
#define MODE "/mode"              // "1": the tablet has asked for the ECG too. Kept in the file store as well as the settings, because loading a new
                                  // program wipes the settings (the image covers them) but not the file store: 0.4.0 to 0.4.3 forgot the choice at every
                                  // load, went back to vitals only, and stopped after the first block exactly as vitals only is meant to (2026-12-23)
#define WHOLE "/whole.bin"        // the newest transmission's vitals AND the ECG around them, when the tablet has asked for the ECG

static BluetoothSerial SerialBT;
static Preferences prefs;
static ZReceiver zrx;
static BLEServer *server = nullptr;
static BLECharacteristic *chInfo = nullptr, *chData = nullptr;
static volatile bool connected = false, wasConnected = false, sendWanted = false;
static volatile uint16_t connId = 0;
static char deviceName[24];

// what is held (in the flash, so it is still there after the power has been off)
static uint32_t heldId = 0, heldLen = 0; static bool fsOk = false;
// a transmission on its way in
static uint8_t rxBuf[KEEP_MAX]; static uint32_t rxLen = 0, rxKeep = 0; static bool rxOpen = false, monitorWas = false;
static char lastSaid[72] = "";   // how the last receive ended, for the tablet's line of text
static char heldWhen[20] = "";   // when the monitor was switched on for the record that is held ("09/23 18:48"), from the record itself
static uint32_t heldAt = 0;      // millis() when it came in (0: before this power-up)
static volatile bool sending = false;   // it is going to the tablet right now
// The ECG (the owner, 2026-12-22: as a choice made in ESO Save; vitals only stays what happens until the tablet says
// otherwise). The tablet's choice is kept here (`keepAll`). With it on, a transmission is heard out instead of being cut
// short after its first block, and the pieces of ECG around each blood pressure are picked out of it as it passes
// (ecgkeep.h). NOTHING IS WRITTEN TO THE FLASH WHILE THE MONITOR IS SENDING: 0.4.0 wrote the whole report as it came,
// and the real monitor crawled (3 percent in ten minutes). What is kept goes to the flash when the monitor has finished.
static bool keepAll = false; static uint32_t wholeLen = 0, wholeId = 0;      // the vitals-and-ECG file held, and which transmission it is of
static EcgIntake intake; static bool keeping = false, keepSkip = false;
static volatile uint8_t modeWanted = 0; static volatile bool sendAllWanted = false; static volatile int32_t rewindTo = -1; static volatile uint8_t sendPct = 255;
static void batteryWord(char *t, size_t n);   // "70%", "Charging", "Full", "USB"; "none" on a board with no battery to read
static void wholeStop(uint8_t why);
static bool wholeActive();
static uint32_t lastFail = 0;    // millis() of a receive that failed, for the screen

// When the monitor was switched on, out of a transmission's first block: its event log's first "power on" line (the layout is
// in CLAUDE.md). Only to show which call the board is holding; nothing is decided by it here.
static void recordWhen(const uint8_t *d, size_t n, char *out, size_t outLen) {
  out[0] = 0;
  auto u16 = [&](size_t o) { return (uint32_t)d[o] | ((uint32_t)d[o + 1] << 8); };
  auto u32 = [&](size_t o) { return (uint32_t)d[o] | ((uint32_t)d[o + 1] << 8) | ((uint32_t)d[o + 2] << 16) | ((uint32_t)d[o + 3] << 24); };
  if (n < 24) return;
  const uint32_t table = u32(10); if (table < 16 || 8 + table > n) return;
  size_t at = 0, len = 0;
  for (size_t o = 22; o + 10 <= 8 + table - 2; o += 10) if (u16(o) == 923) { len = u32(o + 2); at = u32(o + 6) + 1; }
  if (!len || at + len > n) return;
  for (size_t o = at + 14; o + 3 <= at + len - 2;) {
    const size_t l = u16(o + 1); if (o + 3 + l > at + len) return;
    if (l >= 18 && (d[o] == 0x14 || d[o] == 0x12)) { const uint32_t y = u16(o + 5); if (y >= 2000 && y < 2100) { snprintf(out, outLen, "%02u/%02u %02u:%02u", d[o + 7], d[o + 8], d[o + 9], d[o + 10]); return; } }
    o += 3 + l;
  }
}

static uint32_t crc32(uint32_t c, const uint8_t *p, size_t n) {
  for (size_t i = 0; i < n; i++) { c ^= p[i]; for (int k = 0; k < 8; k++) c = (c >> 1) ^ (0xedb88320 & (0 - (c & 1))); }
  return c;
}
static void put32(uint8_t *b, uint32_t v) { b[0] = v; b[1] = v >> 8; b[2] = v >> 16; b[3] = v >> 24; }

static void setInfo() {
  char line[280], bw[12]; batteryWord(bw, sizeof(bw));
  if (zrx.busy() && zrx.inFile()) snprintf(line, sizeof(line), "ESO Save board %s; receiving %u of %u bytes", FW_VERSION, (unsigned)zrx.got(), (unsigned)zrx.size());
  else if (heldLen) snprintf(line, sizeof(line), "ESO Save board %s; files=1; newest=%u bytes; id=%u; sample=0; free=%u%s%s", FW_VERSION, (unsigned)heldLen, (unsigned)heldId, (unsigned)ESP.getFreeHeap(), lastSaid[0] ? "; " : "", lastSaid);
  else snprintf(line, sizeof(line), "ESO Save board %s; files=1; newest=%u bytes; sample=1; free=%u%s%s", FW_VERSION, (unsigned)SAMPLE_FILE_LEN, (unsigned)ESP.getFreeHeap(), lastSaid[0] ? "; " : "", lastSaid);
  // for the tablet: how the battery stands, whether whole reports are kept, and how much of a whole one is held for the newest
  snprintf(line + strlen(line), sizeof(line) - strlen(line), "; battery=%s; keep=%s; whole=%u", bw, keepAll ? "all" : "first", (unsigned)(wholeLen && wholeId == heldId ? wholeLen : 0));
  if (chInfo) chInfo->setValue((uint8_t *)line, strlen(line));
}

// ---- the monitor's side: old Bluetooth, ZMODEM
// What arrives is taken straight from the radio into a holding area of our own. The Bluetooth library's own holds 512
// bytes and throws away what does not fit, without a word: a vitals report is 4,400 bytes and comes in a burst, so any
// moment the board was busy (drawing the screen) lost a piece of it, and the monitor had to be asked again and again
// (the first real monitor, 2026-12-22: two minutes to reach 45 percent, then nothing).
#define RING 16384                // a power of two
static uint8_t ring[RING]; static volatile uint32_t ringIn = 0, ringOut = 0, ringLost = 0;
static void btData(const uint8_t *d, size_t n) {
  for (size_t i = 0; i < n; i++) { if (ringIn - ringOut >= RING) { ringLost += n - i; return; } ring[ringIn & (RING - 1)] = d[i]; ringIn = ringIn + 1; }
}
static char lastNumbers[48] = "";   // the last failed receive in numbers, for the screen
static void zSend(const uint8_t *p, size_t n, void *) { SerialBT.write(p, n); }
static void zFile(const char *name, uint32_t size, void *) {
  rxLen = 0; rxKeep = 0; rxOpen = true; ringLost = 0; keeping = keepAll; keepSkip = false; intake.begin(rxBuf, KEEP_MAX);
  Serial.printf("receiving \"%s\", %u bytes%s\n", name, (unsigned)size, keepAll ? ", for its ECG too" : ""); setInfo();
}

static void zData(uint32_t at, const uint8_t *p, size_t n, void *) {
  if (!keepAll) {
    if (at < KEEP_MAX) { size_t room = KEEP_MAX - at, take = n < room ? n : room; memcpy(rxBuf + at, p, take); if (at + take > rxLen) rxLen = at + take; }
    // the first block says how long it is in its own first bytes: that much is wanted, and no more
    if (!rxKeep && rxLen >= 6) {
      uint32_t block = (uint32_t)rxBuf[2] | ((uint32_t)rxBuf[3] << 8) | ((uint32_t)rxBuf[4] << 16) | ((uint32_t)rxBuf[5] << 24);
      if (block >= 24 && block <= KEEP_MAX) { rxKeep = block; zrx.wantOnly = block; }
    }
    return;
  }
  // For the ECG too (ecgkeep.h): the first block into the holding area as before, everything after it only past the picker.
  // Once what is wanted has all gone by, the rest of the report is passed over, the way a vitals-only receive passes over
  // everything after the first block.
  intake.data(at, p, n); rxLen = intake.len; rxKeep = intake.first;
  if (intake.past() && !keepSkip) { keepSkip = true; zrx.wantOnly = zrx.got() + 1; }
}
static void zDone(bool ok, const char *why, void *) {
  const bool had = rxOpen; rxOpen = false;
  if (!had) return;                                   // nothing was ever started: a caller that said nothing, not a failure to report
  // how it went, in numbers, for the screen (two minutes) whether it ended well or not: got of size (thousands), bad pieces,
  // times asked again, bytes lost, how the last piece ended and the last header, and whether it ended as a success
  snprintf(lastNumbers, sizeof(lastNumbers), "%u/%uK b%u a%u l%u %c%d %s", (unsigned)(zrx.got() / 1024), (unsigned)(zrx.size() / 1024), (unsigned)zrx.bad, (unsigned)zrx.asked, (unsigned)ringLost, zrx.lastEnd, zrx.lastHdr, ok ? "ok" : "no");
  const uint32_t want = rxKeep ? rxKeep : rxLen;
  // The first block is the vitals, and every piece of it has passed its check: once it is whole it is kept, however the
  // rest of the transmission ended.
  if ((ok || (rxKeep && rxLen >= rxKeep)) && rxLen >= want && want >= 24 && fsOk) {
    File f = LittleFS.open(NEWEST, "w");
    if (f && f.write(rxBuf, want) == want) { f.close(); heldLen = want; heldId++; prefs.putUInt("id", heldId); recordWhen(rxBuf, want, heldWhen, sizeof(heldWhen)); prefs.putString("when", heldWhen); heldAt = millis(); lastFail = 0; snprintf(lastSaid, sizeof(lastSaid), "last receive ok"); Serial.printf("kept %u bytes as transmission %u\n", (unsigned)want, (unsigned)heldId); }
    else { if (f) f.close(); lastFail = millis(); snprintf(lastSaid, sizeof(lastSaid), "last receive could not be kept"); }
  } else {
    lastFail = millis();
    snprintf(lastSaid, sizeof(lastSaid), "last receive failed: %s", ok ? "too little came" : why);
    Serial.printf("receive failed: %s (%s)\n", ok ? "too little came" : why, lastNumbers);
  }
  // The ECG: the first block and, after it, the pieces that were picked, as one file for the tablet. Written now, with the
  // monitor finished. It is kept even if the report ended badly part way: the pieces that came are whole and checked.
  if (keeping && intake.picking && lastFail == 0 && wholeId != heldId && intake.keep.pieces() > 0) {
    if (wholeActive()) wholeStop(2);
    File f = LittleFS.open(WHOLE, "w"); size_t wrote = 0; bool good = (bool)f;
    if (good) { good = f.write(rxBuf, rxKeep) == rxKeep; wrote = rxKeep; }
    if (good) good = intake.keep.finish([&](const uint8_t *q, size_t len) { wrote += len; return f.write(q, len) == len; });
    if (f) f.close();
    if (good) { wholeLen = wrote; wholeId = heldId; prefs.putUInt("wid", wholeId); Serial.printf("kept its ECG too: %d pieces, %u bytes with the vitals\n", intake.keep.pieces(), (unsigned)wholeLen); }
    else LittleFS.remove(WHOLE);
  }
  keeping = false;
  if (wholeId != heldId && wholeLen) { if (wholeActive()) wholeStop(2); LittleFS.remove(WHOLE); wholeLen = 0; wholeId = 0; prefs.putUInt("wid", 0); }   // the one held is of an earlier transmission
  zrx.wantOnly = 0;
  setInfo();
}

// ---- the tablet's side: BLE
class Link : public BLEServerCallbacks {
  void onConnect(BLEServer *s, esp_ble_gatts_cb_param_t *param) override { connId = param->connect.conn_id; connected = true; Serial.println("tablet connected"); }
  void onDisconnect(BLEServer *s) override { connected = false; sendWanted = false; sendAllWanted = false; Serial.println("tablet gone"); }
};
class Ctrl : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic *c) override {
    std::string v = c->getValue();
    if (v.size() < 1) return;
    const uint8_t c0 = (uint8_t)v[0];                              // all of it is done from loop(), never from inside the radio's own call
    if (c0 == 0x01) sendWanted = true;                             // the newest transmission's first block (its vitals)
    else if (c0 == 0x02 || c0 == 0x03) modeWanted = c0;            // from now on: keep whole reports (02), or the first block only (03)
    else if (c0 == 0x04) sendAllWanted = true;                     // the whole of the newest, if it is held; else its first block
    else if (c0 == 0x05 && v.size() >= 3) rewindTo = (int32_t)((uint8_t)v[1] | ((uint8_t)v[2] << 8));   // a piece did not arrive: again from this one
  }
};
// one frame, then a breath: the radio takes a frame at a time and drops what it is handed faster than it can send
static void frame(const uint8_t *b, size_t n) { chData->setValue((uint8_t *)b, n); chData->notify(); delay(12); }

static void sendNewestNow();
static void screenNow();
static uint32_t sentAt = 0;      // millis() when the tablet last took it, for the screen
static void sendNewest() { sending = true; screenNow(); sendNewestNow(); sending = false; sentAt = millis(); screenNow(); }
static void sendNewestNow() {
  uint16_t mtu = server->getPeerMTU(connId); if (mtu < 23) mtu = 23;
  size_t room = mtu - 3 - 3; if (room > 240) room = 240;            // 3 for the notification itself, 3 for a piece's own head
  uint8_t b[244];
  const bool real = heldLen > 0; const size_t size = real ? heldLen : SAMPLE_FILE_LEN;
  File f; if (real) { f = LittleFS.open(NEWEST, "r"); if (!f || f.size() != size) { if (f) f.close(); b[0] = 0x7f; b[1] = 1; frame(b, 2); return; } }
  auto piece = [&](size_t at, uint8_t *to, size_t len) { if (real) { f.seek(at); f.read(to, len); } else memcpy_P(to, SAMPLE_FILE + at, len); };
  uint32_t crc = 0xffffffff; for (size_t at = 0; at < size; at += 240) { size_t len = size - at < 240 ? size - at : 240; piece(at, b, len); crc = crc32(crc, b, len); }
  b[0] = 0x01; put32(b + 1, real ? heldId : 0); put32(b + 5, size); put32(b + 9, ~crc); frame(b, 13);
  uint16_t n = 0;
  for (size_t at = 0; at < size && connected; at += room, n++) {
    size_t len = size - at < room ? size - at : room;
    b[0] = 0x02; b[1] = n; b[2] = n >> 8; piece(at, b + 3, len); frame(b, 3 + len);
  }
  b[0] = 0x03; b[1] = n; b[2] = n >> 8; frame(b, 3);
  if (real) f.close();
  Serial.printf("sent %u bytes in %u pieces (mtu %u)\n", (unsigned)size, n, mtu);
}

// The whole report to the tablet. It is hundreds of pieces where the vitals are a couple of dozen, so it is sent a little at
// a time from loop() (the board goes on listening to the monitor meanwhile), and a piece the radio dropped is not the end
// of it: the tablet says which piece it is waiting for (05) and the sending goes back to that one, a little slower.
static struct { bool active = false, ended = false; File f; uint32_t size = 0, pieces = 0, next = 0, at = 0, gap = 8, endAt = 0; size_t room = 20; } all;
static bool wholeActive() { return all.active; }
static void wholeStop(uint8_t why) {
  if (!all.active) return;
  if (why && connected) { uint8_t b[2] = { 0x7f, why }; frame(b, 2); }
  all.f.close(); all.active = false; sending = false; sendPct = 255; if (!why) sentAt = millis();
  screenNow();
}
static void wholeStart() {
  if (all.active) wholeStop(0);
  if (!wholeLen || wholeId != heldId) { sendNewest(); return; }      // no whole report of the newest is held: what there is of it
  all.f = LittleFS.open(WHOLE, "r");
  uint16_t mtu = server->getPeerMTU(connId); if (mtu < 23) mtu = 23;
  all.room = mtu - 6; if (all.room > 240) all.room = 240;
  all.size = wholeLen; all.pieces = (wholeLen + all.room - 1) / all.room;
  uint8_t b[244];
  if (!all.f || all.f.size() != wholeLen || all.pieces > 65535) { if (all.f) all.f.close(); b[0] = 0x7f; b[1] = 1; frame(b, 2); return; }
  sending = true; sendPct = 0; screenNow();
  uint32_t crc = 0xffffffff; size_t n; while ((n = all.f.read(b, 240)) > 0) crc = crc32(crc, b, n);
  all.next = 0; all.at = 0xffffffff; all.gap = 8; all.ended = false; all.active = true; rewindTo = -1;
  b[0] = 0x01; put32(b + 1, heldId); put32(b + 5, wholeLen); put32(b + 9, ~crc); frame(b, 13);
  Serial.printf("sending the whole report: %u bytes in %u pieces\n", (unsigned)all.size, (unsigned)all.pieces);
}
static void wholePump() {
  if (!all.active) return;
  if (!connected) { wholeStop(0); sentAt = 0; return; }              // the tablet let go: nothing more to say to it
  const int32_t back = rewindTo;
  if (back >= 0) { rewindTo = -1; if ((uint32_t)back <= all.pieces) { all.next = back; all.ended = false; if (all.gap < 30) all.gap += 3; } }
  uint8_t b[244]; const uint32_t began = millis();
  while (all.next < all.pieces && millis() - began < 40 && rewindTo < 0) {
    const uint32_t at = all.next * all.room; const size_t len = all.size - at < all.room ? all.size - at : all.room;
    if (all.at != at) all.f.seek(at);
    b[0] = 0x02; b[1] = all.next; b[2] = all.next >> 8;
    if (all.f.read(b + 3, len) != len) { wholeStop(2); return; }
    all.at = at + len; chData->setValue(b, 3 + len); chData->notify(); delay(all.gap); all.next++;
  }
  sendPct = all.pieces ? (uint8_t)(all.next * 100 / all.pieces) : 100;
  if (all.next >= all.pieces && !all.ended) { b[0] = 0x03; b[1] = all.pieces; b[2] = all.pieces >> 8; frame(b, 3); all.ended = true; all.endAt = millis(); }
  if (all.ended && millis() - all.endAt > 4000) wholeStop(0);          // the tablet has had its chance to ask for a piece again
}

// ---- the screen (the T-Display only): what the board is doing, in words big enough to read in a truck, and its battery
#ifdef HAS_DISPLAY
static TFT_eSPI tft = TFT_eSPI();
static char shown[5][48]; static uint32_t shownColor = 0xffffffff, lastDraw = 0, brightUntil = 0; static char shownBatt[12] = "";
#define PIN_BATT 34
#define PIN_BATT_ON 14
#define PIN_BTN 35                // the button to the right of the USB socket
#define PIN_BTN2 0                // the one to its left
#define OFF_HOLD_MS 3000
// the battery (battery.h has the reasoning): a reading every two seconds, 32 samples each; the board halves it before the pin
static BattGauge batt;
static void batteryRead(uint32_t now) {
  static uint32_t last = 0; if (last && now - last < 2000) return; last = now ? now : 1;
  uint32_t mv = 0; for (int i = 0; i < 32; i++) mv += analogReadMilliVolts(PIN_BATT);
  batt.feed(mv / 32.0f * 2, now);
}
static void line(int i, int y, int font, uint32_t color, const char *text) {
  if (!strcmp(shown[i], text) && !(i == 1 && color != shownColor)) return;
  strncpy(shown[i], text, sizeof(shown[i]) - 1); shown[i][sizeof(shown[i]) - 1] = 0;
  tft.setTextFont(font); tft.setTextColor(color, TFT_BLACK); tft.setTextDatum(TL_DATUM); tft.setTextPadding(i == 0 ? 164 : 240); tft.drawString(text, 4, y);
}
// Off (the owner, 2026-12-22: the board has no switch): either button held for three seconds puts the chip into its deep
// sleep, with the screen, its light and the battery divider shut off and held off, which is as near off as this board
// gets. The right-hand button wakes it (so does the reset button on the side): a wake is a fresh start. Not while a
// transmission is coming in or going out.
static void powerOff(bool byItself = false) {
  tft.fillScreen(TFT_BLACK); tft.setTextFont(4); tft.setTextColor(TFT_WHITE, TFT_BLACK); tft.setTextDatum(MC_DATUM); tft.setTextPadding(0);
  tft.drawString("OFF", 120, 40); tft.setTextFont(2); tft.drawString("press the right button to turn on", 120, 80);
  if (byItself) tft.drawString("(it turned off to save the battery)", 120, 104);
  while (digitalRead(PIN_BTN) == LOW || digitalRead(PIN_BTN2) == LOW) delay(20);   // let go first, or the button still down would wake it at once
  delay(1200);
  tft.writecommand(0x28); tft.writecommand(0x10);                                   // the screen: display off, sleep in
  ledcWrite(0, 0); ledcDetachPin(TFT_BL); pinMode(TFT_BL, OUTPUT); digitalWrite(TFT_BL, LOW); digitalWrite(PIN_BATT_ON, LOW);
  gpio_hold_en((gpio_num_t)TFT_BL); gpio_hold_en((gpio_num_t)PIN_BATT_ON); gpio_deep_sleep_hold_en();
  esp_sleep_enable_ext0_wakeup((gpio_num_t)PIN_BTN, 0);
  esp_deep_sleep_start();
}
static void screenBegin() {
  gpio_deep_sleep_hold_dis(); gpio_hold_dis((gpio_num_t)TFT_BL); gpio_hold_dis((gpio_num_t)PIN_BATT_ON);   // let go of what "off" held
  pinMode(PIN_BATT_ON, OUTPUT); digitalWrite(PIN_BATT_ON, HIGH); pinMode(PIN_BTN, INPUT); pinMode(PIN_BTN2, INPUT_PULLUP);
  tft.init(); tft.setRotation(1); tft.fillScreen(TFT_BLACK);
  ledcSetup(0, 5000, 8); ledcAttachPin(TFT_BL, 0); ledcWrite(0, 255);
  memset(shown, 0, sizeof(shown));
  brightUntil = millis() + 60000;
}
static void screen(bool monitor) {
  const uint32_t now = millis();
  if (now - lastDraw < 300) return; lastDraw = now;
  char a[48], b[48], c[48], d[48]; uint32_t color = TFT_GREEN;
  if (zrx.busy() && zrx.inFile()) {
    color = TFT_YELLOW; snprintf(a, sizeof(a), "RECEIVING");
    if (zrx.size()) snprintf(b, sizeof(b), "%u of %u KB from the monitor", (unsigned)(zrx.got() / 1024), (unsigned)((zrx.size() + 1023) / 1024)); else snprintf(b, sizeof(b), "%u KB from the monitor", (unsigned)(zrx.got() / 1024));
  } else if (sending) { color = TFT_CYAN; snprintf(a, sizeof(a), "SENDING"); if (sendPct <= 100) snprintf(b, sizeof(b), "the whole report: %u%%", (unsigned)sendPct); else snprintf(b, sizeof(b), "to the tablet"); }
  else if (sentAt && now - sentAt < 15000) { color = TFT_CYAN; snprintf(a, sizeof(a), "SENT"); snprintf(b, sizeof(b), "the tablet has it"); }
  else if (lastFail && now - lastFail < 120000) { color = TFT_RED; snprintf(a, sizeof(a), "NOT RECEIVED"); snprintf(b, sizeof(b), "%.30s", lastSaid[0] ? lastSaid + (strncmp(lastSaid, "last receive failed: ", 21) ? 0 : 21) : "send it again"); }
  else if (heldAt && now - heldAt < 20000) { color = TFT_GREEN; snprintf(a, sizeof(a), "RECEIVED"); snprintf(b, sizeof(b), "ready for the tablet"); }
  else if (batt.millivolts() > 0 && batt.level() == 2) { color = TFT_RED; snprintf(a, sizeof(a), "LOW BATTERY"); snprintf(b, sizeof(b), "plug it in to charge"); }   // under 15 percent and not on the charger
  else if (now < 6000 && batt.millivolts() > 0) {     // just turned on: how the battery stands, large, before anything else
    char w[12]; batt.text(w, sizeof(w)); const int lv = batt.level();
    color = lv == 2 ? TFT_RED : lv == 1 ? TFT_YELLOW : TFT_GREEN; snprintf(a, sizeof(a), batt.onCharge() ? "%s" : "BATTERY %s", w); for (char *q = a; *q; q++) *q = toupper(*q);
    snprintf(b, sizeof(b), lv == 2 ? "charge it soon" : "ready for the monitor");
  }
  else { color = TFT_GREEN; snprintf(a, sizeof(a), "READY"); snprintf(b, sizeof(b), "%s - %s", monitor ? "monitor connected" : connected ? "tablet connected" : "waiting", keepAll ? "ECG on" : "vitals only"); }   // which it will take, said before anything is sent
  if (heldLen) { if (heldAt) snprintf(c, sizeof(c), "Holds %s, %u min ago", heldWhen[0] ? heldWhen : "a record", (unsigned)((now - heldAt) / 60000)); else snprintf(c, sizeof(c), "Holds %s (earlier)", heldWhen[0] ? heldWhen : "a record"); }
  else snprintf(c, sizeof(c), "Holds the made-up test vitals");
  if (wholeLen && wholeId == heldId && strlen(c) + 6 < sizeof(c)) strcat(c, " +ECG");                    // the whole report of it is held too
  if (lastNumbers[0] && ((lastFail && now - lastFail < 120000) || (heldAt && now - heldAt < 120000))) snprintf(c, sizeof(c), "%s%s", lastNumbers, wholeLen && wholeId == heldId ? " +ECG" : "");   // the last receive, in numbers, for two minutes
  snprintf(d, sizeof(d), "Passcode %s  v%s  %uK", PAIR_PIN, FW_VERSION, (unsigned)(ESP.getFreeHeap() / 1024));   // the last number: memory free, in thousands of bytes
  if (zrx.busy() && zrx.inFile()) snprintf(c, sizeof(c), "b%u a%u l%u %c%d %us%s", (unsigned)zrx.bad, (unsigned)zrx.asked, (unsigned)ringLost, zrx.lastEnd, zrx.lastHdr, (unsigned)(zrx.quiet(now) / 1000), keepAll ? (keepSkip ? " ecg in" : " +ecg") : "");   // how the receive is going, as it goes: bad pieces, asked again, bytes lost, how the last piece ended and the last header, seconds since anything came
  // a button held: off after three seconds, said while it is held
  static uint32_t heldSince = 0; const bool down = digitalRead(PIN_BTN) == LOW || digitalRead(PIN_BTN2) == LOW, working = (zrx.busy() && zrx.inFile()) || sending;
  if (!down || working) heldSince = 0; else if (!heldSince) heldSince = now;
  if (heldSince && now - heldSince >= OFF_HOLD_MS) powerOff();
  if (heldSince && now - heldSince > 600) snprintf(d, sizeof(d), "Keep holding to turn off...");
  // It turns itself off when it is not being used (the owner, 2026-12-23: "save battery when they aren't using it but never
  // hold them up by turning off when they are"; and a crew that has to turn it on sees its battery every time). Off is the
  // deep sleep above: what it holds is in the flash and is still there when it is turned on again.
  //   - working (receiving, sending) or a button down: never
  //   - on the charger: never, so one left plugged in is always ready
  //   - the monitor or the tablet connected but nothing moving: five minutes
  //   - the tablet has taken the newest transmission: fifteen seconds (the job is done)
  //   - anything else (just turned on, or received and waiting for the tablet): two minutes
  static uint32_t lastUse = 0, sawRing = 0; static bool sawLinked = false;
  const bool linked = monitor || connected, onCharger = batt.onCharge() || batt.millivolts() > 4300 || batt.millivolts() == 0;
  if (!lastUse || working || down || zrx.busy() || sendWanted || sendAllWanted || ringIn != sawRing || linked != sawLinked || onCharger) lastUse = now ? now : 1;
  sawRing = ringIn; sawLinked = linked;
  const bool taken = sentAt && sentAt >= heldAt;
  const uint32_t limit = linked ? 300000 : taken ? 15000 : 120000, idle = now - lastUse;
  if (idle >= limit) powerOff(true);
  if (limit - idle <= 10000 && !(heldSince && now - heldSince > 600)) snprintf(d, sizeof(d), "Off in %u s. A button keeps it on.", (unsigned)((limit - idle + 999) / 1000));
  // anything happening, or the button, brings the light up; a minute later it goes low to spare the battery
  static char was[48] = ""; if (strcmp(was, a) || down || monitor || sending) { strncpy(was, a, sizeof(was) - 1); brightUntil = now + 60000; }
  ledcWrite(0, now < brightUntil ? 255 : 40);
  line(0, 4, 2, TFT_WHITE, deviceName);
  line(1, 30, 4, color, a); shownColor = color;
  line(2, 62, 2, TFT_WHITE, b);
  line(3, 86, 2, TFT_LIGHTGREY, c);
  line(4, 112, 2, TFT_DARKGREY, d);
  batteryRead(now); char t[12]; batt.text(t, sizeof(t));
  if (strcmp(t, shownBatt)) {
    strcpy(shownBatt, t); const int lv = batt.level();
    tft.setTextFont(2); tft.setTextColor(lv == 2 ? TFT_RED : lv == 1 ? TFT_YELLOW : TFT_GREEN, TFT_BLACK); tft.setTextDatum(TR_DATUM); tft.setTextPadding(64); tft.drawString(t, 236, 4);
  }
}
static void screenNow() { lastDraw = 0; screen(SerialBT.hasClient()); }
static void batteryWord(char *t, size_t n) { if (batt.millivolts() > 0) batt.text(t, n); else snprintf(t, n, "none"); }
#else
static void batteryWord(char *t, size_t n) { snprintf(t, n, "none"); }
static void screenBegin() {}
static void screen(bool) {}
static void screenNow() {}
#endif

void setup() {
  Serial.begin(115200);
  uint64_t mac = ESP.getEfuseMac();
  snprintf(deviceName, sizeof(deviceName), "ESO Save %02X%02X", (uint8_t)(mac >> 32), (uint8_t)(mac >> 40));
  // what was received before the power went off
  prefs.begin("esosave", false); heldId = prefs.getUInt("id", 0); prefs.getString("when", heldWhen, sizeof(heldWhen));
  keepAll = prefs.getUChar("all", 0) == 1; wholeId = prefs.getUInt("wid", 0);
  screenBegin();
  fsOk = LittleFS.begin(true);                                        // true: made ready the first time (a few seconds, once)
  if (fsOk && LittleFS.exists(NEWEST)) { File f = LittleFS.open(NEWEST, "r"); if (f) { heldLen = f.size() <= KEEP_MAX ? f.size() : 0; f.close(); } }
  if (fsOk && LittleFS.exists(MODE)) { File m = LittleFS.open(MODE, "r"); if (m) { keepAll = m.read() == '1'; m.close(); } }   // the choice as last made, whatever a load did to the settings
  if (fsOk) {                                                         // the vitals-and-ECG file, if the one held is of the newest transmission; anything else left over goes
    LittleFS.remove("/coming.bin");
    if (heldLen && wholeId == heldId && LittleFS.exists(WHOLE)) { File f = LittleFS.open(WHOLE, "r"); if (f) { wholeLen = f.size(); f.close(); } }
    if (!wholeLen) { LittleFS.remove(WHOLE); wholeId = 0; }
  }
  // old Bluetooth first (a serial port the monitor can send to), then BLE beside it
  SerialBT.onData(btData);
  SerialBT.setPin(PAIR_PIN);
  SerialBT.begin(deviceName);
  zrx.send = zSend; zrx.data = zData; zrx.file = zFile; zrx.done = zDone;
  BLEDevice::init(deviceName);
  BLEDevice::setMTU(247);
  server = BLEDevice::createServer();
  server->setCallbacks(new Link());
  BLEService *svc = server->createService(UUID_SVC);
  chInfo = svc->createCharacteristic(UUID_INFO, BLECharacteristic::PROPERTY_READ);
  BLECharacteristic *chCtrl = svc->createCharacteristic(UUID_CTRL, BLECharacteristic::PROPERTY_WRITE);
  chCtrl->setCallbacks(new Ctrl());
  chData = svc->createCharacteristic(UUID_DATA, BLECharacteristic::PROPERTY_NOTIFY);
  chData->addDescriptor(new BLE2902());
  setInfo();
  svc->start();
  BLEAdvertising *adv = BLEDevice::getAdvertising();
  adv->addServiceUUID(UUID_SVC);
  adv->setScanResponse(true);                                        // the name goes in the scan response: the service fills the advertisement
  BLEDevice::startAdvertising();
  Serial.printf("%s, program %s: holding %u bytes%s; %u bytes of memory free; waiting\n", deviceName, FW_VERSION, (unsigned)(heldLen ? heldLen : SAMPLE_FILE_LEN), heldLen ? "" : " (the made-up one)", (unsigned)ESP.getFreeHeap());
}

void loop() {
  const uint32_t now = millis();
  // the monitor: a sender that has just connected is told we are ready; one that speaks while we are idle starts a session
  const bool monitor = SerialBT.hasClient();
  if (monitor && !monitorWas) { Serial.println("a sender connected"); zrx.wantOnly = 0; zrx.begin(now); }
  if (!monitor && monitorWas && zrx.busy()) { zrx.feed(0x18, now); zrx.feed(0x18, now); zrx.feed(0x18, now); zrx.feed(0x18, now); zrx.feed(0x18, now); }   // it let go mid-way: over, as if it had said stop
  monitorWas = monitor;
  static uint32_t lastInfo = 0;
  while (ringOut != ringIn) { const uint8_t c = ring[ringOut & (RING - 1)]; ringOut = ringOut + 1; if (!zrx.busy()) { zrx.wantOnly = 0; zrx.begin(now); } zrx.feed(c, millis()); }
  zrx.tick(now);
  if ((zrx.busy() && zrx.inFile() && now - lastInfo > 500) || now - lastInfo > 15000 || (connected && !wasConnected)) { lastInfo = now; setInfo(); }   // fresh for a tablet that has just come: it reads the battery from it
  if (modeWanted) { keepAll = modeWanted == 0x02; modeWanted = 0; prefs.putUChar("all", keepAll ? 1 : 0); if (fsOk) { File m = LittleFS.open(MODE, "w"); if (m) { m.write((uint8_t)(keepAll ? '1' : '0')); m.close(); } } setInfo(); screenNow(); Serial.printf("from now on: %s\n", keepAll ? "whole reports are kept" : "the first block only"); }
  if (sendAllWanted && connected && !(zrx.busy() && zrx.inFile())) { sendAllWanted = false; wholeStart(); }
  wholePump();
  // the tablet
  // heard out for its ECG, a report takes the monitor minutes: a tablet that asks meanwhile is told so (7f 03), not left waiting
  if ((sendWanted || sendAllWanted) && connected && keepAll && zrx.busy() && zrx.inFile()) { sendWanted = false; sendAllWanted = false; uint8_t b[2] = { 0x7f, 3 }; frame(b, 2); }
  if (sendWanted && connected && !(zrx.busy() && zrx.inFile())) { sendWanted = false; if (wholeActive()) wholeStop(0); sendNewest(); }   // not in the middle of a receive: it waits its turn
  if (!connected && wasConnected) { delay(300); BLEDevice::startAdvertising(); }   // found again after the tablet lets go
  wasConnected = connected;
  screen(monitor);
  delay(zrx.busy() || wholeActive() ? 1 : 20);
}
