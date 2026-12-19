"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  Bell,
  Brain,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Clock3,
  Copy,
  Cpu,
  Download,
  FileText,
  Gauge,
  LayoutDashboard,
  Menu,
  Plus,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  Thermometer,
  Volume2,
  Waves,
  Wifi,
  WifiOff,
  Wind,
  Wrench,
  X,
  Zap,
} from "lucide-react"
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts"
import {
  PDM_BASELINE,
  PDM_CLASSES,
  PDM_CLASS_ADVICE,
  PDM_CLASS_COLORS,
  PDM_CLASS_LABELS,
  PDM_INSPECTION_STEPS,
  PDM_MODEL_META,
  type PdmClassName,
  type PdmModelInfo,
  type PdmPrediction,
  type PdmSensorInput,
} from "@/lib/pdm-model"
type MqttBridgeStatus = {
  brokerUrl: string
  fullTelemetryTopic: string
  legacyTelemetryTopic: string
  statusTopic: string
  deviceId: string
  state: "connecting" | "connected" | "reconnecting" | "disconnected"
  deviceStatus: "online" | "offline" | "unknown"
  lastMessageAt: string | null
  lastTimestamp: string | null
  lastError: string | null
  messageCount: number
  seq: number
  sensors: NullableSensors
}

const DEFAULT_MQTT_CONFIG = {
  brokerUrl: "mqtt://broker.emqx.io:1883",
  fullTelemetryTopic: "machineguard/demo/MG-001/telemetry",
  legacyTelemetryTopic: "machineguard/demo/MG-001/telemetry/dht11",
  statusTopic: "machineguard/demo/MG-001/status",
  deviceId: "ESP32-S3-MG001",
}

const INITIAL_MQTT_STATE: MqttBridgeStatus = {
  ...DEFAULT_MQTT_CONFIG,
  state: "connecting",
  deviceStatus: "unknown",
  lastMessageAt: null,
  lastTimestamp: null,
  lastError: null,
  messageCount: 0,
  seq: 0,
  sensors: {
    vib_rms_g: null,
    sound_db: null,
    current_a: null,
    motor_temp_c: null,
    ambient_temp_c: null,
    humidity_percent: null,
    temp_rise_c: null,
  },
}

type NullableSensors = {
  vib_rms_g: number | null
  sound_db: number | null
  current_a: number | null
  motor_temp_c: number | null
  ambient_temp_c: number | null
  humidity_percent: number | null
  temp_rise_c: number | null
}

type SensorKey = keyof PdmSensorInput | "temp_rise_c" | "health"

type HistoryEntry = {
  time: string
  timestamp: string
  vib_rms_g: number | null
  sound_db: number | null
  current_a: number | null
  motor_temp_c: number | null
  ambient_temp_c: number | null
  humidity_percent: number | null
  temp_rise_c: number | null
  ml_class: PdmClassName | null
  ml_conf: number | null
  ml_health: number | null
}

type AlertItem = {
  id: string
  title: string
  description: string
  source: string
  severity: "Warning" | "Critical"
  time: string
  status: "Active" | "Acknowledged" | "Resolved"
  cls: PdmClassName
}

type MaintenanceItem = {
  id: string
  date: string
  type: string
  problem: string
  action: string
  technician: string
  status: string
  notes: string
}

const EMPTY_SENSORS: NullableSensors = {
  vib_rms_g: null,
  sound_db: null,
  current_a: null,
  motor_temp_c: null,
  ambient_temp_c: null,
  humidity_percent: null,
  temp_rise_c: null,
}

const navItems = [
  { name: "Overview", icon: LayoutDashboard },
  { name: "Live Monitoring", icon: Activity },
  { name: "Machine Health", icon: Gauge },
  { name: "AI Diagnosis", icon: Brain },
  { name: "Alerts", icon: Bell },
  { name: "Maintenance History", icon: Wrench },
  { name: "Reports", icon: FileText },
  { name: "Settings", icon: Settings },
]

const sensorCardsMeta: Array<{
  key: keyof PdmSensorInput
  label: string
  code: string
  unit: string
  color: string
  icon: typeof Thermometer
  format: (v: number) => string
}> = [
  { key: "vib_rms_g", label: "Vibration RMS", code: "MPU6050", unit: "g", color: "#7c3aed", icon: Waves, format: (v) => `${v.toFixed(4)} g` },
  { key: "sound_db", label: "Sound level", code: "INMP441", unit: "dBFS", color: "#0d9488", icon: Volume2, format: (v) => `${v.toFixed(2)} dBFS` },
  { key: "current_a", label: "Motor current", code: "ACS712", unit: "A", color: "#2563eb", icon: Zap, format: (v) => `${v.toFixed(4)} A` },
  { key: "motor_temp_c", label: "Motor temperature", code: "DS18B20", unit: "°C", color: "#ea580c", icon: Thermometer, format: (v) => `${v.toFixed(2)} °C` },
  { key: "ambient_temp_c", label: "Ambient temperature", code: "DHT11", unit: "°C", color: "#475569", icon: Wind, format: (v) => `${v.toFixed(1)} °C` },
]

const classChipTone = (cls: PdmClassName) => {
  if (cls === "NORMAL") return "green-chip"
  if (cls === "UNDER_VOLTAGE") return "blue-chip"
  if (cls === "OVER_VOLTAGE") return "amber-chip"
  if (cls === "OVERLOAD") return "orange-chip"
  return "red-chip"
}

const statusToneClass = (status: string) => {
  const s = status.toLowerCase()
  if (s === "normal" || s === "ok" || s === "resolved" || s === "completed" || s === "online" || s === "connected") return "green-chip"
  if (s === "warning" || s === "uncertain" || s === "acknowledged" || s === "elevated" || s === "reconnecting") return "amber-chip"
  if (s === "critical" || s === "alert" || s === "high" || s === "offline" || s === "disconnected") return "red-chip"
  return "blue-chip"
}

const timeLabel = (date = new Date()) =>
  date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })

const timeAgo = (iso?: string | null) => {
  if (!iso) return "—"
  const sec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000))
  if (sec < 10) return "Just now"
  if (sec < 60) return `${sec}s ago`
  const mins = Math.floor(sec / 60)
  return mins < 60 ? `${mins}m ago` : `${Math.floor(mins / 60)}h ago`
}

function sensorSeverity(key: keyof PdmSensorInput, value: number): "Normal" | "Elevated" | "High" {
  const base = PDM_BASELINE[key]
  const z = Math.abs((value - base.mean) / base.std)
  if (z >= 4) return "High"
  if (z >= 2) return "Elevated"
  return "Normal"
}

