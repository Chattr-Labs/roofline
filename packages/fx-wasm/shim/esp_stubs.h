// Inert ESP32 / ESP-IDF stand-ins for system code in util.cpp that effects never call.
#pragma once
#include <cstdint>
#include <type_traits>

#define ESP_IDF_VERSION_VAL(a, b, c) (((a) << 16) | ((b) << 8) | (c))
#define ESP_IDF_VERSION ESP_IDF_VERSION_VAL(4, 4, 8)
#define RTC_NOINIT_ATTR
#define SOC_DRAM_LOW 0x3FFAE000
#define SOC_DRAM_HIGH 0x40000000
#define pdFALSE 0
#define pdTRUE 1
#define xSemaphoreTakeRecursive(a, b) true
#define xSemaphoreGiveRecursive(a)
#define xSemaphoreCreateRecursiveMutex() nullptr
#define strncasecmp_P strncasecmp

#define RTCWDT_BROWN_OUT_RESET 15
inline int rtc_get_reset_reason(int) { return 1; }
typedef enum { ESP_RST_UNKNOWN, ESP_RST_POWERON, ESP_RST_EXT, ESP_RST_SW, ESP_RST_PANIC, ESP_RST_INT_WDT, ESP_RST_TASK_WDT, ESP_RST_WDT, ESP_RST_DEEPSLEEP, ESP_RST_BROWNOUT, ESP_RST_SDIO } esp_reset_reason_t;
inline esp_reset_reason_t esp_reset_reason() { return ESP_RST_POWERON; }
inline uint64_t rtc_time_slowclk_to_us(uint64_t, uint32_t) { return 0; }
inline uint64_t rtc_time_get() { return 0; }
inline uint64_t esp_rtc_get_time_us() { return 0; }
inline uint32_t esp_clk_slowclk_cal_get() { return 1; }

class UpdateClass { public: bool canRollBack() { return false; } bool rollBack() { return false; } };
extern UpdateClass Update;

typedef struct { int dummy; } mbedtls_sha1_context;
inline void mbedtls_sha1_init(mbedtls_sha1_context *) {}
inline int mbedtls_sha1_starts_ret(mbedtls_sha1_context *) { return 0; }
inline int mbedtls_sha1_update_ret(mbedtls_sha1_context *, const unsigned char *, size_t) { return 0; }
inline int mbedtls_sha1_finish_ret(mbedtls_sha1_context *, unsigned char out[20]) { for (int i = 0; i < 20; i++) out[i] = 0; return 0; }
inline void mbedtls_sha1_free(mbedtls_sha1_context *) {}

typedef struct { int model; int features; uint16_t full_revision; uint8_t cores; uint8_t revision; } esp_chip_info_t;
inline void esp_chip_info(esp_chip_info_t *c) { *c = esp_chip_info_t{1, 0, 0, 1, 0}; }
inline int esp_efuse_mac_get_default(uint8_t *m) { for (int i = 0; i < 6; i++) m[i] = 0; return 0; }
typedef struct { uint32_t coeff_a, coeff_b; const uint32_t *low_curve; const uint32_t *high_curve; } esp_adc_cal_characteristics_t;
enum { ADC_WIDTH_BIT_12 = 3, ADC_WIDTH_BIT_13 = 4, ADC_UNIT_1 = 1, ADC_ATTEN_DB_12 = 3 };
inline int esp_adc_cal_characterize(int, int, int, uint32_t, esp_adc_cal_characteristics_t *c) { *c = {0, 0, nullptr, nullptr}; return 0; }

// ESP32 has a 32-bit size_t equal to unsigned int, so WLED mixes them in min/max.
template <class T, class U, typename std::enable_if<!std::is_same<T, U>::value && std::is_arithmetic<T>::value && std::is_arithmetic<U>::value, int>::type = 0>
constexpr typename std::common_type<T, U>::type min(T a, U b) { return a < b ? a : b; }
template <class T, class U, typename std::enable_if<!std::is_same<T, U>::value && std::is_arithmetic<T>::value && std::is_arithmetic<U>::value, int>::type = 0>
constexpr typename std::common_type<T, U>::type max(T a, U b) { return a > b ? a : b; }
