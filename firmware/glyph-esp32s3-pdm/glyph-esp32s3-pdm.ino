#include <OneWire.h>
#include <DallasTemperature.h>
#include <DHT.h>
#include <Wire.h>
#include <math.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <WiFi.h>
#include <PubSubClient.h>
#include <time.h>
#include "esp_idf_version.h"

#if __has_include("secrets.h")
  #include "secrets.h"
#endif

#ifndef WIFI_SSID
  #define WIFI_SSID ""
#endif
#ifndef WIFI_PASSWORD
  #define WIFI_PASSWORD ""
#endif

#if ESP_IDF_VERSION_MAJOR >= 5
  #include "driver/i2s_std.h"
#else
  #include "driver/i2s.h"
#endif

// =====================================================
// GLYPH ESP32-S3 - PREDICTIVE MAINTENANCE MONITORING
// DS18B20 + DHT11 + MPU6050 + INMP441 + ACS712 + OLED
// + Wi-Fi & MQTT Telemetry Publisher
// Team: WINTER ARC
// =====================================================

// MQTT Configuration (matches MachineGuard dashboard)
static const char* MQTT_HOST       = "broker.emqx.io";
static const uint16_t MQTT_PORT    = 1883;
static const char* DEVICE_ID       = "ESP32-S3-MG001";
static const char* MACHINE_ID      = "MG-001";
static const char* TELEMETRY_TOPIC = "machineguard/demo/MG-001/telemetry";
static const char* STATUS_TOPIC    = "machineguard/demo/MG-001/status";
static const char* ONLINE_PAYLOAD  = "{\"status\":\"online\"}";
static const char* OFFLINE_PAYLOAD = "{\"status\":\"offline\"}";
static const unsigned long MQTT_RETRY_MS   = 5000;
static const unsigned long MQTT_PUBLISH_MS = 2000;

WiFiClient wifiClient;
PubSubClient mqtt(wifiClient);
unsigned long lastMqttRetryMs = 0;
unsigned long lastMqttPubMs   = 0;

// DS18B20 - Motor Temperature
#define ONE_WIRE_BUS 6

// DHT11 - Ambient Temperature and Humidity
#define DHTPIN  2
#define DHTTYPE DHT11

// I2C bus (shared by MPU6050 and OLED - different addresses)
#define SDA_PIN 4
#define SCL_PIN 5

// INMP441 I2S MEMS Microphone
#define I2S_SCK_PIN         15      // GLYPH-S3 D15 -> INMP441 SCK (BCLK)
#define I2S_WS_PIN          16      // GLYPH-S3 D16 -> INMP441 WS (LRCLK)
#define I2S_SD_PIN          17      // GLYPH-S3 D17 -> INMP441 SD (DOUT)
#define AUDIO_SAMPLE_RATE   16000
#define AUDIO_DMA_FRAMES    256
#define AUDIO_REPORT_MS     1000
#define AUDIO_TIMEOUT_MS    200
#define FULL_SCALE_24BIT    8388608.0f  // 2^23 for signed 24-bit PCM

// ACS712 Current Sensor -> GLYPH-S3 D18 (GPIO18, ADC2_CH7)
// NOTE: On ESP32-S3, GPIO18 is on ADC2 which shares hardware with Wi-Fi.
// Calibration runs BEFORE Wi-Fi connects. If Wi-Fi interferes with live
// ACS712 readings, move ACS_PIN to an ADC1 pin (GPIO 1, 3, 7, 8, 9, or 10).
#define ACS_PIN             18
const float SENSITIVITY     = 0.185f;   // 0.185f (5A), 0.100f (20A), 0.066f (30A)
const float DIVIDER_RATIO   = 1.5f;     // 10k (top) + 20k (bottom) = 1.5f
const int   ACS_NUM_SAMPLES = 200;
const unsigned long ACS_SAMPLE_US    = 200;
const unsigned long ACS_INTERVAL_MS  = 500;
const float ACS_MIN_VALID_V = 0.30f;
const float ACS_MAX_VALID_V = 4.80f;

// MPU6050 - Vibration
#define MPU_ADDR 0x68

