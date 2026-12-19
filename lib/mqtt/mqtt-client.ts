import type { IClientOptions, MqttClient } from "mqtt"

export type MqttConnectionState = "connecting" | "connected" | "reconnecting" | "disconnected"
export type Dht11Telemetry = {
  machine_id: string
  device_id: string
  sensor: string
  temperature_c?: number
  humidity_percent?: number
  timestamp: string
  uptime_ms?: number
  // Full GLYPH ESP32-S3 BO motor PdM fields
  vib_rms_g?: number
  sound_db?: number
  current_a?: number
  motor_temp_c?: number
  temp_rise_c?: number
  ml_class?: string
  ml_conf?: number
  ml_health?: number
}
export type DeviceStatus = "online" | "offline" | "unknown"
export type MqttSnapshot = {
  state: MqttConnectionState
  deviceStatus: DeviceStatus
  lastMessageAt: string | null
  lastError: string | null
  invalidMessage: boolean
  latest: Dht11Telemetry | null
  history: Array<{ telemetry: Dht11Telemetry; receivedAt: string }>
}

type Listener = (snapshot: MqttSnapshot) => void
const config = {
  url: process.env.NEXT_PUBLIC_MQTT_WS_URL || "wss://broker.emqx.io:8084/mqtt",
  fullTelemetryTopic: process.env.NEXT_PUBLIC_MQTT_FULL_TOPIC || "machineguard/demo/MG-001/telemetry",
  telemetryTopic: process.env.NEXT_PUBLIC_MQTT_TELEMETRY_TOPIC || "machineguard/demo/MG-001/telemetry/dht11",
  statusTopic: process.env.NEXT_PUBLIC_MQTT_STATUS_TOPIC || "machineguard/demo/MG-001/status",
  machineId: "MG-001",
  deviceId: process.env.NEXT_PUBLIC_MQTT_DEVICE_ID || "ESP32-S3-MG001",
}
const initialSnapshot: MqttSnapshot = { state: "connecting", deviceStatus: "unknown", lastMessageAt: null, lastError: null, invalidMessage: false, latest: null, history: [] }
let snapshot = initialSnapshot
let client: MqttClient | null = null
let connectionPromise: Promise<void> | null = null
const listeners = new Set<Listener>()

function publish() { listeners.forEach((listener) => listener(snapshot)) }
function patch(value: Partial<MqttSnapshot>) { snapshot = { ...snapshot, ...value }; publish() }

export function validateTelemetry(value: unknown): value is Dht11Telemetry {
  if (!value || typeof value !== "object") return false
  const item = value as Record<string, unknown>
  if (item.machine_id !== config.machineId || typeof item.sensor !== "string" || item.device_id !== config.deviceId) {
    return false
  }
  const numFields = [
    "temperature_c",
    "humidity_percent",
    "vib_rms_g",
    "sound_db",
    "current_a",
    "motor_temp_c",
    "temp_rise_c",
    "ml_conf",
    "ml_health",
  ]
  let hasAnySensor = false
  for (const key of numFields) {
    if (key in item) {
      if (typeof item[key] !== "number" || !Number.isFinite(item[key] as number)) return false
      hasAnySensor = true
    }
  }
  if (!hasAnySensor) return false
  if ("humidity_percent" in item) {
    const hum = item.humidity_percent as number
    if (hum < 0 || hum > 100) return false
  }
  if ("timestamp" in item && (typeof item.timestamp !== "string" || !Number.isFinite(Date.parse(item.timestamp)))) {
    return false
  }
  if ("ml_class" in item && typeof item.ml_class !== "string") return false
  return true
}

function receive(topic: string, payload: Uint8Array) {
  if (payload.byteLength > 16_384) { patch({ invalidMessage: true, lastError: "MQTT payload exceeds the 16 KB safety limit" }); return }
  const text = new TextDecoder().decode(payload)
  if (topic === config.statusTopic) {
    try {
      const value: unknown = JSON.parse(text)
      const status = typeof value === "string" ? value : value && typeof value === "object" ? (value as Record<string, unknown>).status : undefined
      if (status === "online" || status === "offline") patch({ deviceStatus: status, ...(status === "offline" ? { lastError: "ESP32 device reports offline" } : {}) })
      else patch({ invalidMessage: true, lastError: "Invalid device status payload" })
    } catch { patch({ invalidMessage: true, lastError: "Invalid device status JSON" }) }
    return
  }
  if (topic !== config.telemetryTopic && topic !== config.fullTelemetryTopic) return
  let value: unknown
  try { value = JSON.parse(text) } catch { patch({ invalidMessage: true, lastError: "Invalid telemetry JSON" }); return }
  if (!validateTelemetry(value)) { patch({ invalidMessage: true, lastError: "Telemetry failed schema validation" }); return }
  const receivedAt = new Date().toISOString()
  const normalized: Dht11Telemetry = value.timestamp ? value : { ...value, timestamp: receivedAt }
  const history = [...snapshot.history, { telemetry: normalized, receivedAt }].slice(-2000)
  snapshot = { ...snapshot, latest: normalized, history, lastMessageAt: receivedAt, invalidMessage: false, lastError: null, deviceStatus: "online" }
  publish()
}

export function subscribeMqtt(listener: Listener) {
  if (typeof window === "undefined") return () => undefined
  listeners.add(listener)
  listener(snapshot)
  if (!client && !connectionPromise) {
    connectionPromise = import("mqtt").then(({ connect }) => {
      if (!listeners.size || client) return
      const options: IClientOptions = { clean: true, connectTimeout: 10_000, reconnectPeriod: 2_000, clientId: `mg-web-${Math.random().toString(16).slice(2, 10)}` }
      const connection = connect(config.url, options)
      client = connection
      connection.on("connect", () => {
        patch({ state: "connected", lastError: null })
        connection.subscribe([config.fullTelemetryTopic, config.telemetryTopic, config.statusTopic], (error) => {
          if (error) patch({ lastError: `MQTT subscribe failed: ${error.message}` })
        })
      })
      connection.on("reconnect", () => patch({ state: "reconnecting" }))
      connection.on("close", () => patch({ state: "disconnected" }))
      connection.on("offline", () => patch({ state: "disconnected", deviceStatus: "unknown" }))
      connection.on("error", (error) => patch({ lastError: error.message }))
      connection.on("message", receive)
    }).catch((error: unknown) => {
      patch({ state: "disconnected", lastError: error instanceof Error ? error.message : "Unable to load MQTT client" })
    }).finally(() => { connectionPromise = null })
  }
  return () => {
    listeners.delete(listener)
    if (!listeners.size && client) {
      client.end(true)
      client = null
      snapshot = { ...snapshot, state: "disconnected" }
    }
  }
}

export function getMqttSnapshot() { return snapshot }
export function clearMqttHistory() { snapshot = { ...snapshot, history: [] }; publish() }
export function refreshMqttConnection() {
  if (client) { patch({ state: "reconnecting", lastError: null }); client.end(true); client = null }
  if (listeners.size) void subscribeMqtt([...listeners][0])
}
export const mqttConfig = config
