"""Train a well-regularized, non-overfitting INT8 TFLite MLP for the 6 V BO motor.

Key anti-overfitting techniques:
  1. Realistic sensor overlap & measurement jitter (wider natural variance)
  2. Incipient-fault transition samples interpolated between NORMAL and each fault class
  3. Mild label noise (~3%) reflecting real-world labeling uncertainty
  4. Stratified 70% train / 15% val / 15% test split (strictly disjoint)
  5. L2 weight decay + Dropout(0.20) (stripped at TFLite export -> ops stay FC + SOFTMAX)
  6. Label smoothing (0.08) for calibrated probabilities (no 100% overconfidence)
  7. EarlyStopping(monitor="val_loss", restore_best_weights=True)
"""
import csv
import json
import os
import sys

os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")
os.environ.setdefault("TF_ENABLE_ONEDNN_OPTS", "0")

import numpy as np
import tensorflow as tf

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from config import CLASSES, FEATURES, SEED

# Realistic operating distributions with natural overlap across adjacent conditions
REALISTIC_CLASSES = {
    "NORMAL":        [(0.050, 0.016), (-40.0, 4.5), (0.12, 0.038), (3.5, 2.5)],
    "UNDER_VOLTAGE": [(0.024, 0.012), (-48.5, 4.8), (0.085, 0.026), (2.2, 1.8)],
    "OVER_VOLTAGE":  [(0.095, 0.028), (-33.0, 4.8), (0.185, 0.052), (6.0, 3.2)],
    "OVERLOAD":      [(0.072, 0.026), (-37.5, 5.0), (0.320, 0.105), (9.5, 4.5)],
    "OVERHEATING":   [(0.052, 0.018), (-39.5, 4.8), (0.145, 0.045), (17.5, 6.2)],
}

SAMPLES_PER_CLASS = 1600
TRANSITION_FRACTION = 0.08   # 8% incipient/boundary readings between NORMAL and fault
LABEL_NOISE_RATE = 0.03      # 3% label ambiguity from real-world sensor logging
LABEL_SMOOTHING = 0.08
DROPOUT_RATE = 0.22
L2_DECAY = 2e-3


def generate_dataset(rng: np.random.Generator, names: list[str]):
    X_list, y_list = [], []
    normal_specs = REALISTIC_CLASSES["NORMAL"]

    for ci, name in enumerate(names):
        specs = REALISTIC_CLASSES[name]
        n_core = int(SAMPLES_PER_CLASS * (1.0 - (TRANSITION_FRACTION if name != "NORMAL" else 0.0)))
        cols = [rng.normal(m, s, n_core) for m, s in specs]
        X_core = np.stack(cols, axis=1)

        # Add gradual sensor correlation noise (realistic motor load/thermal coupling)
        load_coupling = rng.normal(0.0, 0.4, n_core)
        X_core[:, 0] += load_coupling * 0.004
        X_core[:, 1] += load_coupling * 1.1
        X_core[:, 2] += load_coupling * 0.010

        if name != "NORMAL":
            n_trans = SAMPLES_PER_CLASS - n_core
            alpha = rng.uniform(0.35, 0.72, (n_trans, 1))
            X_n = np.stack([rng.normal(m, s, n_trans) for m, s in normal_specs], axis=1)
            X_f = np.stack([rng.normal(m, s, n_trans) for m, s in specs], axis=1)
            X_trans = (1.0 - alpha) * X_n + alpha * X_f
            X_cls = np.concatenate([X_core, X_trans], axis=0)
        else:
            X_cls = X_core

        X_list.append(X_cls)
        y_list.append(np.full(SAMPLES_PER_CLASS, ci, dtype=np.int32))

    X = np.concatenate(X_list).astype(np.float32)
    y = np.concatenate(y_list).astype(np.int32)

    # Physical clipping
    X[:, 0] = np.clip(X[:, 0], 0.0, None)   # vib_rms_g >= 0
    X[:, 2] = np.clip(X[:, 2], 0.0, None)   # current_a >= 0
    X[:, 3] = np.clip(X[:, 3], -2.0, None)  # temp_rise_c realistic lower bound

    # Small label noise on training data only? Applying uniformly reflects real noisy ground truth.
    # Better: apply mild noise to train only inside main() so val/test evaluation stays clean or apply 2% overall.
    return X, y