// OLED
#define SCREEN_WIDTH   128
#define SCREEN_HEIGHT  64
#define OLED_RESET     -1
#define OLED_ADDR      0x3C     // try 0x3D if the screen stays blank
#define OLED_UPDATE_MS 1000

#define CAL_SAMPLES    2000
#define SAMPLE_RATE_HZ 200
#define WINDOW_SIZE    200
#define SAMPLE_US      (1000000UL / SAMPLE_RATE_HZ)

#define ACCEL_SCALE 16384.0f
#define GYRO_SCALE  65.5f

// =====================================================
// SENSOR OBJECTS
// =====================================================

OneWire oneWire(ONE_WIRE_BUS);
DallasTemperature sensors(&oneWire);
DHT dht(DHTPIN, DHTTYPE);
Adafruit_SSD1306 display(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, OLED_RESET);

// =====================================================
// SENSOR VARIABLES
// =====================================================

// MPU6050
float accOffsetX = 0, accOffsetY = 0, accOffsetZ = 0;
float gyroOffsetX = 0, gyroOffsetY = 0, gyroOffsetZ = 0;
bool calibrated = false;
float vib_rms_g = 0.0f;
bool vibrationValid = false;
int sampleCount = 0;
double sumMagSq = 0;

unsigned long nextSampleUs = 0;
unsigned long lastTempRead = 0;
unsigned long lastOledUpdate = 0;

// Temperature & Humidity
float motorTempC = NAN;
float ambientTempC = NAN;
float ambientHumidity = NAN;
float temp_rise_c = NAN;

// ACS712 Current
float zeroOffsetV = 2.5f;
float acsVout = 0.0f;
float current_a = 0.0f;
bool  currentValid = false;

// INMP441 Microphone
#if ESP_IDF_VERSION_MAJOR >= 5
static i2s_chan_handle_t rxHandle = NULL;
#else
static const i2s_port_t I2S_PORT = I2S_NUM_0;
#endif
static int32_t audioDmaBuf[AUDIO_DMA_FRAMES];
volatile float sound_db = -144.0f;
volatile bool  soundValid = false;

// =====================================================
// OLED STARTUP SPLASH (snowfall -> "WINTER ARC")
// =====================================================

#define NUM_FLAKES      30
#define SNOW_ONLY_MS    500
#define REVEAL_MS       1000
#define HOLD_MS         1000

int flakeX[NUM_FLAKES];
int flakeY[NUM_FLAKES];
int flakeSpeed[NUM_FLAKES];

void initSnow() {
  for (int i = 0; i < NUM_FLAKES; i++) {
    flakeX[i] = random(0, SCREEN_WIDTH);
    flakeY[i] = random(0, SCREEN_HEIGHT);
    flakeSpeed[i] = random(1, 4);
  }
}

void drawSnow() {
  for (int i = 0; i < NUM_FLAKES; i++) {
    display.drawPixel(flakeX[i], flakeY[i], SSD1306_WHITE);
    if (flakeSpeed[i] >= 3) {
      display.drawPixel(flakeX[i] + 1, flakeY[i], SSD1306_WHITE);
      display.drawPixel(flakeX[i], flakeY[i] + 1, SSD1306_WHITE);
    }
    flakeY[i] += flakeSpeed[i];
    if (flakeY[i] >= SCREEN_HEIGHT) {
      flakeY[i] = 0;
      flakeX[i] = random(0, SCREEN_WIDTH);
      flakeSpeed[i] = random(1, 4);
    }
  }
}

void showSplash() {
  const char* teamName = "WINTER ARC";
  const int nameLen = 10;
  initSnow();

  unsigned long start = millis();
  while (millis() - start < SNOW_ONLY_MS) {
    display.clearDisplay();
    drawSnow();
    display.display();
    delay(30);
  }

  start = millis();
  while (millis() - start < REVEAL_MS) {
    int shown = ((millis() - start) * nameLen) / REVEAL_MS + 1;
    if (shown > nameLen) shown = nameLen;

    display.clearDisplay();
    drawSnow();
    display.setTextSize(2);
    display.setTextColor(SSD1306_WHITE);
    display.setCursor(4, 24);
    for (int i = 0; i < shown; i++) display.write(teamName[i]);
    display.display();
    delay(30);
  }

  display.clearDisplay();
  display.setTextSize(2);
  display.setTextColor(SSD1306_WHITE);
  display.setCursor(4, 24);
  display.print(teamName);
  display.display();
  delay(HOLD_MS);
}

