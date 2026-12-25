// Sleep logger for Seeed XIAO nRF52840 Sense. Protocol: PROTOCOL.md in the repository root.
// Board package: "Seeed nRF52 Boards" (not mbed). Library: "Seeed Arduino LSM6DS3".
// Not a medical device and not an alarm: thresholds are uncalibrated.
#include <Arduino.h>
#include <Adafruit_TinyUSB.h>
#include <bluefruit.h>
#include <Adafruit_LittleFS.h>
#include <InternalFileSystem.h>
#include <Adafruit_SPIFlash.h>
#include <LSM6DS3.h>
#include <Wire.h>
#include <initializer_list>
#include "logic.h"

static const char FW[] = "2.0";
static const int MOTOR_PIN = D2;
static const float SAMPLE_HZ = 416;

// ---------- recordings in external flash; same 16-byte layout as firmware 1 ----------
struct __attribute__((packed, aligned(4))) Record {
  uint8_t magic, state, flags, posture; uint32_t t; uint16_t motion, resp, snore, spare;
};
static_assert(sizeof(Record) == 16, "record layout");
static const uint8_t MAGIC = 0xA5;
static const uint32_t SECTOR = 4096, BLOCK = 65536;
Adafruit_FlashTransport_QSPI qspi;
Adafruit_SPIFlash flash(&qspi);
uint32_t capacity = 0, count = 0;
bool logging = true, clockStored = false;
int32_t eraseBlock = -1; // block being erased, counting down

LSM6DS3 imu(I2C_MODE, 0x6A);
Settings cfg;
Signal sig;
Decider decider;
Ladder ladder;
uint32_t upSeconds = 0, lastMs = 0, bootEpoch = 0; // bootEpoch: unix time at t = 0, or 0 when unknown
uint8_t state = AWAKE;
int battMv = 0;

// ---------- motor ----------
SoftwareTimer motorTimer; // ends the pulse even if loop() is busy
volatile bool motorOn = false;
uint32_t motorEndMs = 0;
bool shaken = false; // motor ran, or was still settling, during this second

void motorOff() { analogWrite(MOTOR_PIN, 0); motorOn = false; }
void motorTimeout(TimerHandle_t) { motorOff(); }
void pulse(int ms) {
  int pwm = constrain((int)cfg.v[MOTOR_PWM], 0, MOTOR_PWM_MAX);
  if (!pwm) return;
  ms = constrain(ms, 50, 3000);
  motorTimer.setPeriod(ms); // leaves an idle timer stopped, so start it explicitly
  if (!motorTimer.start()) return;
  motorOn = true; shaken = true; motorEndMs = millis() + ms;
  analogWrite(MOTOR_PIN, pwm);
}

// ---------- links: Bluetooth and USB speak the same protocol ----------
struct Link {
  char tx[2048]; uint16_t head = 0, used = 0;
  char line[256]; uint16_t len = 0; bool overflow = false, live = false;
  size_t room() const { return sizeof tx - used; }
  void print(const char *s) { // whole lines or nothing, so lines are never cut
    size_t n = strlen(s);
    if (n > room()) return;
    for (size_t i = 0; i < n; i++) tx[(head + used + i) % sizeof tx] = s[i];
    used += n;
  }
  void printf(const char *f, ...) __attribute__((format(printf, 2, 3))) {
    char b[256]; va_list a; va_start(a, f); vsnprintf(b, sizeof b, f, a); va_end(a); print(b);
  }
  void reset() { head = used = len = 0; overflow = live = false; }
};
Link ble, usb;
Link *dumpTo = NULL, *eraseFor = NULL;
uint32_t dumpAt = 0, dumpEnd = 0;

BLEService uart("6e400001-b5a3-f393-e0a9-e50e24dcca9e");
BLECharacteristic rxd("6e400002-b5a3-f393-e0a9-e50e24dcca9e");
BLECharacteristic txd("6e400003-b5a3-f393-e0a9-e50e24dcca9e");
Adafruit_FIFO bleRx(1);
volatile bool bleReset = false;
char pin[7];

