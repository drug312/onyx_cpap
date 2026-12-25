// Pretend hardware, so that the real firmware.cpp runs on a computer; driven by simulated.test.js.
// Time stands still except during the test-only command "!run <seconds>".
#pragma once
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <stdarg.h>
#include <string.h>
#include <math.h>
#include <poll.h>
#include <unistd.h>
#include <string>
#include <vector>
#include <deque>
#define min(a, b) ((a) < (b) ? (a) : (b))
#define max(a, b) ((a) > (b) ? (a) : (b))
#define constrain(x, a, b) ((x) < (a) ? (a) : (x) > (b) ? (b) : (x))
enum { LOW, HIGH, INPUT, OUTPUT, D2 = 2, LED_RED = 11, VBAT_ENABLE = 14, PIN_VBAT = 32, AR_INTERNAL };
inline uint32_t vclock = 0, budget = 0; inline int pwmNow = 0, pwmMax = 0; inline uint32_t motorMs = 0;
typedef void *TimerHandle_t;
struct SoftwareTimer { // like the real one: setPeriod leaves a stopped timer stopped
  void (*cb)(TimerHandle_t) = NULL; uint32_t period = 0, due = 0; bool active = false; static inline SoftwareTimer *one = NULL;
  void begin(uint32_t ms, void (*f)(TimerHandle_t), void *, bool) { period = ms; cb = f; one = this; }
  bool setPeriod(uint32_t ms) { period = ms; due = vclock + ms; return true; }
  bool start() { active = true; due = vclock + period; return true; }
};
inline void tick() { vclock++; budget--; if (pwmNow) motorMs++; SoftwareTimer *t = SoftwareTimer::one; if (t && t->active && vclock >= t->due) { t->active = false; t->cb(NULL); } }
inline uint32_t millis() { return vclock; }
inline uint32_t micros() { return vclock * 1000; }
inline void delay(int ms) { if (!budget) usleep(200); while (ms-- && budget) tick(); }
inline void pinMode(int, int) {} inline void digitalWrite(int, int) {}
inline void analogWrite(int, int v) { pwmNow = v; pwmMax = max(pwmMax, v); }
inline int analogRead(int) { return 1500; } inline void analogReadResolution(int) {} inline void analogReference(int) {}
inline void noInterrupts() {} inline void interrupts() {}
struct { uint32_t DEVICEID[2] = {1, 2}; } inline ficr; inline auto *NRF_FICR = &ficr;
enum { NRF_SUCCESS = 0 };
inline int sd_rand_application_vector_get(uint8_t *p, uint8_t n) { memset(p, 0x5A, n); return 0; }

struct SerialStub {
  std::string in; bool running = false;
  void begin(int) {} operator bool() { return true; }
  int available() {
    if (running) { if (budget) return 0; running = false; printf("#stub pwm=%d max=%d ms=%u\n#ok !run\n", pwmNow, pwmMax, motorMs); fflush(stdout); }
    pollfd p = {0, POLLIN, 0}; char b[512];
    while (poll(&p, 1, 0) > 0) { int n = ::read(0, b, sizeof b); if (n <= 0) exit(0); in.append(b, n); }
    if (in.rfind("!run ", 0) == 0 && in.find('\n') != std::string::npos) { budget = atoi(&in[5]) * 1000; in.erase(0, in.find('\n') + 1); running = true; return 0; }
    return in.size();
  }
  int read() { int c = (uint8_t)in[0]; in.erase(0, 1); return c; }
  int availableForWrite() { return 256; }
  size_t write(const uint8_t *p, size_t n) { fwrite(p, 1, n, stdout); fflush(stdout); return n; }
} inline Serial;