// =====================================================
// OLED SCREENS
// =====================================================

void showMessage(const char* l1, const char* l2 = "", const char* l3 = "") {
  display.clearDisplay();
  display.setTextSize(1);
  display.setTextColor(SSD1306_WHITE);
  display.setCursor(0, 0);
  display.println("   MOTOR MONITOR");
  display.drawLine(0, 9, 127, 9, SSD1306_WHITE);
  display.setCursor(0, 20);
  display.println(l1);
  display.println(l2);
  display.println(l3);
  display.display();
}

void drawRow(int y, const char* label, float value, int decimals,
             const char* unit, bool valid) {
  display.setCursor(0, y);
  display.print(label);
  if (valid) {
    display.print(value, decimals);
    display.print(" ");
    display.print(unit);
  } else {
    display.print("ERR");
  }
}

void drawDisplay() {
  display.clearDisplay();
  display.setTextSize(1);
  display.setTextColor(SSD1306_WHITE);

  display.setCursor(0, 0);
  display.println("   MOTOR MONITOR");
  display.drawLine(0, 9, 127, 9, SSD1306_WHITE);

  bool diffValid = !isnan(motorTempC) && !isnan(ambientTempC);

  // Row 1: Motor Temp
  drawRow(11, "Motor T : ", motorTempC, 2, "C", !isnan(motorTempC));

  // Row 2: Ambient Temp + Humidity compactly on one line
  display.setCursor(0, 20);
  display.print("Amb:");
  if (!isnan(ambientTempC)) {
    display.print(ambientTempC, 1);
    display.print("C ");
  } else {
    display.print("ERR ");
  }
  display.print("Hum:");
  if (!isnan(ambientHumidity)) {
    display.print(ambientHumidity, 0);
    display.print("%");
  } else {
    display.print("ERR");
  }

  // Row 3: temp_rise_c
  drawRow(29, "Delta T : ", temp_rise_c, 2, "C", diffValid);

  // Row 4: vib_rms_g
  display.setCursor(0, 38);
  display.print("Vib RMS : ");
  if (vibrationValid) {
    display.print(vib_rms_g, 4);
    display.print(" g");
  } else {
    display.print("WAIT");
  }

  // Row 5: sound_db
  display.setCursor(0, 47);
  display.print("Sound   : ");
  if (soundValid) {
    display.print(sound_db, 2);
    display.print(" dB");
  } else {
    display.print("WAIT");
  }

  // Row 6: current_a
  display.setCursor(0, 56);
  display.print("Current : ");
  if (currentValid) {
    display.print(current_a, 4);
    display.print(" A");
  } else {
    display.print("ERR");
  }

  display.display();
}

// =====================================================
// ACS712 CURRENT SENSOR (GPIO18, NON-BLOCKING)
// =====================================================

float readSensorVoltageBlocking() {
  uint32_t totalMv = 0;
  for (int i = 0; i < ACS_NUM_SAMPLES; i++) {
    totalMv += analogReadMilliVolts(ACS_PIN);
    delayMicroseconds(ACS_SAMPLE_US);
  }
  float avgPinV = (totalMv / (float)ACS_NUM_SAMPLES) / 1000.0f;
  return avgPinV * DIVIDER_RATIO;
}

void updateCurrent() {
  static unsigned long lastCycleMs  = 0;
  static unsigned long lastSampleUs = 0;
  static bool     samplingActive    = false;
  static int      sampleIdx         = 0;
  static uint32_t totalMv           = 0;

  unsigned long nowMs = millis();
  unsigned long nowUs = micros();

  if (!samplingActive) {
    if (nowMs - lastCycleMs >= ACS_INTERVAL_MS) {
      lastCycleMs    = nowMs;
      lastSampleUs   = nowUs;
      samplingActive = true;
      sampleIdx      = 0;
      totalMv        = 0;
    }
    return;
  }

  if (nowUs - lastSampleUs >= ACS_SAMPLE_US) {
    lastSampleUs = nowUs;
    totalMv += analogReadMilliVolts(ACS_PIN);
    sampleIdx++;

    if (sampleIdx >= ACS_NUM_SAMPLES) {
      samplingActive = false;

      float avgPinV = (totalMv / (float)ACS_NUM_SAMPLES) / 1000.0f;
      acsVout   = avgPinV * DIVIDER_RATIO;
      current_a = (acsVout - zeroOffsetV) / SENSITIVITY;

      // Filter out tiny ADC noise around 0 A
      if (fabs(current_a) < 0.03f) {
        current_a = 0.0f;
      }

      if (acsVout < ACS_MIN_VALID_V || acsVout > ACS_MAX_VALID_V) {
        currentValid = false;
      } else {
        currentValid = true;
      }
    }
  }
}

