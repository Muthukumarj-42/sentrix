export type Severity = "Normal" | "Warning" | "Critical" | "Fault"
export type SensorId = "temperature" | "current" | "vibration" | "sound" | "ambient"
export type Reading = { time: string; timestamp: string; temperature: number; current: number; vibration: number; sound: number; ambient: number; humidity: number }
export type AlertRecord = { id: string; title: string; description: string; source: string; severity: Exclude<Severity, "Normal">; time: string; status: "Active" | "Acknowledged" | "Resolved" }
export type MaintenanceRecord = { id: string; date: string; type: string; problem: string; action: string; technician: string; status: string; notes: string }
export type Machine = { id: string; name: string; location: string; type: string }
export type MachineHealth = { score: number; condition: Severity; uptime: number; operatingFor: string; previousScore: number; lastChanged: string }
export type Prediction = { condition: Severity; confidence: number; predictedAt: string; model: string; version: string; features: string[] }
import { getMqttSnapshot, mqttConfig, subscribeMqtt, type MqttSnapshot } from "@/lib/mqtt/mqtt-client"

export type DashboardData = { machine: Machine; health: MachineHealth; readings: Reading[]; alerts: AlertRecord[]; maintenance: MaintenanceRecord[]; prediction: Prediction }
export interface DataProvider {
  getDashboard(): Promise<DashboardData>
  getLatestReadings(): Promise<Reading[]>
  getHistoricalReadings(range: string): Promise<Reading[]>
  getAlerts(): Promise<AlertRecord[]>
  getMaintenanceRecords(): Promise<MaintenanceRecord[]>
  subscribe?(callback: (snapshot: MqttSnapshot) => void): () => void
}
export type DataMode = "mock" | "mqtt" | "live"
export const dataMode: DataMode = process.env.NEXT_PUBLIC_DATA_MODE === "mock" ? "mock" : process.env.NEXT_PUBLIC_DATA_MODE === "live" ? "live" : "mqtt"
export const isMqttMode = dataMode === "mqtt"

function mapTelemetry(item: MqttSnapshot["history"][number]): Reading {
  const timestamp = item.telemetry.timestamp
  return { time: new Date(timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }), timestamp, temperature: item.telemetry.motor_temp_c ?? 0, current: item.telemetry.current_a ?? 0, vibration: item.telemetry.vib_rms_g ?? 0, sound: item.telemetry.sound_db ?? 0, ambient: item.telemetry.temperature_c ?? 0, humidity: item.telemetry.humidity_percent ?? 0 }
}
const mqttAlerts = new Map<string, AlertRecord>()
let demoThresholds = { warningTemperature: 40, criticalTemperature: 50, warningHumidity: 75 }
export function configureMqttThresholds(values: typeof demoThresholds) { demoThresholds = values }
export function getMqttThresholds() { return { ...demoThresholds } }

