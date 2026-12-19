"""Persistent JSON-lines inference worker for the INT8 TFLite PdM model.

Reads one JSON request per line from stdin:
  {"vib_rms_g": 0.05, "sound_db": -40, "current_a": 0.12, "motor_temp_c": 33, "ambient_temp_c": 30}
Writes one JSON response per line to stdout with the exact pdm_model_int8.tflite output.
"""
import json
import os
import sys

os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")
os.environ.setdefault("TF_ENABLE_ONEDNN_OPTS", "0")

import numpy as np
import tensorflow as tf

HERE = os.path.dirname(os.path.abspath(__file__))
META_PATH = os.path.join(HERE, "model_meta.json")
MODEL_PATH = os.path.join(HERE, "pdm_model_int8.tflite")

sys.path.insert(0, HERE)
from config import ADVICE, CLASSES

with open(META_PATH, "r", encoding="utf-8") as f:
    meta = json.load(f)

interpreter = tf.lite.Interpreter(model_path=MODEL_PATH)
interpreter.allocate_tensors()
in_details = interpreter.get_input_details()[0]
out_details = interpreter.get_output_details()[0]

mean = np.array(meta["mean"], dtype=np.float32)
std = np.array(meta["std"], dtype=np.float32)
in_scale = float(meta["in_scale"])
in_zero = int(meta["in_zero"])
out_scale = float(meta["out_scale"])
out_zero = int(meta["out_zero"])
classes = list(meta["classes"])
normal_idx = classes.index("NORMAL")


def run_inference(payload: dict) -> dict:
    vib = float(payload["vib_rms_g"])
    snd = float(payload["sound_db"])
    cur = float(payload["current_a"])
    t_motor = float(payload["motor_temp_c"])
    t_amb = float(payload["ambient_temp_c"])
    temp_rise = t_motor - t_amb

    raw = np.array([vib, snd, cur, temp_rise], dtype=np.float32)
    z = (raw - mean) / std
    q = np.clip(np.round(z / in_scale + in_zero), -128, 127).astype(np.int8)[None]

    interpreter.set_tensor(in_details["index"], q)
    interpreter.invoke()
    out_q = interpreter.get_tensor(out_details["index"])[0]
    probs = (out_q.astype(np.float32) - out_zero) * out_scale

    best_idx = int(np.argmax(probs))
    cls = classes[best_idx]
    conf = float(probs[best_idx])
    health = int(round(100.0 * float(probs[normal_idx])))
    status = "OK" if cls == "NORMAL" else "ALERT"
    if conf < 0.6:
        status = "UNCERTAIN"

    # Compute distance in std units vs NORMAL baseline for explainability
    normal_baseline = CLASSES["NORMAL"]
    z_vs_normal = {
        feat: round(float((raw[i] - normal_baseline[i][0]) / normal_baseline[i][1]), 2)
        for i, feat in enumerate(meta["features"])
    }

    return {
        "ml_class": cls,
        "ml_conf": round(conf, 4),
        "ml_health": health,
        "status": status,
        "advice": ADVICE.get(cls, "Inspect machine"),
        "temp_rise_c": round(temp_rise, 2),
        "probabilities": {c: round(float(p), 4) for c, p in zip(classes, probs)},
        "z_scores_vs_normal": z_vs_normal,
        "mqtt_payload": {
            "ml_class": cls,
            "ml_conf": round(conf, 2),
            "ml_health": health,
        },
        "model": {
            "file": "pdm_model_int8.tflite",
            "architecture": "4 -> 16 (ReLU) -> 16 (ReLU) -> 5 (Softmax)",
            "quantization": "INT8",
            "size_bytes": os.path.getsize(MODEL_PATH),
            "ops": ["FULLY_CONNECTED", "SOFTMAX"],
        },
    }


def main():
    # Signal ready on stdout so the Node host knows TF finished loading
    sys.stdout.write(json.dumps({"ready": True}) + "\n")
    sys.stdout.flush()

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            res = run_inference(req)
            out = {"id": req_id, "ok": True, "result": res}
        except Exception as exc:
            out = {"id": req_id, "ok": False, "error": str(exc)}
        sys.stdout.write(json.dumps(out) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