void onRx(uint16_t, BLECharacteristic *, uint8_t *data, uint16_t len) { bleRx.write(data, len); }
void onDisconnect(uint16_t, uint8_t) { bleReset = true; }

void startBluetooth() {
  // Fixed per board and shown over USB only, so a stranger nearby cannot erase or reconfigure.
  snprintf(pin, sizeof pin, "%06lu", (unsigned long)((NRF_FICR->DEVICEID[0] ^ NRF_FICR->DEVICEID[1]) % 1000000));
  bleRx.begin(512);
  Bluefruit.autoConnLed(false);
  Bluefruit.configPrphBandwidth(BANDWIDTH_MAX);
  Bluefruit.begin();
  Bluefruit.setName("Onyx");
  Bluefruit.setTxPower(4);
  Bluefruit.Security.setPIN(pin);
  Bluefruit.Periph.setDisconnectCallback(onDisconnect);
  uint16_t mtu = Bluefruit.getMaxMtu(BLE_GAP_ROLE_PERIPH);
  uart.begin();
  txd.setProperties(CHR_PROPS_NOTIFY);
  txd.setPermission(SECMODE_ENC_WITH_MITM, SECMODE_NO_ACCESS);
  txd.setMaxLen(mtu);
  txd.begin();
  rxd.setProperties(CHR_PROPS_WRITE | CHR_PROPS_WRITE_WO_RESP);
  rxd.setPermission(SECMODE_NO_ACCESS, SECMODE_ENC_WITH_MITM);
  rxd.setMaxLen(mtu);
  rxd.setWriteCallback(onRx, true);
  rxd.begin();
  Bluefruit.Advertising.addFlags(BLE_GAP_ADV_FLAGS_LE_ONLY_GENERAL_DISC_MODE);
  Bluefruit.Advertising.addService(uart);
  Bluefruit.ScanResponse.addName();
  Bluefruit.Advertising.restartOnDisconnect(true);
  Bluefruit.Advertising.setInterval(160, 1636); // 100 ms, then about 1 s to save battery
  Bluefruit.Advertising.setFastTimeout(30);
  Bluefruit.Advertising.start(0);
}

// ---------- settings in internal flash ----------
struct Saved { uint32_t version; Settings s; uint32_t sum; };
uint32_t checksum(const Settings &s) {
  uint32_t h = 2166136261u;
  for (int32_t v : s.v) h = (h ^ (uint32_t)v) * 16777619u;
  return h;
}
void loadSettings() {
  loadDefaults(cfg);
  Saved x;
  Adafruit_LittleFS_Namespace::File f(InternalFS);
  if (!f.open("/onyx.cfg", Adafruit_LittleFS_Namespace::FILE_O_READ)) return;
  bool ok = f.read(&x, sizeof x) == (int)sizeof x;
  f.close();
  // Anything doubtful falls back to defaults, where vibration is off.
  if (ok && x.version == 1 && x.sum == checksum(x.s) && settingsValid(x.s)) cfg = x.s;
}
bool saveSettings(const Settings &s) {
  Saved x = {1, s, checksum(s)};
  InternalFS.remove("/onyx.cfg");
  Adafruit_LittleFS_Namespace::File f(InternalFS);
  if (!f.open("/onyx.cfg", Adafruit_LittleFS_Namespace::FILE_O_WRITE)) return false;
  bool ok = f.write((const uint8_t *)&x, sizeof x) == sizeof x;
  f.close();
  return ok;
}

// ---------- recordings ----------
bool readRecord(uint32_t i, Record &r) { return flash.readBuffer(i * 16, (uint8_t *)&r, 16) == 16; }

void findEnd() { // records are contiguous from address 0
  uint32_t lo = 0, hi = capacity;
  Record r;
  while (lo < hi) {
    uint32_t mid = (lo + hi) / 2;
    if (readRecord(mid, r) && r.magic == MAGIC) lo = mid + 1; else hi = mid;
  }
  count = lo;
}