export default function MachineGuard() {
  const [page, setPage] = useState("Overview")
  const [collapsed, setCollapsed] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)
  const [toast, setToast] = useState("")

  // Auto-update setting (controlled strictly in Settings; persisted in localStorage)
  const [autoUpdate, setAutoUpdate] = useState(true)
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem("mg-auto-update")
      if (saved === "false") setAutoUpdate(false)
      if (saved === "true") setAutoUpdate(true)
    } catch {
      // ignore storage errors
    }
  }, [])
  const toggleAutoUpdate = (next: boolean) => {
    setAutoUpdate(next)
    try {
      window.localStorage.setItem("mg-auto-update", String(next))
    } catch {
      // ignore storage errors
    }
    notify(next ? "Auto-update enabled" : "Auto-update disabled")
  }

  // Strictly MQTT-only sensor state (null until real hardware data arrives)
  const [sensors, setSensors] = useState<NullableSensors>(EMPTY_SENSORS)
  const [hasMqttData, setHasMqttData] = useState(false)
  const [lastReceivedAt, setLastReceivedAt] = useState<string | null>(null)
  const [prediction, setPrediction] = useState<PdmPrediction | null>(null)
  const [inferring, setInferring] = useState(false)
  const [inferError, setInferError] = useState("")
  const [latencyMs, setLatencyMs] = useState<number | null>(null)
  const [history, setHistory] = useState<HistoryEntry[]>([])
  const [modelInfo, setModelInfo] = useState<PdmModelInfo>(PDM_MODEL_META)

  // Dashboard auxiliary state
  const [alerts, setAlerts] = useState<AlertItem[]>([])
  const [maintenance, setMaintenance] = useState<MaintenanceItem[]>([])
  const [alertFilter, setAlertFilter] = useState("All")
  const [search, setSearch] = useState("")
  const [chartMetric, setChartMetric] = useState<SensorKey>("health")
  const [mqtt, setMqtt] = useState<MqttBridgeStatus>(INITIAL_MQTT_STATE)

  const lastMqttSeqRef = useRef<number>(0)
  const sensorsRef = useRef<NullableSensors>(EMPTY_SENSORS)
  const autoUpdateRef = useRef<boolean>(true)
  const requestSeqRef = useRef(0)

  useEffect(() => {
    autoUpdateRef.current = autoUpdate
  }, [autoUpdate])

  const notify = useCallback((msg: string) => setToast(msg), [])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(""), 2800)
    return () => window.clearTimeout(timer)
  }, [toast])

  // Fetch model metadata (architecture & training calibration metrics)
  useEffect(() => {
    fetch("/api/predict", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((payload) => {
        if (payload?.model) setModelInfo(payload.model as PdmModelInfo)
      })
      .catch(() => undefined)
  }, [])

  const runModelOnMqtt = useCallback(async (sensorInput: PdmSensorInput, snapshotSensors: NullableSensors, receivedAt: string) => {
    const seq = ++requestSeqRef.current
    setInferring(true)
    const t0 = performance.now()
    try {
      const res = await fetch("/api/predict", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(sensorInput),
        cache: "no-store",
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || `Inference failed (${res.status})`)
      if (seq !== requestSeqRef.current) return

      const pred = data as PdmPrediction
      setPrediction(pred)
      setInferError("")
      setLatencyMs(Math.round(performance.now() - t0))

      const now = new Date(receivedAt)
      const entry: HistoryEntry = {
        time: timeLabel(now),
        timestamp: receivedAt,
        vib_rms_g: snapshotSensors.vib_rms_g,
        sound_db: snapshotSensors.sound_db,
        current_a: snapshotSensors.current_a,
        motor_temp_c: snapshotSensors.motor_temp_c,
        ambient_temp_c: snapshotSensors.ambient_temp_c,
        humidity_percent: snapshotSensors.humidity_percent,
        temp_rise_c: snapshotSensors.temp_rise_c,
        ml_class: pred.ml_class,
        ml_conf: pred.ml_conf,
        ml_health: pred.ml_health,
      }
      setHistory((prev) => [...prev, entry].slice(-60))

      if (pred.ml_class !== "NORMAL" || pred.status === "UNCERTAIN") {
        const key = `ML-${pred.ml_class}`
        const severity: "Warning" | "Critical" =
          pred.ml_class === "OVERHEATING" || pred.ml_class === "OVERLOAD" ? "Critical" : "Warning"
        setAlerts((prev) => {
          const existing = prev.find((a) => a.id === key && a.status !== "Resolved")
          if (existing) {
            return prev.map((a) =>
              a.id === key
                ? {
                    ...a,
                    description: `${pred.advice}. Confidence ${(pred.ml_conf * 100).toFixed(1)}% · Health ${pred.ml_health}/100.`,
                    time: "Just now",
                  }
                : a,
            )
          }
          return [
            {
              id: key,
              title: `${PDM_CLASS_LABELS[pred.ml_class]} detected`,
              description: `${pred.advice}. Confidence ${(pred.ml_conf * 100).toFixed(1)}% · Health ${pred.ml_health}/100.`,
              source: "INT8 TFLite · MQTT Hardware",
              severity,
              time: "Just now",
              status: "Active" as const,
              cls: pred.ml_class,
            },
            ...prev,
          ].slice(0, 20)
        })
      }
    } catch (err) {
      if (seq !== requestSeqRef.current) return
      setInferError(err instanceof Error ? err.message : "Unable to run model inference")
    } finally {
      if (seq === requestSeqRef.current) setInferring(false)
    }
  }, [])

  // Poll the server-side MQTT bridge (/api/mqtt) directly connected to mqtt://broker.emqx.io:1883
  const pollMqtt = useCallback(
    async (opts?: { forceApply?: boolean }) => {
      try {
        const res = await fetch("/api/mqtt", { cache: "no-store" })
        if (!res.ok) return
        const payload = (await res.json()) as MqttBridgeStatus
        setMqtt(payload)

        if (!opts?.forceApply && !autoUpdateRef.current) return
        if (!payload.seq || payload.seq === lastMqttSeqRef.current) return
        lastMqttSeqRef.current = payload.seq

        // Merge with previous readings so missing fields never revert to null
        const prev = sensorsRef.current
        const incoming = payload.sensors
        const nextSensors: NullableSensors = {
          vib_rms_g: typeof incoming.vib_rms_g === "number" ? incoming.vib_rms_g : prev.vib_rms_g,
          sound_db: typeof incoming.sound_db === "number" ? incoming.sound_db : prev.sound_db,
          current_a: typeof incoming.current_a === "number" ? incoming.current_a : prev.current_a,
          motor_temp_c: typeof incoming.motor_temp_c === "number" ? incoming.motor_temp_c : prev.motor_temp_c,
          ambient_temp_c: typeof incoming.ambient_temp_c === "number" ? incoming.ambient_temp_c : prev.ambient_temp_c,
          humidity_percent:
            typeof incoming.humidity_percent === "number" ? incoming.humidity_percent : prev.humidity_percent,
          temp_rise_c:
            typeof incoming.temp_rise_c === "number"
              ? incoming.temp_rise_c
              : typeof incoming.motor_temp_c === "number" && typeof incoming.ambient_temp_c === "number"
                ? Number((incoming.motor_temp_c - incoming.ambient_temp_c).toFixed(2))
                : prev.temp_rise_c,
        }

        const hasAnyReal = Object.values(nextSensors).some((v) => v !== null)
        if (!hasAnyReal) return

        sensorsRef.current = nextSensors
        setSensors(nextSensors)
        setHasMqttData(true)
        const ts = payload.lastTimestamp || payload.lastMessageAt || new Date().toISOString()
        setLastReceivedAt(ts)

        const canPredict =
          nextSensors.vib_rms_g !== null &&
          nextSensors.sound_db !== null &&
          nextSensors.current_a !== null &&
          nextSensors.motor_temp_c !== null &&
          nextSensors.ambient_temp_c !== null

        if (canPredict) {
          void runModelOnMqtt(
            {
              vib_rms_g: nextSensors.vib_rms_g!,
              sound_db: nextSensors.sound_db!,
              current_a: nextSensors.current_a!,
              motor_temp_c: nextSensors.motor_temp_c!,
              ambient_temp_c: nextSensors.ambient_temp_c!,
            },
            nextSensors,
            ts,
          )
        } else {
          const now = new Date(ts)
          setHistory((prevHistory) =>
            [
              ...prevHistory,
              {
                time: timeLabel(now),
                timestamp: ts,
                ...nextSensors,
                ml_class: null,
                ml_conf: null,
                ml_health: null,
              },
            ].slice(-60),
          )
        }
      } catch {
        // Keep previous displayed values on transient fetch failure
      }
    },
    [runModelOnMqtt],
  )

  useEffect(() => {
    void pollMqtt()
    const timer = window.setInterval(() => {
      void pollMqtt()
    }, 1500)
    return () => window.clearInterval(timer)
  }, [pollMqtt])

  const acknowledgeAlert = (id: string) => {
    setAlerts((prev) => prev.map((a) => (a.id === id ? { ...a, status: "Acknowledged" } : a)))
    notify("Alert acknowledged")
  }
  const resolveAlert = (id: string) => {
    setAlerts((prev) => prev.map((a) => (a.id === id ? { ...a, status: "Resolved" } : a)))
    notify("Alert marked resolved")
  }
  const addMaintenance = () => {
    const technician = window.prompt("Technician name", "Jordan Davis")
    if (!technician?.trim()) return
    const action = window.prompt("Inspection or action taken", prediction?.advice || "Routine check")
    if (!action?.trim()) return
    setMaintenance((prev) => [
      {
        id: `MNT-${String(Date.now()).slice(-4)}`,
        date: new Date().toLocaleDateString(),
        type: "Technician inspection",
        problem: prediction ? `${PDM_CLASS_LABELS[prediction.ml_class]} (${Math.round(prediction.ml_conf * 100)}%)` : "Condition review",
        action: action.trim(),
        technician: technician.trim(),
        status: "Completed",
        notes: hasMqttData
          ? `Health ${prediction?.ml_health ?? "—"}/100 · vib ${sensors.vib_rms_g ?? "—"}g · cur ${sensors.current_a ?? "—"}A · ΔT ${sensors.temp_rise_c ?? "—"}°C`
          : "Logged while awaiting MQTT telemetry.",
      },
      ...prev,
    ])
    notify("Maintenance record added")
  }

  const copyJson = async () => {
    if (!prediction) return
    try {
      await navigator.clipboard.writeText(JSON.stringify(prediction.mqtt_payload))
      notify("Copied MQTT ML JSON payload")
    } catch {
      notify("Copy failed — select JSON manually")
    }
  }

  const handleRefreshMqtt = async () => {
    try {
      await fetch("/api/mqtt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "refresh" }),
      })
      notify("MQTT bridge refreshed")
      window.setTimeout(() => void pollMqtt(), 1000)
    } catch {
      notify("Unable to reach MQTT bridge")
    }
  }

  const activeAlerts = alerts.filter((a) => a.status !== "Resolved")
  const currentClass = prediction?.ml_class ?? null
  const accentColor = currentClass ? PDM_CLASS_COLORS[currentClass] : "#64748b"
  const isFresh =
    hasMqttData &&
    !!lastReceivedAt &&
    mqtt.state === "connected" &&
    mqtt.deviceStatus !== "offline" &&
    Date.now() - Date.parse(lastReceivedAt) <= 15_000

  const go = (name: string) => {
    setPage(name)
    setMobileOpen(false)
  }

  return (
    <div className="app-shell">
      {mobileOpen && (
        <button aria-label="Close navigation" className="mobile-scrim" onClick={() => setMobileOpen(false)} />
      )}

      <aside className={`sidebar ${collapsed ? "sidebar-collapsed" : ""} ${mobileOpen ? "sidebar-open" : ""}`}>
        <div className="brand">
          <div className="brand-mark">
            <Activity size={21} />
          </div>
          {!collapsed && (
            <div>
              <strong>
                sent<span>rix</span>
              </strong>
              <small>BY WINTER-ARC</small>
            </div>
          )}
          <button className="mobile-close" aria-label="Close menu" onClick={() => setMobileOpen(false)}>
            <X size={20} />
          </button>
        </div>

        {!collapsed && <div className="nav-caption">WORKSPACE</div>}
        <nav aria-label="Main navigation">
          {navItems.map(({ name, icon: Icon }) => (
            <button
              key={name}
              className={`nav-item ${page === name ? "active" : ""}`}
              title={collapsed ? name : undefined}
              onClick={() => go(name)}
            >
              <Icon size={19} />
              {!collapsed && <span>{name}</span>}
              {name === "Alerts" && !collapsed && activeAlerts.length > 0 && <b>{activeAlerts.length}</b>}
            </button>
          ))}
        </nav>

        {!collapsed && (
          <div className="sidebar-machine">
            <div className="machine-thumb">
              <Cpu size={19} />
            </div>
            <div>
              <b>GLYPH ESP32-S3</b>
              <small>MG-001 · MQTT Live</small>
            </div>
          </div>
        )}

        <div className="sidebar-bottom">
          <div className="profile-avatar">JD</div>
          {!collapsed && (
            <div className="profile-copy">
              <b>Jordan Davis</b>
              <small>Maintenance Engineer</small>
            </div>
          )}
        </div>

        <button
          className="collapse-toggle"
          onClick={() => setCollapsed(!collapsed)}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          {collapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
        </button>
      </aside>

      <div className="main-column">
        <header className="topbar">
          <button className="mobile-menu" aria-label="Open navigation" onClick={() => setMobileOpen(true)}>
            <Menu size={22} />
          </button>
          <div className="breadcrumb">
            <span>Workspace</span>
            <ChevronRight size={15} />
            <b>{page}</b>
          </div>

          <div className="top-actions">
            <div className="machine-select">
              <span className="online-dot" style={{ background: isFresh ? "#16a34a" : hasMqttData ? "#d97706" : "#94a3b8" }} />
              <span>
                BO Motor <small>MG-001</small>
              </span>
            </div>

            <span
              className={`model-pill ${
                !hasMqttData
                  ? "loading-pill"
                  : inferring
                    ? "loading-pill"
                    : prediction && prediction.ml_class !== "NORMAL"
                      ? "alert-pill"
                      : ""
              }`}
            >
              <span />
              {!autoUpdate
                ? "AUTO-UPDATE OFF"
                : !hasMqttData
                  ? "WAITING FOR MQTT"
                  : inferring
                    ? "RUNNING MODEL"
                    : prediction
                      ? `INT8 · ${prediction.ml_class}`
                      : "PARTIAL DATA"}
            </span>

            <div className="connection" title={`MQTT broker: ${mqtt.brokerUrl}`}>
              <span
                className={`connection-dot ${
                  mqtt.state === "connected"
                    ? ""
                    : mqtt.state === "reconnecting"
                      ? "connection-reconnecting"
                      : mqtt.state === "connecting"
                        ? "connection-connecting"
                        : "connection-disconnected"
                }`}
              />
              MQTT {mqtt.state}
            </div>

            <span className="updated">
              {lastReceivedAt ? `Rx ${timeAgo(lastReceivedAt)}` : "No data received"}
            </span>

            <button className="icon-button" title="Alerts" onClick={() => go("Alerts")}>
              <Bell size={19} />
              {activeAlerts.length > 0 && <i />}
            </button>
            <div className="top-avatar">JD</div>
          </div>
        </header>

        <main className="page-content">
          <div className="page-heading">
            <div>
              <div className="eyebrow">
                SENTRIX <span>/</span> {page.toUpperCase()}
              </div>
              <h1>{page === "Overview" ? "BO Motor Predictive Maintenance" : page}</h1>
              <p>
                {page === "Overview"
                  ? "Read-only dashboard displaying live GLYPH ESP32-S3 telemetry received via MQTT."
                  : page === "Live Monitoring"
                    ? "Real-time read-only readings across all 5 BO motor sensors from MQTT."
                    : page === "Machine Health"
                      ? "Health score computed by the INT8 TFLite model from live MQTT sensor readings."
                      : page === "AI Diagnosis"
                        ? "Softmax probabilities, feature deviations, and training calibration metrics."
                        : page === "Settings"
                          ? "Manage automatic MQTT live updates and inspect broker & model configuration."
                          : "Industrial BO Motor · MG-001 · MQTT Read-Only"}
              </p>
            </div>
            <div className="heading-actions">
              <span className={`live-pulse-pill ${autoUpdate && isFresh ? "" : "is-paused"}`}>
                <i />
                {!autoUpdate ? "AUTO-UPDATE OFF" : isFresh ? "LIVE HARDWARE · MQTT" : hasMqttData ? "STALE DATA" : "AWAITING MQTT"}
              </span>
              <button className="button-outline" onClick={handleRefreshMqtt}>
                <RefreshCw size={16} />
                Refresh MQTT
              </button>
            </div>
          </div>

          {inferError && (
            <div className="callout diagnosis-callout" role="alert">
              <AlertTriangle size={20} />
              <div>
                <b>Model inference error</b>
                <span>{inferError}</span>
              </div>
            </div>
          )}

          {page === "Overview" && (
            <OverviewPage
              sensors={sensors}
              hasMqttData={hasMqttData}
              lastReceivedAt={lastReceivedAt}
              prediction={prediction}
              inferring={inferring}
              latencyMs={latencyMs}
              history={history}
              alerts={alerts}
              chartMetric={chartMetric}
              setChartMetric={setChartMetric}
              acknowledge={acknowledgeAlert}
              go={go}
              mqtt={mqtt}
              autoUpdate={autoUpdate}
              onRefreshMqtt={handleRefreshMqtt}
            />
          )}

          {page === "Live Monitoring" && (
            <MonitoringPage
              sensors={sensors}
              hasMqttData={hasMqttData}
              prediction={prediction}
              history={history}
              mqtt={mqtt}
              chartMetric={chartMetric}
              setChartMetric={setChartMetric}
              onRefreshMqtt={handleRefreshMqtt}
            />
          )}

          {page === "Machine Health" && (
            <HealthPage sensors={sensors} hasMqttData={hasMqttData} prediction={prediction} history={history} />
          )}

          {page === "AI Diagnosis" && (
            <DiagnosisPage
              sensors={sensors}
              hasMqttData={hasMqttData}
              prediction={prediction}
              copyJson={copyJson}
              modelInfo={modelInfo}
            />
          )}

          {page === "Alerts" && (
            <AlertsPage
              alerts={alerts}
              filter={alertFilter}
              setFilter={setAlertFilter}
              search={search}
              setSearch={setSearch}
              acknowledge={acknowledgeAlert}
              resolve={resolveAlert}
            />
          )}

          {page === "Maintenance History" && (
            <MaintenancePage records={maintenance} search={search} setSearch={setSearch} add={addMaintenance} />
          )}

          {page === "Reports" && (
            <ReportsPage
              sensors={sensors}
              hasMqttData={hasMqttData}
              prediction={prediction}
              history={history}
              alerts={alerts}
              notify={notify}
            />
          )}

          {page === "Settings" && (
            <SettingsView
              mqtt={mqtt}
              prediction={prediction}
              latencyMs={latencyMs}
              modelInfo={modelInfo}
              autoUpdate={autoUpdate}
              onToggleAutoUpdate={toggleAutoUpdate}
              onRefreshMqtt={handleRefreshMqtt}
            />
          )}
        </main>

        <footer className="app-footer">
          <span>Sentrix by winter-arc · Read-Only MQTT Dashboard · pdm_model_int8.tflite</span>
          <span>BO MOTOR MG-001 · {mqtt.fullTelemetryTopic}</span>
        </footer>
      </div>

      {toast && (
        <div role="status" className="toast">
          <CheckCircle2 size={18} />
          {toast}
        </div>
      )}
    </div>
  )
}