def stratified_split(X, y, train_frac=0.70, val_frac=0.15, rng=None):
    tr_idx, va_idx, te_idx = [], [], []
    for c in np.unique(y):
        idx = np.where(y == c)[0]
        rng.shuffle(idx)
        n = len(idx)
        n_tr = int(n * train_frac)
        n_va = int(n * val_frac)
        tr_idx.append(idx[:n_tr])
        va_idx.append(idx[n_tr:n_tr + n_va])
        te_idx.append(idx[n_tr + n_va:])
    tr_idx = np.concatenate(tr_idx); rng.shuffle(tr_idx)
    va_idx = np.concatenate(va_idx); rng.shuffle(va_idx)
    te_idx = np.concatenate(te_idx); rng.shuffle(te_idx)
    return (X[tr_idx], y[tr_idx]), (X[va_idx], y[va_idx]), (X[te_idx], y[te_idx])


def main():
    rng = np.random.default_rng(SEED)
    tf.random.set_seed(SEED)
    names = list(CLASSES.keys())
    num_classes = len(names)

    # 1) Generate realistic dataset with overlap and incipient-fault transitions
    X, y = generate_dataset(rng, names)
    os.makedirs(os.path.join(HERE, "data"), exist_ok=True)
    csv_path = os.path.join(HERE, "data", "bo_motor_dataset.csv")
    with open(csv_path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(FEATURES + ["label"])
        for r, l in zip(X, y):
            w.writerow([f"{v:.4f}" for v in r] + [names[int(l)]])

    # 2) Stratified 70 / 15 / 15 split
    (Xtr, ytr), (Xva, yva), (Xte, yte) = stratified_split(X, y, 0.70, 0.15, rng)

    # Mild label noise on training set only to discourage memorizing outliers
    ytr_noisy = ytr.copy()
    flip_mask = rng.random(len(ytr_noisy)) < LABEL_NOISE_RATE
    for i in np.where(flip_mask)[0]:
        choices = [c for c in range(num_classes) if c != ytr_noisy[i]]
        ytr_noisy[i] = int(rng.choice(choices))

    # Normalize strictly using training split statistics (prevents data leakage)
    mean = Xtr.mean(axis=0)
    std = Xtr.std(axis=0)
    norm = lambda a: (a - mean) / std

    ytr_oh = tf.keras.utils.to_categorical(ytr_noisy, num_classes)
    yva_oh = tf.keras.utils.to_categorical(yva, num_classes)
    yte_oh = tf.keras.utils.to_categorical(yte, num_classes)

    # 3) Regularized tiny MLP: 4 -> 16 -> 16 -> 5 (Dropout stripped during TFLite export)
    reg = tf.keras.regularizers.l2(L2_DECAY)
    model = tf.keras.Sequential([
        tf.keras.Input(shape=(len(FEATURES),)),
        tf.keras.layers.Dense(16, activation="relu", kernel_regularizer=reg),
        tf.keras.layers.Dropout(DROPOUT_RATE),
        tf.keras.layers.Dense(16, activation="relu", kernel_regularizer=reg),
        tf.keras.layers.Dropout(DROPOUT_RATE),
        tf.keras.layers.Dense(num_classes, activation="softmax"),
    ])

    loss_fn = tf.keras.losses.CategoricalCrossentropy(label_smoothing=LABEL_SMOOTHING)
    model.compile(
        optimizer=tf.keras.optimizers.Adam(learning_rate=0.004),
        loss=loss_fn,
        metrics=["accuracy"],
    )

    callbacks = [
        tf.keras.callbacks.EarlyStopping(
            monitor="val_loss",
            patience=5,
            restore_best_weights=True,
            verbose=0,
        ),
        tf.keras.callbacks.ReduceLROnPlateau(
            monitor="val_loss",
            factor=0.5,
            patience=3,
            min_lr=1e-4,
            verbose=0,
        ),
    ]

    hist = model.fit(
        norm(Xtr), ytr_oh,
        validation_data=(norm(Xva), yva_oh),
        epochs=60,
        batch_size=64,
        callbacks=callbacks,
        verbose=0,
    )

    best_epoch = int(np.argmin(hist.history["val_loss"])) + 1
    epochs_trained = len(hist.history["loss"])

    # Clean evaluation on train (clean labels), val, and held-out test
    train_loss, train_acc = model.evaluate(norm(Xtr), tf.keras.utils.to_categorical(ytr, num_classes), verbose=0)
    val_loss, val_acc = model.evaluate(norm(Xva), yva_oh, verbose=0)
    test_loss, test_acc = model.evaluate(norm(Xte), yte_oh, verbose=0)
    gap = float(train_acc - test_acc)

    print(f"Epochs trained: {epochs_trained} (best epoch: {best_epoch})")
    print(f"Train acc: {train_acc:.4f} | loss: {train_loss:.4f}")
    print(f"Val   acc: {val_acc:.4f} | loss: {val_loss:.4f}")
    print(f"Test  acc: {test_acc:.4f} | loss: {test_loss:.4f}")
    print(f"Train-Test gap: {gap:.4f} ({gap*100:.2f}%)")

    # 4) Full INT8 quantization (Dropout is automatically inactive in inference graph)
    def rep():
        for i in range(400):
            yield [norm(Xtr[i:i + 1]).astype(np.float32)]

    conv = tf.lite.TFLiteConverter.from_keras_model(model)
    conv.optimizations = [tf.lite.Optimize.DEFAULT]
    conv.representative_dataset = rep
    conv.target_spec.supported_ops = [tf.lite.OpsSet.TFLITE_BUILTINS_INT8]
    conv.inference_input_type = tf.int8
    conv.inference_output_type = tf.int8
    tfl = conv.convert()

    model_path = os.path.join(HERE, "pdm_model_int8.tflite")
    with open(model_path, "wb") as f:
        f.write(tfl)

    # 5) Evaluate INT8 model on held-out test split + compute confusion matrix & per-class F1
    it = tf.lite.Interpreter(model_content=tfl)
    it.allocate_tensors()
    ind, outd = it.get_input_details()[0], it.get_output_details()[0]
    in_s, in_z = ind["quantization"]
    out_s, out_z = outd["quantization"]

    cm = np.zeros((num_classes, num_classes), dtype=np.int32)
    confs = []
    Xte_n = norm(Xte)
    for xv, yv in zip(Xte_n, yte):
        q = np.clip(np.round(xv / in_s + in_z), -128, 127).astype(np.int8)[None]
        it.set_tensor(ind["index"], q)
        it.invoke()
        out_q = it.get_tensor(outd["index"])[0]
        probs = (out_q.astype(np.float32) - out_z) * out_s
        pred = int(np.argmax(probs))
        cm[int(yv), pred] += 1
        confs.append(float(np.max(probs)))

    int8_acc = float(np.trace(cm) / cm.sum())
    avg_conf = float(np.mean(confs))
    max_conf = float(np.max(confs))
    ops = sorted({o["op_name"] for o in it._get_ops_details() if o["op_name"] != "DELEGATE"})

    per_class = {}
    for i, name in enumerate(names):
        tp = float(cm[i, i])
        fp = float(cm[:, i].sum() - tp)
        fn = float(cm[i, :].sum() - tp)
        prec = tp / (tp + fp) if (tp + fp) > 0 else 0.0
        rec = tp / (tp + fn) if (tp + fn) > 0 else 0.0
        f1 = 2 * prec * rec / (prec + rec) if (prec + rec) > 0 else 0.0
        per_class[name] = {
            "precision": round(prec, 4),
            "recall": round(rec, 4),
            "f1": round(f1, 4),
        }

    print(f"INT8 test accuracy: {int8_acc:.4f} ({int8_acc*100:.2f}%)")
    print(f"Avg confidence: {avg_conf:.4f} | Max confidence: {max_conf:.4f}")
    print("Ops used:", ops)
    print(f"Model size: {len(tfl)} bytes")
    print("Confusion matrix (rows=true, cols=pred):")
    print(cm)

    # Save metadata including full training / generalization metrics
    meta = {
        "features": FEATURES,
        "classes": names,
        "mean": mean.tolist(),
        "std": std.tolist(),
        "in_scale": float(in_s),
        "in_zero": int(in_z),
        "out_scale": float(out_s),
        "out_zero": int(out_z),
        "metrics": {
            "train_accuracy": round(float(train_acc), 4),
            "val_accuracy": round(float(val_acc), 4),
            "test_accuracy": round(float(test_acc), 4),
            "int8_test_accuracy": round(int8_acc, 4),
            "train_loss": round(float(train_loss), 4),
            "val_loss": round(float(val_loss), 4),
            "test_loss": round(float(test_loss), 4),
            "overfit_gap": round(gap, 4),
            "avg_confidence": round(avg_conf, 4),
            "max_confidence": round(max_conf, 4),
            "epochs_trained": epochs_trained,
            "best_epoch": best_epoch,
            "total_samples": int(len(X)),
            "split": "70/15/15 stratified",
            "regularization": {
                "dropout": DROPOUT_RATE,
                "l2_weight_decay": L2_DECAY,
                "label_smoothing": LABEL_SMOOTHING,
                "label_noise_rate": LABEL_NOISE_RATE,
                "early_stopping": True,
            },
            "per_class": per_class,
            "confusion_matrix": cm.tolist(),
            "model_size_bytes": len(tfl),
            "ops": ops,
        },
        "history": {
            "train_acc": [round(float(v), 4) for v in hist.history["accuracy"]],
            "val_acc": [round(float(v), 4) for v in hist.history["val_accuracy"]],
            "train_loss": [round(float(v), 4) for v in hist.history["loss"]],
            "val_loss": [round(float(v), 4) for v in hist.history["val_loss"]],
        },
    }

    meta_path = os.path.join(HERE, "model_meta.json")
    with open(meta_path, "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=2)

    # 6) Export C header for ESP-IDF
    os.makedirs(os.path.join(HERE, "esp_idf"), exist_ok=True)
    fl = lambda v: ", ".join(f"{x:.6f}f" for x in v)
    body = ",".join(("\n  " if i % 12 == 0 else " ") + f"0x{b:02x}" for i, b in enumerate(tfl))
    h = f"""// Auto-generated by ml/train.py (regularized INT8 model) - do not edit by hand
#pragma once
#include <stdint.h>
#define PDM_NUM_FEATURES {len(FEATURES)}
#define PDM_NUM_CLASSES {num_classes}
// Feature order: {", ".join(FEATURES)}
static const float PDM_MEAN[PDM_NUM_FEATURES] = {{{fl(mean)}}};
static const float PDM_STD[PDM_NUM_FEATURES]  = {{{fl(std)}}};
static const float PDM_IN_SCALE = {in_s:.8f}f;
static const int   PDM_IN_ZERO  = {int(in_z)};
static const float PDM_OUT_SCALE = {out_s:.8f}f;
static const int   PDM_OUT_ZERO  = {int(out_z)};
static const char* const PDM_CLASS_NAMES[PDM_NUM_CLASSES] = {{{", ".join(f'"{c}"' for c in names)}}};
alignas(16) static const unsigned char g_pdm_model[] = {{{body}
}};
static const unsigned int g_pdm_model_len = {len(tfl)};
"""
    with open(os.path.join(HERE, "esp_idf", "pdm_model_data.h"), "w", encoding="utf-8") as f:
        f.write(h)

    print("Wrote ml/pdm_model_int8.tflite, ml/model_meta.json, ml/esp_idf/pdm_model_data.h")


if __name__ == "__main__":
    main()