bool append(Record r) {
  if (!logging || eraseBlock >= 0 || count >= capacity) return false;
  r.magic = MAGIC;
  uint32_t addr = count * 16;
  if (addr % SECTOR == 0 && !flash.eraseSector(addr / SECTOR)) return false;
  if (flash.writeBuffer(addr, (const uint8_t *)&r, 16) != 16) return false;
  count++;
  return true;
}
void bootMark() { Record r = {}; r.state = BOOT_MARK; append(r); clockStored = false; }
void clockMark() {
  if (!bootEpoch || clockStored) return;
  Record r = {};
  uint32_t now = bootEpoch + upSeconds;
  r.state = CLOCK_MARK; r.t = upSeconds; r.motion = now & 0xFFFF; r.resp = now >> 16;
  clockStored = append(r);
}

// ---------- accelerometer: its FIFO keeps every sample while flash or Bluetooth is busy ----------
bool imuReady = false;
void imuStart() {
  // Registers per the LSM6DS3TR-C datasheet.
  imuReady = imu.writeRegister(0x0A, 0x00) == IMU_SUCCESS // FIFO off, which also empties it
    && imu.writeRegister(0x11, 0x00) == IMU_SUCCESS       // gyro off
    && imu.writeRegister(0x12, 0x44) == IMU_SUCCESS       // block data update, address auto-increment
    && imu.writeRegister(0x10, 0x60) == IMU_SUCCESS       // accelerometer 416 Hz, +-2 g
    && imu.writeRegister(0x08, 0x01) == IMU_SUCCESS       // accelerometer only into the FIFO
    && imu.writeRegister(0x0A, 0x36) == IMU_SUCCESS;      // FIFO 416 Hz, continuous
}
void readImu() {
  for (int guard = 0; imuReady && guard < 80; guard++) {
    uint8_t st[4];
    if (imu.readRegisterRegion(st, 0x3A, 4) != IMU_SUCCESS) { imuReady = false; return; }
    uint16_t words = st[0] | (st[1] & 0x07) << 8;
    if ((st[1] & 0x40) || st[2] || (st[3] & 0x03)) { imuStart(); return; } // overrun or not at an x value
    int n = min(words / 3, 10);
    if (!n) return;
    uint8_t raw[60];
    if (imu.readRegisterRegion(raw, 0x3E, n * 6) != IMU_SUCCESS) { imuReady = false; return; }
    for (int i = 0; i < n; i++) {
      float v[3];
      for (int k = 0; k < 3; k++) v[k] = (int16_t)(raw[i * 6 + k * 2] | raw[i * 6 + k * 2 + 1] << 8) * 0.061f;
      sig.add(v[0], v[1], v[2]);
      // Real movement ends a pulse at once; the 6 Hz filter keeps most of the motor's own shaking out.
      if (motorOn && sig.now > cfg.v[MOTION_THR]) motorOff();
    }
  }
}

// ---------- once per second ----------
void everySecond() {
  upSeconds++;
  if (upSeconds % 30 == 1) battMv = analogRead(PIN_VBAT) * 3600.0f / 4096 * 1510 / 510;
  Second s = sig.take();
  if (s.samples < SAMPLE_HZ / 2) { // no trustworthy data: leave a gap, never call it quiet
    decider.reset(); state = AWAKE; ladder.step(cfg, false, upSeconds);
    if (!imuReady) { imuStart(); sig.primed = false; }
    shaken = motorOn;
    return;
  }
  bool vibrated = shaken;
  state = decider.step(cfg, s.motion, s.resp, s.snore, vibrated);
  shaken = motorOn || (int32_t)(millis() - motorEndMs) < 300;
  Record r = {};
  r.state = state; r.posture = s.posture; r.t = upSeconds; r.motion = s.motion; r.resp = s.resp; r.snore = s.snore;
  if (vibrated) r.flags |= FLAG_VIBRATED;
  int ms = ladder.step(cfg, state == EVENT, upSeconds);
  if (ms) { r.flags |= FLAG_WOULD_VIBRATE; if (cfg.v[VIB]) pulse(ms); }
  clockMark();
  append(r);
  for (Link *l : {&ble, &usb}) if (l->live)
    l->printf("#live %lu,%u,%u,%u,%u,%u,%u\n", (unsigned long)r.t, r.state, r.flags, r.posture, r.motion, r.resp, r.snore);
}