// =====================================================
// INMP441 I2S MICROPHONE (24-bit PCM -> sound_db in dBFS)
// =====================================================

bool initINMP441() {
#if ESP_IDF_VERSION_MAJOR >= 5
  i2s_chan_config_t chanCfg = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_0, I2S_ROLE_MASTER);
  chanCfg.dma_desc_num  = 6;
  chanCfg.dma_frame_num = 512;

  if (i2s_new_channel(&chanCfg, NULL, &rxHandle) != ESP_OK) {
    Serial.println("ERROR: Failed to create I2S RX channel!");
    return false;
  }

  i2s_std_config_t stdCfg = {
    .clk_cfg  = I2S_STD_CLK_DEFAULT_CONFIG(AUDIO_SAMPLE_RATE),
    .slot_cfg = I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_32BIT,
                                                    I2S_SLOT_MODE_MONO),
    .gpio_cfg = {
      .mclk = I2S_GPIO_UNUSED,
      .bclk = (gpio_num_t)I2S_SCK_PIN,
      .ws   = (gpio_num_t)I2S_WS_PIN,
      .dout = I2S_GPIO_UNUSED,
      .din  = (gpio_num_t)I2S_SD_PIN,
      .invert_flags = { false, false, false },
    },
  };
  stdCfg.slot_cfg.slot_mask = I2S_STD_SLOT_LEFT;

  if (i2s_channel_init_std_mode(rxHandle, &stdCfg) != ESP_OK) {
    Serial.println("ERROR: Failed to init I2S standard mode!");
    i2s_del_channel(rxHandle);
    rxHandle = NULL;
    return false;
  }

  if (i2s_channel_enable(rxHandle) != ESP_OK) {
    Serial.println("ERROR: Failed to enable I2S RX channel!");
    i2s_del_channel(rxHandle);
    rxHandle = NULL;
    return false;
  }
#else
  i2s_config_t i2sConfig = {
    .mode                 = (i2s_mode_t)(I2S_MODE_MASTER | I2S_MODE_RX),
    .sample_rate          = AUDIO_SAMPLE_RATE,
    .bits_per_sample      = I2S_BITS_PER_SAMPLE_32BIT,
    .channel_format       = I2S_CHANNEL_FMT_ONLY_LEFT,
    .communication_format = I2S_COMM_FORMAT_STAND_I2S,
    .intr_alloc_flags     = ESP_INTR_FLAG_LEVEL1,
    .dma_buf_count        = 6,
    .dma_buf_len          = 512,
    .use_apll             = false,
    .tx_desc_auto_clear   = false,
    .fixed_mclk           = 0
  };

  if (i2s_driver_install(I2S_PORT, &i2sConfig, 0, NULL) != ESP_OK) {
    Serial.println("ERROR: i2s_driver_install failed!");
    return false;
  }

  i2s_pin_config_t pinConfig = {
    .bck_io_num   = I2S_SCK_PIN,
    .ws_io_num    = I2S_WS_PIN,
    .data_out_num = I2S_PIN_NO_CHANGE,
    .data_in_num  = I2S_SD_PIN
  };

  if (i2s_set_pin(I2S_PORT, &pinConfig) != ESP_OK) {
    Serial.println("ERROR: i2s_set_pin failed!");
    i2s_driver_uninstall(I2S_PORT);
    return false;
  }
#endif
  return true;
}

