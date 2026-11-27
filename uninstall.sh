#!/bin/bash
# 移除「預載精準翻譯」的本機程式、模型與快取。
# 不會移除 uv、Ollama 或 Ollama 裡的模型（可用 `ollama rm qwen3:8b` 自行刪除）。
set -euo pipefail
APP="$HOME/Library/Application Support/SubtitleScribe"
HOST_NAME="com.subtitle_scribe.preload"

echo "將刪除：${APP}（含約 1.7 GB 模型與字幕快取）"
read -r -p "確定要移除嗎？(y/N) " ans
[ "$ans" = "y" ] || [ "$ans" = "Y" ] || { echo "已取消"; exit 0; }

rm -rf "$APP"
for dir in \
  "$HOME/Library/Application Support/Google/Chrome" \
  "$HOME/Library/Application Support/Google/Chrome Beta" \
  "$HOME/Library/Application Support/Chromium" \
  "$HOME/Library/Application Support/Microsoft Edge" \
  "$HOME/Library/Application Support/BraveSoftware/Brave-Browser"; do
  rm -f "$dir/NativeMessagingHosts/$HOST_NAME.json"
done
echo "已移除。外掛本身請到 chrome://extensions 按「移除」。"
