// The battery gauge (the display board). The board can only see the battery's voltage, halved onto a pin; it has no
// wire that says "charging". A voltage read once is noisy and sags whenever the radio talks, and on USB it is the
// charger's voltage, not the battery's, so (the owner, 2026-12-22: it jumped a few percent up and down, and said 100% the
// moment it was plugged in):
//   - a reading is 32 samples, taken every two seconds and worked into a slow average (about half a minute)
//   - percent comes from a lithium cell's own curve, not a straight line, and is shown in steps of 5
//   - on the battery the number only walks down, a step at a time, once the average is clearly past the step
//   - plugged in is told from the voltage itself: a jump up that stays, a climb over ten minutes, or more than a
//     cell can hold. It then says "Charging" (no percent: there is no honest one), and "Full" once it has sat at the
//     top for twenty minutes. A drop that stays, or ten minutes below the top without climbing, is the battery again.
//   - turned on already near the top, it says "Full", which is true of a full battery and of a finished charge alike
// Plain C++ with no board in it, so it is run on a computer too (board/tools/batt_host.cpp).
#pragma once
#include <stdint.h>
#include <stdio.h>

class BattGauge {
public:
  // one reading: millivolts at the battery, and the clock in milliseconds
  void feed(float mv, uint32_t now) {
    if (avg == 0) {                                      // the start: near the top it cannot tell a full battery from the charger, and "Full" is true of both
      avg = mv; minuteAt = now; charging = mv > 4140; if (mv >= 4170) { topSince = now ? now : 1; full = true; startFull = true; }
    }
    const float step = mv - avg;
    up = step > 50 ? up + 1 : 0; down = step < -50 ? down + 1 : 0;
    if (up >= 2 || mv > 4230) { if (!charging) { plugged(); n = 0; } avg = mv > avg ? mv : avg; up = 0; }
    else if (down >= 2) { if (charging) { unplugged(); n = 0; } avg = mv; down = 0; }
    else avg += step / 16;
    if (now - minuteAt >= 60000) {                       // once a minute: how far it has moved in (up to) ten minutes
      minuteAt = now; if (n < 11) hist[n++] = avg; else { for (int i = 0; i < 10; i++) hist[i] = hist[i + 1]; hist[10] = avg; }
      const float rise = avg - hist[0];
      if (!charging && n >= 4 && rise > 25) plugged();
      else if (charging && n >= 11 && avg < 4150 && rise < 4) unplugged();   // a charge below the top always climbs
    }
    if (charging) { if (avg >= 4170) { if (!topSince) topSince = now ? now : 1; } else { topSince = 0; startFull = false; } full = topSince && (startFull || now - topSince >= 20UL * 60000); }
    else {
      const int p = percent(avg);
      if (shown < 0) shown = (p + 2) / 5 * 5;
      else if (p < shown - 3) shown -= 5;                // down a step, once clearly past it
      else if (p > shown + 8) shown = p / 5 * 5;         // up only when it is plainly more (a charge that was missed)
      if (shown < 0) shown = 0;
      if (shown > 100) shown = 100;
    }
  }
  // what the screen says, and how bad it is (0 fine, 1 low, 2 nearly empty)
  void text(char *t, size_t n) const {
    if (avg > 4300) snprintf(t, n, "USB"); else if (charging) snprintf(t, n, full ? "Full" : "Charging"); else snprintf(t, n, "%d%%", shown);
  }
  int level() const { return charging ? 0 : shown < 15 ? 2 : shown < 30 ? 1 : 0; }
  bool onCharge() const { return charging; }
  float millivolts() const { return avg; }
  // a resting lithium cell: percent for a voltage, every 5 percent from 0 to 100
  static int percent(float mv) {
    static const uint16_t at[21] = { 3300, 3610, 3690, 3710, 3730, 3750, 3770, 3790, 3800, 3820, 3840, 3850, 3870, 3910, 3950, 3980, 4020, 4080, 4110, 4150, 4200 };
    if (mv <= at[0]) return 0;
    if (mv >= at[20]) return 100;
    int i = 0; while (mv >= at[i + 1]) i++;
    return i * 5 + (int)((mv - at[i]) * 5 / (at[i + 1] - at[i]));
  }
private:
  void plugged() { charging = true; topSince = 0; full = false; startFull = false; }
  void unplugged() { charging = false; shown = -1; topSince = 0; full = false; startFull = false; }
  float avg = 0, hist[11] = { 0 };
  bool charging = false, full = false, startFull = false;
  int shown = -1, up = 0, down = 0, n = 0;
  uint32_t minuteAt = 0, topSince = 0;
};
