// The board's picking-out of the ECG, run on a computer: ecgkeep in.bin out.bin [room] [seed]
// The report is fed in pieces of uneven size, as it arrives on the board; out.bin is what the board would hand on
// (the first block, then the kept pieces as one block). tools/ecgkeep_check.mjs compares the strips.
#include "../src/ecgkeep.h"
#include <cstdio>
#include <cstdlib>
#include <vector>
int main(int argc, char **argv) {
  if (argc < 3) { fprintf(stderr, "usage: ecgkeep in.bin out.bin [room] [seed]\n"); return 2; }
  FILE *f = fopen(argv[1], "rb"); if (!f) return 2; std::vector<uint8_t> d; uint8_t b[4096]; size_t n; while ((n = fread(b, 1, sizeof b, f)) > 0) d.insert(d.end(), b, b + n); fclose(f);
  const size_t room = argc > 3 ? (size_t)atol(argv[3]) : 32768; srand(argc > 4 ? atoi(argv[4]) : 1);
  // the holding area as on the board: the first block at its start, the picked pieces behind it
  std::vector<uint8_t> hold(room); EcgIntake in; in.begin(hold.data(), room);
  size_t at = 0, pastAt = 0;
  while (at < d.size()) { size_t take = 1 + rand() % 1024; if (take > d.size() - at) take = d.size() - at; in.data((uint32_t)at, d.data() + at, take); at += take; if (!pastAt && in.past()) pastAt = at; }
  const uint32_t first = in.first; EcgKeep &k = in.keep;
  if (!first || in.len != first) { fprintf(stderr, "no first block\n"); return 1; }
  FILE *o = fopen(argv[2], "wb"); fwrite(hold.data(), 1, first, o); size_t wrote = first;
  const bool any = k.finish([&](const uint8_t *p, size_t len) { wrote += len; return fwrite(p, 1, len, o) == len; }); fclose(o);
  printf("%zu bytes in; first block %u; kept %d pieces in %zu bytes; out %zu bytes%s; everything wanted had come by byte %zu (%d%%)\n", d.size(), first, k.pieces(), k.bytes(), wrote, any ? "" : " (no ECG kept)", pastAt, (int)(pastAt * 100 / d.size()));
  return 0;
}
