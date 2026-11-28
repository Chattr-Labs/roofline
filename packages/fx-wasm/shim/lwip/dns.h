#pragma once
#include <cstdint>
typedef struct { union { struct { uint32_t addr; } ip4; } u_addr; uint32_t addr; } ip_addr_t;
typedef int8_t err_t;
#define ERR_OK 0
#define ERR_INPROGRESS -5
typedef void (*dns_found_callback)(const char *name, const ip_addr_t *ipaddr, void *arg);
inline err_t dns_gethostbyname(const char *, ip_addr_t *, dns_found_callback, void *) { return -1; }
#define ip_addr_get_ip4_u32(a) ((a)->addr)
#define IP_ADDR4(a, b, c, d, e)
