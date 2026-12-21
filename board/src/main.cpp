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

#define FW_VERSION "0.2.0"
#define UUID_SVC  "7e5a0001-0947-411f-9225-84a1af6b1f7c"
#define UUID_INFO "7e5a0002-0947-411f-9225-84a1af6b1f7c"
#define UUID_CTRL "7e5a0003-0947-411f-9225-84a1af6b1f7c"
#define UUID_DATA "7e5a0004-0947-411f-9225-84a1af6b1f7c"
#define KEEP_MAX 32768            // the most of a transmission that is kept: its first block (a few thousand bytes on a real call)
#define NEWEST "/newest.bin"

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

static uint32_t crc32(uint32_t c, const uint8_t *p, size_t n) {
  for (size_t i = 0; i < n; i++) { c ^= p[i]; for (int k = 0; k < 8; k++) c = (c >> 1) ^ (0xedb88320 & (0 - (c & 1))); }
  return c;
}
static void put32(uint8_t *b, uint32_t v) { b[0] = v; b[1] = v >> 8; b[2] = v >> 16; b[3] = v >> 24; }

static void setInfo() {
  char line[200];
  if (zrx.busy() && zrx.inFile()) snprintf(line, sizeof(line), "ESO Save board %s; receiving %u of %u bytes", FW_VERSION, (unsigned)zrx.got(), (unsigned)zrx.size());
  else if (heldLen) snprintf(line, sizeof(line), "ESO Save board %s; files=1; newest=%u bytes; id=%u; sample=0; free=%u%s%s", FW_VERSION, (unsigned)heldLen, (unsigned)heldId, (unsigned)ESP.getFreeHeap(), lastSaid[0] ? "; " : "", lastSaid);
  else snprintf(line, sizeof(line), "ESO Save board %s; files=1; newest=%u bytes; sample=1; free=%u%s%s", FW_VERSION, (unsigned)SAMPLE_FILE_LEN, (unsigned)ESP.getFreeHeap(), lastSaid[0] ? "; " : "", lastSaid);
  if (chInfo) chInfo->setValue((uint8_t *)line, strlen(line));
}

// ---- the monitor's side: old Bluetooth, ZMODEM
static void zSend(const uint8_t *p, size_t n, void *) { SerialBT.write(p, n); }
static void zFile(const char *name, uint32_t size, void *) { rxLen = 0; rxKeep = 0; rxOpen = true; Serial.printf("receiving \"%s\", %u bytes\n", name, (unsigned)size); setInfo(); }
static void zData(uint32_t at, const uint8_t *p, size_t n, void *) {
  if (at < KEEP_MAX) { size_t room = KEEP_MAX - at, take = n < room ? n : room; memcpy(rxBuf + at, p, take); if (at + take > rxLen) rxLen = at + take; }
  // the first block says how long it is in its own first bytes: that much is wanted, and no more
  if (!rxKeep && rxLen >= 6) {
    uint32_t block = (uint32_t)rxBuf[2] | ((uint32_t)rxBuf[3] << 8) | ((uint32_t)rxBuf[4] << 16) | ((uint32_t)rxBuf[5] << 24);
    if (block >= 24 && block <= KEEP_MAX) { rxKeep = block; zrx.wantOnly = block; }
  }
}
static void zDone(bool ok, const char *why, void *) {
  const bool had = rxOpen; rxOpen = false;
  if (!had) return;                                   // nothing was ever started: a caller that said nothing, not a failure to report
  const uint32_t want = rxKeep ? rxKeep : rxLen;
  if (ok && rxLen >= want && want >= 24 && fsOk) {
    File f = LittleFS.open(NEWEST, "w");
    if (f && f.write(rxBuf, want) == want) { f.close(); heldLen = want; heldId++; prefs.putUInt("id", heldId); snprintf(lastSaid, sizeof(lastSaid), "last receive ok"); Serial.printf("kept %u bytes as transmission %u\n", (unsigned)want, (unsigned)heldId); }
    else { if (f) f.close(); snprintf(lastSaid, sizeof(lastSaid), "last receive could not be kept"); }
  } else {
    snprintf(lastSaid, sizeof(lastSaid), "last receive failed: %s", ok ? "too little came" : why);
    Serial.printf("receive failed: %s\n", ok ? "too little came" : why);
  }
  zrx.wantOnly = 0;
  setInfo();
}

// ---- the tablet's side: BLE
class Link : public BLEServerCallbacks {
  void onConnect(BLEServer *s, esp_ble_gatts_cb_param_t *param) override { connId = param->connect.conn_id; connected = true; Serial.println("tablet connected"); }
  void onDisconnect(BLEServer *s) override { connected = false; sendWanted = false; Serial.println("tablet gone"); }
};
class Ctrl : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic *c) override {
    std::string v = c->getValue();
    if (v.size() >= 1 && (uint8_t)v[0] == 0x01) sendWanted = true; // sent from loop(), never from inside the radio's own call
  }
};
// one frame, then a breath: the radio takes a frame at a time and drops what it is handed faster than it can send
static void frame(const uint8_t *b, size_t n) { chData->setValue((uint8_t *)b, n); chData->notify(); delay(12); }

static void sendNewest() {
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

void setup() {
  Serial.begin(115200);
  uint64_t mac = ESP.getEfuseMac();
  snprintf(deviceName, sizeof(deviceName), "ESO Save %02X%02X", (uint8_t)(mac >> 32), (uint8_t)(mac >> 40));
  // what was received before the power went off
  prefs.begin("esosave", false); heldId = prefs.getUInt("id", 0);
  fsOk = LittleFS.begin(true);                                        // true: made ready the first time (a few seconds, once)
  if (fsOk && LittleFS.exists(NEWEST)) { File f = LittleFS.open(NEWEST, "r"); if (f) { heldLen = f.size() <= KEEP_MAX ? f.size() : 0; f.close(); } }
  // old Bluetooth first (a serial port the monitor can send to), then BLE beside it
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
  while (SerialBT.available()) { const int c = SerialBT.read(); if (c < 0) break; if (!zrx.busy()) { zrx.wantOnly = 0; zrx.begin(now); } zrx.feed((uint8_t)c, millis()); }
  zrx.tick(now);
  if (zrx.busy() && zrx.inFile() && now - lastInfo > 500) { lastInfo = now; setInfo(); }
  // the tablet
  if (sendWanted && connected) { sendWanted = false; sendNewest(); }
  if (!connected && wasConnected) { delay(300); BLEDevice::startAdvertising(); }   // found again after the tablet lets go
  wasConnected = connected;
  delay(zrx.busy() ? 1 : 20);
}
