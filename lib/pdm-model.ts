export type PdmClassName = "NORMAL" | "UNDER_VOLTAGE" | "OVER_VOLTAGE" | "OVERLOAD" | "OVERHEATING"
export type PdmStatus = "OK" | "ALERT" | "UNCERTAIN"

export type PdmSensorInput = {
  vib_rms_g: number
  sound_db: number
  current_a: number
  motor_temp_c: number
  ambient_temp_c: number
}

export type PdmTrainingMetrics = {
  train_accuracy: number
  val_accuracy: number
  test_accuracy: number
  int8_test_accuracy: number
  train_loss: number
  val_loss: number
  test_loss: number
  overfit_gap: number
  avg_confidence: number
  max_confidence: number
  epochs_trained: number
  best_epoch: number
  total_samples: number
  split: string
  regularization: {
    dropout: number
    l2_weight_decay: number
    label_smoothing: number
    label_noise_rate: number
    early_stopping: boolean
  }
  per_class: Record<PdmClassName, { precision: number; recall: number; f1: number }>
  confusion_matrix: number[][]
  model_size_bytes: number
  ops: string[]
}

export type PdmTrainingHistory = {
  train_acc: number[]
  val_acc: number[]
  train_loss: number[]
  val_loss: number[]
}

export type PdmModelInfo = {
  file: string
  architecture: string
  quantization: string
  size_bytes: number
  ops: string[]
  features: string[]
  in_scale: number
  in_zero: number
  out_scale: number
  out_zero: number
  metrics?: PdmTrainingMetrics
  history?: PdmTrainingHistory
}

export type PdmPrediction = {
  ml_class: PdmClassName
  ml_conf: number
  ml_health: number
  status: PdmStatus
  advice: string
  temp_rise_c: number
  probabilities: Record<PdmClassName, number>
  z_scores_vs_normal?: Record<string, number>
  mqtt_payload: {
    ml_class: PdmClassName
    ml_conf: number
    ml_health: number
  }
  model: {
    file: string
    architecture: string
    quantization: string
    size_bytes: number
    ops: string[]
  }
  predictedAt?: string
  source?: "tflite-api" | "mqtt"
}

export const PDM_CLASSES: PdmClassName[] = [
  "NORMAL",
  "UNDER_VOLTAGE",
  "OVER_VOLTAGE",
  "OVERLOAD",
  "OVERHEATING",
]

export const PDM_CLASS_LABELS: Record<PdmClassName, string> = {
  NORMAL: "Normal",
  UNDER_VOLTAGE: "Under Voltage",
  OVER_VOLTAGE: "Over Voltage",
  OVERLOAD: "Overload",
  OVERHEATING: "Overheating",
}

export const PDM_CLASS_COLORS: Record<PdmClassName, string> = {
  NORMAL: "#16a34a",
  UNDER_VOLTAGE: "#2563eb",
  OVER_VOLTAGE: "#d97706",
  OVERLOAD: "#ea580c",
  OVERHEATING: "#dc2626",
}

export const PDM_CLASS_ADVICE: Record<PdmClassName, string> = {
  NORMAL: "Healthy — no action required",
  UNDER_VOLTAGE: "Speed low — check supply voltage",
  OVER_VOLTAGE: "Speed high — check supply voltage / driver",
  OVERLOAD: "High current — check load / jam / friction",
  OVERHEATING: "Temperature rise high — check cooling / bearing",
}

