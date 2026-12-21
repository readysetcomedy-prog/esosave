// The board's ZMODEM receiver, run on a computer against a real sender: `zrx_host out.bin [wantOnly] -- sz file`.
// The sender is started with its input and output joined to the receiver, as the Bluetooth link joins them.
#include "../src/zmodem.h"
#include <cstdio>
#include <cstdlib>
#include <string>
#include <vector>
#include <unistd.h>
#include <poll.h>
#include <sys/wait.h>
#include <time.h>
static int toSender = -1; static std::vector<uint8_t> got; static bool finished = false, okEnd = false; static std::string why, fname; static uint32_t fsize = 0; static size_t sent = 0;
static uint32_t ms() { timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return (uint32_t)(t.tv_sec * 1000 + t.tv_nsec / 1000000); }
int main(int argc, char **argv) {
  if (argc < 4) { fprintf(stderr, "usage: zrx_host out.bin [wantOnly] -- sender args...\n"); return 2; }
  int a = 2; uint32_t wantOnly = 0; if (std::string(argv[a]) != "--") wantOnly = (uint32_t)atol(argv[a++]);
  a++;
  int up[2], down[2]; if (pipe(up) || pipe(down)) return 2;      // up: sender -> us; down: us -> sender
  pid_t pid = fork();
  if (!pid) { dup2(down[0], 0); dup2(up[1], 1); close(up[0]); close(down[1]); execvp(argv[a], argv + a); _exit(127); }
  close(up[1]); close(down[0]); toSender = down[1];
  ZReceiver z; z.wantOnly = wantOnly;
  z.send = [](const uint8_t *p, size_t n, void *) { sent += n; if (write(toSender, p, n) < 0) {} };
  z.data = [](uint32_t at, const uint8_t *p, size_t n, void *) { if (got.size() < at + n) got.resize(at + n); memcpy(got.data() + at, p, n); };
  z.file = [](const char *name, uint32_t size, void *) { fname = name; fsize = size; };
  z.done = [](bool ok, const char *w, void *) { finished = true; okEnd = ok; why = w; };
  uint32_t t0 = ms(); z.begin(t0);
  size_t bytesIn = 0; const size_t flipAt = getenv("ZRX_FLIP") ? (size_t)atol(getenv("ZRX_FLIP")) : 0;   // a byte damaged on the way, to see it asked for again
  while (!finished && ms() - t0 < 60000) {
    pollfd pf = { up[0], POLLIN, 0 }; int r = poll(&pf, 1, 100);
    if (r > 0) { uint8_t b[4096]; ssize_t n = read(up[0], b, sizeof b); if (n <= 0) { z.tick(ms() + 2000); if (!finished) { finished = true; okEnd = false; why = "the sender closed the line"; } break; } for (ssize_t i = 0; i < n; i++) { if (flipAt && bytesIn + i == flipAt) b[i] ^= 0x04; } bytesIn += n; for (ssize_t i = 0; i < n; i++) z.feed(b[i], ms()); }
    z.tick(ms());
  }
  close(toSender); int status = 0; waitpid(pid, &status, 0);
  FILE *f = fopen(argv[1], "wb"); if (f) { fwrite(got.data(), 1, got.size(), f); fclose(f); }
  printf("%s | file \"%s\" size %u | kept %zu bytes | read %zu from the sender, sent %zu | sender exit %d | %u ms%s%s\n", okEnd ? "ok" : "FAILED", fname.c_str(), fsize, got.size(), bytesIn, sent, WIFEXITED(status) ? WEXITSTATUS(status) : -1, ms() - t0, why.empty() ? "" : " | ", why.c_str());
  return okEnd && WIFEXITED(status) && WEXITSTATUS(status) == 0 ? 0 : 1;
}
