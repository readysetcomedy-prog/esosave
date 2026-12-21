// The ESO Save board, first version: it shows up over new Bluetooth (BLE) and hands a transmission to the tablet.
// It cannot receive from the monitor yet (old Bluetooth and ZMODEM come next): what it hands over is a made-up
// transmission in the monitor's own layout (sample_file.h), so the tablet's side can be built and tried first.
//
// What the tablet sees: a device named "ESO Save XXXX" (the last four of its address) with one service:
//   INFO  read     a line of text: the program's version, how many transmissions it holds, the newest one's size
//   CTRL  write    one byte: 0x01 = send the newest transmission
//   DATA  notify   the transmission, in frames:
//                    0x01 [u32 id][u32 size][u32 crc32]     it starts
//                    0x02 [u16 number][bytes]               a piece of it, numbered from 0
//                    0x03 [u16 pieces]                      all of it has gone
//                    0x7f [u8 why]                          it could not be sent (1 = nothing held)
// Numbers are little-endian, as in the monitor's own file. The tablet checks the size and the crc32 and asks again
// if they do not match. Nothing is kept secret on this link yet (no pairing): that comes before any real use.
#include <Arduino.h>
#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <BLE2902.h>
#include "sample_file.h"

#define FW_VERSION "0.1.0"
#define UUID_SVC  "7e5a0001-0947-411f-9225-84a1af6b1f7c"
#define UUID_INFO "7e5a0002-0947-411f-9225-84a1af6b1f7c"
#define UUID_CTRL "7e5a0003-0947-411f-9225-84a1af6b1f7c"
#define UUID_DATA "7e5a0004-0947-411f-9225-84a1af6b1f7c"

static BLEServer *server = nullptr;
static BLECharacteristic *chInfo = nullptr, *chData = nullptr;
static volatile bool connected = false, wasConnected = false, sendWanted = false;
static volatile uint16_t connId = 0;
static char deviceName[24];

static uint32_t crc32(const uint8_t *p, size_t n) {
  uint32_t c = 0xffffffff;
  for (size_t i = 0; i < n; i++) { c ^= pgm_read_byte(p + i); for (int k = 0; k < 8; k++) c = (c >> 1) ^ (0xedb88320 & (0 - (c & 1))); }
  return ~c;
}
static void put32(uint8_t *b, uint32_t v) { b[0] = v; b[1] = v >> 8; b[2] = v >> 16; b[3] = v >> 24; }

static void setInfo() {
  char line[96];
  snprintf(line, sizeof(line), "ESO Save board %s; files=1; newest=%u bytes; sample=1", FW_VERSION, (unsigned)SAMPLE_FILE_LEN);
  chInfo->setValue((uint8_t *)line, strlen(line));
}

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
  const uint8_t *file = SAMPLE_FILE; const size_t size = SAMPLE_FILE_LEN;
  uint16_t mtu = server->getPeerMTU(connId); if (mtu < 23) mtu = 23;
  size_t room = mtu - 3 - 3; if (room > 240) room = 240;            // 3 for the notification itself, 3 for a piece's own head
  uint8_t b[244];
  b[0] = 0x01; put32(b + 1, 1); put32(b + 5, size); put32(b + 9, crc32(file, size)); frame(b, 13);
  uint16_t n = 0;
  for (size_t at = 0; at < size && connected; at += room, n++) {
    size_t len = size - at < room ? size - at : room;
    b[0] = 0x02; b[1] = n; b[2] = n >> 8; memcpy_P(b + 3, file + at, len); frame(b, 3 + len);
  }
  b[0] = 0x03; b[1] = n; b[2] = n >> 8; frame(b, 3);
  Serial.printf("sent %u bytes in %u pieces (mtu %u)\n", (unsigned)size, n, mtu);
}

void setup() {
  Serial.begin(115200);
  uint64_t mac = ESP.getEfuseMac();
  snprintf(deviceName, sizeof(deviceName), "ESO Save %02X%02X", (uint8_t)(mac >> 32), (uint8_t)(mac >> 40));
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
  Serial.printf("%s, program %s: waiting for a tablet\n", deviceName, FW_VERSION);
}

void loop() {
  if (sendWanted && connected) { sendWanted = false; sendNewest(); }
  if (!connected && wasConnected) { delay(300); BLEDevice::startAdvertising(); }   // found again after the tablet lets go
  wasConnected = connected;
  delay(20);
}