export class MqttDataProvider implements DataProvider {
  subscribe(callback: (snapshot: MqttSnapshot) => void) { return subscribeMqtt(callback) }
  async getDashboard(): Promise<DashboardData> {
    const current = getMqttSnapshot()
    const readings = current.history.map(mapTelemetry)
    const latest = current.latest
    if (latest && !readings.some((reading) => reading.timestamp === latest.timestamp)) readings.push(mapTelemetry({ telemetry: latest, receivedAt: current.lastMessageAt || new Date().toISOString() }))
    const alertRecords: AlertRecord[] = [...mqttAlerts.values()]
    const empty: Reading[] = []
    const safeHealth: MachineHealth = { score: 0, condition: "Normal", uptime: 0, operatingFor: "—", previousScore: 0, lastChanged: "Awaiting device data" }
    const prediction: Prediction = { condition: "Normal", confidence: 0, predictedAt: new Date().toISOString(), model: "Awaiting ML integration", version: "Not connected", features: latest ? [`DHT11 temperature ${latest.temperature_c}°C`, `DHT11 humidity ${latest.humidity_percent}%`] : [] }
    return { machine: { id: mqttConfig.machineId, name: "Industrial Motor", location: "Demo Manufacturing Unit", type: "Induction motor" }, health: safeHealth, readings: latest ? readings : empty, alerts: alertRecords, maintenance: [...maintenance], prediction }
  }
  async getLatestReadings() { const current = getMqttSnapshot(); return current.latest ? [mapTelemetry({ telemetry: current.latest, receivedAt: current.lastMessageAt || new Date().toISOString() })] : [] }
  async getHistoricalReadings(range: string) { const count = range === "1h" ? 60 : range === "6h" ? 360 : range === "24h" ? 1440 : 2000; return getMqttSnapshot().history.slice(-count).map(mapTelemetry) }
  async getAlerts() { return [...mqttAlerts.values()] }
  async getMaintenanceRecords() { return [...maintenance] }
  acknowledge(id: string) { const alert = mqttAlerts.get(id); if (alert?.status === "Active") mqttAlerts.set(id, { ...alert, status: "Acknowledged" }) }
  resolve(id: string) { const alert = mqttAlerts.get(id); if (alert) mqttAlerts.set(id, { ...alert, status: "Resolved" }) }
  addMaintenance(record: Omit<MaintenanceRecord, "id">) { maintenance = [{ ...record, id: `MNT-${String(Date.now()).slice(-4)}` }, ...maintenance] }
  evaluateThresholds(temperature: number, humidity: number) {
    const conditions = [
      { key: "temperature-critical", active: temperature > demoThresholds.criticalTemperature, severity: "Critical" as const, title: "DHT11 temperature critical", description: `Ambient temperature is ${temperature}°C, above the demonstration critical threshold of ${demoThresholds.criticalTemperature}°C.` },
      { key: "temperature-warning", active: temperature > demoThresholds.warningTemperature && temperature <= demoThresholds.criticalTemperature, severity: "Warning" as const, title: "DHT11 temperature elevated", description: `Ambient temperature is ${temperature}°C, above the demonstration warning threshold of ${demoThresholds.warningTemperature}°C.` },
      { key: "humidity-warning", active: humidity > demoThresholds.warningHumidity, severity: "Warning" as const, title: "DHT11 humidity elevated", description: `Humidity is ${humidity}%, above the demonstration threshold of ${demoThresholds.warningHumidity}%.` },
    ]
    for (const item of conditions) {
      if (item.active && !mqttAlerts.has(item.key)) mqttAlerts.set(item.key, { id: `MQTT-${item.key}`, title: item.title, description: `${item.description} Demonstration threshold only; verify with a technician.`, source: "DHT11 · ESP32-S3", severity: item.severity, time: "Just now", status: "Active" })
      if (!item.active) mqttAlerts.delete(item.key)
    }
  }
}


const now = Date.now()
const history: Reading[] = dataMode === "mqtt" ? [] : Array.from({ length: 96 }, (_, index) => {
  const minutesAgo = (95 - index) * 15
  const date = new Date(now - minutesAgo * 60_000)
  const drift = Math.sin(index / 8) * 1.6
  const eventBump = index > 78 && index < 88 ? (index - 78) * 0.28 : 0
  return {
    time: date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }), timestamp: date.toISOString(),
    temperature: Number((56 + drift + eventBump + Math.sin(index / 3) * 1.1).toFixed(1)),
    current: Number((5.2 + Math.sin(index / 6) * 0.55 + eventBump * 0.12).toFixed(2)),
    vibration: Number((2.15 + Math.sin(index / 5) * 0.34 + eventBump * 0.45).toFixed(2)),
    sound: Math.round(360 + Math.sin(index / 4) * 58 + eventBump * 18), ambient: Number((29 + Math.sin(index / 11) * 1.3).toFixed(1)),
    humidity: Math.round(54 + Math.sin(index / 9) * 5),
  }
})