function WaitingBanner({
  mqtt,
  autoUpdate,
  onRefreshMqtt,
  goSettings,
}: {
  mqtt: MqttBridgeStatus
  autoUpdate: boolean
  onRefreshMqtt: () => void
  goSettings?: () => void
}) {
  return (
    <section className="waiting-banner">
      <div className="waiting-banner-left">
        <span className="waiting-icon">
          {mqtt.state === "disconnected" ? <WifiOff size={22} /> : <Wifi size={22} />}
        </span>
        <div>
          <h2>
            {!autoUpdate ? "Auto-update is turned OFF" : "Waiting for live MQTT data from ESP32-S3"}
          </h2>
          <p>
            {!autoUpdate ? (
              <>No sensor values are being updated. Turn on <strong>Auto-update</strong> in Settings to receive live hardware telemetry.</>
            ) : (
              <>
                No values are displayed until real readings arrive on <code>{mqtt.fullTelemetryTopic}</code> via{" "}
                <code>{mqtt.brokerUrl}</code>. Broker status: <strong>{mqtt.state}</strong>.
                {mqtt.lastError && <> Error: <strong>{mqtt.lastError}</strong></>}
              </>
            )}
          </p>
        </div>
      </div>
      <div style={{ display: "flex", gap: 10 }}>
        {!autoUpdate && goSettings && (
          <button className="button-primary" onClick={goSettings}>
            <Settings size={16} /> Open Settings
          </button>
        )}
        <button className="button-outline" onClick={onRefreshMqtt}>
          <RefreshCw size={16} /> Refresh MQTT
        </button>
      </div>
    </section>
  )
}

