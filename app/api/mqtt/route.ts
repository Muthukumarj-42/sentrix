import mqtt, { type MqttClient } from "mqtt"
import { NextResponse } from "next/server"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MQTT_URL = process.env.MQTT_TCP_URL || "mqtt://broker.emqx.io:1883"
const FULL_TOPIC = process.env.NEXT_PUBLIC_MQTT_FULL_TOPIC || "machineguard/demo/MG-001/telemetry"
const LEGACY_TOPIC = process.env.NEXT_PUBLIC_MQTT_TELEMETRY_TOPIC || "machineguard/demo/MG-001/telemetry/dht11"
const STATUS_TOPIC = process.env.NEXT_PUBLIC_MQTT_STATUS_TOPIC || "machineguard/demo/MG-001/status"
const MACHINE_ID = "MG-001"
const DEVICE_ID = process.env.NEXT_PUBLIC_MQTT_DEVICE_ID || "ESP32-S3-MG001"

export type BridgeTelemetry = {
  machine_id: string
  device_id: string
  sensor: string
  temperature_c?: number
  humidity_percent?: number
  vib_rms_g?: number
  sound_db?: number
  current_a?: number
  motor_temp_c?: number
  temp_rise_c?: number
  ml_class?: string
  ml_conf?: number
  ml_health?: number
  timestamp: string
  uptime_ms?: number
}

export type BridgeMergedSensors = {
  vib_rms_g: number | null
  sound_db: number | null
  current_a: number | null
  motor_temp_c: number | null
  ambient_temp_c: number | null
  humidity_percent: number | null
  temp_rise_c: number | null
}

type BridgeState = {
  client: MqttClient | null
  state: "connecting" | "connected" | "reconnecting" | "disconnected"
  deviceStatus: "online" | "offline" | "unknown"
  lastMessageAt: string | null
  lastTimestamp: string | null
  lastError: string | null
  messageCount: number
  seq: number
  latest: BridgeTelemetry | null
  sensors: BridgeMergedSensors
  history: Array<{
    telemetry: BridgeTelemetry
    sensors: BridgeMergedSensors
    receivedAt: string
  }>
}

const g = globalThis as typeof globalThis & { __mgMqttBridge?: BridgeState }

function isValidNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v)
}

function validatePayload(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object") return false
  const item = value as Record<string, unknown>
  if (item.machine_id !== MACHINE_ID || item.device_id !== DEVICE_ID) return false
  if (typeof item.sensor !== "string") return false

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
  let hasAny = false
  for (const key of numFields) {
    if (key in item && item[key] !== undefined) {
      if (!isValidNum(item[key])) return false
      hasAny = true
    }
  }
  if (!hasAny) return false
  if ("humidity_percent" in item && isValidNum(item.humidity_percent)) {
    if (item.humidity_percent < 0 || item.humidity_percent > 100) return false
  }
  if ("timestamp" in item && (typeof item.timestamp !== "string" || !Number.isFinite(Date.parse(item.timestamp)))) {
    return false
  }
  return true
}

