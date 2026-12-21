#!/usr/bin/env python3
# Makes a made-up transmission in the monitor's own layout (CLAUDE.md, "Monitor import from the LIFEPAK 15"), for the
# board to hand over before it can receive a real one, and for the tests. Every reading here is invented: no call, no
# patient, no device. Writes src/sample_file.h (the bytes, for the board) and tools/sample.bin.
import struct, os, sys
here = os.path.dirname(os.path.abspath(__file__))

def tlv(tag, value): return struct.pack('<BH', tag, len(value)) + value
def head(index, hh, mm, ss, ticks): return struct.pack('<HHBBBBBBII', index, 2026, 12, 21, hh, mm, ss, 0, ticks, 500000)
def at(hh, mm, ss): return ((hh - 9) * 3600 + mm * 60 + ss) * 500  # ticks since power on at 09:00:00, 500 a second

records, index = [], [0]
def add(tag, hh, mm, ss, payload, step=7):
    i = index[0]; index[0] += step
    records.append(tlv(tag, head(i, hh, mm, ss, at(hh, mm, ss)) + payload)); return i
def vital(hh, mm, ss, hr, spo2, pr, nibp=None):
    p = tlv(0x09, b'\x02' if hr is not None else b'\xf9')
    if hr is not None: p += tlv(0x01, struct.pack('<HB', hr, 1))
    p += tlv(0x02, struct.pack('<HHB', spo2, pr, 1) if spo2 is not None else b'\0\0\0\0\0')
    p += tlv(0x11, b'\xff\x00\x00') + tlv(0x12, b'\xff\xff\x00') + tlv(0x0a, b'\x0c\x00\x58\x3d\x24\x01')
    if nibp is not None: p += tlv(0xfc, struct.pack('<H', nibp))
    add(0x12, hh, mm, ss, p)
def nibp(hh, mm, ss, sys_, dia, mean, pr):
    v = b'\0' + b''.join(struct.pack('<HBB', x or 0, 1 if x else 0, 0) for x in (sys_, dia, mean, pr))
    return add(0x1a, hh, mm, ss, v, step=1)

add(0x14, 9, 0, 0, b'\x04', step=3)                      # power on
vital(9, 4, 0, None, 97, 84)                             # before the ECG leads were on
n = nibp(9, 5, 30, 142, 88, 106, 82); vital(9, 5, 30, 82, 97, 83, n)
vital(9, 9, 0, 80, 98, 80)
n = nibp(9, 12, 15, 138, 84, 102, 78); vital(9, 12, 15, 78, 98, 79, n)
vital(9, 14, 0, 76, 98, 77)
vital(9, 19, 0, 74, 99, 75)
n = nibp(9, 21, 40, None, 80, 98, 74); vital(9, 21, 40, 74, 99, 74, n)   # the monitor got no systolic
vital(9, 24, 0, 72, 99, 73)
n = nibp(9, 28, 5, 130, 78, 95, 72); vital(9, 28, 5, 72, 99, 72, n)
vital(9, 29, 0, 72, None, None)                          # the SpO2 probe was off
add(0x14, 9, 40, 0, b'\x03')                             # power off

def section(sid, body): return struct.pack('<HI', sid, 14 + len(body) + 2) + b'\x01' + b'\0' * 7 + body + b'\0\0'
sec923 = section(923, tlv(0x01, b'\x08\x0b\x07\x00\x00\x00\x00\x00\x21\x00') + b''.join(records))
ids = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 906, 905, 916, 919, 920, 922, 923, 924, 925, 927]
table_len = 14 + 10 * (len(ids) + 1) + 2
off923 = 8 + table_len                                   # where the event log starts in the block
entries = struct.pack('<HII', 0, table_len, 7)
for i in ids: entries += struct.pack('<HII', i, len(sec923) if i == 923 else 0, (off923 - 1) if i == 923 else 0)
sec0 = struct.pack('<HI', 0, table_len) + b'\x01' + b'\0' * 7 + entries + b'\0\0'
body = sec0 + sec923
blob = struct.pack('<HIH', 0xbc02, 8 + len(body), 0) + body

open(os.path.join(here, 'sample.bin'), 'wb').write(blob)
rows = ['  ' + ', '.join('0x%02x' % b for b in blob[i:i + 16]) + ',' for i in range(0, len(blob), 16)]
open(os.path.join(here, '..', 'src', 'sample_file.h'), 'w').write(
    '// Made by tools/make_sample.py: a made-up transmission in the monitor\'s layout. Every reading is invented.\n'
    '#pragma once\n#include <Arduino.h>\nstatic const uint8_t SAMPLE_FILE[] PROGMEM = {\n' + '\n'.join(rows) + '\n};\n'
    'static const size_t SAMPLE_FILE_LEN = sizeof(SAMPLE_FILE);\n')
print(len(blob), 'bytes,', len(records), 'records')
