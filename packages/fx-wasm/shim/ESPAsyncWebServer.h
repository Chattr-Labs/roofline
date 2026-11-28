#pragma once
#include "Arduino.h"
#define SPIFFS_EDITOR_AIRCOOOKIE
class AsyncWebServer { public: AsyncWebServer(int) {} };
class AsyncWebServerRequest;
class AsyncWebServerResponse;
class AsyncWebHandler { public: virtual ~AsyncWebHandler() {} };
class AsyncWebSocketClient;
class AsyncWebSocketMessageBuffer;
class AsyncWebSocket { public: AsyncWebSocket(const char *) {} size_t count() const { return 0; } };
class AsyncClient;
enum AwsEventType { WS_EVT_CONNECT, WS_EVT_DISCONNECT, WS_EVT_PONG, WS_EVT_ERROR, WS_EVT_DATA };
typedef std::function<void(AsyncWebServerRequest *)> ArRequestHandlerFunction;