void microphoneTask(void *pvParameters) {
  (void)pvParameters;

  int64_t  sumSqPcm     = 0;
  uint32_t audioSamples = 0;
  int64_t  dcFilterQ10  = 0;
  unsigned long lastAudioMs = millis();

  while (true) {
    size_t bytesRead = 0;
    esp_err_t err = ESP_OK;

#if ESP_IDF_VERSION_MAJOR >= 5
    err = i2s_channel_read(rxHandle, audioDmaBuf, sizeof(audioDmaBuf),
                           &bytesRead, pdMS_TO_TICKS(AUDIO_TIMEOUT_MS));
#else
    err = i2s_read(I2S_PORT, audioDmaBuf, sizeof(audioDmaBuf),
                   &bytesRead, pdMS_TO_TICKS(AUDIO_TIMEOUT_MS));
#endif

    if (err != ESP_OK) {
      soundValid = false;
      vTaskDelay(pdMS_TO_TICKS(20));
      continue;
    }

    size_t frames = bytesRead / sizeof(int32_t);
    for (size_t i = 0; i < frames; i++) {
      int32_t rawPcm = audioDmaBuf[i] >> 8;

      int64_t rawQ10 = ((int64_t)rawPcm) << 10;
      dcFilterQ10 += (rawQ10 - dcFilterQ10) >> 10;
      int32_t sample = rawPcm - (int32_t)(dcFilterQ10 >> 10);

      sumSqPcm += (int64_t)sample * (int64_t)sample;
      audioSamples++;
    }

    unsigned long nowMs = millis();
    if ((nowMs - lastAudioMs >= AUDIO_REPORT_MS) && (audioSamples > 0)) {
      double meanSq   = (double)sumSqPcm / (double)audioSamples;
      float  rms_norm = (float)(sqrt(meanSq) / (double)FULL_SCALE_24BIT);
      float  dbfs     = (rms_norm > 1e-9f) ? (20.0f * log10f(rms_norm)) : -144.0f;

      sound_db   = dbfs;
      soundValid = true;

      sumSqPcm     = 0;
      audioSamples = 0;
      lastAudioMs  = nowMs;
    }
  }
}

// =====================================================
// MPU6050 I2C FUNCTIONS
// =====================================================

void writeReg(byte reg, byte val) {
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(reg);
  Wire.write(val);
  Wire.endTransmission();
}

bool readRegs(byte reg, byte *buf, byte len) {
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom(MPU_ADDR, (int)len) != len) return false;
  for (byte i = 0; i < len; i++) buf[i] = Wire.read();
  return true;
}

int16_t toInt(byte *p) {
  return (int16_t)(((uint16_t)p[0] << 8) | p[1]);
}

bool readMPU(float &ax, float &ay, float &az,
             float &gx, float &gy, float &gz) {
  byte d[14];
  if (!readRegs(0x3B, d, 14)) return false;

  ax = toInt(d) / ACCEL_SCALE;
  ay = toInt(d + 2) / ACCEL_SCALE;
  az = toInt(d + 4) / ACCEL_SCALE;

  gx = toInt(d + 8) / GYRO_SCALE;
  gy = toInt(d + 10) / GYRO_SCALE;
  gz = toInt(d + 12) / GYRO_SCALE;
  return true;
}

// =====================================================
// MPU6050 CALIBRATION
// =====================================================

void calibrateMPU() {
  Serial.println("\nKeep motor OFF and stationary for calibration...");
  showMessage("Calibrating MPU...", "Keep motor OFF and", "stationary");
  delay(3000);

  double axSum = 0, aySum = 0, azSum = 0;
  double gxSum = 0, gySum = 0, gzSum = 0;
  int count = 0;

  for (int i = 0; i < CAL_SAMPLES; i++) {
    float ax, ay, az, gx, gy, gz;
    if (readMPU(ax, ay, az, gx, gy, gz)) {
      axSum += ax; aySum += ay; azSum += az;
      gxSum += gx; gySum += gy; gzSum += gz;
      count++;
    }
    delay(5);
  }

  if (count < CAL_SAMPLES * 0.95) {
    Serial.println("ERROR: MPU calibration failed!");
    showMessage("MPU calibration", "FAILED");
    delay(1500);
    return;
  }

  accOffsetX = axSum / count;
  accOffsetY = aySum / count;
  accOffsetZ = azSum / count;
  gyroOffsetX = gxSum / count;
  gyroOffsetY = gySum / count;
  gyroOffsetZ = gzSum / count;

  float gravity = sqrt(accOffsetX * accOffsetX +
                       accOffsetY * accOffsetY +
                       accOffsetZ * accOffsetZ);

  if (gravity < 0.80f || gravity > 1.20f) {
    Serial.printf("ERROR: Invalid gravity: %.4f g\n", gravity);
    showMessage("MPU calibration", "FAILED (gravity)");
    delay(1500);
    return;
  }

  calibrated = true;
  Serial.println("MPU6050 Calibration Successful!");
  showMessage("MPU calibration", "successful!");
  delay(1000);
}

