# BridgeCLI 的語音輸入：手機錄好的一段聲音 → 文字。
# 模型只載一次常駐；BridgeCLI 閒置一段時間會把這支關掉，省記憶體。
# 用法（由 server.mjs 啟動）：python worker.py <模型名稱> <語言>
# stdin 每行一個 {"id": "...", "path": "錄音檔"}；stdout 每行回 {"id": "...", "text": "..."} 或 {"id": "...", "error": "..."}
import json, os, re, subprocess, sys, tempfile

SR = 16000
MAX_SEG = 28.0
MODEL = sys.argv[1] if len(sys.argv) > 1 else "nvidia/nemotron-3.5-asr-streaming-0.6b"
LANG = sys.argv[2] if len(sys.argv) > 2 else "zh-CN"


def out(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


import numpy as np, soundfile as sf, torch  # noqa: E402
from transformers import AutoModelForRNNT, AutoProcessor  # noqa: E402

try:
    import opencc
    CC = opencc.OpenCC("s2twp")
except Exception:  # 沒裝簡轉繁就照原樣
    CC = None

proc = AutoProcessor.from_pretrained(MODEL)
model = AutoModelForRNNT.from_pretrained(MODEL)
model = model.to("mps" if torch.backends.mps.is_available() else "cpu")
out({"ready": True})


def clean(t):
    if CC:
        t = CC.convert(t).replace("臺", "台").replace("賬", "帳").replace("指令碼", "腳本")
    t = re.sub(r"(.{1,4}?)\1{3,}", r"\1\1\1", t)
    return re.sub(r"\s+", " ", t).strip()


def segments(wav, dur):
    log = subprocess.run(["ffmpeg", "-i", wav, "-af", "silencedetect=n=-35dB:d=0.4", "-f", "null", "-"],
                         capture_output=True, text=True).stderr
    starts = [float(x) for x in re.findall(r"silence_start: ([\d.]+)", log)]
    ends = [float(x) for x in re.findall(r"silence_end: ([\d.]+)", log)]
    cuts = sorted((s + e) / 2 for s, e in zip(starts, ends))
    segs, a, last = [], 0.0, 0.0
    for c in cuts + [dur]:
        if c - a <= MAX_SEG:
            last = c
            if c != dur:
                continue
        if last > a:
            segs.append((a, last)); a = last
        while c - a > MAX_SEG:
            segs.append((a, a + MAX_SEG)); a += MAX_SEG
        last = c
    if dur - a > 0.3:
        segs.append((a, dur))
    return segs


def transcribe(src):
    wav = os.path.join(tempfile.mkdtemp(), "a.wav")
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", src, "-ar", str(SR), "-ac", "1", wav], check=True)
    audio, _ = sf.read(wav, dtype="float32")
    os.unlink(wav)
    if audio.ndim > 1:
        audio = audio.mean(axis=1)
    dur = len(audio) / SR
    texts = []
    for s, e in segments_from(audio, dur):
        x = audio[int(s * SR):int(e * SR)]
        if len(x) < SR * 0.3 or np.abs(x).max() < 0.005:
            continue
        x = np.pad(x, (0, max(0, SR * 30 - len(x))))
        inp = proc(x, sampling_rate=SR, language=LANG)
        inp.to(model.device, dtype=model.dtype)
        seq = model.generate(**inp, return_dict_in_generate=True).sequences
        t = proc.decode(seq, skip_special_tokens=True)
        t = clean(t[0] if isinstance(t, list) else t)
        if t:
            texts.append(t)
    return tidy("".join(texts))


CJK = r"[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]"


def tidy(t):
    # 模型吐出的半形標點換成中文標點，中文字中間多的空格拿掉
    t = re.sub(r"\s*,\s*", "，", t)
    t = re.sub(r"\s*\?\s*", "？", t)
    t = re.sub(r"\s*!\s*", "！", t)
    t = re.sub(r"(\d)\s+\.\s+(?=" + CJK + r")", r"\1點", t)
    t = re.sub(r"(?<!\d)\s*\.\s*(?!\d)", "。", t)
    t = re.sub(r"(?<=" + CJK + r")\s+(?=" + CJK + r")", "", t)
    t = re.sub(r"(?<=" + CJK + r")\s+(?=\d)|(?<=\d)\s+(?=" + CJK + r")", "", t)
    return t.strip()


def segments_from(audio, dur):
    if dur <= MAX_SEG:
        return [(0.0, dur)]
    tmp = os.path.join(tempfile.mkdtemp(), "s.wav")
    sf.write(tmp, audio, SR)
    try:
        return segments(tmp, dur)
    finally:
        os.unlink(tmp)


for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    job = {}
    try:
        job = json.loads(line)
        out({"id": job.get("id"), "text": transcribe(job["path"])})
    except Exception as err:  # 一段失敗不影響下一段
        out({"id": job.get("id"), "error": str(err)[:300]})
