// Host glue for WLED's effect engine: globals WLED expects, a capturing "bus", an in-memory
// filesystem for custom palettes, and a small C API for JavaScript (or native tests).
//
// Module interface (docs/architecture.md, WebAssembly effect previews): init(ledCount), configure segments with the same
// values the look compiler sends to WLED, tick(ms) -> RGB bytes.

#include "wled.h"
#include <map>
#include <memory>
#include <string>

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define API extern "C" EMSCRIPTEN_KEEPALIVE
#else
#define API extern "C"
#endif

// ---------- time, randomness, Arduino objects ----------

static unsigned long g_now = 0;
extern "C" unsigned long millis() { return g_now; }
extern "C" unsigned long micros() { return g_now * 1000UL; }

static uint32_t g_rng = 0x1234567u;
extern "C" uint32_t esp_random() {
  g_rng ^= g_rng << 13;
  g_rng ^= g_rng >> 17;
  g_rng ^= g_rng << 5;
  return g_rng;
}
long random(long howbig) { return howbig <= 0 ? 0 : (long)(esp_random() % (uint32_t)howbig); }
long random(long howsmall, long howbig) { return howbig <= howsmall ? howsmall : howsmall + random(howbig - howsmall); }
void randomSeed(unsigned long seed) { g_rng = seed ? (uint32_t)seed : 1; }

HardwareSerial Serial;
EspClass ESP;
NetworkClass Network;
WiFiClass WiFi;
UpdateClass Update;

// ---------- in-memory files (custom palettes) ----------

static std::map<std::string, std::string> g_files;
FakeFS LittleFS;
bool FakeFS::exists(const char *path) { return path && g_files.count(path) > 0; }

bool readObjectFromFile(const char *file, const char *key, JsonDocument *dest, const JsonDocument *) {
  auto it = g_files.find(file ? file : "");
  if (it == g_files.end() || !dest) return false;
  DeserializationError err = deserializeJson(*dest, it->second);
  if (err) return false;
  if (key && *key) {
    JsonVariant v = (*dest)[key];
    if (v.isNull()) return false;
  }
  return true;
}

SemaphoreHandle_t jsonBufferLockMutex = nullptr;  // util.cpp's JSON buffer lock uses this

namespace UsermodManager {
// No audio usermod: audio-reactive effects fall back to WLED's simulated sound.
bool getUMData(um_data_t **data, uint8_t) {
  if (data) *data = nullptr;
  return false;
}
}  // namespace UsermodManager

// ---------- globals normally defined by wled.h with WLED_DEFINE_GLOBAL_VARS ----------

bool arlsDisableGammaCorrection = true;
uint8_t blendingStyle = 0;
byte bri = 255;
byte briOld = 0;
byte briT = 0;
byte briMultiplier = 100;
std::vector<BusConfig> busConfigs;
char cmDNS[33] = "wled";
char settingsPIN[5] = "";
bool correctPIN = true;
uint8_t currentLedmap = 0;
std::vector<CRGBPalette16> customPalettes;
std::vector<UsermodPalette> usermodPalettes;
byte errorFlag = 0;
String escapedMac;
bool gammaCorrectBri = false;
bool gammaCorrectCol = false;  // screens apply their own gamma; show WLED's linear colors
byte interfaceUpdateCallMode = 0;
volatile uint8_t jsonBufferLock = 0;
unsigned long lastEditTime = 0;
byte lastRandomIndex = 0;
char *ledmapNames[WLED_MAX_LEDMAPS - 1] = {nullptr};
decltype(ledMaps) ledMaps = 0;
time_t localTime = 0;
uint8_t paletteBlend = 0;
JsonDocument *pDoc = nullptr;
uint8_t randomPaletteChangeTime = 5;
byte realtimeMode = REALTIME_MODE_INACTIVE;
byte realtimeOverride = REALTIME_OVERRIDE_NONE;
bool realtimeRespectLedMaps = true;
char serverDescription[33] = "WLED";
bool stateChanged = false;
bool useAMPM = false;
bool useHarmonicRandomPalette = true;
bool useMainSegmentOnly = false;
WS2812FX strip;

byte scaledBri(byte in) {
  unsigned val = ((unsigned)in * briMultiplier) / 100;
  return (byte)(val > 255 ? 255 : val);
}

// ---------- a bus that captures pixels ----------

static std::vector<uint8_t> g_frame;  // RGB bytes, one triple per LED

class CaptureBus : public Bus {
 public:
  CaptureBus(uint16_t start, uint16_t len) : Bus(TYPE_WS2812_RGB, start, RGBW_MODE_MANUAL_ONLY, len) {
    _valid = true;
    _hasRgb = true;
    _hasWhite = false;
    _hasCCT = false;
  }
  void show() override {}
  void setPixelColor(unsigned pix, uint32_t c) override {
    if (pix < _start || pix >= (unsigned)(_start + _len)) return;
    size_t i = (size_t)pix * 3;
    if (i + 2 >= g_frame.size()) return;
    g_frame[i] = R(c);
    g_frame[i + 1] = G(c);
    g_frame[i + 2] = B(c);
  }
};

int16_t Bus::_cct = -1;
uint8_t Bus::_gAWM = 255;
int8_t Bus::_cctBlend = 0;

size_t BusConfig::memUsage() const { return (count + skipAmount) * 8; }