// ---------- commands ----------
void command(Link &l, char *text) {
  char *args = strchr(text, ' ');
  if (args) *args++ = 0; else args = text + strlen(text);
  // One-letter commands of firmware 1, for the USB terminal.
  const char *c = text;
  if (!strcmp(c, "d")) c = "dump"; else if (!strcmp(c, "e")) c = "erase"; else if (!strcmp(c, "s")) c = "status";
  else if (!strcmp(c, "m")) c = "motor"; else if (!strcmp(c, "l")) { c = "live"; args = (char *)(l.live ? "0" : "1"); }
  const char *err = NULL;
  bool on = !strcmp(args, "1"), toggle = on || !strcmp(args, "0");

  if (!strcmp(c, "hello")) l.printf("#hello proto=1 fw=%s board=xiao_nrf52840_sense\n", FW);
  else if (!strcmp(c, "time")) {
    uint32_t now = strtoul(args, NULL, 10);
    if (now < 1700000000u) err = "range";
    else {
      uint32_t boot = now - upSeconds;
      if (abs((int32_t)(boot - bootEpoch)) > 2) { bootEpoch = boot; clockStored = false; }
      clockMark();
    }
  } else if (!strcmp(c, "status"))
    l.printf("#status t=%lu state=%u batt_mv=%d records=%lu capacity=%lu log=%d live=%d imu=%d\n", (unsigned long)upSeconds, state,
      battMv, (unsigned long)count, (unsigned long)capacity, logging && count < capacity, l.live, imuReady);
  else if (!strcmp(c, "get")) {
    char b[240]; int n = snprintf(b, sizeof b, "#cfg");
    for (int i = 0; i < KEY_COUNT; i++) n += snprintf(b + n, sizeof b - n, " %s=%ld", KEYS[i].name, (long)cfg.v[i]);
    l.printf("%s\n", b);
  } else if (!strcmp(c, "set") || !strcmp(c, "defaults")) {
    Settings next = cfg;
    if (*c == 'd') loadDefaults(next); else err = applySettings(next, args);
    if (!err && !saveSettings(next)) err = "storage";
    if (!err) { cfg = next; if (!cfg.v[VIB]) motorOff(); }
  } else if (!strcmp(c, "log")) {
    if (!toggle) err = "syntax";
    else if (on && !capacity) err = "no flash";
    else if (on && count >= capacity) err = "full";
    else logging = on;
  } else if (!strcmp(c, "live")) { if (toggle) l.live = on; else err = "syntax"; }
  else if (!strcmp(c, "motor")) { if (cfg.v[MOTOR_PWM]) pulse(cfg.v[PULSE1_MS]); else err = "strength is 0"; }
  else if (!strcmp(c, "pin") && &l == &usb) l.printf("#pin %s\n", pin);
  else if (!strcmp(c, "dump")) {
    if (dumpTo || eraseBlock >= 0) err = "busy";
    else {
      dumpTo = &l; dumpAt = 0; dumpEnd = count;
      l.printf("#dump records=%lu\nt,state,flags,posture,motion_mg,resp_0.1mg,snore_0.1mg\n", (unsigned long)dumpEnd);
      return; // #ok follows the last row
    }
  } else if (!strcmp(c, "erase")) {
    if (dumpTo || eraseBlock >= 0) err = "busy";
    else if (!capacity) err = "no flash";
    else { eraseFor = &l; eraseBlock = (capacity * 16 - 1) / BLOCK; return; }
  } else err = "unknown";

  if (err) l.printf("#err %s %s\n", c, err); else l.printf("#ok %s\n", c);
}

void receive(Link &l, char ch) {
  if (ch != '\n' && ch != '\r') {
    if (l.len < sizeof l.line - 1) l.line[l.len++] = ch; else l.overflow = true;
    return;
  }
  l.line[l.len] = 0;
  if (l.overflow) l.print("#err line too long\n"); else if (l.len) command(l, l.line);
  l.len = 0; l.overflow = false;
}

