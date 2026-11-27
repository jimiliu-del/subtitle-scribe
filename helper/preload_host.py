"""字幕抄寫員：預載翻譯的本機程式（Chrome Native Messaging host）

外掛按下「⚡ 預載翻譯」後，Chrome 會啟動這支程式，流程：
  ① yt-dlp 下載影片音訊（只下載公開影片，不使用任何登入資訊）
  ② Whisper（聯發科 Breeze-ASR-25 模型）整段辨識，附時間點
  ③ 本機 Ollama（預設 qwen3:8b）看前後文、翻成口語（不開思考：實測開了反而對錯行又慢）
  ④ 把結果存進快取，回傳給外掛

全部在你自己的電腦上執行；除了下載影片本身，不會把資料送到任何外部伺服器。
安裝位置：~/Library/Application Support/SubtitleScribe/（install.sh 會建立）

和 Chrome 溝通的格式：每則訊息 = 4 bytes 長度 + JSON（Native Messaging 規定）
"""
import json
import os
import re
import struct
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import urllib.request

HOME = os.path.dirname(os.path.abspath(__file__))       # = 安裝資料夾
CACHE = os.path.join(HOME, "cache")
LOGS = os.path.join(HOME, "logs")
MODELS = os.path.join(HOME, "models")
WHISPER_MODEL = os.path.join(MODELS, "ggml-breeze-asr-25-q8_0.bin")
VAD_MODEL = os.path.join(MODELS, "ggml-silero-v5.1.2.bin")
OLLAMA = "http://127.0.0.1:11434"     # 只連本機
MAX_SECONDS = 3 * 3600                # 超過 3 小時的影片不處理（避免下載過大）

# 可在 config.json 改用其他 Ollama 模型，例如 {"llm": "qwen3:14b"}
_cfg = {}
try:
    with open(os.path.join(HOME, "config.json"), encoding="utf-8") as _f:
        _cfg = json.load(_f)
except Exception:
    pass
LLM = str(_cfg.get("llm") or "qwen3:8b")


def find_tool(name, extra=()):
    """Chrome 啟動本程式時 PATH 很短，自己到常見位置找。"""
    import shutil
    for p in [*extra, f"/opt/homebrew/bin/{name}", f"/usr/local/bin/{name}",
              os.path.expanduser(f"~/.local/bin/{name}"), os.path.expanduser(f"~/.deno/bin/{name}")]:
        if p and os.path.exists(p):
            return p
    return shutil.which(name)


# ---- 只接受白名單內的輸入（外掛傳來的值一律檢查，不直接拿來組網址或檔名）----
SITES = {
    "yt": ("YouTube", "https://www.youtube.com/watch?v={}", re.compile(r"^[A-Za-z0-9_-]{11}$")),
    "ig": ("Instagram", "https://www.instagram.com/reel/{}/", re.compile(r"^[A-Za-z0-9_-]{5,40}$")),
}
SRC_LANGS = {"en-US": "en", "zh-TW": "zh-Hant", "ja-JP": "ja", "ko-KR": "ko", "vi-VN": "vi",
             "th-TH": "th", "id-ID": "id", "es-ES": "es", "pt-BR": "pt"}
TARGETS = {
    "zh-Hant": "台灣口語的繁體中文（台灣用語、只用繁體字）",
    "zh": "Simplified Chinese (Mainland China colloquial)",
    "ja": "Japanese (natural spoken style)",
    "ko": "Korean (natural spoken style)",
    "vi": "Vietnamese (natural spoken style)",
    "th": "Thai (natural spoken style)",
    "id": "Indonesian (natural spoken style)",
}


def check_msg(msg):
    site = msg.get("site", "yt")
    vid, src, target = str(msg.get("videoId", "")), msg.get("src", "en-US"), msg.get("target", "zh-Hant")
    if site not in SITES or not SITES[site][2].match(vid):
        raise ValueError("影片代碼格式不對")
    if src not in SRC_LANGS or target not in TARGETS:
        raise ValueError("不支援的語言設定")
    return site, vid, src, target
os.makedirs(CACHE, exist_ok=True)
os.makedirs(LOGS, exist_ok=True)