namespace BusManager {
std::vector<std::unique_ptr<Bus>> busses;
uint16_t _gMilliAmpsUsed = 0;
uint16_t _gMilliAmpsMax = 0;
bool _useABL = false;
void initializeABL() {}
void applyABL() {}
uint8_t getI(uint8_t, const uint8_t *, uint8_t) { return 0; }
void removeAll() { busses.clear(); }
int add(const BusConfig &bc, bool) {
  busses.push_back(std::make_unique<CaptureBus>(bc.start, bc.count));
  return (int)busses.size() - 1;
}
void on() {}
void off() {}
void setPixelColor(unsigned pix, uint32_t c) {
  for (auto &b : busses) b->setPixelColor(pix, c);
}
uint32_t getPixelColor(unsigned) { return 0; }
void show() {}
bool canAllShow() { return true; }
void setSegmentCCT(int16_t, bool) {}
}  // namespace BusManager

// ---------- C API ----------

static unsigned g_len = 0;

/** Set up a strip of `ledCount` LEDs with one segment covering it. Returns the effect count. */
API int fxw_init(int ledCount) {
  if (ledCount < 1) ledCount = 1;
  if (ledCount > 4096) ledCount = 4096;
  g_len = (unsigned)ledCount;
  g_frame.assign(g_len * 3, 0);
  g_now = 1000;
  // Like cfg.cpp at boot: fill the gamma tables (effects use gamma8inv). 2.8 is WLED's default.
  NeoGammaWLEDMethod::calcGammaTable(2.8f);
  uint8_t pins[OUTPUT_MAX_PINS] = {2, 255, 255, 255, 255};
  busConfigs.clear();
  busConfigs.emplace_back(TYPE_WS2812_RGB, pins, 0, (uint16_t)g_len, COL_ORDER_RGB);
  strip.finalizeInit();
  strip.setTargetFps(FPS_UNLIMITED);
  strip.setBrightness(255, true);
  strip.setTransition(0);
  strip.resetSegments();
  return strip.getModeCount();
}

/** Keep exactly `n` segments (extras are removed). */
API void fxw_segments(int n) {
  if (n < 1) n = 1;
  if (n > (int)strip.getMaxSegments()) n = strip.getMaxSegments();  // WLED caps segments (32)
  while ((int)strip.getSegmentsNum() < n) {
    unsigned before = strip.getSegmentsNum();
    strip.appendSegment(0, 0);
    if (strip.getSegmentsNum() == before) break;  // allocation refused
  }
  for (int i = n; i < (int)strip.getSegmentsNum(); i++) strip.getSegment(i).deactivate();
  strip.purgeSegments();
}

/**
 * Configure segment `id` exactly like a /json/state "seg" entry. Colors are 0xRRGGBB.
 * flags: bit0 on, bit1 o1, bit2 o2, bit3 o3, bit4 reverse, bit5 mirror.
 * grp/spc/ofs are grouping, spacing and offset; ofs is already wrapped into 0..len-1.
 */
API void fxw_segment(int id, int start, int stop, int fx, int sx, int ix, int c1, int c2, int c3, int pal, uint32_t col0, uint32_t col1, uint32_t col2,
                     int opacity, int flags, int grp, int spc, int ofs) {
  if (id < 0 || id >= (int)strip.getSegmentsNum()) return;
  Segment &s = strip.getSegment(id);
  if (stop > (int)g_len) stop = (int)g_len;
  if (start < 0) start = 0;
  if (grp < 1) grp = 1;
  if (grp > 255) grp = 255;
  if (spc < 0) spc = 0;
  if (spc > 255) spc = 255;
  if (ofs < 0 || ofs >= stop - start) ofs = 0;
  // setGeometry clears the segment when spacing is set, so only call it on a real change.
  if (s.start != start || s.stop != stop || s.grouping != grp || s.spacing != spc || s.offset != ofs) s.setGeometry(start, stop, grp, spc, ofs);
  if (s.mode != fx) s.setMode(fx, false);  // never load effect defaults: every value is explicit
  s.speed = sx;
  s.intensity = ix;
  s.custom1 = c1;
  s.custom2 = c2;
  s.custom3 = c3 & 31;
  s.check1 = flags & 2;
  s.check2 = flags & 4;
  s.check3 = flags & 8;
  s.refreshLightCapabilities();  // RGB capability gates which colors setColor() accepts
  s.setPalette(pal);
  s.setColor(0, col0);
  s.setColor(1, col1);
  s.setColor(2, col2);
  s.setOpacity(opacity);
  s.setOption(SEG_OPTION_ON, flags & 1);
  s.setOption(SEG_OPTION_REVERSED, flags & 16);
  s.setOption(SEG_OPTION_MIRROR, flags & 32);
}

/** Restart effect state (e.g. when switching the previewed effect). */
API void fxw_reset() {
  for (unsigned i = 0; i < strip.getSegmentsNum(); i++) strip.getSegment(i).markForReset();
}

/** Write a file into the in-memory filesystem, e.g. "/palette4.json". */
API void fxw_write_file(const char *name, const char *data, int len) { g_files[name] = std::string(data, (size_t)len); }
API void fxw_clear_files() { g_files.clear(); }
API void fxw_reload_palettes() { loadCustomPalettes(); }

/** Advance the clock to `ms` and render one frame. Returns RGB bytes (3 per LED). */
API const uint8_t *fxw_tick(uint32_t ms) {
  g_now = ms;
  strip.service();
  return g_frame.data();
}

API int fxw_length() { return (int)g_len; }
API int fxw_max_segments() { return strip.getMaxSegments(); }
/** WLED's effect metadata string for id: "Name@sliders;colors;palette;flags;defaults". */
API const char *fxw_mode_data(int id) { return strip.getModeData((unsigned)id); }
API int fxw_mode_count() { return strip.getModeCount(); }
API void fxw_seed(uint32_t seed) { randomSeed(seed); }
