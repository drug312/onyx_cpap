// Hardware-free logic, shared with the host tests in test/firmware.test.js.
#pragma once
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>

enum : uint8_t { AWAKE = 0, ASLEEP = 1, SUSPECT = 2, EVENT = 3 };
enum : uint8_t { FLAG_WOULD_VIBRATE = 1, FLAG_VIBRATED = 2 };
static const int MOTOR_PWM_MAX = 178; // 3 V motor on a battery of up to 4.2 V: never above 70%

// ---------- settings: same keys, limits and defaults as settings.js ----------
enum Key { MOTION_THR, SLEEP_AFTER, RESP_THR, SNORE_THR, QUIET_S, VIB, MOTOR_PWM, PULSE1_MS, PULSE2_MS, KEY_COUNT };
struct KeyInfo { const char *name; int32_t min, max, def; };
static const KeyInfo KEYS[KEY_COUNT] = {
  {"motion_thr", 10, 2000, 80}, {"sleep_after", 10, 3600, 240}, {"resp_thr", 1, 1000, 20},
  {"snore_thr", 1, 1000, 20},   {"quiet_s", 4, 60, 8},          {"vib", 0, 1, 0},
  {"motor_pwm", 0, MOTOR_PWM_MAX, 120}, {"pulse1_ms", 50, 2000, 500}, {"pulse2_ms", 50, 3000, 1500},
};
struct Settings { int32_t v[KEY_COUNT]; };

inline void loadDefaults(Settings &s) { for (int i = 0; i < KEY_COUNT; i++) s.v[i] = KEYS[i].def; }
inline bool settingsValid(const Settings &s) {
  for (int i = 0; i < KEY_COUNT; i++) if (s.v[i] < KEYS[i].min || s.v[i] > KEYS[i].max) return false;
  return true;
}
// Applies "key=value key=value" to s only if every pair is valid. Returns NULL, or the reason.
// Modifies args.
inline const char *applySettings(Settings &s, char *args) {
  Settings next = s;
  int count = 0;
  for (char *save = NULL, *p = strtok_r(args, " ", &save); p; p = strtok_r(NULL, " ", &save), count++) {
    char *eq = strchr(p, '='), *end = NULL;
    if (!eq || !eq[1]) return "syntax";
    *eq = 0;
    long v = strtol(eq + 1, &end, 10);
    if (*end) return "syntax";
    int k = 0;
    while (k < KEY_COUNT && strcmp(KEYS[k].name, p)) k++;
    if (k == KEY_COUNT) return "unknown key";
    if (v < KEYS[k].min || v > KEYS[k].max) return "range";
    next.v[k] = v;
  }
  if (!count) return "syntax";
  s = next;
  return NULL;
}

// ---------- signal ----------
struct LowPass {
  float a, y;
  void init(float fc, float fs) { a = 1 - expf(-2 * (float)M_PI * fc / fs); y = 0; }
  float step(float x) { return y += a * (x - y); }
};

struct Second { uint16_t motion, resp, snore; uint8_t posture; uint16_t samples; int16_t wave[15]; };

// Input in mg. wave: five 0.2 s averages per axis below 2 Hz, which keeps slow neck tilt. motion: peak below 6 Hz. resp: RMS 0.15-2.5 Hz. snore: RMS 20-100 Hz.
struct Signal {
  LowPass base, lpResp, lpMotion, lpSnore, lpTop, axis[3], slow[3];
  static const int WAVE_MAX = 800; // more than the sensor FIFO can hand over at once
  float w[WAVE_MAX][3];
  bool primed = false;
  float peak = 0, now = 0; double sumResp = 0, sumSnore = 0; uint32_t n = 0;
  void init(float fs) {
    base.init(0.15f, fs); lpResp.init(2.5f, fs); lpMotion.init(6, fs); lpSnore.init(20, fs); lpTop.init(100, fs);
    for (auto &f : axis) f.init(0.5f, fs);
    for (auto &f : slow) f.init(2, fs);
  }
  void add(float x, float y, float z) {
    float m = sqrtf(x * x + y * y + z * z);
    if (!primed) { // start settled at 1 g instead of ramping up from zero
      base.y = lpResp.y = lpMotion.y = lpSnore.y = lpTop.y = m;
      axis[0].y = slow[0].y = x; axis[1].y = slow[1].y = y; axis[2].y = slow[2].y = z;
      primed = true;
    }
    float b = base.step(m), r = lpResp.step(m) - b;
    now = fabsf(lpMotion.step(m) - b);
    float top = lpTop.step(m), s = top - lpSnore.step(top);
    axis[0].step(x); axis[1].step(y); axis[2].step(z);
    float v[3] = {x, y, z};
    for (int k = 0; k < 3; k++) { float q = slow[k].step(v[k]); if (n < WAVE_MAX) w[n][k] = q; }
    if (now > peak) peak = now;
    sumResp += r * r; sumSnore += s * s; n++;
  }
  static uint16_t clamp(float v) { return v > 65535 ? 65535 : (uint16_t)(v + 0.5f); }
  Second take() {
    Second o = {};
    o.samples = n > 65535 ? 65535 : n;
    if (n) { o.motion = clamp(peak); o.resp = clamp(10 * sqrt(sumResp / n)); o.snore = clamp(10 * sqrt(sumSnore / n)); }
    uint32_t m = n < WAVE_MAX ? n : WAVE_MAX;
    for (uint32_t b = 0; b < 5 && m >= 5; b++) for (int a = 0; a < 3; a++) {
      float sum = 0; uint32_t from = m * b / 5, to = m * (b + 1) / 5;
      for (uint32_t i = from; i < to; i++) sum += w[i][a];
      o.wave[b * 3 + a] = (int16_t)lroundf(10 * sum / (to - from));
    }
    int k = 0;
    for (int i = 1; i < 3; i++) if (fabsf(axis[i].y) > fabsf(axis[k].y)) k = i;
    o.posture = k * 2 + (axis[k].y < 0);
    peak = 0; sumResp = sumSnore = 0; n = 0;
    return o;
  }
};

// ---------- once-per-second decision; classify() in parser.js must match ----------
struct Decider {
  uint32_t still = 0, quiet = 0;
  void reset() { still = quiet = 0; }
  // vibrated: our own motor shook the sensor, so this second says nothing about breathing.
  uint8_t step(const Settings &c, uint16_t motion, uint16_t resp, uint16_t snore, bool vibrated) {
    if (motion > c.v[MOTION_THR]) { reset(); return AWAKE; }
    if (++still < (uint32_t)c.v[SLEEP_AFTER]) return AWAKE;
    if (!vibrated) quiet = resp >= c.v[RESP_THR] || snore >= c.v[SNORE_THR] ? 0 : quiet + 1;
    return quiet >= (uint32_t)c.v[QUIET_S] ? EVENT : quiet >= 3 ? SUSPECT : ASLEEP;
  }
};

// Three pulses, 5 s apart, then a one-minute pause that outlasts the event.
struct Ladder {
  int tries = 0; uint32_t next = 0;
  // Returns the pulse length to start now, or 0.
  int step(const Settings &c, bool event, uint32_t t) {
    if (!event) { if (tries) { tries = 0; next = t; } return 0; }
    if (t < next) return 0;
    int ms = tries == 0 ? c.v[PULSE1_MS] : c.v[PULSE2_MS];
    if (++tries == 3) { tries = 0; next = t + 60; } else next = t + 5;
    return ms;
  }
};