function OverviewPage({
  sensors,
  hasMqttData,
  lastReceivedAt,
  prediction,
  inferring,
  latencyMs,
  history,
  alerts,
  chartMetric,
  setChartMetric,
  acknowledge,
  go,
  mqtt,
  autoUpdate,
  onRefreshMqtt,
}: {
  sensors: NullableSensors
  hasMqttData: boolean
  lastReceivedAt: string | null
  prediction: PdmPrediction | null
  inferring: boolean
  latencyMs: number | null
  history: HistoryEntry[]
  alerts: AlertItem[]
  chartMetric: SensorKey
  setChartMetric: (k: SensorKey) => void
  acknowledge: (id: string) => void
  go: (p: string) => void
  mqtt: MqttBridgeStatus
  autoUpdate: boolean
  onRefreshMqtt: () => void
}) {
  const cls = prediction?.ml_class ?? null
  const accent = cls ? PDM_CLASS_COLORS[cls] : "#64748b"
  const health = prediction?.ml_health ?? null
  const confPct = prediction ? (prediction.ml_conf * 100).toFixed(1) : null
  const activeAlerts = alerts.filter((a) => a.status !== "Resolved")

  return (
    <>
      {!hasMqttData ? (
        <WaitingBanner
          mqtt={mqtt}
          autoUpdate={autoUpdate}
          onRefreshMqtt={onRefreshMqtt}
          goSettings={() => go("Settings")}
        />
      ) : (
        <section className="ml-hero" style={{ "--accent": accent } as React.CSSProperties}>
          <div className="ml-verdict-main">
            <div className="ml-verdict-badges">
              <span className="ml-verdict-label">Edge ML Model Output</span>
              {prediction ? (
                <>
                  <span className={`status-chip ${statusToneClass(prediction.status)}`}>{prediction.status}</span>
                  <span className={`status-chip ${classChipTone(prediction.ml_class)}`}>
                    {PDM_CLASS_LABELS[prediction.ml_class]}
                  </span>
                </>
              ) : (
                <span className="status-chip blue-chip">Waiting for all 5 sensors</span>
              )}
              {inferring && <span className="status-chip blue-chip">Updating…</span>}
            </div>

            <h2 className="ml-class-heading">{prediction ? prediction.ml_class : "—"}</h2>

            <div className="ml-advice-line">
              {prediction ? (
                prediction.ml_class === "NORMAL" ? <ShieldCheck size={20} /> : <AlertTriangle size={20} />
              ) : (
                <CircleHelp size={20} />
              )}
              <span>
                {prediction
                  ? prediction.advice
                  : "Received partial MQTT telemetry; waiting for all 5 sensor fields before running inference."}
              </span>
            </div>

            <div className="ml-meta-strip">
              <span>
                Confidence: <strong>{confPct !== null ? `${confPct}%` : "—"}</strong>
              </span>
              <span>
                Temp rise (ΔT): <strong>{sensors.temp_rise_c !== null ? `${sensors.temp_rise_c.toFixed(2)} °C` : "—"}</strong>
              </span>
              <span>
                Humidity: <strong>{sensors.humidity_percent !== null ? `${sensors.humidity_percent.toFixed(1)}%` : "—"}</strong>
              </span>
              {lastReceivedAt && (
                <span>
                  Date/Time: <strong>{new Date(lastReceivedAt).toLocaleString()}</strong>
                </span>
              )}
              {latencyMs !== null && (
                <span>
                  Latency: <strong>{latencyMs} ms</strong>
                </span>
              )}
            </div>
          </div>

          <div className="ml-health-gauge">
            <div
              className="health-ring hero-ring"
              style={
                {
                  "--progress": `${(health ?? 0) * 3.6}deg`,
                  "--ring-color":
                    health === null ? "#cbd5e1" : health >= 70 ? "#16a34a" : health >= 40 ? "#d97706" : "#dc2626",
                } as React.CSSProperties
              }
            >
              <div>
                <strong>{health !== null ? health : "—"}</strong>
                {health !== null && <small>/100</small>}
              </div>
            </div>
            <div className="ml-gauge-caption">
              <b>Health Score</b>
              <span>{confPct !== null ? `Confidence ${confPct}%` : "Awaiting full packet"}</span>
            </div>
          </div>

          <div className="ml-probs-panel">
            <div className="ml-probs-head">
              <b>Class probabilities (Softmax)</b>
              <span>{prediction ? "All 5 classes" : "No prediction yet"}</span>
            </div>
            <div className="prob-list">
              {PDM_CLASSES.map((c) => {
                const prob = prediction?.probabilities[c] ?? null
                const pct = prob !== null ? prob * 100 : 0
                return (
                  <div className={`prob-row ${c === cls ? "is-top" : ""}`} key={c}>
                    <span className="prob-row-label">{PDM_CLASS_LABELS[c]}</span>
                    <div className="prob-track">
                      <div
                        className="prob-fill"
                        style={{
                          width: prob !== null ? `${Math.max(pct, pct > 0 ? 2 : 0)}%` : "0%",
                          background: PDM_CLASS_COLORS[c],
                        }}
                      />
                    </div>
                    <span className="prob-pct">{prob !== null ? `${pct.toFixed(1)}%` : "—"}</span>
                  </div>
                )
              })}
            </div>
          </div>
        </section>
      )}

      {/* 4 KPI CARDS */}
      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-top">
            <span>Model Health Score</span>
            <span className="kpi-icon green-icon">
              <Gauge size={19} />
            </span>
          </div>
          <div className="kpi-value">
            {health !== null ? (
              <>
                {health}
                <small>/ 100</small>
              </>
            ) : (
              "—"
            )}
          </div>
          <div className="kpi-caption">Derived from P(NORMAL)</div>
          <div className="kpi-foot">{health === null ? "Awaiting MQTT telemetry" : health >= 70 ? "Healthy operating condition" : "Attention recommended"}</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-top">
            <span>Predicted Condition</span>
            <span className={`kpi-icon ${!cls ? "blue-icon" : cls === "NORMAL" ? "green-icon" : "amber-icon"}`}>
              <Brain size={19} />
            </span>
          </div>
          <div className="kpi-value compact-text" style={{ color: accent }}>
            {cls ? PDM_CLASS_LABELS[cls] : "—"}
          </div>
          <div className="kpi-caption">{cls ?? "No prediction"}</div>
          <div className="kpi-foot">{prediction ? `${prediction.status} status from INT8 model` : "Waiting for all 5 sensors"}</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-top">
            <span>Model Confidence</span>
            <span className="kpi-icon blue-icon">
              <Cpu size={19} />
            </span>
          </div>
          <div className="kpi-value">
            {confPct !== null ? (
              <>
                {confPct}
                <small>%</small>
              </>
            ) : (
              "—"
            )}
          </div>
          <div className="kpi-caption">{history.length} MQTT samples received</div>
          <div className="kpi-foot">{lastReceivedAt ? `Last packet ${timeAgo(lastReceivedAt)}` : "No packets received yet"}</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-top">
            <span>Active Alerts</span>
            <span className="kpi-icon amber-icon">
              <AlertTriangle size={19} />
            </span>
          </div>
          <div className="kpi-value">
            {hasMqttData ? (
              <>
                {activeAlerts.length}
                <small>alerts</small>
              </>
            ) : (
              "—"
            )}
          </div>
          <div className="alert-counts">
            <span className="status-chip amber-chip">
              {activeAlerts.filter((a) => a.severity === "Warning").length} Warning
            </span>
            <span className="status-chip red-chip">
              {activeAlerts.filter((a) => a.severity === "Critical").length} Critical
            </span>
          </div>
          <div className="kpi-foot">Auto-generated from live MQTT</div>
        </div>
      </div>

      {/* 5 BO MOTOR SENSOR CARDS (READ-ONLY MQTT VALUES) */}
      <div className="section-row">
        <div>
          <h2>BO Motor Sensors (MQTT Read-Only)</h2>
          <p>Live hardware readings only — values cannot be edited from the dashboard</p>
        </div>
        <button className="text-link" onClick={() => go("Live Monitoring")}>
          View live monitoring <ArrowRight size={16} />
        </button>
      </div>
      <div className="sensor-grid">
        {sensorCardsMeta.map((sensor) => {
          const Icon = sensor.icon
          const val = sensors[sensor.key]
          const hasVal = val !== null
          const sev = hasVal ? sensorSeverity(sensor.key, val) : null
          return (
            <article className="sensor-card" key={sensor.key}>
              <div className="sensor-card-head">
                <span className="sensor-icon" style={{ color: sensor.color, backgroundColor: `${sensor.color}18` }}>
                  <Icon size={19} />
                </span>
                <span className={`status-chip ${sev ? statusToneClass(sev) : "slate-chip"}`}>
                  {sev ?? "No data"}
                </span>
              </div>
              <div className="sensor-name">{sensor.label}</div>
              <div className="sensor-code">{sensor.code}</div>
              <div className="sensor-reading">{hasVal ? sensor.format(val) : "—"}</div>
              <div className="sensor-detail">
                {hasVal ? "Live MQTT reading" : "Waiting for MQTT packet"}
              </div>
              <div className="sensor-spark">
                {history.some((h) => h[sensor.key] !== null) ? (
                  <ResponsiveContainer width="100%" height={46}>
                    <AreaChart data={history.slice(-20)}>
                      <defs>
                        <linearGradient id={`spark-${sensor.key}`} x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor={sensor.color} stopOpacity={0.25} />
                          <stop offset="100%" stopColor={sensor.color} stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <Area
                        type="monotone"
                        dataKey={sensor.key}
                        stroke={sensor.color}
                        strokeWidth={2}
                        fill={`url(#spark-${sensor.key})`}
                        connectNulls
                        isAnimationActive={false}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                ) : (
                  <div style={{ height: 46, display: "flex", alignItems: "center", color: "#94a3b8", fontSize: 12.5 }}>
                    No trend data yet
                  </div>
                )}
              </div>
              <div className="sensor-foot">
                <span>
                  {hasVal
                    ? `z-score: ${((val - PDM_BASELINE[sensor.key].mean) / PDM_BASELINE[sensor.key].std).toFixed(1)}σ`
                    : "z-score: —"}
                </span>
                <span>{sensor.unit}</span>
              </div>
            </article>
          )
        })}
      </div>

      {/* PERFORMANCE TREND + RECENT ALERTS */}
      <div className="content-grid">
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Live Telemetry Trend</h2>
              <p>Recorded strictly from incoming MQTT messages</p>
            </div>
            <select
              aria-label="Select chart metric"
              value={chartMetric}
              onChange={(e) => setChartMetric(e.target.value as SensorKey)}
            >
              <option value="health">Health Score (/100)</option>
              <option value="vib_rms_g">Vibration RMS (g)</option>
              <option value="sound_db">Sound Level (dBFS)</option>
              <option value="current_a">Motor Current (A)</option>
              <option value="motor_temp_c">Motor Temp (°C)</option>
              <option value="temp_rise_c">Temp Rise ΔT (°C)</option>
            </select>
          </div>

          <div style={{ height: 270, marginTop: 18 }}>
            {history.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={history}>
                  <defs>
                    <linearGradient id="trend-fill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#2563eb" stopOpacity={0.2} />
                      <stop offset="100%" stopColor="#2563eb" stopOpacity={0.01} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid vertical={false} stroke="#e2e8f0" strokeDasharray="3 4" />
                  <XAxis dataKey="time" tick={{ fill: "#475569", fontSize: 12 }} axisLine={false} tickLine={false} minTickGap={24} />
                  <YAxis
                    tick={{ fill: "#475569", fontSize: 12 }}
                    axisLine={false}
                    tickLine={false}
                    width={44}
                  />
                  <Tooltip contentStyle={{ borderRadius: 10, border: "1px solid #cbd5e1", fontSize: 13.5 }} />
                  <Area
                    type="monotone"
                    dataKey={chartMetric === "health" ? "ml_health" : chartMetric}
                    name={chartMetric === "health" ? "Health Score" : chartMetric}
                    stroke="#2563eb"
                    strokeWidth={2.5}
                    fill="url(#trend-fill)"
                    connectNulls
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <div className="empty-state" style={{ height: "100%", color: "#64748b" }}>
                <Wifi size={20} />
                <span>Waiting for MQTT readings to plot live trend…</span>
              </div>
            )}
          </div>
        </section>

        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Recent Alerts</h2>
              <p>Generated from live MQTT model outputs</p>
            </div>
            <button className="text-link" onClick={() => go("Alerts")}>
              View all <ArrowRight size={15} />
            </button>
          </div>
          <div className="alert-list">
            {activeAlerts.slice(0, 3).map((alert) => (
              <div className="alert-row" key={alert.id}>
                <span className={`alert-symbol ${alert.severity === "Warning" ? "amber" : "red"}`}>
                  {alert.severity === "Warning" ? <AlertTriangle size={17} /> : <AlertOctagon size={17} />}
                </span>
                <div className="alert-row-body">
                  <div className="alert-row-title">
                    <b>{alert.title}</b>
                    <span className={`status-chip ${statusToneClass(alert.severity)}`}>{alert.severity}</span>
                  </div>
                  <p>{alert.description}</p>
                  <div className="alert-meta">
                    <span>{alert.source}</span>
                    <span>{alert.time}</span>
                  </div>
                  {alert.status === "Active" && (
                    <button className="small-action" onClick={() => acknowledge(alert.id)}>
                      <Check size={14} /> Acknowledge
                    </button>
                  )}
                </div>
              </div>
            ))}
            {activeAlerts.length === 0 && (
              <div className="empty-state" style={{ color: hasMqttData ? "#15803d" : "#64748b" }}>
                {hasMqttData ? <CheckCircle2 size={22} /> : <Wifi size={20} />}
                <span>{hasMqttData ? "All clear — no active alerts" : "No alerts yet (awaiting MQTT data)"}</span>
              </div>
            )}
          </div>
          <div className="panel-bottom-link">
            <button onClick={() => go("AI Diagnosis")}>
              Open AI diagnosis <ArrowRight size={15} />
            </button>
          </div>
        </section>
      </div>

      {/* LATEST ACTIVITY */}
      <div className="section-row activity-section">
        <div>
          <h2>Recent MQTT Packets & Verdicts</h2>
          <p>Only live telemetry received from ESP32-S3 is listed</p>
        </div>
        <button className="text-link" onClick={() => go("Reports")}>
          Export report <ArrowRight size={16} />
        </button>
      </div>
      <div className="activity-feed">
        {history.length === 0 ? (
          <div className="empty-state" style={{ color: "#64748b" }}>
            <Wifi size={20} />
            <span>No MQTT telemetry packets received yet.</span>
          </div>
        ) : (
          history
            .slice(-5)
            .reverse()
            .map((item, idx) => (
              <div className="activity-item" key={`${item.timestamp}-${idx}`}>
                <span
                  className={`activity-icon ${
                    !item.ml_class
                      ? "blue"
                      : item.ml_class === "NORMAL"
                        ? "green"
                        : item.ml_class === "OVERHEATING" || item.ml_class === "OVERLOAD"
                          ? "red"
                          : "amber"
                  }`}
                >
                  <Brain size={17} />
                </span>
                <div>
                  <b>
                    {item.ml_class
                      ? `${item.ml_class} — Health ${item.ml_health}/100 (${((item.ml_conf ?? 0) * 100).toFixed(1)}% conf)`
                      : "Partial MQTT packet received"}
                  </b>
                  <p>
                    vib {item.vib_rms_g !== null ? `${item.vib_rms_g.toFixed(4)} g` : "—"} · sound{" "}
                    {item.sound_db !== null ? `${item.sound_db.toFixed(2)} dBFS` : "—"} · current{" "}
                    {item.current_a !== null ? `${item.current_a.toFixed(4)} A` : "—"} · ΔT{" "}
                    {item.temp_rise_c !== null ? `${item.temp_rise_c.toFixed(2)} °C` : "—"}
                  </p>
                </div>
                <time title={new Date(item.timestamp).toLocaleString()}>
                  {new Date(item.timestamp).toLocaleString()}
                </time>
              </div>
            ))
        )}
      </div>
    </>
  )
}

