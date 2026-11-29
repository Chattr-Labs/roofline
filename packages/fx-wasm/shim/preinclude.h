// Force-included before every WLED source file (-include preinclude.h).
#pragma once
#include "Arduino.h"
#include "esp_stubs.h"
#include <sys/types.h>
#include <ctime>
#ifndef __time_t_defined
#define __time_t_defined  // musl (Emscripten) has time_t but not the guard TimeLib checks
#endif

// Skip WLED headers that only matter for networking; declare the types they would provide.
#define ASYNC_JSON_H_
#define ESPASYNCE131_H_
#define Network_h

#define ARDUINOJSON_ENABLE_ARDUINO_STRING 0
#define ARDUINOJSON_ENABLE_ARDUINO_STREAM 0
#define ARDUINOJSON_ENABLE_ARDUINO_PRINT 0
#define ARDUINOJSON_ENABLE_PROGMEM 0
#define ARDUINOJSON_DECODE_UNICODE 0

class ESPAsyncE131;
class E131Priority;
union e131_packet_t;
typedef void *SemaphoreHandle_t;
#define xSemaphoreTake(a, b) true
#define xSemaphoreGive(a)
#define portMAX_DELAY 0xffffffff
class AsyncJsonResponse;
class AsyncCallbackJsonWebHandler;
typedef void (*e131_packet_callback_function)(void *, IPAddress, uint8_t);

class NetworkClass {
 public:
  bool isConnected() { return false; }
  bool isEthernet() { return false; }
  IPAddress localIP() { return IPAddress(); }
  IPAddress subnetMask() { return IPAddress(); }
  IPAddress gatewayIP() { return IPAddress(); }
  void localMAC(uint8_t *) {}
};
extern NetworkClass Network;
