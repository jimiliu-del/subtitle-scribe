#!/bin/bash
# 字幕抄寫員：「預載精準翻譯」一鍵安裝（macOS）
# 用法：在終端機執行  bash install.sh
#
# 會做的事（全部裝在你自己的帳號底下，不需要管理員密碼）：
#   1. 安裝 uv（Python 套件工具）—— 若已安裝則略過
#   2. 建立獨立的 Python 環境，安裝 yt-dlp、pywhispercpp、opencc
#   3. 下載語音辨識模型 Breeze-ASR-25（約 1.7 GB）與 VAD 模型（< 1 MB）
#   4. 用 Ollama 下載翻譯模型 qwen3:8b（約 5.2 GB）—— 需先安裝 Ollama App
#   5. 向 Chrome 登記本機程式（Native Messaging），只允許本外掛連線
#
# 安裝位置：~/Library/Application Support/SubtitleScribe/
# 移除：bash uninstall.sh
set -euo pipefail

EXT_ID="gdhgdhjednhndnoiholifdhmfohnfdoh"   # 固定外掛 ID（由 manifest.json 的 key 決定）
HOST_NAME="com.subtitle_scribe.preload"
APP="$HOME/Library/Application Support/SubtitleScribe"
REPO="$(cd "$(dirname "$0")" && pwd)"
LLM="${SUBTITLE_SCRIBE_LLM:-qwen3:8b}"

BREEZE_URL="https://huggingface.co/shdennlin/breeze-asr-25-ggml/resolve/main/ggml-breeze-asr-25-q8_0.bin"
BREEZE_SIZE=1656129691
VAD_URL="https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v5.1.2.bin"
VAD_SHA256="29940d98d42b91fbd05ce489f3ecf7c72f0a42f027e4875919a28fb4c04ea2cf"

step() { printf "\n\033[1;34m▶ %s\033[0m\n" "$1"; }
ok()   { printf "  \033[32m✓\033[0m %s\n" "$1"; }
warn() { printf "  \033[33m!\033[0m %s\n" "$1"; }
die()  { printf "\n\033[31m✗ %s\033[0m\n" "$1"; exit 1; }

[ "$(uname)" = "Darwin" ] || die "目前只支援 macOS。"
[ "$(uname -m)" = "arm64" ] || warn "偵測到 Intel Mac：可以安裝，但語音辨識會很慢。"
[ -f "$REPO/helper/preload_host.py" ] || die "請在下載的專案資料夾裡執行：bash install.sh"

mkdir -p "$APP/models" "$APP/cache" "$APP/logs"

# ---------- 1. uv ----------
step "1/5 檢查 uv（Python 套件工具）"
UV="$(command -v uv || true)"
[ -z "$UV" ] && [ -x "$HOME/.local/bin/uv" ] && UV="$HOME/.local/bin/uv"
if [ -z "$UV" ]; then
  echo "  從官方網站 astral.sh 安裝 uv…"
  curl -LsSf https://astral.sh/uv/install.sh | sh
  UV="$HOME/.local/bin/uv"
fi
[ -x "$UV" ] || die "uv 安裝失敗，請參考 https://docs.astral.sh/uv/ 手動安裝後再執行。"
ok "uv：$UV"

# ---------- 2. Python 環境 ----------
step "2/5 建立 Python 環境並安裝套件"
"$UV" venv --quiet --allow-existing --python 3.12 "$APP/venv"
"$UV" pip install --quiet --python "$APP/venv/bin/python" --upgrade \
  "yt-dlp[default]" "pywhispercpp==1.5.1" "opencc-python-reimplemented==0.1.7"
ok "套件安裝完成"

# ---------- 3. 模型 ----------
step "3/5 下載語音辨識模型"
dl() { # url 目的地
  curl -L --fail --retry 3 -C - --progress-bar -o "$2.part" "$1" && mv "$2.part" "$2"
}
B="$APP/models/ggml-breeze-asr-25-q8_0.bin"
if [ -f "$B" ] && [ "$(stat -f%z "$B")" = "$BREEZE_SIZE" ]; then
  ok "Breeze-ASR-25 已存在"
else
  echo "  Breeze-ASR-25（約 1.7 GB，視網速需要幾分鐘；中斷後重跑會接續下載）"
  dl "$BREEZE_URL" "$B"
  [ "$(stat -f%z "$B")" = "$BREEZE_SIZE" ] || die "模型檔大小不符，請重新執行 install.sh"
  ok "Breeze-ASR-25 下載完成"
