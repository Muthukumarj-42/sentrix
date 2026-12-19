import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import readline from "node:readline"
import { NextResponse } from "next/server"
import { PDM_MODEL_META, type PdmModelInfo, type PdmPrediction, type PdmSensorInput } from "@/lib/pdm-model"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type PendingRequest = {
  resolve: (value: PdmPrediction) => void
  reject: (reason: Error) => void
  timer: NodeJS.Timeout
}

type WorkerState = {
  proc: ChildProcessWithoutNullStreams
  ready: Promise<void>
  pending: Map<number, PendingRequest>
  nextId: number
}

const g = globalThis as typeof globalThis & { __pdmWorker?: WorkerState | null }

function getWorker(): WorkerState {
  if (g.__pdmWorker && !g.__pdmWorker.proc.killed && g.__pdmWorker.proc.exitCode === null) {
    return g.__pdmWorker
  }

  const scriptPath = path.join(process.cwd(), "ml", "predict_service.py")
  const proc = spawn("python", ["-u", scriptPath], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      TF_CPP_MIN_LOG_LEVEL: "3",
      TF_ENABLE_ONEDNN_OPTS: "0",
      PYTHONUNBUFFERED: "1",
    },
  })

  const pending = new Map<number, PendingRequest>()
  let markReady!: () => void
  let failReady!: (err: Error) => void
  const ready = new Promise<void>((resolve, reject) => {
    markReady = resolve
    failReady = reject
  })

  const readyTimeout = setTimeout(() => {
    failReady(new Error("Timed out loading TensorFlow Lite model worker."))
  }, 30_000)

  const rl = readline.createInterface({ input: proc.stdout })
  let readyResolved = false

  rl.on("line", (line) => {
    let msg: { ready?: boolean; id?: number; ok?: boolean; result?: PdmPrediction; error?: string }
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (msg.ready && !readyResolved) {
      readyResolved = true
      clearTimeout(readyTimeout)
      markReady()
      return
    }
    if (typeof msg.id === "number") {
      const entry = pending.get(msg.id)
      if (!entry) return
      pending.delete(msg.id)
      clearTimeout(entry.timer)
      if (msg.ok && msg.result) {
        entry.resolve(msg.result)
      } else {
        entry.reject(new Error(msg.error || "TFLite inference failed"))
      }
    }
  })

  let stderrTail = ""
  proc.stderr.on("data", (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString()).slice(-1000)
  })

  const cleanup = (err: Error) => {
    clearTimeout(readyTimeout)
    if (!readyResolved) failReady(err)
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer)
      entry.reject(err)
      pending.delete(id)
    }
    if (g.__pdmWorker?.proc === proc) {
      g.__pdmWorker = null
    }
  }

  proc.on("error", (err) => cleanup(err))
  proc.on("exit", (code) => cleanup(new Error(`ML worker exited (code ${code}): ${stderrTail.trim()}`)))

  const state: WorkerState = { proc, ready, pending, nextId: 1 }
  g.__pdmWorker = state
  return state
}

async function predictWithWorker(input: PdmSensorInput): Promise<PdmPrediction> {
  const worker = getWorker()
  await worker.ready
  const id = worker.nextId++

  return new Promise<PdmPrediction>((resolve, reject) => {
    const timer = setTimeout(() => {
      worker.pending.delete(id)
      reject(new Error("Inference request timed out"))
    }, 10_000)

    worker.pending.set(id, { resolve, reject, timer })
    worker.proc.stdin.write(JSON.stringify({ id, ...input }) + "\n")
  })
}

function parseNumber(value: unknown, name: string): number {
  const num = Number(value)
  if (!Number.isFinite(num)) {
    throw new Error(`Invalid numeric value for ${name}`)
  }
  return num
}

function loadModelInfo(): PdmModelInfo {
  try {
    const metaPath = path.join(process.cwd(), "ml", "model_meta.json")
    const raw = JSON.parse(fs.readFileSync(metaPath, "utf-8"))
    const modelPath = path.join(process.cwd(), "ml", "pdm_model_int8.tflite")
    const size = fs.existsSync(modelPath) ? fs.statSync(modelPath).size : PDM_MODEL_META.size_bytes
    return {
      file: PDM_MODEL_META.file,
      architecture: PDM_MODEL_META.architecture,
      quantization: PDM_MODEL_META.quantization,
      size_bytes: size,
      ops: raw.metrics?.ops ?? PDM_MODEL_META.ops,
      features: raw.features ?? PDM_MODEL_META.features,
      in_scale: raw.in_scale ?? PDM_MODEL_META.in_scale,
      in_zero: raw.in_zero ?? PDM_MODEL_META.in_zero,
      out_scale: raw.out_scale ?? PDM_MODEL_META.out_scale,
      out_zero: raw.out_zero ?? PDM_MODEL_META.out_zero,
      metrics: raw.metrics,
      history: raw.history,
    }
  } catch {
    return PDM_MODEL_META
  }
}

export async function GET() {
  return NextResponse.json({
    ok: true,
    service: "pdm-tflite-inference",
    model: loadModelInfo(),
    workerRunning: !!(g.__pdmWorker && g.__pdmWorker.proc.exitCode === null),
  })
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as Record<string, unknown>
    const input: PdmSensorInput = {
      vib_rms_g: parseNumber(body.vib_rms_g, "vib_rms_g"),
      sound_db: parseNumber(body.sound_db, "sound_db"),
      current_a: parseNumber(body.current_a, "current_a"),
      motor_temp_c: parseNumber(body.motor_temp_c, "motor_temp_c"),
      ambient_temp_c: parseNumber(body.ambient_temp_c, "ambient_temp_c"),
    }

    const result = await predictWithWorker(input)
    return NextResponse.json({
      ...result,
      predictedAt: new Date().toISOString(),
      source: "tflite-api",
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : "Prediction failed"
    return NextResponse.json({ error: message }, { status: 400 })
  }
}
