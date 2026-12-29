"""Локальная расшифровка записи лекции (faster-whisper) в SRT на stdout.

usage: transcribe.py <video>      модель: WHISPER_MODEL (по умолчанию small)
установка: <venv>/bin/pip install faster-whisper
"""

import os
import sys

from faster_whisper import WhisperModel


def stamp(t: float) -> str:
    h, rest = divmod(int(t), 3600)
    m, s = divmod(rest, 60)
    return f"{h:02}:{m:02}:{s:02},000"


model = WhisperModel(os.environ.get("WHISPER_MODEL", "small"), compute_type="int8")
segments, _ = model.transcribe(sys.argv[1], vad_filter=True)
for n, seg in enumerate(segments, 1):
    print(f"{n}\n{stamp(seg.start)} --> {stamp(seg.end)}\n{seg.text.strip()}\n", flush=True)