fi
V="$APP/models/ggml-silero-v5.1.2.bin"
if [ ! -f "$V" ] || [ "$(shasum -a 256 "$V" | cut -d' ' -f1)" != "$VAD_SHA256" ]; then
  dl "$VAD_URL" "$V"
  [ "$(shasum -a 256 "$V" | cut -d' ' -f1)" = "$VAD_SHA256" ] || die "VAD 模型檢查碼不符"
fi
ok "VAD 模型就緒"

# ---------- 4. Ollama ----------
step "4/5 檢查 Ollama 與翻譯模型"
OLLAMA="$(command -v ollama || true)"
for p in /Applications/Ollama.app/Contents/Resources/ollama /opt/homebrew/bin/ollama /usr/local/bin/ollama; do
  [ -z "$OLLAMA" ] && [ -x "$p" ] && OLLAMA="$p"
done
if [ -z "$OLLAMA" ]; then
  warn "還沒安裝 Ollama。請到 https://ollama.com/download 下載安裝、打開一次，再重新執行 install.sh。"
  warn "（其他步驟已完成；只差翻譯模型）"
else
  if ! curl -s -m 3 http://127.0.0.1:11434/api/version >/dev/null; then
    open -a Ollama 2>/dev/null || ("$OLLAMA" serve >/dev/null 2>&1 &)
    for _ in $(seq 1 20); do curl -s -m 2 http://127.0.0.1:11434/api/version >/dev/null && break; sleep 1; done
  fi
  echo "  下載翻譯模型 ${LLM}（約 5 GB，已下載過會直接略過）"
  "$OLLAMA" pull "$LLM"
  ok "翻譯模型就緒"
fi
printf '{"llm": "%s"}\n' "$LLM" > "$APP/config.json"

# ---------- 5. 登記本機程式 ----------
step "5/5 向瀏覽器登記本機程式"
cp "$REPO/helper/preload_host.py" "$APP/preload_host.py"
cat > "$APP/preload_host.sh" <<EOF
#!/bin/bash
exec "$APP/venv/bin/python" -I "$APP/preload_host.py" "\$@"
EOF
chmod 755 "$APP/preload_host.sh"

if ! command -v node >/dev/null && ! command -v deno >/dev/null \
   && [ ! -x /opt/homebrew/bin/node ] && [ ! -x /usr/local/bin/node ] && [ ! -x "$HOME/.deno/bin/deno" ]; then
  warn "沒找到 Node.js 或 Deno：YouTube 預載可能失敗。建議安裝其中一個（https://nodejs.org 或 https://deno.com）。"
fi

registered=0
for dir in \
  "$HOME/Library/Application Support/Google/Chrome" \
  "$HOME/Library/Application Support/Google/Chrome Beta" \
  "$HOME/Library/Application Support/Chromium" \
  "$HOME/Library/Application Support/Microsoft Edge" \
  "$HOME/Library/Application Support/BraveSoftware/Brave-Browser"; do
  [ -d "$dir" ] || continue
  mkdir -p "$dir/NativeMessagingHosts"
  cat > "$dir/NativeMessagingHosts/$HOST_NAME.json" <<EOF
{
  "name": "$HOST_NAME",
  "description": "Subtitle Scribe preload helper",
  "path": "$APP/preload_host.sh",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://$EXT_ID/"]
}
EOF
  ok "已登記：$(basename "$dir")"
  registered=1
done
[ "$registered" = 1 ] || die "找不到 Chrome，請先安裝 Google Chrome。"

# 自我測試：模擬瀏覽器送一個 ping
if python3 - "$APP/preload_host.sh" <<'PY'
import json, struct, subprocess, sys
p = subprocess.Popen([sys.argv[1]], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
m = json.dumps({"cmd": "ping"}).encode()
out, _ = p.communicate(struct.pack("<I", len(m)) + m, timeout=60)
sys.exit(0 if b"pong" in out else 1)
PY
then ok "本機程式自我測試通過"; else die "本機程式自我測試失敗，請把 $APP/logs/host.log 附在 GitHub issue。"; fi

cat <<EOF

$(printf "\033[1;32m")安裝完成！$(printf "\033[0m")接下來：
  1. Chrome 網址列輸入 chrome://extensions ，右上角打開「開發人員模式」
  2. 按「載入未封裝項目」，選這個資料夾：
       $REPO/extension
     （之後請不要移動或刪除這個資料夾）
  3. 完全關閉 Chrome（⌘Q）再重新打開，讓登記生效
  4. 打開 YouTube 或 Instagram 影片，在右側面板按「⚡ 預載翻譯」
EOF
