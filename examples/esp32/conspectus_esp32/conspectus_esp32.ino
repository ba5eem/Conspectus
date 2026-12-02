/*
 * Conspectus: ESP32 over HTTPS with a RAM ring buffer and exponential backoff.
 *
 * STATUS: NOT HARDWARE-VALIDATED. Written against the ESP32 Arduino core 3.x (WiFi, HTTPClient,
 * WiFiClientSecure, time/SNTP) and ArduinoJson 7. The Conspectus side of the protocol is tested;
 * this sketch has not been compiled or run on a physical board by the Conspectus team.
 *
 * Board: any ESP32. Libraries: ArduinoJson 7 (Library Manager).
 * Fill in the settings below (event address and device token from the event's Connect panel).
 */
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <time.h>

const char* WIFI_SSID     = "your-ssid";
const char* WIFI_PASSWORD = "your-password";
const char* INGEST_URL    = "https://your-event.conspectus.example/api/v1/telemetry";
const char* DEVICE_TOKEN  = "cxd_replace_me";          // keep out of version control
const char* DEVICE_ID     = "esp32-001";
// Root CA of the server certificate (PEM). For Let's Encrypt: ISRG Root X1.
const char* ROOT_CA = "-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----\n";

const uint32_t SAMPLE_EVERY_MS = 10000;  // measurement interval (the free beta allows one reading per device every 10 s)
const size_t   BUFFER_SIZE     = 120;    // messages kept while offline (RAM: lost on reset; use SPIFFS/LittleFS for more)
const size_t   MAX_BATCH       = 20;

struct Measurement { char id[40]; char ts[25]; float temperature; };
Measurement ring[BUFFER_SIZE];
size_t head = 0, count = 0;              // oldest at head
uint32_t seq = 0, bootId = 0;
uint32_t nextSendAt = 0, backoffMs = 1000;

void addMeasurement(float temperature) {
  struct tm t;
  if (!getLocalTime(&t, 100)) return;     // no valid clock yet: don't invent timestamps
  size_t idx = (head + count) % BUFFER_SIZE;
  if (count == BUFFER_SIZE) { head = (head + 1) % BUFFER_SIZE; count--; }   // full: drop the oldest
  Measurement& m = ring[idx];
  snprintf(m.id, sizeof m.id, "%s-%08lx-%lu", DEVICE_ID, (unsigned long)bootId, (unsigned long)seq++);
  strftime(m.ts, sizeof m.ts, "%Y-%m-%dT%H:%M:%SZ", &t);
  m.temperature = temperature;
  count++;
}

// Sends up to MAX_BATCH buffered messages. Removes only those acknowledged accepted/duplicate (or rejected).
bool sendBatch() {
  if (count == 0) return true;
  size_t n = count < MAX_BATCH ? count : MAX_BATCH;
  JsonDocument doc;
  JsonArray msgs = doc["messages"].to<JsonArray>();
  for (size_t i = 0; i < n; i++) {
    Measurement& m = ring[(head + i) % BUFFER_SIZE];
    JsonObject o = msgs.add<JsonObject>();
    o["message_id"] = m.id; o["device_id"] = DEVICE_ID; o["timestamp"] = m.ts; o["temperature"] = m.temperature;
  }
  String body; serializeJson(doc, body);

  WiFiClientSecure tls; tls.setCACert(ROOT_CA);
  HTTPClient http;
  http.begin(tls, INGEST_URL);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("Authorization", String("Bearer ") + DEVICE_TOKEN);
  http.setTimeout(15000);
  int code = http.POST(body);
  String resp = code > 0 ? http.getString() : "";
  String retryAfter = http.header("Retry-After");
  http.end();

  if (code == 200) {
    // Every result is accepted, duplicate or rejected: all are final, so drop the batch.
    // (A production device may log rejected ones; the dashboard shows their validation errors.)
    head = (head + n) % BUFFER_SIZE; count -= n;
    backoffMs = 1000;
    return true;
  }
  if (code == 401 || code == 403 || code == 404) { Serial.printf("credentials/event problem: HTTP %d %s\n", code, resp.c_str()); backoffMs = 60000; return false; }
  // 409 (not live yet), 429 (rate), 5xx, network: keep the data, back off (Retry-After if given).
  backoffMs = retryAfter.length() ? retryAfter.toInt() * 1000 : min<uint32_t>(backoffMs * 2, 60000);
  return false;
}

void setup() {
  Serial.begin(115200);
  bootId = esp_random();
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);   // the core reconnects automatically
  configTime(0, 0, "pool.ntp.org", "time.google.com");
}

uint32_t lastSample = 0;
void loop() {
  uint32_t now = millis();
  if (now - lastSample >= SAMPLE_EVERY_MS) {
    lastSample = now;
    addMeasurement(temperatureRead());   // replace with your sensor
  }
  if (WiFi.status() == WL_CONNECTED && (int32_t)(now - nextSendAt) >= 0 && count > 0) {
    bool ok = sendBatch();
    nextSendAt = millis() + (ok ? 0 : backoffMs + (esp_random() % 500));
  }
  delay(50);
}