function initClient(bridge: BridgeState) {
  if (bridge.client) {
    try {
      bridge.client.end(true)
    } catch {
      // ignore cleanup error
    }
    bridge.client = null
  }

  bridge.state = "connecting"
  bridge.lastError = null

  const client = mqtt.connect(MQTT_URL, {
    clean: true,
    connectTimeout: 10_000,
    reconnectPeriod: 2_000,
    clientId: `mg-srv-${Math.random().toString(16).slice(2, 10)}`,
  })

  bridge.client = client

  client.on("connect", () => {
    bridge.state = "connected"
    bridge.lastError = null
    client.subscribe([FULL_TOPIC, LEGACY_TOPIC, STATUS_TOPIC], (err) => {
      if (err) bridge.lastError = `Subscribe failed: ${err.message}`
    })
  })

  client.on("reconnect", () => {
    bridge.state = "reconnecting"
  })

  client.on("close", () => {
    bridge.state = "disconnected"
  })

  client.on("offline", () => {
    bridge.state = "disconnected"
  })

  client.on("error", (err) => {
    bridge.lastError = err.message
  })

  client.on("message", (topic, payload) => {
    if (payload.byteLength > 16_384) return
    const text = payload.toString("utf8")

    if (topic === STATUS_TOPIC) {
      try {
        const parsed = JSON.parse(text) as unknown
        const st =
          typeof parsed === "string"
            ? parsed
            : parsed && typeof parsed === "object"
              ? (parsed as Record<string, unknown>).status
              : undefined
        if (st === "online" || st === "offline") {
          bridge.deviceStatus = st
        }
      } catch {
        // ignore invalid status payload
      }
      return
    }

    if (topic !== FULL_TOPIC && topic !== LEGACY_TOPIC) return

    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      bridge.lastError = "Invalid telemetry JSON received"
      return
    }

    if (!validatePayload(parsed)) {
      bridge.lastError = "Telemetry packet failed schema validation"
      return
    }

    const receivedAt = new Date().toISOString()
    const item = parsed as Record<string, unknown>
    const ts = typeof item.timestamp === "string" ? item.timestamp : receivedAt

    const normalized: BridgeTelemetry = {
      ...(item as Omit<BridgeTelemetry, "timestamp">),
      timestamp: ts,
    }

    // Merge into previously received MQTT values so missing fields never clear old readings
    const prev = bridge.sensors
    const motorTemp = isValidNum(normalized.motor_temp_c) ? normalized.motor_temp_c : prev.motor_temp_c
    const ambientTemp = isValidNum(normalized.temperature_c) ? normalized.temperature_c : prev.ambient_temp_c
    const tempRise = isValidNum(normalized.temp_rise_c)
      ? normalized.temp_rise_c
      : motorTemp !== null && ambientTemp !== null
        ? Number((motorTemp - ambientTemp).toFixed(2))
        : prev.temp_rise_c

    const merged: BridgeMergedSensors = {
      vib_rms_g: isValidNum(normalized.vib_rms_g) ? normalized.vib_rms_g : prev.vib_rms_g,
      sound_db: isValidNum(normalized.sound_db) ? normalized.sound_db : prev.sound_db,
      current_a: isValidNum(normalized.current_a) ? normalized.current_a : prev.current_a,
      motor_temp_c: motorTemp,
      ambient_temp_c: ambientTemp,
      humidity_percent: isValidNum(normalized.humidity_percent) ? normalized.humidity_percent : prev.humidity_percent,
      temp_rise_c: tempRise,
    }

    bridge.sensors = merged
    bridge.latest = normalized
    bridge.lastMessageAt = receivedAt
    bridge.lastTimestamp = ts
    bridge.lastError = null
    bridge.deviceStatus = "online"
    bridge.messageCount += 1
    bridge.seq += 1
    bridge.history = [
      ...bridge.history,
      { telemetry: normalized, sensors: merged, receivedAt },
    ].slice(-120)
  })
}

function getBridge(): BridgeState {
  if (!g.__mgMqttBridge) {
    g.__mgMqttBridge = {
      client: null,
      state: "connecting",
      deviceStatus: "unknown",
      lastMessageAt: null,
      lastTimestamp: null,
      lastError: null,
      messageCount: 0,
      seq: 0,
      latest: null,
      sensors: {
        vib_rms_g: null,
        sound_db: null,
        current_a: null,
        motor_temp_c: null,
        ambient_temp_c: null,
        humidity_percent: null,
        temp_rise_c: null,
      },
      history: [],
    }
    initClient(g.__mgMqttBridge)
  } else if (!g.__mgMqttBridge.client) {
    initClient(g.__mgMqttBridge)
  }
  return g.__mgMqttBridge
}

export async function GET() {
  const b = getBridge()
  return NextResponse.json({
    ok: true,
    brokerUrl: MQTT_URL,
    fullTelemetryTopic: FULL_TOPIC,
    legacyTelemetryTopic: LEGACY_TOPIC,
    statusTopic: STATUS_TOPIC,
    deviceId: DEVICE_ID,
    state: b.state,
    deviceStatus: b.deviceStatus,
    lastMessageAt: b.lastMessageAt,
    lastTimestamp: b.lastTimestamp,
    lastError: b.lastError,
    messageCount: b.messageCount,
    seq: b.seq,
    latest: b.latest,
    sensors: b.sensors,
    history: b.history.slice(-60),
  })
}

export async function POST(request: Request) {
  const b = getBridge()
  let action = "refresh"
  try {
    const body = (await request.json()) as { action?: string }
    if (body?.action) action = body.action
  } catch {
    // default refresh
  }
  if (action === "refresh") {
    initClient(b)
  }
  return NextResponse.json({ ok: true, state: b.state, seq: b.seq })
}