export const PDM_INSPECTION_STEPS: Record<PdmClassName, string[]> = {
  NORMAL: [
    "Continue scheduled preventive monitoring across all 5 sensors.",
    "Log baseline vibration, acoustic dBFS, and current values weekly.",
    "Confirm ambient airflow around the BO motor remains unobstructed.",
    "Verify sensor mounting and harness strain relief during routine checks.",
  ],
  UNDER_VOLTAGE: [
    "Measure supply rail voltage under load at the motor driver terminals.",
    "Inspect battery charge level, regulator droop, or loose power leads.",
    "Verify PWM duty cycle / driver enable line is commanding nominal speed.",
    "Re-run inference after restoring supply voltage to confirm NORMAL.",
  ],
  OVER_VOLTAGE: [
    "Check power supply output and motor driver clamping immediately.",
    "Inspect driver PWM configuration and feedback/speed controller gains.",
    "Verify vibration RMS drops back toward 0.05 g once voltage normalizes.",
    "Check motor brushes and gearbox for wear after sustained overspeed.",
  ],
  OVERLOAD: [
    "Disconnect power and check the output shaft for mechanical jams or drag.",
    "Inspect gearbox teeth, bearings, and coupling alignment for excess friction.",
    "Confirm driven load torque does not exceed the 6 V BO motor rating.",
    "Monitor INA219 current draw until it stabilizes near 0.12 A.",
  ],
  OVERHEATING: [
    "Stop the motor safely and allow housing temperature to drop below 38 °C.",
    "Clear cooling vents, dust, or enclosures restricting natural convection.",
    "Check bearing lubrication and rotor friction causing thermal buildup.",
    "Compare DS18B20 motor temp vs DHT11 ambient rise (ΔT) after restart.",
  ],
}

/** Exact demo inputs from C:\Users\muthu\Downloads\pdm_ml\pdm_ml\README.md */
export const PDM_PRESETS: Array<{
  id: PdmClassName
  label: string
  description: string
  input: PdmSensorInput
}> = [
  {
    id: "NORMAL",
    label: "Normal",
    description: "Healthy baseline",
    input: { vib_rms_g: 0.05, sound_db: -40, current_a: 0.12, motor_temp_c: 33, ambient_temp_c: 30 },
  },
  {
    id: "UNDER_VOLTAGE",
    label: "Under Voltage",
    description: "Low speed & sound",
    input: { vib_rms_g: 0.02, sound_db: -51, current_a: 0.08, motor_temp_c: 31, ambient_temp_c: 30 },
  },
  {
    id: "OVER_VOLTAGE",
    label: "Over Voltage",
    description: "High speed & vib",
    input: { vib_rms_g: 0.11, sound_db: -31, current_a: 0.19, motor_temp_c: 35, ambient_temp_c: 30 },
  },
  {
    id: "OVERLOAD",
    label: "Overload",
    description: "High current spike",
    input: { vib_rms_g: 0.07, sound_db: -38, current_a: 0.40, motor_temp_c: 39, ambient_temp_c: 30 },
  },
  {
    id: "OVERHEATING",
    label: "Overheating",
    description: "High ΔT thermal rise",
    input: { vib_rms_g: 0.05, sound_db: -40, current_a: 0.13, motor_temp_c: 52, ambient_temp_c: 30 },
  },
]

export const PDM_BASELINE = {
  vib_rms_g: { mean: 0.05, std: 0.01, unit: "g", label: "Vibration RMS", sensor: "MPU6050", min: 0, max: 0.18, step: 0.005 },
  sound_db: { mean: -40, std: 3, unit: "dBFS", label: "Sound level", sensor: "INMP441", min: -65, max: -15, step: 0.5 },
  current_a: { mean: 0.12, std: 0.02, unit: "A", label: "Motor current", sensor: "INA219", min: 0, max: 0.65, step: 0.01 },
  motor_temp_c: { mean: 33, std: 1.5, unit: "°C", label: "Motor temperature", sensor: "DS18B20", min: 20, max: 80, step: 0.5 },
  ambient_temp_c: { mean: 30, std: 1.5, unit: "°C", label: "Ambient temperature", sensor: "DHT11", min: 15, max: 50, step: 0.5 },
} as const

export const PDM_MODEL_META: PdmModelInfo = {
  file: "pdm_model_int8.tflite",
  architecture: "4 -> 16 (ReLU) -> 16 (ReLU) -> 5 (Softmax)",
  quantization: "INT8",
  size_bytes: 3888,
  ops: ["FULLY_CONNECTED", "SOFTMAX"],
  features: ["vib_rms_g", "sound_db", "current_a", "temp_rise_c"],
  in_scale: 0.027503347024321556,
  in_zero: -20,
  out_scale: 0.00390625,
  out_zero: -128,
}