# ---- 保護和 Chrome 的通道 ----
# Whisper 等 C 程式庫會直接往「標準輸出」印東西，會把通道弄壞。
# 所以先把真正的標準輸出另存一份給 Chrome 專用，再把標準輸出導到錯誤輸出。
_chrome_out = os.fdopen(os.dup(1), "wb")
os.dup2(2, 1)
sys.stdout = sys.stderr
_send_lock = threading.Lock()


def log(msg):
    with open(os.path.join(LOGS, "host.log"), "a", encoding="utf-8") as f:
        f.write(time.strftime("%m-%d %H:%M:%S ") + str(msg) + "\n")


def send(obj):
    data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
    with _send_lock:
        _chrome_out.write(struct.pack("<I", len(data)))
        _chrome_out.write(data)
        _chrome_out.flush()


def read_msg():
    raw = sys.stdin.buffer.read(4)
    if len(raw) < 4:
        return None
    n = struct.unpack("<I", raw)[0]
    return json.loads(sys.stdin.buffer.read(n).decode("utf-8"))


def progress(stage, pct, msg):
    send({"type": "progress", "stage": stage, "pct": round(pct), "msg": msg})


def cache_path(site, video_id, src, target):
    # 三個值都已經過 check_msg 白名單檢查，不會跳出快取資料夾
    return os.path.join(CACHE, f"{site}_{video_id}_{src}_{target}.json")


# ---------- ① 下載音訊 ----------
def download(url, site_name, workdir):
    import yt_dlp

    def hook(d):
        if d.get("status") == "downloading":
            total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
            if total:
                progress("download", d.get("downloaded_bytes", 0) * 100 / total, "下載音訊中")

    opts = {
        "quiet": True, "no_warnings": True, "noprogress": True, "noplaylist": True,
        "format": "bestaudio[ext=m4a]/bestaudio",
        "outtmpl": os.path.join(workdir, "audio.%(ext)s"),
        "progress_hooks": [hook],
    }
    # YouTube 需要 JavaScript 執行環境（Deno 或 Node.js）才能解出音訊網址
    runtimes = {}
    for name in ("deno", "node"):
        p = find_tool(name)
        if p:
            runtimes[name] = {"path": p}
    if runtimes:
        opts["js_runtimes"] = runtimes
    # 偶爾會被擋，等一下再試，最多 3 次。只下載公開影片，不讀取瀏覽器的登入資訊。
    last_err = None
    for attempt in range(3):
        try:
            with yt_dlp.YoutubeDL(opts) as ydl:
                info = ydl.extract_info(url, download=False)   # 先看長度再決定要不要下載
                if (info.get("duration") or 0) > MAX_SECONDS:
                    raise RuntimeError(f"影片超過 {MAX_SECONDS // 3600} 小時，不處理")
                info = ydl.process_ie_result(info, download=True)
                path = ydl.prepare_filename(info)
            return path, info.get("duration") or 0, info.get("title") or ""
        except Exception as e:
            last_err = e
            log(f"download attempt {attempt + 1} failed: {e}")
            if "小時" in str(e):
                raise
            progress("download", 0, f"{site_name} 暫時拒絕，重試中（第 {attempt + 2} 次）")
            time.sleep(3 * (attempt + 1))
    hint = "（私人帳號或需登入的 Instagram 影片無法下載）" if site_name == "Instagram" else ""
    raise RuntimeError(f"下載音訊失敗{hint}：{last_err}")


# ---------- ② 語音辨識 ----------
def transcribe(audio_path, lang, duration, workdir):
    from pywhispercpp.model import Model

    wav = os.path.join(workdir, "audio.wav")
    to_wav = ["afconvert", "-f", "WAVE", "-d", "LEI16@16000", "-c", "1"]
    if subprocess.run(to_wav + [audio_path, wav], capture_output=True).returncode != 0:
        # Instagram 的 DASH 音訊 afconvert 讀不了 → 先用 macOS 內建 avconvert 重新封裝成一般 m4a
        fixed = os.path.join(workdir, "fixed.m4a")
        subprocess.run(["avconvert", "--source", audio_path, "--preset", "PresetAppleM4A",
                        "--output", fixed, "--replace"], check=True, capture_output=True)
        subprocess.run(to_wav + [fixed, wav], check=True, capture_output=True)
    progress("asr", 0, "語音辨識中")
    if not os.path.exists(WHISPER_MODEL):
        raise RuntimeError("找不到語音辨識模型，請重新執行 install.sh")
    model = Model(WHISPER_MODEL, n_threads=max(4, (os.cpu_count() or 8) - 2), redirect_whispercpp_logs_to=None)

    def on_seg(seg):
        if duration:
            progress("asr", min(99, seg.t1 / 100 * 100 / duration), "語音辨識中")

    segs = model.transcribe(wav, language=lang, vad=os.path.exists(VAD_MODEL), vad_model_path=VAD_MODEL,
                            no_context=True, suppress_nst=True, print_progress=False,
                            new_segment_callback=on_seg)
    out = [{"s": round(s.t0 / 100, 2), "e": round(s.t1 / 100, 2), "en": s.text.strip()}
           for s in segs if s.text.strip()]
    return out


