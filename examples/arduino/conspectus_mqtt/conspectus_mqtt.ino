/*
 * Conspectus: Arduino-compatible board over MQTT (PubSubClient).
 *
 * STATUS: NOT HARDWARE-VALIDATED. Written against PubSubClient 2.8 and the WiFiNINA API (Arduino
 * Nano 33 IoT, MKR WiFi 1010, Uno WiFi Rev2). Swap the network include for Ethernet/WiFi101 as needed.
 *
 * PubSubClient publishes at QoS 0 only, so there is no PUBACK. Instead, subscribe to the ack topic:
 * the platform publishes a result for every message after it is committed. This sketch keeps the
 * last message until its result arrives and resends it (same message_id) otherwise.
 * Use TLS (port 8883) where the board supports it (WiFiSSLClient); plain 1883 only on trusted networks.
 */
#include <WiFiNINA.h>
#include <PubSubClient.h>

const char* WIFI_SSID = "your-ssid";
const char* WIFI_PASS = "your-password";
const char* HOST      = "your-event.conspectus.example";
const int   PORT      = 8883;
const char* EVENT     = "your-event";             // MQTT username = event slug
const char* TOKEN     = "cxd_replace_me";         // MQTT password = device token
const char* DEVICE_ID = "arduino-001";

WiFiSSLClient net;
PubSubClient mqtt(net);
char topic[96], ackTopic[96], pending[192], pendingId[48];
bool awaiting = false;
unsigned long sentAt = 0, lastSample = 0, seq = 0, backoff = 1000;

void onMessage(char* t, byte* payload, unsigned int len) {
  // Results look like {"accepted":1,...,"results":[{"message_id":"...","status":"accepted"}]}
  payload[len < 255 ? len : 254] = 0;
  if (awaiting && strstr((char*)payload, pendingId)) awaiting = false;   // committed (or reported duplicate/rejected)
}

void connect() {
  while (!mqtt.connected()) {
    if (WiFi.status() != WL_CONNECTED) WiFi.begin(WIFI_SSID, WIFI_PASS);
    if (mqtt.connect(DEVICE_ID, EVENT, TOKEN)) { mqtt.subscribe(ackTopic, 1); backoff = 1000; }
    else { delay(backoff); backoff = min(backoff * 2, 60000UL); }   // exponential backoff
  }
}

void setup() {
  snprintf(topic, sizeof topic, "conspectus/v1/%s/devices/%s/telemetry", EVENT, DEVICE_ID);
  snprintf(ackTopic, sizeof ackTopic, "conspectus/v1/%s/devices/%s/ack", EVENT, DEVICE_ID);
  mqtt.setServer(HOST, PORT);
  mqtt.setCallback(onMessage);
  mqtt.setBufferSize(512);
}

void loop() {
  connect();
  mqtt.loop();
  unsigned long now = millis();
  if (!awaiting && now - lastSample > 10000) {
    lastSample = now;
    // Timestamps must be real UTC time (WiFi.getTime() on WiFiNINA returns epoch seconds).
    unsigned long epoch = WiFi.getTime();
    if (epoch == 0) return;
    snprintf(pendingId, sizeof pendingId, "%s-%lu-%lu", DEVICE_ID, epoch, seq++);
    char ts[25]; time_t e = epoch; strftime(ts, sizeof ts, "%Y-%m-%dT%H:%M:%SZ", gmtime(&e));
    snprintf(pending, sizeof pending, "{\"message_id\":\"%s\",\"timestamp\":\"%s\",\"value\":%d}", pendingId, ts, analogRead(A0));
    awaiting = true; sentAt = 0;
  }
  if (awaiting && (sentAt == 0 || now - sentAt > 15000)) {   // send, or resend if no result after 15 s
    mqtt.publish(topic, pending);
    sentAt = now;
  }
}