void pumpDump() {
  if (!dumpTo) return;
  Link &l = *dumpTo;
  for (int i = 0; i < 24 && dumpAt < dumpEnd; i++) {
    if (l.room() < 512) return; // leaves space for replies and live rows
    Record r;
    if (!readRecord(dumpAt, r)) { l.print("#err dump read\n"); dumpTo = NULL; return; }
    dumpAt++;
    if (r.magic != MAGIC) continue;
    if (r.state == CLOCK_MARK)
      l.printf("# clock t=%lu epoch=%lu\n", (unsigned long)r.t, (unsigned long)(r.motion | (uint32_t)r.resp << 16));
    else l.printf("%lu,%u,%u,%u,%u,%u,%u\n", (unsigned long)r.t, r.state, r.flags, r.posture, r.motion, r.resp, r.snore);
  }
  if (dumpAt >= dumpEnd && l.room() >= 512) { l.print("# end\n#ok dump\n"); dumpTo = NULL; }
}

// Last block first: if power fails midway, what remains is still contiguous from address 0.
void pumpErase() {
  if (eraseBlock < 0) return;
  bool ok = flash.eraseBlock(eraseBlock);
  if (ok) count = min(count, (uint32_t)eraseBlock * (BLOCK / 16));
  if (ok && --eraseBlock >= 0) return;
  eraseBlock = -1;
  if (ok) { bootMark(); clockMark(); }
  if (eraseFor) eraseFor->print(ok ? "#ok erase\n" : "#err erase flash\n");
  eraseFor = NULL;
}

void sendTo(Link &l) {
  if (!l.used) return;
  uint16_t n = min((size_t)l.used, sizeof l.tx - l.head);
  if (&l == &usb) {
    if (!Serial) { l.head = l.used = 0; return; } // nobody is reading
    n = min((int)n, Serial.availableForWrite());
    if (n) n = Serial.write((const uint8_t *)l.tx + l.head, n);
  } else {
    uint16_t h = Bluefruit.connHandle();
    BLEConnection *conn = Bluefruit.Connection(h);
    if (!conn || !txd.notifyEnabled(h)) return;
    n = min((int)n, conn->getMtu() - 3);
    if (!txd.notify(h, l.tx + l.head, n)) return; // retried on the next pass
  }
  l.head = (l.head + n) % sizeof l.tx;
  l.used -= n;
}

void dropLink(Link &l) {
  if (dumpTo == &l) dumpTo = NULL;
  if (eraseFor == &l) eraseFor = NULL; // the erase itself carries on
  l.reset();
}

void setup() {
  pinMode(MOTOR_PIN, OUTPUT); digitalWrite(MOTOR_PIN, LOW);
  motorTimer.begin(500, motorTimeout, NULL, false);
  // Keep low: Seeed warns that driving this pin high while charging can damage the board.
  pinMode(VBAT_ENABLE, OUTPUT); digitalWrite(VBAT_ENABLE, LOW);
  analogReadResolution(12); analogReference(AR_INTERNAL); // 0-3.6 V
  Serial.begin(115200);
  InternalFS.begin();
  loadSettings();
  if (flash.begin()) { capacity = flash.size() / 16; findEnd(); }
  logging = capacity > 0;
  bootMark();
  sig.init(SAMPLE_HZ);
  startBluetooth();
  imu.settings.gyroEnabled = 0;
  imu.begin();
  Wire1.setClock(400000);
  imuStart();
  lastMs = millis();
}

void loop() {
  if (motorOn && (int32_t)(millis() - motorEndMs) >= 0) motorOff(); // backup for motorTimer
  readImu();
  if (millis() - lastMs >= 1000) { lastMs += 1000; everySecond(); }
  if (bleReset) { bleReset = false; dropLink(ble); bleRx.clear(); }
  uint8_t ch;
  while (bleRx.read(&ch, 1)) receive(ble, ch);
  while (Serial.available()) receive(usb, Serial.read());
  pumpErase();
  pumpDump();
  sendTo(ble);
  sendTo(usb);
  if (!dumpTo && eraseBlock < 0) delay(10); // lets the chip sleep between batches
}
