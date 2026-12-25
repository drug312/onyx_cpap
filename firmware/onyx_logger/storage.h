// Recording log in external flash. Hardware-free: F needs read, write and eraseSector (host-tested).
//
// Sectors form a ring, but nothing is ever overwritten: a sector is reused only after the app has
// confirmed that it saved it (freeTo), or after an explicit wipe. When there is no room, append() fails.
// Every record has a global number that never repeats within a log id.
#pragma once
#include <stdint.h>
#include <stddef.h>
#include <string.h>

enum : uint8_t { GAP_MARK = 253, CLOCK_MARK = 254, BOOT_MARK = 255 };

struct Record { // one second; layout shared with records.js
  uint8_t magic, state, flags, posture;
  uint32_t t;
  uint16_t motion, resp, snore;
  uint8_t sound, batt;  // dB above the smallest step; millivolts / 20
  int16_t wave[15];     // 5 samples of x, y, z in 0.1 mg. Marks keep a number in the first two.
  uint16_t crc;
};
struct SectorHeader { uint32_t magic, log, seq; uint16_t version, crc; };
static_assert(sizeof(Record) == 48 && sizeof(SectorHeader) == 16, "flash layout");

static const uint8_t RECORD_MAGIC = 0xA6;
static const uint32_t SECTOR_MAGIC = 0x32584E4F; // "ONX2"
static const uint32_t SECTOR = 4096, PER_SECTOR = (SECTOR - sizeof(SectorHeader)) / sizeof(Record); // 85

inline uint16_t crc16(const void *p, size_t n) {
  uint16_t c = 0xFFFF;
  for (const uint8_t *b = (const uint8_t *)p; n--; b++) {
    c ^= *b << 8;
    for (int i = 0; i < 8; i++) c = c & 0x8000 ? c << 1 ^ 0x1021 : c << 1;
  }
  return c;
}
inline void seal(Record &r) { r.magic = RECORD_MAGIC; r.crc = crc16(&r, offsetof(Record, crc)); }

template <class F> struct RingLog {
  F &f;
  uint32_t sectors = 0, log = 0, tail = 0, head = 0, used = 0; // tail, head: sector sequence numbers
  bool open = false;    // the head sector has a header
  bool foreign = false; // flash holds something else, such as firmware 1 recordings: do not touch
  uint32_t freeTarget = 0, wipeLeft = 0;

  explicit RingLog(F &flash) : f(flash) {}

  uint32_t first() const { return tail * PER_SECTOR; }
  uint32_t next() const { return head * PER_SECTOR + used; }
  uint32_t capacity() const { return sectors * PER_SECTOR; }
  uint32_t room() const {
    if (!sectors || foreign) return 0;
    return open ? (sectors - (head - tail + 1)) * PER_SECTOR + PER_SECTOR - used : capacity();
  }
  bool busy() const { return wipeLeft || tail < freeTarget; }

  void begin(uint32_t sectorCount, uint32_t newLogId) {
    sectors = sectorCount; log = newLogId;
    tail = head = used = freeTarget = wipeLeft = 0; open = foreign = false;
    SectorHeader h;
    bool dirty = false;
    for (uint32_t p = 0; p < sectors; p++) {
      f.read(p * SECTOR, &h, sizeof h);
      if (!valid(h, p)) { dirty |= !blank(p * SECTOR, sizeof h); continue; }
      if (!open || h.seq > head) { head = h.seq; log = h.log; }
      open = true;
    }
    if (!open) { foreign = dirty; return; }
    tail = head;
    for (uint32_t p = 0; p < sectors; p++) {
      f.read(p * SECTOR, &h, sizeof h);
      if (valid(h, p) && h.log == log && h.seq < tail && head - h.seq < sectors) tail = h.seq;
    }
    freeTarget = tail;
    for (used = PER_SECTOR; used && blank(address(head * PER_SECTOR + used - 1), sizeof(Record)); used--) {}
  }

  bool append(Record r) {
    if (!room() || wipeLeft) return false;
    if (!open || used == PER_SECTOR) {
      uint32_t seq = open ? head + 1 : head;
      if (!openSector(seq)) return false;
      head = seq; used = 0; open = true;
    }
    seal(r);
    bool ok = f.write(address(next()), &r, sizeof r);
    used++; // a failed slot may be half written, so never reuse it
    return ok;
  }

  bool read(uint32_t i, Record &r) { return i >= first() && i < next() && f.read(address(i), &r, sizeof r); }

  // Everything before record i is safe in the app. The newest sector always stays, to keep the numbering.
  bool freeTo(uint32_t i) {
    if (i > next() || wipeLeft) return false;
    uint32_t s = i / PER_SECTOR;
    if (s > head) s = head;
    if (s > freeTarget) freeTarget = s;
    return true;
  }
  void wipe() { wipeLeft = sectors; }

  // Call often: erases at most one sector, oldest first, so a power cut leaves a valid log.
  bool pump() {
    if (wipeLeft) {
      if (!f.eraseSector((tail + sectors - wipeLeft) % sectors)) return false;
      if (--wipeLeft == 0) {
        if (open) head++;
        tail = freeTarget = head; used = 0; open = foreign = false;
      }
    } else if (tail < freeTarget) {
      if (!f.eraseSector(tail % sectors)) return false;
      tail++;
    }
    return true;
  }

 private:
  uint32_t address(uint32_t i) const {
    return (i / PER_SECTOR % sectors) * SECTOR + sizeof(SectorHeader) + i % PER_SECTOR * sizeof(Record);
  }
  bool valid(const SectorHeader &h, uint32_t p) const {
    return h.magic == SECTOR_MAGIC && h.version == 2 && h.crc == crc16(&h, offsetof(SectorHeader, crc)) && h.seq % sectors == p;
  }
  bool blank(uint32_t addr, uint32_t n) {
    uint32_t b[16];
    while (n) {
      uint32_t k = n < sizeof b ? n : sizeof b;
      f.read(addr, b, k);
      for (uint32_t i = 0; i < k / 4; i++) if (b[i] != 0xFFFFFFFF) return false;
      addr += k; n -= k;
    }
    return true;
  }
  bool openSector(uint32_t seq) {
    uint32_t p = seq % sectors;
    if (!blank(p * SECTOR, SECTOR) && !f.eraseSector(p)) return false; // leftovers of a cut-off header
    SectorHeader h = {SECTOR_MAGIC, log, seq, 2, 0};
    h.crc = crc16(&h, offsetof(SectorHeader, crc));
    return f.write(p * SECTOR, &h, sizeof h);
  }
};
