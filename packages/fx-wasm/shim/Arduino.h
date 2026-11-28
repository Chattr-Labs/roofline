// Minimal Arduino / ESP32 core stand-in so WLED's effect engine compiles for WebAssembly
// (and natively for tests). Only what the effect code paths touch is implemented; the rest
// are inert declarations so WLED's headers parse.
#pragma once

#include <cstdint>
#include <climits>
#include <cstddef>
#include <cstring>
#include <cstdio>
#include <cstdlib>
#include <cstdarg>
#include <cmath>
#include <string>
#include <algorithm>
#include <functional>
#include <type_traits>
#include <vector>

typedef uint8_t byte;
typedef uint16_t word;
typedef bool boolean;
inline uint16_t makeWord(uint16_t w) { return w; }
inline uint16_t makeWord(uint8_t h, uint8_t l) { return (uint16_t)((h << 8) | l); }
#define word(...) makeWord(__VA_ARGS__)

using std::min;
using std::max;

#define PROGMEM
#define PGM_P const char *
#define PSTR(s) (s)
#define F(s) (s)
#define FPSTR(s) ((const char *)(s))
#define pgm_read_byte(a) (*(const uint8_t *)(a))
#define pgm_read_byte_near(a) (*(const uint8_t *)(a))
#define pgm_read_word(a) (*(const uint16_t *)(a))
#define pgm_read_dword(a) (*(const uint32_t *)(a))
#define pgm_read_float(a) (*(const float *)(a))
#define pgm_read_ptr(a) (*(void *const *)(a))
#define strlen_P strlen
#define strcpy_P strcpy
#define strncpy_P strncpy
#define strcmp_P strcmp
#define strncmp_P strncmp
#define strcasecmp_P strcasecmp
#define strcat_P strcat
#define strstr_P strstr
#define strchr_P strchr
#define memcpy_P memcpy
#define memcmp_P memcmp
#define sprintf_P sprintf
#define snprintf_P snprintf
#define vsnprintf_P vsnprintf
#define printf_P printf
class __FlashStringHelper;

#define IRAM_ATTR
#define DRAM_ATTR
#define RTC_DATA_ATTR
#define ICACHE_RAM_ATTR

#ifndef PI
#define PI 3.1415926535897932384626433832795
#endif
#ifndef M_TWOPI
#define M_TWOPI 6.283185307179586476925286766559
#endif
#define HALF_PI 1.5707963267948966192313216916398
#define TWO_PI 6.283185307179586476925286766559
#define DEG_TO_RAD 0.017453292519943295769236907684886
#define RAD_TO_DEG 57.295779513082320876798154814105
#define radians(deg) ((deg) * DEG_TO_RAD)
#define degrees(rad) ((rad) * RAD_TO_DEG)
#define sq(x) ((x) * (x))

#define LOW 0
#define HIGH 1
#define INPUT 0
#define OUTPUT 1
#define INPUT_PULLUP 2
#define INPUT_PULLDOWN 3
#define LSBFIRST 0
#define MSBFIRST 1

// Arduino's constrain is a macro; a function avoids double evaluation. Return by value: a
// decltype of the conditional would be a reference to a parameter (dangling).
template <class T, class L, class H>
inline typename std::common_type<T, L, H>::type constrain(T x, L lo, H hi) {
  return x < lo ? lo : (x > hi ? hi : x);
}
inline long map(long x, long in_min, long in_max, long out_min, long out_max) {
  if (in_max == in_min) return out_min;
  return (x - in_min) * (out_max - out_min) / (in_max - in_min) + out_min;
}
#define bitRead(value, bit) (((value) >> (bit)) & 0x01)
#define bitSet(value, bit) ((value) |= (1UL << (bit)))
#define bitClear(value, bit) ((value) &= ~(1UL << (bit)))
#define bitWrite(value, bit, bitvalue) ((bitvalue) ? bitSet(value, bit) : bitClear(value, bit))
#define bit(b) (1UL << (b))
#define lowByte(w) ((uint8_t)((w) & 0xff))
#define highByte(w) ((uint8_t)((w) >> 8))

// Time is driven by the host: fxw_tick(ms) sets it before each frame.
extern "C" unsigned long millis();
extern "C" unsigned long micros();
inline void delay(unsigned long) {}
inline void delayMicroseconds(unsigned int) {}
inline void yield() {}

