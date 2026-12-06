#ifndef FAN_SENSOR_SAFETY_HPP
#define FAN_SENSOR_SAFETY_HPP

#include <Arduino.h>

class FanSensorSafety {
public:
    enum class Fault { None, OverTemperature, SensorFailed };

    Fault observe(bool rangeError, bool spike, bool overTemperature) {
        if (overTemperature) {
            if (hotCount < 3) ++hotCount;
        } else {
            hotCount = 0;
        }

        const bool unsafe = rangeError || spike || overTemperature;
        unsafeHistory = static_cast<uint8_t>((unsafeHistory << 1) | (unsafe ? 1 : 0));
        if (unsafe) {
            recoveryCount = 0;
        } else {
            if (recoveryCount < 5) ++recoveryCount;
        }

        if (hotCount >= 3) return Fault::OverTemperature;
        uint8_t unsafeCount = 0;
        for (uint8_t history = unsafeHistory; history != 0; history >>= 1) {
            unsafeCount += history & 1;
        }
        if (unsafeCount >= 5) return Fault::SensorFailed;
        return Fault::None;
    }

    void resetRecovery() { recoveryCount = 0; }
    bool recovered() const { return recoveryCount >= 5; }

private:
    uint8_t hotCount = 0;
    uint8_t unsafeHistory = 0;
    uint8_t recoveryCount = 0;
};

#endif
