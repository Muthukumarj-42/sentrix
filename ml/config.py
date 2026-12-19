"""BO-motor operating ranges used to generate the training table.
Values are STARTING GUESSES for a 6 V BO motor. Replace each mean/std with
what your own sensors read (Serial monitor) in each condition, then rerun train.py.

Features (model inputs, in this order):
  vib_rms_g   : MPU6050 vibration RMS, gravity removed (g)
  sound_db    : INMP441 RMS level in dBFS (negative number, louder = closer to 0)
  current_a   : INA219 motor current (A)
  temp_rise_c : DS18B20 motor temp minus DHT11 ambient (deg C)
"""
FEATURES = ["vib_rms_g", "sound_db", "current_a", "temp_rise_c"]

# class name: (mean, std) per feature, same order as FEATURES
CLASSES = {
    "NORMAL":        [(0.050, 0.010), (-40, 3), (0.12, 0.020), (3, 1.5)],
    "UNDER_VOLTAGE": [(0.020, 0.007), (-50, 3), (0.08, 0.015), (2, 1.0)],
    "OVER_VOLTAGE":  [(0.100, 0.020), (-32, 3), (0.18, 0.030), (5, 2.0)],
    "OVERLOAD":      [(0.070, 0.020), (-38, 4), (0.35, 0.080), (8, 3.0)],
    "OVERHEATING":   [(0.050, 0.012), (-40, 3), (0.14, 0.030), (20, 5.0)],
}

# What the terminal / OLED should tell the technician for each class
ADVICE = {
    "NORMAL":        "Healthy - no action",
    "UNDER_VOLTAGE": "Speed low - check supply voltage",
    "OVER_VOLTAGE":  "Speed high - check supply voltage / driver",
    "OVERLOAD":      "High current - check load / jam / friction",
    "OVERHEATING":   "Temperature rise high - check cooling / bearing",
}

SAMPLES_PER_CLASS = 2000
SEED = 42
