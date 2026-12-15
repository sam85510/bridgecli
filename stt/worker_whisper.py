# BridgeCLI 的語音輸入（Whisper 版，用 mlx-whisper，Apple 晶片）：手機錄好的一段聲音 → 繁體文字。
# 模型只載一次常駐；BridgeCLI 閒置一段時間會把這支關掉，省記憶體。
# 用法（由 server.mjs 啟動）：python worker_whisper.py <模型名稱> <語言>
# stdin 每行一個 {"id": "...", "path": "錄音檔"}；stdout 每行回 {"id": "...", "text": "..."} 或 {"id": "...", "error": "..."}
# 12/7 實測同一段 4 分鐘口播：whisper-large-v3-turbo 13 秒、錯字最少；Nemotron 25 秒、錯字最多。
import json, re, sys

MODEL = sys.argv[1] if len(sys.argv) > 1 else "mlx-community/whisper-large-v3-turbo"
LANG = (sys.argv[2] if len(sys.argv) > 2 else "zh").split("-")[0]


def out(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


import numpy as np  # noqa: E402
import mlx_whisper  # noqa: E402
from mlx_whisper.audio import load_audio  # noqa: E402

try:
    import opencc
    CC = opencc.OpenCC("s2twp")
except Exception:  # 沒裝簡轉繁就照原樣
    CC = None

# 先空跑一次把模型載進來，第一段就不用等
mlx_whisper.transcribe(np.zeros(16000, dtype=np.float32), path_or_hf_repo=MODEL, language=LANG, verbose=None)
out({"ready": True})

# Whisper 在沒人講話時會自己編出這些字
FAKE = re.compile(r"字幕|訂閱|點贊|點讚|按讚|優優獨播|李宗盛|謝謝觀看|感謝收看|Amara|請不吝|明鏡")
CJK = r"[　-〿㐀-鿿＀-￯]"


def tidy(t):
    if CC:
        t = CC.convert(t).replace("臺", "台").replace("賬", "帳").replace("指令碼", "腳本")
    t = re.sub(r"(.{1,4}?)\1{3,}", r"\1\1\1", t)  # 同字／同詞連打超過 3 次壓成 3 次
    t = re.sub(r"\s*,\s*", "，", t)
    t = re.sub(r"\s*\?\s*", "？", t)
    t = re.sub(r"\s*!\s*", "！", t)
    t = re.sub(r"(?<!\d)\s*\.\s*(?!\d)", "。", t)
    t = re.sub(r"(?<=" + CJK + r")\s+(?=" + CJK + r")", "", t)
    return re.sub(r"\s+", " ", t).strip()


def transcribe(src):
    audio = load_audio(src)
    if not len(audio):
        return ""
    # 整段都沒有像人講話的音量（每 30 毫秒算一次音量，最大的都很小）就當沒講話，不丟給模型亂編
    n = len(audio) // 480
    if n == 0 or float(np.sqrt((audio[:n * 480].reshape(n, 480) ** 2).mean(1)).max()) < 0.01:
        return ""
    r = mlx_whisper.transcribe(audio, path_or_hf_repo=MODEL, language=LANG, verbose=None,
                               condition_on_previous_text=False, no_speech_threshold=0.6)
    parts = []
    for seg in r.get("segments", []):
        t = (seg.get("text") or "").strip()
        if CC:
            t = CC.convert(t)
        if not t or seg.get("no_speech_prob", 0) > 0.6 or FAKE.search(t):
            continue
        parts.append(t)
    # 一段一段之間補逗號，不然整串黏在一起
    joined = ""
    for t in parts:
        if joined and not re.search(r"[，。？！,.?!、]$", joined):
            joined += "，"
        joined += t
    return tidy(joined)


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