long random(long howbig);
long random(long howsmall, long howbig);
void randomSeed(unsigned long seed);
extern "C" uint32_t esp_random();

inline void pinMode(uint8_t, uint8_t) {}
inline void digitalWrite(uint8_t, uint8_t) {}
inline int digitalRead(uint8_t) { return 0; }
inline int analogRead(uint8_t) { return 0; }
inline void analogWrite(uint8_t, int) {}

class String {
 public:
  std::string s;
  String() {}
  String(const char *c) : s(c ? c : "") {}
  String(const std::string &x) : s(x) {}
  String(char c) : s(1, c) {}
  String(int v) : s(std::to_string(v)) {}
  String(unsigned v) : s(std::to_string(v)) {}
  String(long v) : s(std::to_string(v)) {}
  String(unsigned long v) : s(std::to_string(v)) {}
  String(float v, int dec = 2) { char b[32]; snprintf(b, sizeof b, "%.*f", dec, v); s = b; }
  String(double v, int dec = 2) { char b[32]; snprintf(b, sizeof b, "%.*f", dec, v); s = b; }
  const char *c_str() const { return s.c_str(); }
  unsigned length() const { return s.size(); }
  bool isEmpty() const { return s.empty(); }
  char operator[](unsigned i) const { return i < s.size() ? s[i] : 0; }
  char charAt(unsigned i) const { return (*this)[i]; }
  String &operator+=(const String &o) { s += o.s; return *this; }
  String &operator+=(const char *o) { s += o ? o : ""; return *this; }
  String &operator+=(char c) { s += c; return *this; }
  String &operator+=(int v) { s += std::to_string(v); return *this; }
  bool operator==(const String &o) const { return s == o.s; }
  bool operator==(const char *o) const { return s == (o ? o : ""); }
  bool operator!=(const String &o) const { return s != o.s; }
  bool equals(const String &o) const { return s == o.s; }
  int indexOf(char c, unsigned from = 0) const { auto p = s.find(c, from); return p == std::string::npos ? -1 : (int)p; }
  int indexOf(const String &x, unsigned from = 0) const { auto p = s.find(x.s, from); return p == std::string::npos ? -1 : (int)p; }
  bool startsWith(const String &x) const { return s.rfind(x.s, 0) == 0; }
  bool endsWith(const String &x) const { return s.size() >= x.s.size() && s.compare(s.size() - x.s.size(), x.s.size(), x.s) == 0; }
  String substring(unsigned a) const { return a < s.size() ? String(s.substr(a)) : String(); }
  String substring(unsigned a, unsigned b) const { return a < s.size() ? String(s.substr(a, b > a ? b - a : 0)) : String(); }
  long toInt() const { return atol(s.c_str()); }
  float toFloat() const { return (float)atof(s.c_str()); }
  void toLowerCase() { for (auto &c : s) c = (char)tolower(c); }
  void toUpperCase() { for (auto &c : s) c = (char)toupper(c); }
  void trim() { while (!s.empty() && isspace((unsigned char)s.back())) s.pop_back(); size_t i = 0; while (i < s.size() && isspace((unsigned char)s[i])) i++; s.erase(0, i); }
  void replace(const String &a, const String &b) { size_t p = 0; while (!a.s.empty() && (p = s.find(a.s, p)) != std::string::npos) { s.replace(p, a.s.size(), b.s); p += b.s.size(); } }
  void reserve(unsigned n) { s.reserve(n); }
  void remove(unsigned i, unsigned n = 1) { if (i < s.size()) s.erase(i, n); }
  void toCharArray(char *buf, unsigned n) const { if (n) { strncpy(buf, s.c_str(), n - 1); buf[n - 1] = 0; } }
  operator std::string() const { return s; }
};
inline String operator+(const String &a, const String &b) { return String(a.s + b.s); }
inline String operator+(const String &a, const char *b) { return String(a.s + (b ? b : "")); }
inline String operator+(const char *a, const String &b) { return String(std::string(a ? a : "") + b.s); }
inline String operator+(const String &a, char b) { return String(a.s + b); }
inline String operator+(const String &a, int b) { return String(a.s + std::to_string(b)); }

