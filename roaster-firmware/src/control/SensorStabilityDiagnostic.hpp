#ifndef SENSOR_STABILITY_DIAGNOSTIC_HPP
#define SENSOR_STABILITY_DIAGNOSTIC_HPP

#include <Arduino.h>
#include <math.h>

class SensorStabilityDiagnostic {
public:
    bool observe(uint32_t now, bool eligible, double bean, double fan) {
        if (!eligible) {
            tracking = false;
            return false;
        }
        if (!tracking) {
            start(now, bean, fan);
            return false;
        }
        minBean = min(minBean, bean);
        maxBean = max(maxBean, bean);
        minFan = min(minFan, fan);
        maxFan = max(maxFan, fan);
        if (maxBean - minBean > 2.0 || maxFan - minFan > 2.0) {
            start(now, bean, fan);
            return false;
        }
        if (!reported && static_cast<uint32_t>(now - startedAt) >= 3600000UL && fabs(fan - bean) > 30.0) {
            reported = true;
            return true;
        }
        return false;
    }

private:
    void start(uint32_t now, double bean, double fan) {
        tracking = true;
        reported = false;
        startedAt = now;
        minBean = maxBean = bean;
        minFan = maxFan = fan;
    }

    bool tracking = false;
    bool reported = false;
    uint32_t startedAt = 0;
    double minBean = 0, maxBean = 0, minFan = 0, maxFan = 0;
};

#endif
