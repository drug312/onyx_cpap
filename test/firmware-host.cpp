// Runs the firmware's own logic on a computer; driven by firmware.test.js.
#include <stdio.h>
#include <vector>
#include <map>
#include "../firmware/onyx_logger/logic.h"
#include "../firmware/onyx_logger/storage.h"

// NOR flash: writes only clear bits, erases set them. `budget` bytes in, the power fails.
struct FakeFlash {
  std::vector<uint8_t> m; long budget = -1; bool violated = false;
  explicit FakeFlash(int sectors) : m(sectors * SECTOR, 0xFF) {}
  bool read(uint32_t a, void *p, uint32_t n) { memcpy(p, &m[a], n); return true; }
  bool write(uint32_t a, const void *p, uint32_t n) {
    for (uint32_t i = 0; i < n; i++) {
      if (!budget) return false;
      if (budget > 0) budget--;
      uint8_t v = ((const uint8_t *)p)[i];
      if (m[a + i] != 0xFF) violated = true; // wrote over something
      m[a + i] &= v;
    }
    return true;
  }
  bool eraseSector(uint32_t s) {
    if (budget >= 0) { if (budget < 20) { budget = 0; return false; } budget -= 20; }
    memset(&m[s * SECTOR], 0xFF, SECTOR); return true;
  }
};
#define CHECK(x) do { if (!(x)) { printf("line %d: %s\n", __LINE__, #x); exit(1); } } while (0)

void ringTest() {
  FakeFlash f(4); Record r = {}, q;
  { RingLog<FakeFlash> l(f); l.begin(4, 7); uint32_t n = 0;
    while (l.append(r)) r.t = ++n;
    CHECK(n == 340 && l.room() == 0 && l.first() == 0);          // full: stops, keeps everything
    auto before = f.m; CHECK(!l.append(r)); CHECK(before == f.m);
    CHECK(!l.freeTo(341)); CHECK(l.freeTo(200)); while (l.busy()) l.pump();
    CHECK(l.first() == 170 && l.read(170, q) && q.t == 170 && !l.read(169, q)); // whole sectors only
    CHECK(l.room() == 170 && l.append(r) && l.next() == 341); }
  { RingLog<FakeFlash> l(f); l.begin(4, 9);                      // restart after wrapping
    CHECK(l.log == 7 && l.first() == 170 && l.next() == 341);
    l.freeTo(341); while (l.busy()) l.pump(); CHECK(l.first() == 340 && l.next() == 341);
    l.wipe(); while (l.busy()) l.pump(); CHECK(l.first() == l.next() && l.next() > 341 && l.append(r)); }
  { FakeFlash old(4); old.m[0] = 0xA5; auto before = old.m;       // firmware 1 data is left alone
    RingLog<FakeFlash> l(old); l.begin(4, 1); CHECK(l.foreign && !l.append(r) && before == old.m);
    l.wipe(); while (l.busy()) l.pump(); CHECK(l.append(r)); }
  // Random work with the power cut at random points: nothing unconfirmed may ever be lost.
  srand(5); int cuts = 0;
  for (int run = 0; run < 300; run++) {
    FakeFlash g(4); uint32_t value = 0, freed = 0; std::map<uint32_t, uint32_t> kept; uint32_t log = 0;
    for (int life = 0; life < 6; life++) {
      g.budget = -1; RingLog<FakeFlash> l(g); l.begin(4, rand() | 1);
      if (l.foreign) { CHECK(kept.empty()); l.wipe(); while (l.busy()) l.pump(); }
      if (!kept.empty()) CHECK(l.log == log);
      for (auto &k : kept) if (k.first >= freed) CHECK(l.read(k.first, q) && q.t == k.second && q.crc == crc16(&q, offsetof(Record, crc)));
      log = l.log; g.budget = rand() % 30000; cuts++;
      while (g.budget) {
        int what = rand() % 100;
        if (what < 97) { uint32_t i; r.t = ++value; if (l.append(r)) { i = l.next() - 1; kept[i] = value; } else if (!l.room()) { if (rand() % 3 == 0) break; } }
        else { uint32_t to = l.first() + rand() % (l.next() - l.first() + 1); l.freeTo(to); freed = to > freed ? to : freed; }
        if (g.budget) l.pump();
      }
      CHECK(!g.violated);
    }
  }
  printf("ok %d", cuts);
}
int main(int argc, char **argv) {
  Settings c; loadDefaults(c);
  if (!strcmp(argv[1], "classify")) { // stdin: motion resp snore flags
    Decider d; unsigned m, r, s, f;
    while (scanf("%u %u %u %u", &m, &r, &s, &f) == 4) printf("%u\n", d.step(c, m, r, s, f & 2));
  } else if (!strcmp(argv[1], "keys")) {
    for (auto &k : KEYS) printf("%s %d %d %d\n", k.name, (int)k.min, (int)k.max, (int)k.def);
  } else if (!strcmp(argv[1], "set")) {
    const char *e = applySettings(c, argv[2]); printf("%s", e ? e : "ok");
    for (int v : c.v) printf(" %d", v);
  } else if (!strcmp(argv[1], "ladder")) {
    Ladder l; for (int t = 100; t < 200; t++) if (int ms = l.step(c, t != 180, t)) printf("%d:%d ", t, ms);
  } else if (!strcmp(argv[1], "ring")) { ringTest();
  } else if (!strcmp(argv[1], "record")) { // one packed record as hex, to compare with records.js
    Record r = {}; r.state = 3; r.flags = 1; r.posture = 4; r.t = 70000; r.motion = 300; r.resp = 21; r.snore = 9; r.sound = 41; r.batt = 195;
    for (int i = 0; i < 15; i++) r.wave[i] = i * 700 - 5000;
    seal(r); for (size_t i = 0; i < sizeof r; i++) printf("%02x", ((uint8_t *)&r)[i]);
  } else if (!strcmp(argv[1], "tone")) { // 1 g on z plus a sine; prints the third second
    float hz = atof(argv[2]), amp = atof(argv[3]); static Signal g; g.init(416); Second o = {};
    for (int s = 0; s < 20; s++) { for (int i = 0; i < 416; i++) g.add(0, 0, 1000 + amp * sinf(2 * M_PI * hz * (s * 416 + i) / 416)); o = g.take(); }
    printf("%u %u %u %u", o.motion, o.resp, o.snore, o.posture);
    for (int v : o.wave) printf(" %d", v);
  }
}
