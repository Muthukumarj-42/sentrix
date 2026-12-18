#include <WiFi.h>
#include <PubSubClient.h>
#include <DHT.h>
#include <time.h>

#if __has_include("secrets.h")
#include "secrets.h"
#endif

#ifndef WIFI_SSID
#define WIFI_SSID ""
#endif
#ifndef WIFI_PASSWORD
#define WIFI_PASSWORD ""
#endif
#ifndef DHT11_PIN
#define DHT11_PIN 4
#endif

static const char *MQTT_HOST = "broker.emqx.io";
static const uint16_t MQTT_PORT = 1883;
static const char *DEVICE_ID = "ESP32-S3-MG001";
static const char *MACHINE_ID = "MG-001";
static const char *TELEMETRY_TOPIC = "machineguard/demo/MG-001/telemetry/dht11";
static const char *STATUS_TOPIC = "machineguard/demo/MG-001/status";
static const char *ONLINE_PAYLOAD = "{\"status\":\"online\"}";
static const char *OFFLINE_PAYLOAD = "{\"status\":\"offline\"}";

WiFiClient networkClient;
PubSubClient mqtt(networkClient);
DHT dht(DHT11_PIN, DHT11);
unsigned long lastPublishAt = 0;

String utcTimestamp() {
  struct tm timeInfo;
  if (!getLocalTime(&timeInfo, 1000)) return String();
  char value[25];
  strftime(value, sizeof(value), "%Y-%m-%dT%H:%M:%SZ", &timeInfo);
  return String(value);
}

void connectWiFi() {
  if (strlen(WIFI_SSID) == 0) {
    Serial.println("Add local secrets.h with WIFI_SSID and WIFI_PASSWORD before connecting.");
    delay(5000);
    return;
  }
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  while (WiFi.status() != WL_CONNECTED) {
    delay(500);
    Serial.print('.');
  }
  Serial.println("\nWi-Fi connected");
  configTime(0, 0, "pool.ntp.org", "time.nist.gov");
}

void connectMqtt() {
  while (WiFi.status() == WL_CONNECTED && !mqtt.connected()) {
    String clientId = String(DEVICE_ID) + "-" + String((uint32_t)ESP.getEfuseMac(), HEX);
    if (mqtt.connect(clientId.c_str(), STATUS_TOPIC, 1, true, OFFLINE_PAYLOAD)) {
      mqtt.publish(STATUS_TOPIC, ONLINE_PAYLOAD, true);
      Serial.println("MQTT connected");
    } else {
      Serial.printf("MQTT connection failed, state=%d; retrying\n", mqtt.state());
      delay(2000);
    }
  }
}

void setup() {
  Serial.begin(115200);
  dht.begin();
  mqtt.setServer(MQTT_HOST, MQTT_PORT);
  mqtt.setBufferSize(256);
  connectWiFi();
}

void loop() {
  if (WiFi.status() != WL_CONNECTED) connectWiFi();
  if (WiFi.status() == WL_CONNECTED && !mqtt.connected()) connectMqtt();
  if (mqtt.connected()) mqtt.loop();

  if (mqtt.connected() && millis() - lastPublishAt >= 5000) {
    lastPublishAt = millis();
    const float temperature = dht.readTemperature();
    const float humidity = dht.readHumidity();
    const String timestamp = utcTimestamp();
    if (isnan(temperature) || isnan(humidity) || timestamp.isEmpty()) {
      Serial.println("DHT11 or clock read failed; sample not published");
      return;
    }

    char payload[256];
    snprintf(payload, sizeof(payload),
      "{\"machine_id\":\"%s\",\"device_id\":\"%s\",\"sensor\":\"DHT11\",\"temperature_c\":%.1f,\"humidity_percent\":%.1f,\"timestamp\":\"%s\",\"uptime_ms\":%lu}",
      MACHINE_ID, DEVICE_ID, temperature, humidity, timestamp.c_str(), millis());
    if (mqtt.publish(TELEMETRY_TOPIC, payload)) Serial.println(payload);
    else Serial.println("MQTT publish failed");
  }
  delay(10);
}
