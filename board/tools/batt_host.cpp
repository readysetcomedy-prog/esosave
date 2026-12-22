// The battery gauge run on a computer against made-up voltages: g++ -std=c++17 -I../src batt_host.cpp -o batt && ./batt
#include "battery.h"
#include <stdlib.h>
#include <string.h>
#include <string>
#include <vector>
static int bad = 0;
static void want(bool ok, const char *what) { printf("%s  %s\n", ok ? "ok  " : "FAIL", what); if (!ok) bad++; }
static float noise(float n) { return ((rand() % 2001) / 1000.0f - 1) * n; }
int main() {
  srand(7); char t[12];
  { // on the battery, a slow fall from 4.05 V to 3.60 V over six hours, with noise and the radio's sag: never up, never more than a step at a time
    BattGauge g; uint32_t now = 1000; int last = -1, ups = 0, jumps = 0, changes = 0, wrong = 0; std::string first;
    for (int i = 0; i < 6 * 1800; i++, now += 2000) {
      float mv = 4050 - 450.0f * i / (6 * 1800) + noise(12) - (i % 40 < 3 ? 35 : 0);
      g.feed(mv, now); g.text(t, sizeof(t)); if (first.empty()) first = t;
      int p = atoi(t); if (last >= 0 && p != last) { changes++; if (p > last) ups++; if (abs(p - last) > 5) jumps++; } last = p;
      if (strchr(t, '%') == NULL && wrong++ == 0) bad++, printf("FAIL  said %s on the battery at minute %u\n", t, now / 60000);
    }
    printf("      started %s, ended %s, %d changes\n", first.c_str(), t, changes);
    want(ups == 0, "on the battery the number never goes up"); want(jumps == 0, "and moves one step at a time"); want(changes < 25, "and changes no more than the steps there are");
    want(atoi(t) <= 10, "3.60 V is nearly empty");
  }
  { // steady at 3.90 V with noise and sag for an hour: one number the whole time
    BattGauge g; uint32_t now = 1000; std::string was; int changes = 0;
    for (int i = 0; i < 1800; i++, now += 2000) { g.feed(3900 + noise(15) - (i % 25 < 2 ? 40 : 0), now); g.text(t, sizeof(t)); if (!was.empty() && was != t) changes++; was = t; }
    printf("      says %s\n", t); want(changes == 0, "a steady battery shows one number");
  }
  { // 3.80 V, then plugged in: up 90 mV at once and climbing to 4.20 V over two hours, held there; then unplugged
    BattGauge g; uint32_t now = 1000; std::string seen;
    for (int i = 0; i < 300; i++, now += 2000) g.feed(3800 + noise(12), now);
    g.text(t, sizeof(t)); printf("      before: %s\n", t); want(strchr(t, '%') != NULL && atoi(t) < 60, "before the plug it is a percent, and not 100");
    int pctWhile = 0; uint32_t fullAt = 0, start = now, at42 = 0;
    for (int i = 0; i < 3 * 1800; i++, now += 2000) {
      float v = 3890 + 310.0f * i / 3600; if (v > 4200) v = 4200; if (v >= 4175 && !at42) at42 = now;
      g.feed(v + noise(10), now); g.text(t, sizeof(t));
      if (i > 3 && strchr(t, '%')) pctWhile++; if (!fullAt && !strcmp(t, "Full")) fullAt = now;
    }
    want(pctWhile == 0, "plugged in, it says Charging within seconds and never a percent");
    printf("      Full %u min after reaching 4.17 V\n", fullAt ? (fullAt - at42) / 60000 : 0);
    want(fullAt && fullAt - at42 >= 18 * 60000 && fullAt - at42 <= 23 * 60000, "Full only after it has sat at the top a while");
    int n = 0; for (int i = 0; i < 60; i++, now += 2000) { g.feed(4120 + noise(10), now); g.text(t, sizeof(t)); if (i > 3 && !strchr(t, '%')) n++; }
    printf("      unplugged: %s\n", t); want(n == 0 && atoi(t) >= 85, "unplugged, it is a percent again within seconds, near the top");
  }
  { // started already plugged in at 3.95 V and climbing slowly (no jump to see): told from the climb within a few minutes
    BattGauge g; uint32_t now = 1000, at = 0;
    for (int i = 0; i < 600; i++, now += 2000) { g.feed(3950 + 100.0f * i / 600 + noise(10), now); if (!at && g.onCharge()) at = now; }
    printf("      seen charging after %u min\n", at / 60000); want(at && at < 8 * 60000, "a charge with no jump is told from the climb");
  }
  { // started unplugged while it thinks charging cannot happen: a full battery at 4.19 V, off the charger, falling slowly
    BattGauge g; uint32_t now = 1000;
    for (int i = 0; i < 1800; i++, now += 2000) g.feed(4190 - 80.0f * i / 1800 + noise(10), now);
    g.text(t, sizeof(t)); printf("      says %s\n", t); want(strchr(t, '%') != NULL, "a full battery off the charger is a percent once it is off the top");
    BattGauge h; h.feed(4185, 1000); h.text(t, sizeof(t)); want(!strcmp(t, "Full"), "and turned on at the top it says Full");
  }
  { BattGauge g; g.feed(4900, 1000); g.text(t, sizeof(t)); want(!strcmp(t, "USB"), "no battery, on USB alone: USB"); }
  want(BattGauge::percent(4200) == 100 && BattGauge::percent(3300) == 0 && BattGauge::percent(3840) == 50, "the curve's ends and middle");
  printf(bad ? "\n%d FAILED\n" : "\nall passed\n", bad); return bad ? 1 : 0;
}
