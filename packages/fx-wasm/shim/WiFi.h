#pragma once
#include "Arduino.h"
typedef int wifi_power_t;
#define WIFI_POWER_8_5dBm 34
#define WIFI_POWER_19_5dBm 78
typedef int WiFiEvent_t;
typedef int arduino_event_id_t;
class WiFiClass { public: bool isConnected() { return false; } };
extern WiFiClass WiFi;
