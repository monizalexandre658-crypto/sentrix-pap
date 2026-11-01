#pragma once
#include <stdint.h>
#include <stddef.h>

// Mockable persistence interface for NVS key-value store operations.
// The production implementation wraps Arduino Preferences (ESP-IDF NVS).
// Injected via identity_set_sys_persistence / identity_set_cfg_persistence.
class IPersistence {
public:
    virtual uint32_t getUInt(const char* key, uint32_t defaultVal) = 0;
    virtual bool     putUInt(const char* key, uint32_t value) = 0;
    virtual size_t   getString(const char* key, char* buf, size_t bufLen) = 0;
    virtual ~IPersistence() = default;
};

#ifndef NATIVE_TEST
#include <Preferences.h>
#include <string.h>

// Production: opens and closes the NVS namespace per call.
class NvsPersistence : public IPersistence {
    Preferences _p;
    const char* _ns;
public:
    explicit NvsPersistence(const char* ns) : _ns(ns) {}

    uint32_t getUInt(const char* k, uint32_t d) override {
        if (!_p.begin(_ns, true)) return d;
        uint32_t v = _p.getUInt(k, d);
        _p.end();
        return v;
    }
    bool putUInt(const char* k, uint32_t v) override {
        if (!_p.begin(_ns, false)) return false;
        bool ok = _p.putUInt(k, v);
        _p.end();
        return ok;
    }
    size_t getString(const char* k, char* b, size_t l) override {
        if (!_p.begin(_ns, true)) { if (b && l) b[0] = '\0'; return 0; }
        String s = _p.getString(k, "");
        _p.end();
        if (!s.length()) { if (b && l) b[0] = '\0'; return 0; }
        strncpy(b, s.c_str(), l - 1);
        b[l - 1] = '\0';
        return strlen(b);
    }
};

#else  // NATIVE_TEST

#include <map>
#include <string>
#include <string.h>

enum class PersistFaultMode {
    NONE,
    FAIL_NEXT_PUT,  // fail only the next put call
    FAIL_ALL_PUTS,  // fail all put calls (simulates NVS full)
};

// Mock persistence for native tests with fault injection.
class MockPersistence : public IPersistence {
public:
    std::map<std::string, uint32_t>    uints;
    std::map<std::string, std::string> strings;
    PersistFaultMode fault     = PersistFaultMode::NONE;
    int              faultCount = 0;
    int              putCallCount = 0;  // counts every put attempt (success or fail)

    void setFault(PersistFaultMode m, int n = 1) { fault = m; faultCount = n; }

    void reset() {
        uints.clear(); strings.clear();
        fault = PersistFaultMode::NONE; faultCount = 0; putCallCount = 0;
    }

    uint32_t getUInt(const char* k, uint32_t d) override {
        auto it = uints.find(k);
        return it != uints.end() ? it->second : d;
    }

    bool putUInt(const char* k, uint32_t v) override {
        ++putCallCount;
        if (fault == PersistFaultMode::FAIL_ALL_PUTS) return false;
        if (fault == PersistFaultMode::FAIL_NEXT_PUT && faultCount > 0) {
            if (--faultCount == 0) fault = PersistFaultMode::NONE;
            return false;
        }
        uints[k] = v;
        return true;
    }

    size_t getString(const char* k, char* b, size_t l) override {
        auto it = strings.find(k);
        if (it == strings.end()) { if (b && l) b[0] = '\0'; return 0; }
        strncpy(b, it->second.c_str(), l - 1);
        b[l - 1] = '\0';
        return strlen(b);
    }
};

#endif  // NATIVE_TEST