// =====================================================
// MPU6050 VIBRATION SAMPLING
// =====================================================

void updateVibration() {
  if (!calibrated) return;

  unsigned long nowUs = micros();
  if ((long)(nowUs - nextSampleUs) < 0) return;
  nextSampleUs += SAMPLE_US;

  float ax, ay, az, gx, gy, gz;
  if (!readMPU(ax, ay, az, gx, gy, gz)) {
    vibrationValid = false;
    return;
  }

  float vx = ax - accOffsetX;
  float vy = ay - accOffsetY;
  float vz = az - accOffsetZ;

  float magSq = vx * vx + vy * vy + vz * vz;
  sumMagSq += magSq;
  sampleCount++;

  if (sampleCount >= WINDOW_SIZE) {
    vib_rms_g = sqrt(sumMagSq / sampleCount);
    vibrationValid = true;
    sampleCount = 0;
    sumMagSq = 0;
  }
}

// =====================================================
// TEMPERATURE AND HUMIDITY
// =====================================================

void updateTemperature() {
  if (millis() - lastTempRead < 2000) return;
  lastTempRead = millis();

  sensors.requestTemperatures();
  motorTempC = sensors.getTempCByIndex(0);
  if (motorTempC == DEVICE_DISCONNECTED_C) motorTempC = NAN;

  ambientTempC = dht.readTemperature();
  ambientHumidity = dht.readHumidity();

  if (!isnan(motorTempC) && !isnan(ambientTempC)) {
    temp_rise_c = motorTempC - ambientTempC;
  } else {
    temp_rise_c = NAN;
  }
}

// =====================================================
// WI-FI & MQTT PUBLISHING (NON-BLOCKING)
// =====================================================

String utcTimestamp() {
  struct tm timeInfo;
  if (!getLocalTime(&timeInfo, 50)) return String("");
  char buf[25];
  strftime(buf, sizeof(buf), "%Y-%m-%dT%H:%M:%SZ", &timeInfo);
  return String(buf);
}

void initWiFiAndMqtt() {
  mqtt.setServer(MQTT_HOST, MQTT_PORT);
  mqtt.setBufferSize(512);

  if (strlen(WIFI_SSID) == 0) {
    Serial.println("MQTT disabled: add secrets.h with WIFI_SSID and WIFI_PASSWORD.");
    return;
  }

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  Serial.printf("Connecting to Wi-Fi '%s'...", WIFI_SSID);
  showMessage("Connecting Wi-Fi...", WIFI_SSID);

  unsigned long start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < 15000) {
    delay(300);
    Serial.print(".");
  }
  Serial.println();

  if (WiFi.status() == WL_CONNECTED) {
    Serial.print("Wi-Fi connected! IP: ");
    Serial.println(WiFi.localIP());
    configTime(0, 0, "pool.ntp.org", "time.nist.gov");
  } else {
    Serial.println("Wi-Fi not connected yet; will retry in background.");
  }
}

void serviceMqtt() {
  if (strlen(WIFI_SSID) == 0) return;

  if (WiFi.status() != WL_CONNECTED) {
    if (millis() - lastMqttRetryMs >= MQTT_RETRY_MS) {
      lastMqttRetryMs = millis();
      WiFi.reconnect();
    }
    return;
  }

  if (!mqtt.connected()) {
    if (millis() - lastMqttRetryMs >= MQTT_RETRY_MS) {
      lastMqttRetryMs = millis();
      String clientId = String(DEVICE_ID) + "-" + String((uint32_t)ESP.getEfuseMac(), HEX);
      if (mqtt.connect(clientId.c_str(), STATUS_TOPIC, 1, true, OFFLINE_PAYLOAD)) {
        mqtt.publish(STATUS_TOPIC, ONLINE_PAYLOAD, true);
        Serial.println("MQTT connected -> " + String(MQTT_HOST));
      } else {
        Serial.printf("MQTT connect failed, state=%d\n", mqtt.state());
      }
    }
    return;
  }

  mqtt.loop();
}

