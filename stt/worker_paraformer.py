# BridgeCLI 的語音輸入（Paraformer 版，FunASR 中文模型＋自動標點）：手機錄好的一段聲音 → 繁體文字。
# 模型只載一次常駐；BridgeCLI 閒置一段時間會把這支關掉，省記憶體。
# 用法（由 server.mjs 啟動）：python worker_paraformer.py <模型名稱> <語言>
# stdin 每行一個 {"id": "...", "path": "錄音檔"}；stdout 每行回 {"id": "...", "text": "..."} 或 {"id": "...", "error": "..."}
# Whisper 會在沒人講話時編字，先不用；12/9 試 Paraformer 一天。
import json, os, re, subprocess, sys, tempfile, logging

MODEL = sys.argv[1] if len(sys.argv) > 1 else "paraformer-zh"
if "paraformer" not in MODEL:
    MODEL = "paraformer-zh"


def out(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


logging.disable(logging.WARNING)
import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402
from funasr import AutoModel  # noqa: E402

try:
    import opencc
    CC = opencc.OpenCC("s2twp")
except Exception:  # 沒裝簡轉繁就照原樣
    CC = None

M = AutoModel(model=MODEL, punc_model="ct-punc", disable_update=True, disable_pbar=True, log_level="ERROR")
# 先空跑一次，第一段就不用等
_w = os.path.join(tempfile.gettempdir(), "bridge_stt_warm.wav")
sf.write(_w, np.zeros(16000, dtype=np.float32), 16000)
try:
    M.generate(input=_w)
except Exception:
    pass
out({"ready": True})

CJK = r"[　-〿㐀-鿿＀-￯]"


def tidy(t):
    if CC:
        t = CC.convert(t).replace("臺", "台").replace("賬", "帳").replace("指令碼", "腳本")
    t = re.sub(r"(.{1,4}?)\1{3,}", r"\1\1\1", t)  # 同字／同詞連打超過 3 次壓成 3 次
    t = re.sub(r"\s*,\s*", "，", t)
    t = re.sub(r"\s*\?\s*", "？", t)
    t = re.sub(r"(?<=" + CJK + r")\s+(?=" + CJK + r")", "", t)
    t = re.sub(r"\s+", " ", t).strip()
    return re.sub(r"[，,、]$", "", t)


def to_wav(src):
    # 手機傳來的是 m4a／webm，先轉成 16k 單聲道 wav（用 macOS 內建的 afconvert）
    dst = src + ".16k.wav"
    subprocess.run(["afconvert", "-f", "WAVE", "-d", "LEI16@16000", "-c", "1", src, dst],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return dst


def transcribe(src):
    try:
        wav = to_wav(src)
    except Exception:  # afconvert 讀不了的格式（電腦 Chrome 錄的 webm）交給模型自己讀
        r = M.generate(input=src)
        return tidy("".join((x.get("text") or "") for x in r))
    try:
        audio, _ = sf.read(wav, dtype="float32")
        n = len(audio) // 480
        # 整段都沒有像人講話的音量就當沒講話
        if n == 0 or float(np.sqrt((audio[:n * 480].reshape(n, 480) ** 2).mean(1)).max()) < 0.01:
            return ""
        r = M.generate(input=wav)
        return tidy("".join((x.get("text") or "") for x in r))
    finally:
        try:
            os.remove(wav)
        except OSError:
            pass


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