class Print {
 public:
  virtual ~Print() {}
  virtual size_t write(uint8_t) { return 1; }
  virtual size_t write(const uint8_t *, size_t n) { return n; }
  size_t write(const char *s) { return s ? strlen(s) : 0; }
  template <class T> size_t print(T) { return 0; }
  template <class T> size_t print(T, int) { return 0; }
  template <class T> size_t println(T) { return 0; }
  template <class T> size_t println(T, int) { return 0; }
  size_t println() { return 0; }
  size_t printf(const char *, ...) { return 0; }
  virtual void flush() {}
};
class Stream : public Print {
 public:
  virtual int available() { return 0; }
  virtual int read() { return -1; }
  virtual int peek() { return -1; }
  size_t readBytes(char *, size_t) { return 0; }
  size_t readBytes(uint8_t *, size_t) { return 0; }
  void setTimeout(unsigned long) {}
};
class HardwareSerial : public Stream {
 public:
  void begin(unsigned long, ...) {}
  void end() {}
  operator bool() const { return false; }
};
extern HardwareSerial Serial;

class IPAddress {
 public:
  uint8_t b[4] = {0, 0, 0, 0};
  IPAddress() {}
  IPAddress(uint8_t a, uint8_t c, uint8_t d, uint8_t e) { b[0] = a; b[1] = c; b[2] = d; b[3] = e; }
  IPAddress(uint32_t v) { memcpy(b, &v, 4); }
  uint8_t operator[](int i) const { return b[i]; }
  uint8_t &operator[](int i) { return b[i]; }
  operator uint32_t() const { uint32_t v; memcpy(&v, b, 4); return v; }
  bool operator==(const IPAddress &o) const { return memcmp(b, o.b, 4) == 0; }
  bool operator!=(const IPAddress &o) const { return !(*this == o); }
  String toString() const { char s[16]; snprintf(s, sizeof s, "%u.%u.%u.%u", b[0], b[1], b[2], b[3]); return String(s); }
  bool fromString(const char *) { return false; }
};
#define INADDR_NONE IPAddress(0, 0, 0, 0)

class EspClass {
 public:
  uint32_t getFreeHeap() { return 200000; }
  uint32_t getMaxAllocHeap() { return 100000; }
  uint32_t getHeapSize() { return 320000; }
  uint32_t getPsramSize() { return 0; }
  uint32_t getFreePsram() { return 0; }
  uint32_t getMinFreeHeap() { return 150000; }
  uint32_t getCpuFreqMHz() { return 240; }
  uint32_t getFlashChipSize() { return 4 * 1024 * 1024; }
  const char *getChipModel() { return "WebAssembly"; }
  uint8_t getChipRevision() { return 0; }
  uint8_t getChipCores() { return 1; }
  uint32_t getCycleCount() { return 0; }
  void restart() {}
};
extern EspClass ESP;

// ESP-IDF heap capability allocation used by WLED's allocator helpers.
#define MALLOC_CAP_8BIT (1 << 2)
#define MALLOC_CAP_32BIT (1 << 1)
#define MALLOC_CAP_INTERNAL (1 << 11)
#define MALLOC_CAP_SPIRAM (1 << 10)
#define MALLOC_CAP_DEFAULT (1 << 12)
#define MALLOC_CAP_RTCRAM (1 << 13)
#define MALLOC_CAP_DMA (1 << 3)
inline void *heap_caps_malloc(size_t n, uint32_t) { return malloc(n); }
inline void *heap_caps_calloc(size_t a, size_t b, uint32_t) { return calloc(a, b); }
inline void *heap_caps_realloc(void *p, size_t n, uint32_t) { return realloc(p, n); }
inline void *heap_caps_malloc_prefer(size_t n, size_t, ...) { return malloc(n); }
inline void *heap_caps_realloc_prefer(void *p, size_t n, size_t, ...) { return realloc(p, n); }
inline size_t heap_caps_get_free_size(uint32_t) { return 200000; }
inline size_t heap_caps_get_largest_free_block(uint32_t) { return 100000; }
inline void heap_caps_free(void *p) { free(p); }
inline void *ps_malloc(size_t n) { return malloc(n); }
inline void *ps_realloc(void *p, size_t n) { return realloc(p, n); }
inline bool psramFound() { return false; }
inline uint32_t esp_get_free_heap_size() { return 200000; }