void publishTelemetryMqtt() {
  if (!mqtt.connected()) return;
  if (millis() - lastMqttPubMs < MQTT_PUBLISH_MS) return;
  lastMqttPubMs = millis();

  char payload[512];
  int pos = snprintf(
    payload, sizeof(payload),
    "{\"machine_id\":\"%s\",\"device_id\":\"%s\",\"sensor\":\"GLYPH-S3-PDM\"",
    MACHINE_ID, DEVICE_ID
  );

  if (!isnan(ambientTempC) && pos < (int)sizeof(payload))
    pos += snprintf(payload + pos, sizeof(payload) - pos, ",\"temperature_c\":%.2f", ambientTempC);
  if (!isnan(ambientHumidity) && pos < (int)sizeof(payload))
    pos += snprintf(payload + pos, sizeof(payload) - pos, ",\"humidity_percent\":%.1f", ambientHumidity);
  if (!isnan(motorTempC) && pos < (int)sizeof(payload))
    pos += snprintf(payload + pos, sizeof(payload) - pos, ",\"motor_temp_c\":%.2f", motorTempC);
  if (!isnan(temp_rise_c) && pos < (int)sizeof(payload))
    pos += snprintf(payload + pos, sizeof(payload) - pos, ",\"temp_rise_c\":%.2f", temp_rise_c);
  if (vibrationValid && pos < (int)sizeof(payload))
    pos += snprintf(payload + pos, sizeof(payload) - pos, ",\"vib_rms_g\":%.4f", vib_rms_g);
  if (soundValid && pos < (int)sizeof(payload))
    pos += snprintf(payload + pos, sizeof(payload) - pos, ",\"sound_db\":%.2f", (float)sound_db);
  if (currentValid && pos < (int)sizeof(payload))
    pos += snprintf(payload + pos, sizeof(payload) - pos, ",\"current_a\":%.4f", current_a);

  String ts = utcTimestamp();
  if (!ts.isEmpty() && pos < (int)sizeof(payload))
    pos += snprintf(payload + pos, sizeof(payload) - pos, ",\"timestamp\":\"%s\"", ts.c_str());

  if (pos < (int)sizeof(payload))
    pos += snprintf(payload + pos, sizeof(payload) - pos, ",\"uptime_ms\":%lu}", millis());

  if (mqtt.publish(TELEMETRY_TOPIC, payload)) {
    Serial.printf("MQTT >> %s\n", payload);
  } else {
    Serial.println("ERROR: MQTT publish failed");
  }
}

// =====================================================
// PRINT ALL SENSOR DATA & ML MODEL INPUT FORMAT
// =====================================================

void printSensorData() {
  Serial.println("\n========== MOTOR MONITORING ==========");
  Serial.printf("motor_temp_c    : %s\n", !isnan(motorTempC) ? String(motorTempC, 2).c_str() : "ERR");
  Serial.printf("ambient_temp_c  : %s\n", !isnan(ambientTempC) ? String(ambientTempC, 2).c_str() : "ERR");
  Serial.printf("ambient_humidity: %s\n", !isnan(ambientHumidity) ? String(ambientHumidity, 1).c_str() : "ERR");

  Serial.println("--- ML MODEL FEATURES (%.4f) ---");
  Serial.printf("vib_rms_g   : %s\n", vibrationValid ? String(vib_rms_g, 4).c_str() : "WAIT");
  Serial.printf("sound_db    : %s\n", soundValid ? String(sound_db, 4).c_str() : "WAIT");
  Serial.printf("current_a   : %s\n", currentValid ? String(current_a, 4).c_str() : "ERR");
  Serial.printf("temp_rise_c : %s\n", !isnan(temp_rise_c) ? String(temp_rise_c, 4).c_str() : "ERR");

  // Exact CSV row matching dataset: vib_rms_g,sound_db,current_a,temp_rise_c
  if (vibrationValid && soundValid && currentValid && !isnan(temp_rise_c)) {
    Serial.printf("CSV: %.4f,%.4f,%.4f,%.4f\n",
                  vib_rms_g, sound_db, current_a, temp_rise_c);
  }
  Serial.println("======================================");
}

