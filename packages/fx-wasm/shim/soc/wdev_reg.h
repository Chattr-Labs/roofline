#pragma once
#include <cstdint>
extern "C" uint32_t esp_random();
#define WDEV_RND_REG 0
#define REG_READ(x) esp_random()