function MonitoringPage({
  sensors,
  hasMqttData,
  prediction,
  history,
  mqtt,
  chartMetric,
  setChartMetric,
  onRefreshMqtt,
}: {
  sensors: NullableSensors
  hasMqttData: boolean
  prediction: PdmPrediction | null
  history: HistoryEntry[]
  mqtt: MqttBridgeStatus
  chartMetric: SensorKey
  setChartMetric: (v: SensorKey) => void
  onRefreshMqtt: () => void
}) {
  return (
    <>
      <div className="callout">
        <Activity size={20} />
        <div>
          <b>Read-Only MQTT Hardware Telemetry</b>
          <span>
            Broker: <strong>{mqtt.state}</strong> · Topic: <code>{mqtt.fullTelemetryTopic}</code> · Verdict:{" "}
            <strong>{prediction?.ml_class ?? "—"}</strong> · {history.length} packets received.
          </span>
        </div>
        <button className="button-outline" onClick={onRefreshMqtt}>
          <RefreshCw size={15} /> Refresh MQTT
        </button>
      </div>

      <div className="monitor-grid">
        {sensorCardsMeta.map((s) => {
          const vals = history.map((h) => h[s.key]).filter((v): v is number => v !== null)
          const min = vals.length ? Math.min(...vals) : null
          const max = vals.length ? Math.max(...vals) : null
          const avg = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null
          const Icon = s.icon
          const cur = sensors[s.key]
          return (
            <div className="panel monitor-card" key={s.key}>
              <div className="panel-head">
                <div className="monitor-sensor-title">
                  <span className="sensor-icon" style={{ color: s.color, backgroundColor: `${s.color}18` }}>
                    <Icon size={18} />
                  </span>
                  <div>
                    <h3>{s.label}</h3>
                    <p>{s.code} · {s.unit}</p>
                  </div>
                </div>
                <span className={`status-chip ${cur !== null ? statusToneClass(sensorSeverity(s.key, cur)) : "slate-chip"}`}>
                  {cur !== null ? sensorSeverity(s.key, cur) : "No data"}
                </span>
              </div>
              <div className="monitor-current">{cur !== null ? s.format(cur) : "—"}</div>
              <div className="monitor-stat-line">
                {cur !== null ? "Live value from MQTT" : "Waiting for MQTT packet"}
              </div>
              <div className="monitor-chart">
                {vals.length > 0 ? (
                  <ResponsiveContainer width="100%" height={125}>
                    <LineChart data={history}>
                      <CartesianGrid vertical={false} stroke="#e2e8f0" strokeDasharray="3 4" />
                      <XAxis dataKey="time" tick={{ fill: "#64748b", fontSize: 11.5 }} axisLine={false} tickLine={false} minTickGap={30} />
                      <YAxis tick={{ fill: "#64748b", fontSize: 11.5 }} axisLine={false} tickLine={false} width={48} />
                      <Tooltip contentStyle={{ borderRadius: 9, fontSize: 13 }} />
                      <Line type="monotone" dataKey={s.key} stroke={s.color} strokeWidth={2.4} dot={false} connectNulls isAnimationActive={false} />
                    </LineChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="empty-state" style={{ height: 125, color: "#94a3b8" }}>No MQTT data</div>
                )}
              </div>
              <div className="monitor-stats">
                <span>MIN <b>{min !== null ? s.format(min) : "—"}</b></span>
                <span>AVG <b>{avg !== null ? s.format(avg) : "—"}</b></span>
                <span>MAX <b>{max !== null ? s.format(max) : "—"}</b></span>
              </div>
            </div>
          )
        })}

        <div className="panel monitor-card">
          <div className="panel-head">
            <div className="monitor-sensor-title">
              <span className="sensor-icon" style={{ color: "#dc2626", backgroundColor: "#fee2e2" }}>
                <Thermometer size={18} />
              </span>
              <div>
                <h3>Temperature Rise (ΔT)</h3>
                <p>DS18B20 − DHT11</p>
              </div>
            </div>
            <span
              className={`status-chip ${
                sensors.temp_rise_c === null
                  ? "slate-chip"
                  : sensors.temp_rise_c > 12
                    ? "red-chip"
                    : sensors.temp_rise_c > 6
                      ? "amber-chip"
                      : "green-chip"
              }`}
            >
              {sensors.temp_rise_c === null ? "No data" : sensors.temp_rise_c > 12 ? "High" : sensors.temp_rise_c > 6 ? "Elevated" : "Normal"}
            </span>
          </div>
          <div className="monitor-current">
            {sensors.temp_rise_c !== null ? `${sensors.temp_rise_c.toFixed(2)} °C` : "—"}
          </div>
          <div className="monitor-stat-line">
            Relative humidity: {sensors.humidity_percent !== null ? `${sensors.humidity_percent.toFixed(1)}%` : "—"}
          </div>
          <div className="monitor-chart">
            {history.some((h) => h.temp_rise_c !== null) ? (
              <ResponsiveContainer width="100%" height={125}>
                <AreaChart data={history}>
                  <CartesianGrid vertical={false} stroke="#e2e8f0" strokeDasharray="3 4" />
                  <XAxis dataKey="time" tick={{ fill: "#64748b", fontSize: 11.5 }} axisLine={false} tickLine={false} minTickGap={30} />
                  <YAxis tick={{ fill: "#64748b", fontSize: 11.5 }} axisLine={false} tickLine={false} width={40} />
                  <Tooltip contentStyle={{ borderRadius: 9, fontSize: 13 }} />
                  <Area type="monotone" dataKey="temp_rise_c" stroke="#dc2626" fill="#fecaca66" strokeWidth={2.4} connectNulls isAnimationActive={false} />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <div className="empty-state" style={{ height: 125, color: "#94a3b8" }}>No MQTT data</div>
            )}
          </div>
          <div className="threshold-line">
            <span>Status</span>
            <b>{hasMqttData ? "Receiving live telemetry" : "Awaiting first packet"}</b>
          </div>
        </div>
      </div>

      <div className="panel large-trend">
        <div className="panel-head">
          <div>
            <h2>Session Trend Comparison</h2>
            <p>Full MQTT session history</p>
          </div>
          <select value={chartMetric} onChange={(e) => setChartMetric(e.target.value as SensorKey)}>
            <option value="health">Health Score (/100)</option>
            <option value="vib_rms_g">Vibration RMS (g)</option>
            <option value="sound_db">Sound Level (dBFS)</option>
            <option value="current_a">Motor Current (A)</option>
            <option value="motor_temp_c">Motor Temp (°C)</option>
            <option value="temp_rise_c">Temp Rise ΔT (°C)</option>
          </select>
        </div>
        <div style={{ height: 280, marginTop: 14 }}>
          {history.length > 0 ? (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={history}>
                <CartesianGrid vertical={false} stroke="#e2e8f0" strokeDasharray="3 4" />
                <XAxis dataKey="time" tick={{ fill: "#475569", fontSize: 12 }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fill: "#475569", fontSize: 12 }} axisLine={false} tickLine={false} width={48} />
                <Tooltip contentStyle={{ borderRadius: 10, fontSize: 13.5 }} />
                <Area
                  type="monotone"
                  dataKey={chartMetric === "health" ? "ml_health" : chartMetric}
                  stroke="#2563eb"
                  fill="#bfdbfe66"
                  strokeWidth={2.5}
                  connectNulls
                  isAnimationActive={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          ) : (
            <div className="empty-state" style={{ height: "100%", color: "#64748b" }}>
              No MQTT samples received yet.
            </div>
          )}
        </div>
      </div>
    </>
  )
}

