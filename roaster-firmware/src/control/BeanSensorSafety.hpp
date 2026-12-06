#ifndef BEAN_SENSOR_SAFETY_HPP
#define BEAN_SENSOR_SAFETY_HPP

#include <Arduino.h>
#include <math.h>

class BeanSensorSafety {
public:
    bool observeBean(uint32_t now, double temperature, bool valid,
                     bool roasting, bool calibrating, double heater, double setpoint) {
        if (stuckRecoveryRequired && valid && fabs(temperature - stuckTemperature) >= RESPONSE_F) {
            stuckRecoveryRequired = false;
        }

        if (!valid) return false;
        bool heatingForCalibration = calibrating && heater >= MIN_CALIBRATION_HEATER_COMMAND;
        bool heatingForRoast = roasting && heater >= MIN_HEATER_COMMAND &&
                               setpoint - temperature >= MIN_TARGET_ERROR_F;
        if (!heatingForCalibration && !heatingForRoast) {
            trackingResponse = false;
            return false;
        }

        if (!trackingResponse) {
            trackingResponse = true;
            responseStart = now;
            minTemperature = maxTemperature = temperature;
            return false;
        }

        minTemperature = min(minTemperature, temperature);
        maxTemperature = max(maxTemperature, temperature);
        if (maxTemperature - minTemperature >= RESPONSE_F) {
            responseStart = now;
            minTemperature = maxTemperature = temperature;
            return false;
        }

        if (static_cast<uint32_t>(now - responseStart) >= RESPONSE_TIMEOUT_MS) {
            trackingResponse = false;
            stuckRecoveryRequired = true;
            stuckTemperature = temperature;
            return true;
        }
        return false;
    }

    bool stuckRecovered() const { return !stuckRecoveryRequired; }

private:
    static constexpr double MIN_HEATER_COMMAND = 200.0;
    static constexpr double MIN_CALIBRATION_HEATER_COMMAND = 80.0;
    static constexpr double MIN_TARGET_ERROR_F = 20.0;
    static constexpr double RESPONSE_F = 1.0;
    static constexpr uint32_t RESPONSE_TIMEOUT_MS = 10000;

    bool trackingResponse = false;
    uint32_t responseStart = 0;
    double minTemperature = 0;
    double maxTemperature = 0;
    bool stuckRecoveryRequired = false;
    double stuckTemperature = 0;
};

#endif