// =====================================================
// SETUP
// =====================================================

void setup() {
  Serial.begin(115200);
  delay(1500);

  Serial.println("\n====================================================");
  Serial.println(" GLYPH ESP32-S3 - PREDICTIVE MAINTENANCE SYSTEM");
  Serial.println(" DS18B20 + DHT11 + MPU6050 + INMP441 + ACS712 + OLED");
  Serial.println("====================================================");

  // 1. Initialize I2C (OLED + MPU6050)
  Wire.begin(SDA_PIN, SCL_PIN);
  Wire.setClock(400000);

  if (!display.begin(SSD1306_SWITCHCAPVCC, OLED_ADDR)) {
    Serial.println("ERROR: SSD1306 OLED not found! Check wiring / address.");
  } else {
    randomSeed(esp_random());
    showSplash();
  }

  // 2. Initialize DS18B20 & DHT11
  sensors.begin();
  sensors.setResolution(12);
  Serial.printf("DS18B20 Sensors Found: %d\n", sensors.getDeviceCount());
  dht.begin();

  // 3. Initialize & Calibrate ACS712 Current Sensor (GPIO18)
  // Run BEFORE Wi-Fi connects since GPIO18 is on ADC2.
  analogReadResolution(12);
  analogSetAttenuation(ADC_11db);
  Serial.println("Calibrating ACS712 zero-current offset (ensure 0 A load)...");
  showMessage("Calibrating ACS712", "Ensure 0 A load...");
  zeroOffsetV = readSensorVoltageBlocking();
  Serial.printf("ACS712 zeroOffsetV: %.4f V\n", zeroOffsetV);

  // 4. Initialize INMP441 I2S Microphone
  if (initINMP441()) {
    Serial.println("INMP441 I2S Microphone initialized!");
    xTaskCreate(microphoneTask, "inmp441_task", 4096, NULL, 5, NULL);
  } else {
    Serial.println("ERROR: INMP441 initialization failed!");
  }

  // 5. Initialize & Calibrate MPU6050
  byte id = 0;
  if (!readRegs(0x75, &id, 1) || (id != 0x68 && id != 0x70)) {
    Serial.printf("ERROR: MPU6050 not found! WHO_AM_I=0x%02X\n", id);
    showMessage("MPU6050 not found!", "Check wiring");
    delay(1500);
  } else {
    Serial.println("MPU6050 detected!");
    writeReg(0x6B, 0x80); delay(100);
    writeReg(0x6B, 0x01); delay(100);
    writeReg(0x1A, 0x02);
    writeReg(0x1B, 0x08);
    writeReg(0x1C, 0x00);
    calibrateMPU();
  }

  // 6. Connect Wi-Fi and initialize MQTT client
  initWiFiAndMqtt();

  nextSampleUs = micros();
  lastTempRead = millis() - 2000;

  Serial.println("\nAll sensors initialized.");
  drawDisplay();
}

// =====================================================
// MAIN LOOP
// =====================================================

void loop() {
  updateVibration();    // 200 Hz MPU6050 sampling
  updateCurrent();      // Non-blocking 200-sample ACS712 averaging on GPIO18
  updateTemperature();  // DS18B20 + DHT11 every 2 seconds
  serviceMqtt();        // Non-blocking Wi-Fi & MQTT connection maintenance
  publishTelemetryMqtt(); // Publish live JSON payload every 2 seconds

  // Update OLED every 1 second
  if (millis() - lastOledUpdate >= OLED_UPDATE_MS) {
    lastOledUpdate = millis();
    drawDisplay();
  }

  // Print Serial & ML CSV row every 2 seconds
  static unsigned long lastPrint = 0;
  if (millis() - lastPrint >= 2000) {
    lastPrint = millis();
    printSensorData();
  }
}