function HealthPage({
  sensors,
  hasMqttData,
  prediction,
  history,
}: {
  sensors: NullableSensors
  hasMqttData: boolean
  prediction: PdmPrediction | null
  history: HistoryEntry[]
}) {
  const health = prediction?.ml_health ?? null
  const cls = prediction?.ml_class ?? null
  const zScores = prediction?.z_scores_vs_normal ?? {}

  const featureItems = [
    { key: "vib_rms_g", label: "Vibration RMS (MPU6050)", value: sensors.vib_rms_g !== null ? `${sensors.vib_rms_g.toFixed(4)} g` : "—" },
    { key: "sound_db", label: "Sound Level (INMP441)", value: sensors.sound_db !== null ? `${sensors.sound_db.toFixed(2)} dBFS` : "—" },
    { key: "current_a", label: "Motor Current (ACS712)", value: sensors.current_a !== null ? `${sensors.current_a.toFixed(4)} A` : "—" },
    { key: "temp_rise_c", label: "Temp Rise ΔT (DS18B20 − DHT11)", value: sensors.temp_rise_c !== null ? `${sensors.temp_rise_c.toFixed(2)} °C` : "—" },
  ]

  return (
    <>
      <div className="panel health-hero">
        <div className="health-hero-left">
          <div className="eyebrow">REAL INT8 TFLITE HEALTH METRIC</div>
          <h2>Overall BO Motor Health</h2>
          <p>
            Computed strictly from live MQTT sensor readings via <code>pdm_model_int8.tflite</code>.
          </p>
          <div className="health-hero-stat">
            <div
              className="health-ring hero-ring"
              style={
                {
                  "--progress": `${(health ?? 0) * 3.6}deg`,
                  "--ring-color": health === null ? "#cbd5e1" : health >= 70 ? "#16a34a" : health >= 40 ? "#d97706" : "#dc2626",
                } as React.CSSProperties
              }
            >
              <div>
                <strong>{health !== null ? health : "—"}</strong>
                {health !== null && <small>/100</small>}
              </div>
            </div>
            <div>
              <span className={`status-chip ${cls ? classChipTone(cls) : "slate-chip"}`}>
                {cls ? PDM_CLASS_LABELS[cls] : "No MQTT Data"}
              </span>
              <b>{prediction?.advice ?? "Waiting for full MQTT telemetry packet"}</b>
              <small>Confidence: {prediction ? `${(prediction.ml_conf * 100).toFixed(1)}%` : "—"}</small>
            </div>
          </div>
        </div>

        <div className="health-hero-chart">
          <h3>Health Score History</h3>
          <p>Live MQTT evaluations only</p>
          {history.some((h) => h.ml_health !== null) ? (
            <ResponsiveContainer width="100%" height={220}>
              <AreaChart data={history}>
                <CartesianGrid vertical={false} stroke="#e2e8f0" strokeDasharray="3 4" />
                <XAxis dataKey="time" tick={{ fill: "#475569", fontSize: 12 }} axisLine={false} tickLine={false} />
                <YAxis domain={[0, 100]} tick={{ fill: "#475569", fontSize: 12 }} axisLine={false} tickLine={false} width={38} />
                <Tooltip contentStyle={{ borderRadius: 10, fontSize: 13.5 }} />
                <Area type="monotone" dataKey="ml_health" name="Health Score" stroke="#16a34a" fill="#bbf7d066" strokeWidth={2.5} connectNulls isAnimationActive={false} />
              </AreaChart>
            </ResponsiveContainer>
          ) : (
            <div className="empty-state" style={{ height: 220, color: "#64748b" }}>
              {hasMqttData ? "Waiting for all 5 sensors to compute health score" : "No MQTT packets received yet"}
            </div>
          )}
        </div>
      </div>

      <div className="health-grid">
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Feature Stability vs Normal Baseline</h2>
              <p>Distance in standard deviations (|z|)</p>
            </div>
          </div>
          <div className="contribution-list">
            {featureItems.map((item) => {
              const hasZ = typeof zScores[item.key] === "number"
              const z = hasZ ? Math.abs(zScores[item.key]) : 0
              const stability = hasZ ? Math.max(0, Math.min(100, Math.round(100 - z * 12))) : 0
              return (
                <div className="contribution" key={item.key}>
                  <div>
                    <span>{item.label}</span>
                    <b>{item.value} {hasZ ? `(${z.toFixed(1)}σ)` : ""}</b>
                  </div>
                  <div className="progress-track">
                    <i
                      style={{
                        width: `${stability}%`,
                        background: stability >= 70 ? "#16a34a" : stability >= 40 ? "#d97706" : "#dc2626",
                      }}
                    />
                  </div>
                </div>
              )
            })}
          </div>
        </section>

        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Class Probability Distribution</h2>
              <p>Raw dequantized INT8 Softmax output</p>
            </div>
          </div>
          {prediction ? (
            <div style={{ height: 250, marginTop: 14 }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={PDM_CLASSES.map((c) => ({
                    name: PDM_CLASS_LABELS[c],
                    pct: Number((prediction.probabilities[c] * 100).toFixed(1)),
                  }))}
                  layout="vertical"
                  margin={{ left: 10, right: 20 }}
                >
                  <CartesianGrid horizontal={false} stroke="#e2e8f0" strokeDasharray="3 4" />
                  <XAxis type="number" domain={[0, 100]} tick={{ fill: "#475569", fontSize: 12 }} unit="%" />
                  <YAxis type="category" dataKey="name" tick={{ fill: "#0f172a", fontSize: 13 }} width={115} />
                  <Tooltip formatter={(v) => [`${v}%`, "Probability"]} contentStyle={{ borderRadius: 10, fontSize: 13.5 }} />
                  <Bar dataKey="pct" radius={[0, 6, 6, 0]} isAnimationActive={false}>
                    {PDM_CLASSES.map((c) => (
                      <Cell key={c} fill={PDM_CLASS_COLORS[c]} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="empty-state" style={{ height: 250, color: "#64748b" }}>
              No prediction yet — awaiting full MQTT packet.
            </div>
          )}
        </section>
      </div>
    </>
  )
}

function DiagnosisPage({
  sensors,
  hasMqttData,
  prediction,
  copyJson,
  modelInfo,
}: {
  sensors: NullableSensors
  hasMqttData: boolean
  prediction: PdmPrediction | null
  copyJson: () => void
  modelInfo: PdmModelInfo
}) {
  const cls = prediction?.ml_class ?? null
  const accent = cls ? PDM_CLASS_COLORS[cls] : "#64748b"
  const zScores = prediction?.z_scores_vs_normal ?? {}
  const m = modelInfo.metrics
  const curveData = (modelInfo.history?.train_acc ?? []).map((tr, i) => ({
    epoch: i + 1,
    train: Number((tr * 100).toFixed(1)),
    val: Number(((modelInfo.history?.val_acc[i] ?? 0) * 100).toFixed(1)),
  }))

  return (
    <>
      <div className="diagnosis-grid">
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>INT8 Model Prediction</h2>
              <p>Live inference on incoming MQTT telemetry</p>
            </div>
            <span className={`status-chip ${prediction ? statusToneClass(prediction.status) : "slate-chip"}`}>
              {prediction?.status ?? "WAITING"}
            </span>
          </div>

          <div className="prediction-title">
            <span className="prediction-icon" style={{ background: `${accent}18`, color: accent }}>
              <Brain size={28} />
            </span>
            <div>
              <small>Predicted Fault Class</small>
              <h3 style={{ color: accent }}>{cls ?? "—"}</h3>
            </div>
          </div>

          <div className="confidence-row">
            <div>
              <span>Confidence</span>
              <b>{prediction ? `${(prediction.ml_conf * 100).toFixed(2)}%` : "—"}</b>
            </div>
            <div className="progress-track">
              <i style={{ width: `${(prediction?.ml_conf ?? 0) * 100}%`, background: accent }} />
            </div>
          </div>

          <div className="model-details">
            <div>
              <small>MODEL FILE</small>
              <b>{modelInfo.file}</b>
            </div>
            <div>
              <small>ARCHITECTURE</small>
              <b>{modelInfo.architecture}</b>
            </div>
            <div>
              <small>QUANTIZATION / SIZE</small>
              <b>{modelInfo.quantization} · {modelInfo.size_bytes.toLocaleString()} bytes</b>
            </div>
            <div>
              <small>OPERATORS</small>
              <b>{modelInfo.ops.join(", ")}</b>
            </div>
          </div>

          {prediction && (
            <div style={{ marginTop: 18 }}>
              <div className="json-preview" style={{ width: "100%", justifyContent: "space-between" }}>
                <span>{JSON.stringify(prediction.mqtt_payload)}</span>
                <button onClick={copyJson} type="button">
                  <Copy size={13} /> Copy
                </button>
              </div>
            </div>
          )}
        </section>

        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Live Feature Evidence</h2>
              <p>{hasMqttData ? "Values received from ESP32-S3 MQTT" : "No MQTT readings received yet"}</p>
            </div>
          </div>
          <div className="evidence-list">
            {[
              { name: "Vibration RMS (MPU6050)", val: sensors.vib_rms_g !== null ? `${sensors.vib_rms_g.toFixed(4)} g` : "—", z: zScores.vib_rms_g },
              { name: "Sound Level (INMP441)", val: sensors.sound_db !== null ? `${sensors.sound_db.toFixed(2)} dBFS` : "—", z: zScores.sound_db },
              { name: "Motor Current (ACS712)", val: sensors.current_a !== null ? `${sensors.current_a.toFixed(4)} A` : "—", z: zScores.current_a },
              { name: "Temp Rise ΔT (DS18B20 − DHT11)", val: sensors.temp_rise_c !== null ? `${sensors.temp_rise_c.toFixed(2)} °C` : "—", z: zScores.temp_rise_c },
            ].map((ev) => (
              <div className="evidence-item" key={ev.name}>
                <div>
                  <b>{ev.name}</b>
                  <small>
                    {typeof ev.z === "number"
                      ? `Deviation: ${ev.z >= 0 ? `+${ev.z.toFixed(2)}σ` : `${ev.z.toFixed(2)}σ`} from normal mean`
                      : "Awaiting MQTT telemetry"}
                  </small>
                </div>
                <strong>{ev.val}</strong>
              </div>
            ))}
          </div>
        </section>
      </div>

      {cls && (
        <section className="panel recommendation-panel">
          <div className="panel-head">
            <div>
              <h2>Recommended Inspection Guidance</h2>
              <p>Action plan for {PDM_CLASS_LABELS[cls]}</p>
            </div>
            <span className={`status-chip ${classChipTone(cls)}`}>{PDM_CLASS_LABELS[cls]}</span>
          </div>

          <div className="recommendation-grid">
            <div className="recommendation-block">
              <div className="recommendation-title">
                <span className={`recommendation-icon ${cls === "NORMAL" ? "green" : cls === "OVERHEATING" || cls === "OVERLOAD" ? "red" : "amber"}`}>
                  {cls === "NORMAL" ? <ShieldCheck size={19} /> : <AlertTriangle size={19} />}
                </span>
                <div>
                  <small>TECHNICIAN SUMMARY</small>
                  <b>{PDM_CLASS_ADVICE[cls]}</b>
                </div>
              </div>
            </div>

            <div className="recommendation-block inspection-list">
              <small>ACTION CHECKLIST</small>
              {PDM_INSPECTION_STEPS[cls].map((step, i) => (
                <div key={step}>
                  <span>{i + 1}</span>
                  <div>{step}</div>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {m && (
        <div className="diagnosis-grid" style={{ marginTop: 18 }}>
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2>Training vs Validation Accuracy</h2>
                <p>Best epoch {m.best_epoch} · Train–Test gap {(m.overfit_gap * 100).toFixed(2)}%</p>
              </div>
              <span className="status-chip green-chip">NO OVERFIT</span>
            </div>
            <div style={{ height: 240, marginTop: 14 }}>
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={curveData}>
                  <CartesianGrid vertical={false} stroke="#e2e8f0" strokeDasharray="3 4" />
                  <XAxis dataKey="epoch" tick={{ fill: "#475569", fontSize: 12 }} axisLine={false} tickLine={false} />
                  <YAxis domain={[50, 100]} unit="%" tick={{ fill: "#475569", fontSize: 12 }} axisLine={false} tickLine={false} width={44} />
                  <Tooltip contentStyle={{ borderRadius: 10, fontSize: 13 }} formatter={(v) => [`${v}%`]} />
                  <Line type="monotone" dataKey="train" name="Train (noisy)" stroke="#2563eb" strokeWidth={2.4} dot={false} />
                  <Line type="monotone" dataKey="val" name="Validation" stroke="#16a34a" strokeWidth={2.4} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
            <div className="reg-tags">
              <span>INT8 Test: {(m.int8_test_accuracy * 100).toFixed(2)}%</span>
              <span>Val: {(m.val_accuracy * 100).toFixed(2)}%</span>
              <span>Dropout: {m.regularization.dropout}</span>
              <span>L2: {m.regularization.l2_weight_decay}</span>
              <span>Label Smoothing: {m.regularization.label_smoothing}</span>
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <div>
                <h2>Confusion Matrix (Held-Out Test)</h2>
                <p>Evaluated across {m.total_samples.toLocaleString()} total samples ({m.split})</p>
              </div>
            </div>
            <div className="cm-wrap">
              <table className="cm-table">
                <thead>
                  <tr>
                    <th className="cm-row-label">True \ Pred</th>
                    {PDM_CLASSES.map((c) => (
                      <th key={c}>{PDM_CLASS_LABELS[c].split(" ")[0]}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {m.confusion_matrix.map((row, ri) => {
                    const rowSum = row.reduce((a, b) => a + b, 0) || 1
                    return (
                      <tr key={PDM_CLASSES[ri]}>
                        <th className="cm-row-label">{PDM_CLASS_LABELS[PDM_CLASSES[ri]]}</th>
                        {row.map((val, ci) => {
                          const alpha = val / rowSum
                          const bg =
                            ri === ci
                              ? `rgba(22, 163, 74, ${0.15 + alpha * 0.55})`
                              : val > 0
                                ? `rgba(234, 88, 12, ${0.08 + alpha * 0.5})`
                                : "#f8fafc"
                          return (
                            <td key={ci} className="cm-cell" style={{ background: bg }}>
                              {val}
                            </td>
                          )
                        })}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </>
  )
}

function AlertsPage({
  alerts,
  filter,
  setFilter,
  search,
  setSearch,
  acknowledge,
  resolve,
}: {
  alerts: AlertItem[]
  filter: string
  setFilter: (v: string) => void
  search: string
  setSearch: (v: string) => void
  acknowledge: (id: string) => void
  resolve: (id: string) => void
}) {
  const filters = ["All", "Active", "Acknowledged", "Resolved", "Warning", "Critical"]
  const filtered = alerts.filter(
    (a) =>
      (filter === "All" || a.status === filter || a.severity === filter) &&
      `${a.title} ${a.description} ${a.cls}`.toLowerCase().includes(search.toLowerCase()),
  )
  return (
    <>
      <div className="alert-summary-strip">
        <div>
          <b>{alerts.filter((a) => a.status !== "Resolved").length}</b>
          <span>Active alerts</span>
        </div>
        <div>
          <b className="amber-text">{alerts.filter((a) => a.severity === "Warning" && a.status !== "Resolved").length}</b>
          <span>Warnings</span>
        </div>
        <div>
          <b className="red-text">{alerts.filter((a) => a.severity === "Critical" && a.status !== "Resolved").length}</b>
          <span>Critical</span>
        </div>
        <div className="dedupe-note">
          <ShieldCheck size={18} />
          Alerts are generated strictly from live MQTT hardware verdicts
        </div>
      </div>

      <div className="filter-toolbar">
        <div className="filter-tabs">
          {filters.map((f) => (
            <button key={f} className={filter === f ? "active" : ""} onClick={() => setFilter(f)}>
              {f}
            </button>
          ))}
        </div>
        <label className="search-box">
          <Search size={16} />
          <input placeholder="Search alerts" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
      </div>

      <div className="alert-management-list">
        {filtered.map((a) => (
          <div className="panel alert-management-card" key={a.id}>
            <div className="alert-management-top">
              <div className="alert-row-title">
                <b>{a.title}</b>
                <span className={`status-chip ${statusToneClass(a.severity)}`}>{a.severity}</span>
                <span className={`status-chip ${statusToneClass(a.status)}`}>{a.status}</span>
              </div>
              <span className="alert-id">{a.id}</span>
            </div>
            <p>{a.description}</p>
            <div className="alert-management-meta">
              <span><Brain size={14} /> {a.source}</span>
              <span><Clock3 size={14} /> {a.time}</span>
              <span>Machine MG-001</span>
            </div>
            {a.status !== "Resolved" && (
              <div className="alert-actions">
                {a.status === "Active" && (
                  <button className="button-outline small-button" onClick={() => acknowledge(a.id)}>
                    <Check size={15} /> Acknowledge
                  </button>
                )}
                <button className="button-outline small-button" onClick={() => resolve(a.id)}>
                  <CheckCircle2 size={15} /> Mark resolved
                </button>
              </div>
            )}
          </div>
        ))}
        {filtered.length === 0 && (
          <div className="panel no-results">
            <CheckCircle2 size={26} />
            <b>No alerts recorded</b>
            <span>Alerts appear automatically when live MQTT telemetry triggers a fault prediction.</span>
          </div>
        )}
      </div>
    </>
  )
}

function MaintenancePage({
  records,
  search,
  setSearch,
  add,
}: {
  records: MaintenanceItem[]
  search: string
  setSearch: (v: string) => void
  add: () => void
}) {
  const filtered = records.filter((r) =>
    `${r.problem} ${r.technician} ${r.type} ${r.action}`.toLowerCase().includes(search.toLowerCase()),
  )
  return (
    <>
      <div className="maintenance-summary">
        <div className="panel">
          <span className="summary-icon green-icon"><CheckCircle2 size={20} /></span>
          <b>{records.length}</b>
          <small>Total records</small>
        </div>
        <div className="panel">
          <span className="summary-icon blue-icon"><Wrench size={20} /></span>
          <b>{records.filter((r) => r.status === "Completed").length}</b>
          <small>Completed</small>
        </div>
        <button className="button-primary" onClick={add}>
          <Plus size={17} /> Add maintenance record
        </button>
      </div>

      <div className="panel records-panel">
        <div className="panel-head">
          <div>
            <h2>Maintenance Records</h2>
            <p>Technician inspection logs</p>
          </div>
          <label className="search-box">
            <Search size={16} />
            <input placeholder="Search records" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>DATE</th>
                <th>TYPE</th>
                <th>PROBLEM / CONDITION</th>
                <th>ACTION TAKEN</th>
                <th>TECHNICIAN</th>
                <th>STATUS</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((r) => (
                <tr key={r.id}>
                  <td>{r.date}</td>
                  <td>{r.type}</td>
                  <td>
                    <b>{r.problem}</b>
                    <small>{r.notes}</small>
                  </td>
                  <td>{r.action}</td>
                  <td>{r.technician}</td>
                  <td><span className="status-chip green-chip">{r.status}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
          {filtered.length === 0 && <div className="table-empty">No maintenance records logged yet.</div>}
        </div>
      </div>
    </>
  )
}

function ReportsPage({
  sensors,
  hasMqttData,
  prediction,
  history,
  alerts,
  notify,
}: {
  sensors: NullableSensors
  hasMqttData: boolean
  prediction: PdmPrediction | null
  history: HistoryEntry[]
  alerts: AlertItem[]
  notify: (msg: string) => void
}) {
  const [technician, setTechnician] = useState("Jordan Davis")

  const downloadCsv = () => {
    const header = "timestamp,vib_rms_g,sound_db,current_a,motor_temp_c,ambient_temp_c,humidity_percent,temp_rise_c,ml_class,ml_conf,ml_health"
    const rows = history.map((h) =>
      [
        h.timestamp,
        h.vib_rms_g ?? "",
        h.sound_db ?? "",
        h.current_a ?? "",
        h.motor_temp_c ?? "",
        h.ambient_temp_c ?? "",
        h.humidity_percent ?? "",
        h.temp_rise_c ?? "",
        h.ml_class ?? "",
        h.ml_conf ?? "",
        h.ml_health ?? "",
      ].join(","),
    )
    const blob = new Blob([[header, ...rows].join("\n")], { type: "text/csv;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = "sentrix-mqtt-report.csv"
    a.click()
    URL.revokeObjectURL(url)
    notify("CSV report downloaded")
  }

  const downloadPdf = async () => {
    const { jsPDF } = await import("jspdf")
    const pdf = new jsPDF()
    pdf.setFillColor(15, 23, 42)
    pdf.rect(0, 0, 210, 34, "F")
    pdf.setTextColor(255, 255, 255)
    pdf.setFontSize(20)
    pdf.text("Sentrix by winter-arc · Live MQTT Report", 14, 18)
    pdf.setFontSize(10)
    pdf.text("GLYPH ESP32-S3 · MG-001 · INT8 TFLITE", 14, 26)

    pdf.setTextColor(15, 23, 42)
    pdf.setFontSize(13)
    pdf.text(`Predicted Class: ${prediction?.ml_class ?? "No data"}`, 14, 48)
    pdf.setFontSize(11)
    pdf.text(`Status: ${prediction?.status ?? "—"}   |   Confidence: ${prediction ? (prediction.ml_conf * 100).toFixed(1) : "—"}%   |   Health: ${prediction?.ml_health ?? "—"}/100`, 14, 57)
    pdf.text(`Technician: ${technician || "Not specified"}   |   Generated: ${new Date().toLocaleString()}`, 14, 66)

    pdf.setFontSize(13)
    pdf.text("Latest MQTT Sensor Readings", 14, 84)
    pdf.setFontSize(11)
    pdf.text(`Vibration RMS (MPU6050): ${sensors.vib_rms_g !== null ? `${sensors.vib_rms_g.toFixed(4)} g` : "—"}`, 14, 94)
    pdf.text(`Sound Level (INMP441): ${sensors.sound_db !== null ? `${sensors.sound_db.toFixed(2)} dBFS` : "—"}`, 14, 102)
    pdf.text(`Motor Current (ACS712): ${sensors.current_a !== null ? `${sensors.current_a.toFixed(4)} A` : "—"}`, 14, 110)
    pdf.text(`Motor Temp (DS18B20): ${sensors.motor_temp_c !== null ? `${sensors.motor_temp_c.toFixed(2)} °C` : "—"}`, 14, 118)
    pdf.text(`Ambient Temp (DHT11): ${sensors.ambient_temp_c !== null ? `${sensors.ambient_temp_c.toFixed(1)} °C` : "—"}   |   Humidity: ${sensors.humidity_percent !== null ? `${sensors.humidity_percent.toFixed(1)}%` : "—"}`, 14, 126)
    pdf.text(`Temp Rise ΔT: ${sensors.temp_rise_c !== null ? `${sensors.temp_rise_c.toFixed(2)} °C` : "—"}`, 14, 134)
    pdf.text(`Total MQTT packets: ${history.length}   |   Active alerts: ${alerts.filter((a) => a.status !== "Resolved").length}`, 14, 150)

    pdf.save("sentrix-mqtt-report.pdf")
    notify("PDF report downloaded")
  }

  return (
    <div className="report-layout">
      <section className="panel settings-panel">
        <div className="panel-head">
          <div>
            <h2>Export Live MQTT Report</h2>
            <p>Contains only readings received from the ESP32-S3 hardware</p>
          </div>
          <span className={`status-chip ${hasMqttData ? "green-chip" : "slate-chip"}`}>
            {hasMqttData ? "MQTT DATA" : "NO DATA"}
          </span>
        </div>

        <div className="settings-fields" style={{ gridTemplateColumns: "1fr" }}>
          <label className="settings-field">
            <span>Technician Name</span>
            <input value={technician} onChange={(e) => setTechnician(e.target.value)} />
          </label>
          <div className="settings-field">
            <span>MQTT Packets Recorded</span>
            <b>{history.length} samples</b>
          </div>
        </div>

        <div style={{ display: "flex", gap: 10, marginTop: 22, flexWrap: "wrap" }}>
          <button className="button-primary" disabled={!hasMqttData} onClick={() => void downloadPdf()}>
            <Download size={16} /> Generate PDF Report
          </button>
          <button className="button-outline" disabled={!history.length} onClick={downloadCsv}>
            <FileText size={16} /> Export CSV History
          </button>
        </div>
      </section>

      <section className="panel report-preview">
        <div className="report-paper">
          <div className="paper-brand">
            <div className="brand-mark"><Activity size={16} /></div>
            <b>sentrix</b>
            <span>MQTT LIVE</span>
          </div>
          <h3>BO Motor Condition Report</h3>
          <p>MG-001 · Technician: {technician || "—"}</p>
          <div className="paper-score">
            <div>
              <small>HEALTH SCORE</small>
              <b>{prediction ? <>{prediction.ml_health}<span>/100</span></> : "—"}</b>
            </div>
            <span className={`status-chip ${prediction ? classChipTone(prediction.ml_class) : "slate-chip"}`}>
              {prediction ? PDM_CLASS_LABELS[prediction.ml_class] : "No Data"}
            </span>
          </div>
          <div className="paper-sensors">
            <b>Latest Readings</b>
            <div><span>Vibration RMS</span><strong>{sensors.vib_rms_g !== null ? `${sensors.vib_rms_g.toFixed(4)} g` : "—"}</strong></div>
            <div><span>Sound Level</span><strong>{sensors.sound_db !== null ? `${sensors.sound_db.toFixed(2)} dBFS` : "—"}</strong></div>
            <div><span>Motor Current</span><strong>{sensors.current_a !== null ? `${sensors.current_a.toFixed(4)} A` : "—"}</strong></div>
            <div><span>Temp Rise (ΔT)</span><strong>{sensors.temp_rise_c !== null ? `${sensors.temp_rise_c.toFixed(2)} °C` : "—"}</strong></div>
            <div><span>Confidence</span><strong>{prediction ? `${(prediction.ml_conf * 100).toFixed(1)}%` : "—"}</strong></div>
          </div>
        </div>
      </section>
    </div>
  )
}

function SettingsView({
  mqtt,
  prediction,
  latencyMs,
  modelInfo,
  autoUpdate,
  onToggleAutoUpdate,
  onRefreshMqtt,
}: {
  mqtt: MqttBridgeStatus
  prediction: PdmPrediction | null
  latencyMs: number | null
  modelInfo: PdmModelInfo
  autoUpdate: boolean
  onToggleAutoUpdate: (next: boolean) => void
  onRefreshMqtt: () => void
}) {
  const m = modelInfo.metrics
  return (
    <div className="settings-layout">
      <section className="panel settings-panel">
        <div className="panel-head">
          <div>
            <h2>Live Data Preferences</h2>
            <p>Control whether the dashboard automatically updates from MQTT</p>
          </div>
          <span className={`status-chip ${autoUpdate ? "green-chip" : "slate-chip"}`}>
            {autoUpdate ? "ON" : "OFF"}
          </span>
        </div>

        <div className="setting-toggle-row">
          <div>
            <b>Auto-Update from MQTT</b>
            <small>
              When enabled, incoming GLYPH ESP32-S3 MQTT packets automatically refresh all sensor cards,
              charts, alerts, and run INT8 ML inference. Turn off to freeze the dashboard.
            </small>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={autoUpdate}
            aria-label="Toggle auto-update from MQTT"
            className={`switch-btn ${autoUpdate ? "on" : ""}`}
            onClick={() => onToggleAutoUpdate(!autoUpdate)}
          >
            <span />
          </button>
        </div>

        <div className="settings-info">
          <ShieldCheck size={17} />
          <span>
            Dashboard is strictly <strong>read-only</strong>. Sensor values cannot be edited or simulated from the UI —
            only real readings received over MQTT are displayed.
          </span>
        </div>
      </section>

      <section className="panel settings-panel">
        <div className="panel-head">
          <div>
            <h2>ESP32 MQTT Bridge</h2>
            <p>Live hardware feed configuration</p>
          </div>
          <span className={`status-chip ${mqtt.state === "connected" ? "green-chip" : "amber-chip"}`}>
            {mqtt.state.toUpperCase()}
          </span>
        </div>
        <div className="settings-fields">
          <div className="settings-field"><span>TCP Broker</span><b>{mqtt.brokerUrl}</b></div>
          <div className="settings-field"><span>Full Telemetry Topic</span><b>{mqtt.fullTelemetryTopic}</b></div>
          <div className="settings-field"><span>Legacy DHT11 Topic</span><b>{mqtt.legacyTelemetryTopic}</b></div>
          <div className="settings-field"><span>Status Topic</span><b>{mqtt.statusTopic}</b></div>
          <div className="settings-field"><span>Device ID</span><b>{mqtt.deviceId}</b></div>
          <div className="settings-field"><span>Device Status</span><b>{mqtt.deviceStatus} ({mqtt.messageCount} msgs)</b></div>
        </div>
        <div style={{ marginTop: 16 }}>
          <button className="button-outline" onClick={onRefreshMqtt}>
            <RefreshCw size={15} /> Refresh MQTT Connection
          </button>
        </div>
      </section>

      <section className="panel settings-panel" style={{ gridColumn: "1 / -1" }}>
        <div className="panel-head">
          <div>
            <h2>INT8 TFLite Model Configuration</h2>
            <p>Loaded from ml/pdm_model_int8.tflite via /api/predict</p>
          </div>
          <span className="status-chip green-chip">ACTIVE</span>
        </div>
        <div className="settings-fields">
          <div className="settings-field"><span>Model File</span><b>{modelInfo.file}</b></div>
          <div className="settings-field"><span>Quantization</span><b>{modelInfo.quantization}</b></div>
          <div className="settings-field"><span>Architecture</span><b>{modelInfo.architecture}</b></div>
          <div className="settings-field"><span>Size on Disk</span><b>{modelInfo.size_bytes.toLocaleString()} bytes</b></div>
          <div className="settings-field"><span>INT8 Test Accuracy</span><b>{m ? `${(m.int8_test_accuracy * 100).toFixed(2)}%` : "—"}</b></div>
          <div className="settings-field"><span>Train–Test Gap</span><b>{m ? `${(m.overfit_gap * 100).toFixed(2)}%` : "—"}</b></div>
          <div className="settings-field"><span>Last Inference Latency</span><b>{latencyMs !== null ? `${latencyMs} ms` : "—"}</b></div>
          <div className="settings-field"><span>Last Verdict</span><b>{prediction?.ml_class ?? "—"}</b></div>
        </div>
      </section>
    </div>
  )
}