let latest = history[history.length - 1]
let alerts: AlertRecord[] = [
  { id: "ALT-2408", title: "Vibration above baseline", description: "Vibration RMS has trended upward for 12 minutes. Inspect mounting and rotating components.", source: "MPU6050 · Vibration", severity: "Warning", time: "2 min ago", status: "Active" },
  { id: "ALT-2406", title: "Machine temperature elevated", description: "Temperature is approaching the configured review threshold. Check cooling airflow.", source: "DS18B20 · Temperature", severity: "Warning", time: "18 min ago", status: "Acknowledged" },
  { id: "ALT-2399", title: "Current draw returned to range", description: "Current draw normalized after a brief load fluctuation.", source: "ACS712 · Current", severity: "Critical", time: "1 hr ago", status: "Resolved" },
  { id: "ALT-2391", title: "Acoustic variance detected", description: "Sound feature variance increased briefly. No persistent anomaly observed.", source: "ICS-43434 · Acoustic", severity: "Warning", time: "3 hr ago", status: "Resolved" },
]
let maintenance: MaintenanceRecord[] = [
  { id: "MNT-0184", date: "Dec 16, 2026", type: "Preventive inspection", problem: "Routine motor inspection", action: "Checked housing fasteners and ventilation path", technician: "A. Patel", status: "Completed", notes: "No corrective work required. Baseline recorded." },
  { id: "MNT-0179", date: "Dec 09, 2026", type: "Lubrication", problem: "Scheduled bearing service", action: "Lubricated drive-end bearing per site procedure", technician: "J. Rivera", status: "Completed", notes: "Returned to normal operation after service." },
  { id: "MNT-0171", date: "Nov 27, 2026", type: "Follow-up inspection", problem: "Intermittent vibration", action: "Verified mounting torque and alignment", technician: "A. Patel", status: "Completed", notes: "Monitor trend during next operating cycle." },
]
const machine: Machine = { id: "MG-001", name: "Industrial Motor", location: "Demo Manufacturing Unit", type: "Induction motor" }
let health: MachineHealth = { score: 92, condition: "Normal", uptime: 98.5, operatingFor: "18h 42m", previousScore: 89, lastChanged: "Today, 8:42 AM" }
let prediction: Prediction = { condition: "Warning", confidence: 0.84, predictedAt: new Date(now - 2 * 60_000).toISOString(), model: "Random Forest Classifier", version: "Demo Model v1.0", features: ["Vibration RMS · increasing", "Temperature · near review threshold", "Current RMS · within range"] }

export class MockDataProvider implements DataProvider {
  async getDashboard(): Promise<DashboardData> { return { machine, health, readings: history, alerts: [...alerts], maintenance: [...maintenance], prediction } }
  async getLatestReadings(): Promise<Reading[]> { return [latest] }
  async getHistoricalReadings(range: string): Promise<Reading[]> {
    const count = range === "1h" ? 4 : range === "6h" ? 24 : range === "24h" ? 96 : 96
    return history.slice(-count)
  }
  async getAlerts(): Promise<AlertRecord[]> { return [...alerts] }
  async getMaintenanceRecords(): Promise<MaintenanceRecord[]> { return [...maintenance] }
  tick(): Reading {
    const previous = latest
    const date = new Date()
    latest = {
      time: date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      timestamp: date.toISOString(),
      temperature: Number(Math.max(49, Math.min(68, previous.temperature + (Math.random() - 0.52) * 1.1)).toFixed(1)),
      current: Number(Math.max(4.2, Math.min(6.8, previous.current + (Math.random() - 0.5) * 0.24)).toFixed(2)),
      vibration: Number(Math.max(1.5, Math.min(3.8, previous.vibration + (Math.random() - 0.5) * 0.16)).toFixed(2)),
      sound: Math.round(Math.max(250, Math.min(520, previous.sound + (Math.random() - 0.5) * 28))),
      ambient: Number(Math.max(27, Math.min(32, previous.ambient + (Math.random() - 0.5) * 0.3)).toFixed(1)),
      humidity: Math.round(Math.max(45, Math.min(65, previous.humidity + (Math.random() - 0.5) * 2))),
    }
    history.push(latest); if (history.length > 200) history.shift()
    return latest
  }
  acknowledge(id: string) { alerts = alerts.map((alert) => alert.id === id && alert.status === "Active" ? { ...alert, status: "Acknowledged" } : alert) }
  resolve(id: string) { alerts = alerts.map((alert) => alert.id === id ? { ...alert, status: "Resolved" } : alert) }
  addMaintenance(record: Omit<MaintenanceRecord, "id">) { maintenance = [{ ...record, id: `MNT-${String(Date.now()).slice(-4)}` }, ...maintenance] }
}

