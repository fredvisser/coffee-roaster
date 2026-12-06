"""Run with python3 tests/host/firmware_lockout_test.py. No device is contacted."""

import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

firmware = Path(__file__).resolve().parents[2]
source = (firmware / "roaster-firmware.ino").read_text()
types = (firmware / "src/platform/RoasterTypes.hpp").read_text()
timing_define = next(line for line in types.splitlines()
                     if line.startswith("#define ERROR_COOLING_TIME "))
entry = source.split("inline void enterEmergencyErrorState(", 1)[1].split("\nMAX6675 ", 1)[0]
error_case = source.split("    case ERROR:\n", 1)[1].split("    case CALIBRATING:\n", 1)[0]
stop_error = source.split("void handleStopRoastCommand()\n", 1)[1].split(
    "\n  finalizeValidationIfRunning(false, \"user_stop\");", 1)[0]
bean_check = source.split("      if (isRangeError || isSpike)\n", 1)[1].split(
    "\n    }\n    // Odd cycles", 1)[0]
fan_check = source.split("      double fReading = thermocoupleFan.readFarenheit();\n", 1)[1].split(
    "\n    }\n\n    readCycle", 1)[0]
recovery = source.split("inline bool canClearErrorState()\n", 1)[1].split(
    "\ninline void enterEmergencyErrorState(", 1)[0]

program = r"""
#include <cassert>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <string>
enum { IDLE, START_ROAST, ROASTING, COOLING, ERROR, CALIBRATING };
enum { HEATER, LOW };
""" + timing_define + r"""
constexpr int BDC_FAN_MIN = 800, BDC_FAN_MAX = 2000;
uint32_t testMillis, errorCoolingStartTime;
bool errorCoolingComplete;
uint32_t millis() { return testMillis; }
int roasterState, setpointFanSpeed, bdcFanMs, heaterPin;
double currentTemp, heaterOutputVal;
std::string activeFaultCode;
const char* activeFaultMessage = "Sensor fault";
std::string displayedFault;
#define LOG_WARN(...) ((void)0)
#define LOG_WARNF(...) ((void)0)
struct Relay {
    int output = 0;
    void setPWM(int value) { output = value; }
} heaterRelay, fanRelay;
struct Servo {
    int output = 0;
    void writeMicroseconds(int value) { output = value; }
} bdcFan;
struct Tuner { void abort(const char*) {} } stepTuner;
struct SensorSafety { void resetRecovery() {} } fanSensorSafety;
struct DisplayTelemetry {
    int roasterState, currentTempF, fanPercent, bdcFanMicros;
} displayed;
void digitalWrite(int, int value) { heaterPin = value; }
void resetRoastControllerState() { heaterOutputVal = 0; }
void setActiveFault(const char* code, const char*) { activeFaultCode = code; }
void finishPIDTuningRecord() {}
void systemLinkUpdateLastFault(const char*) {}
const int SYSTEMLINK_OUTCOME_ERRORED = 1;
void systemLinkFinishRoast(int, const char*) {}
void displayShowErrorMessage(const char* message) { displayedFault = message; }
void finalizeValidationIfRunning(bool, const char*) {}
void displayUpdateTelemetry(DisplayTelemetry value) { displayed = value; }
void checkOutputs(bool cooling) {
    assert(roasterState == ERROR && activeFaultCode == "sensor_failed");
    assert(heaterPin == LOW && heaterRelay.output == 0 && heaterOutputVal == 0);
    assert(setpointFanSpeed == (cooling ? 255 : 0));
    assert(fanRelay.output == (cooling ? 255 : 0));
    assert(bdcFan.output == (cooling ? 2000 : 800) && bdcFanMs == bdcFan.output);
    assert(displayedFault == "Sensor fault");
}
void enterEmergencyErrorState(""" + entry + """
void tickStateMachine() {
    switch (roasterState) {
    case ERROR:
""" + error_case + """
    default: assert(false);
    }
}
void stopDuringError()
""" + stop_error + """
}
int main() {
    for (int initialState : {ROASTING, COOLING, CALIBRATING}) {
        for (uint32_t start : {uint32_t{0}, UINT32_MAX - 100000U}) {
            roasterState = initialState;
            testMillis = start;
            heaterOutputVal = heaterRelay.output = heaterPin = 200;
            currentTemp = 318.2;
            enterEmergencyErrorState("sensor_failed", "Sensor fault");
            checkOutputs(true);
            stopDuringError();
            checkOutputs(true);
            testMillis = start + 300000U - 1;
            currentTemp = 83.3;
            enterEmergencyErrorState("other_fault", "Other fault");
            tickStateMachine();
            checkOutputs(true);
            assert(displayed.roasterState == ERROR);
            assert(displayed.fanPercent == 100 && displayed.bdcFanMicros == 2000);
            ++testMillis;
            tickStateMachine();
            checkOutputs(false);
            assert(displayed.roasterState == ERROR);
            assert(displayed.fanPercent == 0 && displayed.bdcFanMicros == 800);
            stopDuringError();
            enterEmergencyErrorState("other_fault", "Other fault");
            testMillis = start;
            tickStateMachine();
            checkOutputs(false);
        }
    }
    puts("Lockout cooling stops at five minutes and heater and fault remain latched");
}
"""

