#pragma once
// In-memory filesystem: the host writes palette files with fxw_write_file().
#include "Arduino.h"
class File {
 public:
  operator bool() const { return false; }
  void close() {}
  size_t size() const { return 0; }
  int read() { return -1; }
  size_t read(uint8_t *, size_t) { return 0; }
  int available() { return 0; }
  size_t write(const uint8_t *, size_t n) { return n; }
  bool seek(size_t) { return false; }
  const char *name() const { return ""; }
  File openNextFile() { return File(); }
  bool find(const char *) { return false; }
  size_t readBytesUntil(char, char *, size_t) { return 0; }
  bool isDirectory() const { return false; }
};
class FakeFS {
 public:
  bool exists(const char *path);
  bool exists(const String &p) { return exists(p.c_str()); }
  File open(const char *, const char * = "r") { return File(); }
  File open(const String &, const char * = "r") { return File(); }
  bool remove(const char *) { return false; }
  bool begin() { return true; }
  size_t totalBytes() { return 0; }
  size_t usedBytes() { return 0; }
};
extern FakeFS LittleFS;