export class LiveDataProvider implements DataProvider {
  private baseUrl = process.env.NEXT_PUBLIC_API_BASE_URL
  private async request<T>(path: string): Promise<T> {
    if (!this.baseUrl) throw new Error("Live API is not configured. Demo data is not being substituted.")
    const response = await fetch(`${this.baseUrl}${path}`, { cache: "no-store" })
    if (!response.ok) throw new Error(`Live API request failed (${response.status}).`)
    return response.json() as Promise<T>
  }
  getDashboard() { return this.request<DashboardData>("/api/machines/MG-001/dashboard") }
  async getLatestReadings() { return this.request<Reading[]>("/api/machines/MG-001/readings/latest") }
  async getHistoricalReadings(range: string) { return this.request<Reading[]>(`/api/machines/MG-001/readings/history?range=${encodeURIComponent(range)}`) }
  async getAlerts() { return this.request<AlertRecord[]>("/api/machines/MG-001/alerts") }
  async getMaintenanceRecords() { return this.request<MaintenanceRecord[]>("/api/machines/MG-001/maintenance") }
}

export const mqttProvider = new MqttDataProvider()
export const dataProvider: DataProvider = dataMode === "mqtt" ? mqttProvider : dataMode === "live" ? new LiveDataProvider() : new MockDataProvider()
export const mockProvider = dataProvider instanceof MockDataProvider ? dataProvider : null
export const sensorDefinitions: { id: SensorId; name: string; code: string; label: string; unit: string; color: string; threshold: number; format: (value: number) => string; detail: (reading: Reading) => string }[] = [
  { id: "temperature", name: "Machine temperature", code: "DS18B20", label: "Surface temperature", unit: "°C", color: "#d88b37", threshold: 70, format: (v) => `${v.toFixed(1)}°`, detail: () => "Operating range 45–70°C" },
  { id: "current", name: "Electrical current", code: "ACS712", label: "Current RMS", unit: "A", color: "#3677bd", threshold: 8, format: (v) => `${v.toFixed(2)} A`, detail: (r) => `Peak estimate ${(r.current * 1.38).toFixed(2)} A` },
  { id: "vibration", name: "Vibration", code: "MPU6050", label: "Vibration RMS", unit: "mm/s", color: "#8b6bc1", threshold: 4.5, format: (v) => `${v.toFixed(2)} mm/s`, detail: (r) => `Peak ${((r.vibration * 1.85)).toFixed(2)} mm/s · X ${(r.vibration * .65).toFixed(2)} · Y ${(r.vibration * .54).toFixed(2)} · Z ${(r.vibration * .72).toFixed(2)} mm/s` },
  { id: "sound", name: "Acoustic monitoring", code: "ICS-43434", label: "Sound RMS feature", unit: "a.u.", color: "#278d84", threshold: 1300, format: (v) => `${Math.round(v)} a.u.`, detail: (r) => `Peak ${Math.round(r.sound * 1.4)} a.u. · dominant ${Math.round(210 + r.sound * .8)} Hz` },
  { id: "ambient", name: "Ambient conditions", code: "DHT11", label: "Ambient temperature", unit: "°C", color: "#5f829b", threshold: 40, format: (v) => `${v.toFixed(1)}°`, detail: (r) => `Relative humidity ${r.humidity}%` },
]