struct WireStub { void setClock(int) {} } inline Wire1;
enum status_t { IMU_SUCCESS }; enum { I2C_MODE };
struct LSM6DS3 { // 416 Hz FIFO; breathing at 18 a minute that stops for 15 s of every 200 s
  struct { int gyroEnabled; } settings; uint32_t taken = 0;
  LSM6DS3(int, int) {} void begin() {}
  uint32_t made() { return (uint64_t)vclock * 416 / 1000; }
  status_t writeRegister(uint8_t reg, uint8_t v) { if (reg == 0x0A && !v) taken = made(); return IMU_SUCCESS; }
  status_t readRegisterRegion(uint8_t *o, uint8_t reg, uint8_t n) {
    if (reg == 0x3A) { uint32_t w = (made() - taken) * 3; o[0] = w; o[1] = min(w, 2047u) >> 8 | (w > 2047 ? 0x40 : 0); o[2] = o[3] = 0; return IMU_SUCCESS; }
    for (int i = 0; i < n / 6; i++, taken++) {
      double t = taken / 416.0; bool quiet = fmod(t, 200) >= 100 && fmod(t, 200) < 115;
      double z = 1000 + (quiet ? 0 : 12 * sin(2 * M_PI * 0.3 * t)) + (pwmNow ? (taken % 2 ? 150 : -150) : 0);
      int16_t v[3] = {0, 0, (int16_t)(z / 0.061)}; memcpy(o + i * 6, v, 6);
    }
    return IMU_SUCCESS;
  }
};
struct PDMStub { void setBufferSize(int) {} void onReceive(void (*)()) {} void begin(int, int) {} void setGain(int) {} int read(void *, size_t) { return 0; } } inline PDM;

struct Adafruit_FlashTransport_QSPI {};
struct Adafruit_SPIFlash { std::vector<uint8_t> m; Adafruit_SPIFlash(void *) : m(16 * 4096, 0xFF) {} // 16 sectors: 1360 records
  bool begin() { return true; } uint32_t size() { return m.size(); }
  uint32_t readBuffer(uint32_t a, uint8_t *p, uint32_t n) { memcpy(p, &m[a], n); return n; }
  uint32_t writeBuffer(uint32_t a, const uint8_t *p, uint32_t n) { for (uint32_t i = 0; i < n; i++) m[a + i] &= p[i]; return n; }
  bool eraseSector(uint32_t s) { memset(&m[s * 4096], 0xFF, 4096); return true; } };
struct FsStub { std::string file; void begin() {} void remove(const char *) { file.clear(); } } inline InternalFS;
namespace Adafruit_LittleFS_Namespace { enum { FILE_O_READ, FILE_O_WRITE };
struct File { FsStub &f; File(FsStub &x) : f(x) {} bool open(const char *, int m) { return m == FILE_O_WRITE || f.file.size(); } void close() {}
  int read(void *p, size_t n) { n = min(n, f.file.size()); memcpy(p, f.file.data(), n); return n; }
  size_t write(const uint8_t *p, size_t n) { f.file.append((const char *)p, n); return n; } }; }

// Bluetooth is only stubbed out; it needs the real board.
struct Adafruit_FIFO { Adafruit_FIFO(int) {} void begin(int) {} void write(void *, int) {} int read(void *, int) { return 0; } void clear() {} };
struct BLEService { BLEService(const char *) {} void begin() {} };
struct BLECharacteristic { BLECharacteristic(const char *) {} void setProperties(int) {} void setPermission(int, int) {} void setMaxLen(int) {} void begin() {}
  void setWriteCallback(void (*)(uint16_t, BLECharacteristic *, uint8_t *, uint16_t), bool) {} bool notifyEnabled(int) { return false; } bool notify(int, void *, int) { return false; } };
enum { BANDWIDTH_MAX, BLE_GAP_ROLE_PERIPH, CHR_PROPS_NOTIFY, CHR_PROPS_WRITE, CHR_PROPS_WRITE_WO_RESP, SECMODE_ENC_WITH_MITM, SECMODE_NO_ACCESS, BLE_GAP_ADV_FLAGS_LE_ONLY_GENERAL_DISC_MODE };
struct BLEConnection { int getMtu() { return 23; } };
struct { void autoConnLed(bool) {} void configPrphBandwidth(int) {} void begin() {} void setName(const char *) {} void setTxPower(int) {} int getMaxMtu(int) { return 247; }
  uint16_t connHandle() { return 0; } BLEConnection *Connection(int) { return NULL; }
  struct { void setPIN(const char *) {} } Security; struct { void setDisconnectCallback(void (*)(uint16_t, uint8_t)) {} } Periph;
  struct { void addFlags(int) {} void addService(BLEService &) {} void addName() {} void restartOnDisconnect(bool) {} void setInterval(int, int) {} void setFastTimeout(int) {} void start(int) {} } Advertising, ScanResponse; } inline Bluefruit;