with TemporaryDirectory() as directory:
    cpp = Path(directory) / "lockout.cpp"
    binary = Path(directory) / "lockout"
    cpp.write_text(program)
    subprocess.run([os.environ.get("CXX", "c++"), "-std=c++17", "-Wall", "-Wextra",
                    "-Werror", str(cpp), "-o", str(binary)], check=True)
    subprocess.run([str(binary)], check=True)

    sensor_program = r"""
#include <cassert>
#include <cmath>
#include <string>
#include "Arduino.h"
#include "src/control/BeanSensorSafety.hpp"
#include "src/control/FanSensorSafety.hpp"
#include "src/control/SensorStabilityDiagnostic.hpp"
using String = std::string;
unsigned long testMillis = 0;
enum { IDLE, START_ROAST, ROASTING, COOLING, ERROR, CALIBRATING };
constexpr int MAX_BAD_READINGS = 5;
constexpr double MAX_ROAST_TEMP = 460, MAX_SAFE_TEMP = 500;
constexpr double MAX_SAFE_FAN_TEMP = 165;
constexpr double SENSOR_FAULT_TEMP = 600, MAX_TEMP_JUMP = 40;
int roasterState = IDLE, badReadingCount = 0, fanOutput = 0, bdcOutput = 0;
double currentTemp = 0, fanTemp = 0, setpointTemp = 0, heaterOutputVal = 0;
double lastValidTemp = 0, lastValidFanTemp = 0;
bool firstReading = true, firstFanReading = true;
char activeFaultCode[32] = "none";
BeanSensorSafety beanSensorSafety;
FanSensorSafety fanSensorSafety;
SensorStabilityDiagnostic sensorStabilityDiagnostic;
struct Tuner { bool isAcquiring() const { return true; } } stepTuner;
#define DEBUG_PRINTLN(...) ((void)0)
bool isRoastActiveState() { return roasterState == START_ROAST || roasterState == ROASTING; }
bool shouldFilterFanTempSpikes() {
    return roasterState == IDLE || roasterState == START_ROAST || roasterState == ROASTING ||
           roasterState == COOLING || roasterState == CALIBRATING;
}
String formatBeanSensorFaultMessage(double) { return "Sensor fault"; }
void enterEmergencyErrorState(const char *code, const char *) {
    std::strcpy(activeFaultCode, code);
    roasterState = ERROR;
    fanSensorSafety.resetRecovery();
    heaterOutputVal = 0;
    fanOutput = 255;
    bdcOutput = 2000;
}
bool canClearErrorState()
""" + recovery + """
void sampleBean(double reading, bool isRangeError = false, bool isSpike = false) {
    double previousAcceptedTemp = currentTemp;
    if (isRangeError || isSpike)
""" + bean_check + """
}
void sampleFan(double fReading) {
""" + fan_check + """
}
void checkFault(const char *code) {
    assert(roasterState == ERROR && std::string(activeFaultCode) == code);
    assert(heaterOutputVal == 0 && fanOutput == 255 && bdcOutput == 2000);
    assert(!canClearErrorState());
}
int main() {
    sampleBean(32);
    for (int i = 0; i < 5; ++i) sampleFan(85);
    assert(roasterState == IDLE);
    assert(fanTemp == 85);

    for (int state : {IDLE, START_ROAST, ROASTING, COOLING}) {
        roasterState = IDLE;
        sampleFan(120);
        roasterState = state;
        heaterOutputVal = 255;
        sampleFan(165);
        sampleFan(165);
        assert(roasterState == state && fanTemp == 165);
        sampleFan(165);
        checkFault("fan_over_temperature");
        for (int i = 0; i < 5; ++i) sampleFan(NAN);
        checkFault("fan_over_temperature");
        for (int i = 0; i < 4; ++i) sampleFan(120);
        assert(!canClearErrorState());
        sampleFan(120);
        assert(!canClearErrorState());
    }

    roasterState = CALIBRATING;
    sampleFan(170);
    checkFault("fan_over_temperature");
    for (int i = 0; i < 5; ++i) sampleFan(120);
    assert(!canClearErrorState());

    roasterState = IDLE;
    for (int i = 0; i < 5; ++i) sampleFan(999);
    checkFault("fan_sensor_failed");
    for (int i = 0; i < 5; ++i) sampleFan(120);
    assert(!canClearErrorState());

    roasterState = IDLE;
    for (int i = 0; i < 4; ++i) sampleFan(70);
    assert(roasterState == IDLE);
    sampleFan(70);
    checkFault("fan_sensor_failed");
    for (int i = 0; i < 5; ++i) sampleFan(120);
    assert(!canClearErrorState());

    roasterState = ROASTING;
    heaterOutputVal = 255;
    sampleFan(NAN);
    sampleFan(70);
    sampleFan(NAN);
    sampleFan(70);
    assert(roasterState == ROASTING);
    sampleFan(NAN);
    checkFault("fan_sensor_failed");
    for (int i = 0; i < 5; ++i) sampleFan(120);
    assert(!canClearErrorState());

    roasterState = ROASTING;
    setpointTemp = 120;
    heaterOutputVal = 255;
    sampleBean(70);
    for (testMillis = 1000; testMillis < 10000; testMillis += 1000) sampleBean(70);
    assert(roasterState == ROASTING);
    sampleBean(70);
    checkFault("bean_sensor_stuck");
    for (int i = 0; i < 5; ++i) sampleBean(999, true);
    checkFault("bean_sensor_stuck");
    sampleBean(70);
    for (int i = 0; i < 5; ++i) sampleFan(120);
    assert(!canClearErrorState());
    sampleBean(71);
    assert(!canClearErrorState());

    roasterState = CALIBRATING;
    heaterOutputVal = 80;
    setpointTemp = 71;
    testMillis = 100000;
    sampleBean(71);
    testMillis += 9999;
    sampleBean(71);
    assert(roasterState == CALIBRATING);
    ++testMillis;
    sampleBean(71);
    checkFault("bean_sensor_stuck");
    puts("Sensor checks enter and retain heater-off lockout despite sensor recovery");
}
"""
    cpp.write_text(sensor_program)
    subprocess.run([os.environ.get("CXX", "c++"), "-std=c++17", "-Wall", "-Wextra",
                    "-Werror", "-I", str(firmware / "tests/host"), "-I", str(firmware),
                    str(cpp), "-o", str(binary)], check=True)
    subprocess.run([str(binary)], check=True)
