// Runs the firmware's own logic on a computer; driven by firmware.test.js.
#include <stdio.h>
#include "../firmware/onyx_logger/logic.h"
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
  } else if (!strcmp(argv[1], "tone")) { // 1 g on z plus a sine; prints the third second
    float hz = atof(argv[2]), amp = atof(argv[3]); Signal g; g.init(416); Second o = {};
    for (int s = 0; s < 20; s++) { for (int i = 0; i < 416; i++) g.add(0, 0, 1000 + amp * sinf(2 * M_PI * hz * (s * 416 + i) / 416)); o = g.take(); }
    printf("%u %u %u %u", o.motion, o.resp, o.snore, o.posture);
  }
}