# ---------- ③ 翻譯 ----------
def to_trad(text):
    try:
        import opencc
        return opencc.OpenCC("s2twp").convert(text)
    except Exception:
        return text


def system_prompt(target_desc):
    return (
        f"你是資深影視字幕翻譯。把 CURRENT 裡每一行字幕翻成 {target_desc}。\n"
        "原則：\n"
        "1. 先讀 CONTEXT 了解劇情、誰在對誰說話，再翻。\n"
        "2. 俚語、黑話、流行文化名詞要翻出真正意思，用當地觀眾熟悉的說法（作品、角色、品牌用通行譯名）。\n"
        "3. 髒話與語氣照原文強度翻，不美化、不刪減；口語、簡短、好讀，像專業字幕組。\n"
        "4. 原文是語音辨識結果，可能有聽錯的字，依上下文推斷原意。\n"
        "5. 每一行只翻那一行的內容，不要把別行的內容併進來，不加任何註解。\n"
        "6. 譯文用全形標點斷句（，？！），句尾不加句號。\n"
        '輸出 JSON：{"t": [CURRENT 每行的譯文，數量與順序完全一致]}'
    )


def ollama_chat(system, user):
    body = {"model": LLM, "stream": False, "think": False, "format": "json",
            "options": {"temperature": 0.3, "num_ctx": 8192},
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}]}
    req = urllib.request.Request(OLLAMA + "/api/chat", json.dumps(body).encode(),
                                 {"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(req, timeout=600))["message"]["content"]


def translate_batch(system, ctx, cur):
    user = "CONTEXT:\n" + "\n".join(ctx) + "\n\nCURRENT:\n" + "\n".join(f"{i + 1}. {l}" for i, l in enumerate(cur))
    for _ in range(2):  # 行數對不上就重翻一次
        try:
            t = json.loads(ollama_chat(system, user)).get("t", [])
            if isinstance(t, list) and len(t) == len(cur):
                return [re.sub(r"^\d+\.\s*", "", str(x)).strip() for x in t]
        except Exception as e:
            log("batch error: " + repr(e))
    # 還是對不上：一行一行翻（慢，但不會錯行）
    out = []
    for line in cur:
        try:
            t = json.loads(ollama_chat(system, "CONTEXT:\n" + "\n".join(ctx) + "\n\nCURRENT:\n1. " + line)).get("t", [""])
            out.append(str(t[0]).strip() if t else "")
        except Exception:
            out.append("")
    return out


def ensure_ollama():
    try:
        urllib.request.urlopen(OLLAMA + "/api/version", timeout=3)
        return
    except Exception:
        pass
    ollama = find_tool("ollama", ["/Applications/Ollama.app/Contents/Resources/ollama"])
    if not ollama:
        raise RuntimeError("找不到 Ollama，請先安裝：https://ollama.com/download")
    subprocess.Popen([ollama, "serve"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    for _ in range(20):
        time.sleep(1)
        try:
            urllib.request.urlopen(OLLAMA + "/api/version", timeout=3)
            return
        except Exception:
            pass
    raise RuntimeError("Ollama 沒有啟動，請打開 Ollama App 後再試")


def translate(segs, target, target_desc, same_lang):
    if same_lang:
        for s in segs:
            s["zh"] = to_trad(s["en"]) if target == "zh-Hant" else s["en"]
        return
    ensure_ollama()
    system = system_prompt(target_desc)
    lines = [s["en"] for s in segs]
    B = 12
    for i in range(0, len(lines), B):
        progress("translate", i * 100 / max(1, len(lines)), "口語翻譯中")
        out = translate_batch(system, lines[max(0, i - 8):i + B + 4], lines[i:i + B])
        for j, zh in enumerate(out):
            segs[i + j]["zh"] = to_trad(zh) if target == "zh-Hant" else zh


# ---------- ④ 太長的字幕拆短（依字數比例分配時間）----------
def split_long(segs, max_sec=6.0, max_zh=24):
    out = []
    for s in segs:
        dur = s["e"] - s["s"]
        zh = s.get("zh", "")
        n = max(1, int(-(-len(zh) // max_zh)), int(-(-dur // max_sec)))
        if n == 1 or dur < 2.5:
            out.append(s)
            continue
        zh_parts = chunk_text(zh, n, cjk=True)
        en_parts = chunk_text(s["en"], len(zh_parts), cjk=False)
        weights = [max(1, len(p)) for p in zh_parts]
        total, t = sum(weights), s["s"]
        for k, part in enumerate(zh_parts):
            e = s["e"] if k == len(zh_parts) - 1 else round(t + dur * weights[k] / total, 2)
            out.append({"s": round(t, 2), "e": e, "en": en_parts[k] if k < len(en_parts) else "", "zh": part})
            t = e
    return out


def chunk_text(text, n, cjk):
    """把文字切成約 n 段：英文單字不切開，優先切在標點或空白後。"""
    if n <= 1 or not text:
        return [text]
    if not cjk:
        words = text.split()
        size = -(-len(words) // n)
        return [" ".join(words[i:i + size]) for i in range(0, len(words), size)] or [text]
    units = re.findall(r"[A-Za-z0-9'’.\-]+|\s+|.", text)   # 英數字詞整個當一單位
    target = len(text) / n
    parts, cur = [], ""
    for u in units:
        cur += u
        at_break = bool(re.fullmatch(r"[，。？！、,.!?；;：:\s]+", u))
        if (at_break and len(cur) >= target * 0.7) or len(cur) >= target * 1.6:   # 優先切在標點；太長才硬切（英文單字不會被切開）
            parts.append(cur.strip())
            cur = ""
    if cur.strip():
        if parts and len(cur.strip()) <= 3:
            parts[-1] += cur.strip()   # 太短的尾巴併回上一段
        else:
            parts.append(cur.strip())
    return [p for p in parts if p] or [text]


# ---------- 主流程 ----------
def run_preload(msg):
    site, vid, src, target = check_msg(msg)
    site_name, url_tpl, _ = SITES[site]
    cp = cache_path(site, vid, src, target)
    if os.path.exists(cp) and not msg.get("force"):
        send({"type": "done", "cached": True, **json.load(open(cp, encoding="utf-8"))})
        return
    t0 = time.time()
    with tempfile.TemporaryDirectory() as work:
        progress("download", 0, "下載音訊中")
        audio, duration, title = download(url_tpl.format(vid), site_name, work)
        log(f"downloaded {site}:{vid} {duration}s")
        segs = transcribe(audio, src.split("-")[0], duration, work)
        log(f"asr {len(segs)} segs {time.time() - t0:.1f}s")
    progress("translate", 0, "口語翻譯中")
    translate(segs, target, TARGETS[target], SRC_LANGS[src] == target)
    segs = split_long(segs)
    result = {"videoId": vid, "title": title, "src": src, "target": target,
              "model": f"Breeze-ASR-25 + {LLM}", "seconds": round(time.time() - t0), "segments": segs}
    with open(cp, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False)
    log(f"done {site}:{vid} {len(segs)} segs {result['seconds']}s")
    send({"type": "done", "cached": False, **result})


def main():
    while True:
        msg = read_msg()
        if msg is None:
            return
        try:
            if msg.get("cmd") == "ping":
                send({"type": "pong"})
            elif msg.get("cmd") == "get":
                cp = cache_path(*check_msg(msg))
                if os.path.exists(cp):
                    send({"type": "done", "cached": True, **json.load(open(cp, encoding="utf-8"))})
                else:
                    send({"type": "none"})
            elif msg.get("cmd") == "preload":
                run_preload(msg)
        except Exception as e:
            log(traceback.format_exc())
            send({"type": "error", "msg": str(e)})


if __name__ == "__main__":
    main()
