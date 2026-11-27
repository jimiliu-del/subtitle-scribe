# 字幕抄寫員 Subtitle Scribe

看 YouTube／Instagram 影片時，把字幕即時抄到側邊面板並翻譯成中文（或其他語言），也能在**你自己的電腦上**預先把整支影片辨識＋翻譯好，直接掛在影片上。

> A Chrome extension for bilingual subtitles on YouTube and Instagram. Live caption transcription & translation, plus an optional fully-local "preload" mode (yt-dlp + Whisper Breeze-ASR-25 + Ollama) that produces accurate, context-aware subtitles. macOS only for the preload helper. UI is in Traditional Chinese.

## 功能

| 功能 | 說明 | 需要安裝本機程式？ |
|---|---|---|
| 即時抄字幕＋翻譯 | 讀 YouTube 字幕，逐句翻譯，顯示在側邊面板和影片上 | 不用 |
| 口語 AI 翻譯 | 用 Chrome 內建 AI（Gemini Nano）看上下文翻俚語 | 不用 |
| 聽寫 | 影片沒字幕時，用瀏覽器語音辨識聽影片聲音 | 不用 |
| 子母畫面 | 影片＋雙語字幕一起變成浮動小視窗 | 不用 |
| **⚡ 預載精準翻譯** | 整支影片先辨識、再看前後文翻譯，完成後通知你並自動掛上影片 | **要**（見下方） |

其他：影片上的字幕可拖動到任何位置（雙擊回預設）、面板可拖動、可一鍵複製整份雙語字幕。

## 安裝

### 第一步：安裝外掛（所有功能都需要）

1. 在這個頁面右上方按綠色 **Code → Download ZIP**，解壓縮到一個**之後不會移動**的位置（例如「文件」資料夾）。
2. Chrome 網址列輸入 `chrome://extensions`，打開右上角「**開發人員模式**」。
3. 按「**載入未封裝項目**」，選解壓縮後裡面的 **`extension`** 資料夾。
4. 打開任一支 YouTube 影片，右側就會出現「字幕抄寫員」面板。

到這裡就能用即時翻譯、聽寫、子母畫面。

### 第二步：安裝「預載精準翻譯」（選用，僅限 macOS）

**需求**
- macOS，建議 Apple Silicon（M1 以後）；Intel Mac 可用但很慢
- 約 **8 GB** 硬碟空間（語音模型 1.7 GB＋翻譯模型 5.2 GB）
- 記憶體建議 16 GB 以上
- [Ollama](https://ollama.com/download)：下載安裝後打開一次
- [Node.js](https://nodejs.org) 或 [Deno](https://deno.com)：YouTube 下載需要（Instagram 不需要）

**一鍵安裝**

打開「終端機」App，輸入 `cd `（後面有一個空格），把解壓縮後的資料夾拖進終端機視窗，按 Enter，再輸入：

```bash
bash install.sh
```

腳本會自動完成：安裝 Python 環境 → 下載語音辨識模型 → 用 Ollama 下載翻譯模型 → 向 Chrome 登記本機程式 → 自我測試。全部裝在你的帳號底下（`~/Library/Application Support/SubtitleScribe/`），**不需要輸入管理員密碼**。中途斷線可直接重跑，會接續下載。

裝完後**完全關閉 Chrome（⌘Q）再打開**，在影片的面板按「⚡ 預載翻譯」即可。

想換更大的翻譯模型（品質較好、較慢）：

```bash
SUBTITLE_SCRIBE_LLM=qwen3:14b bash install.sh
```

**移除**：`bash uninstall.sh`（會刪掉模型與快取；Ollama 本身不動）。

## 隱私與安全

- **不需要任何 API key、帳號或付費服務**，程式裡也沒有內建任何金鑰。
- **預載精準翻譯**：下載、辨識、翻譯全部在你的電腦上執行；翻譯模型只連本機的 Ollama（`127.0.0.1`）。除了向 YouTube／Instagram 下載影片本身，不會把任何資料送到外部。
- **不使用你的登入資訊**：只下載公開影片，不讀取瀏覽器 cookie；私人帳號或需登入的 Instagram 影片會直接顯示「無法下載」。
- **即時翻譯**：優先用 Chrome 內建的本機翻譯模型；只有在你的 Chrome 不支援時，才會把**字幕文字**送到 Google 翻譯作為備援（不含網址、帳號或其他個人資料）。
- 本機程式只接受這個外掛連線（Chrome Native Messaging 的 `allowed_origins` 限定外掛 ID），並且只接受白名單內的網站、影片代碼與語言設定，不會依外部傳入的網址下載東西。
- 字幕快取與記錄檔只存在你的電腦：`~/Library/Application Support/SubtitleScribe/cache` 與 `logs`。

## 使用須知（請先讀）

- 本專案僅供**個人學習與觀看輔助**使用。
- 預載功能會用 [yt-dlp](https://github.com/yt-dlp/yt-dlp) 暫時下載影片音訊做辨識（處理完即刪除，只保留字幕）。這可能不符合 YouTube 與 Instagram 的服務條款，**請自行判斷並承擔使用風險**。
- 產生的字幕只供你個人觀看，請勿重新上傳或散布他人的影片內容。
- AI 翻譯可能有錯，重要內容請以原文為準。

## 常見問題

**按「⚡ 預載翻譯」顯示「找不到本機預載程式」**
還沒執行 `install.sh`，或裝完沒有完全關閉 Chrome（要 ⌘Q，不是關視窗）。

**顯示「外掛 ID 不符」**
請載入本專案裡的 `extension` 資料夾（裡面的 `manifest.json` 有固定 ID）；不要自己改 `manifest.json` 的 `key`。

**YouTube 預載一直失敗**
1. 確認已安裝 Node.js 或 Deno。
2. YouTube 常改規則，更新下載工具：重新執行 `bash install.sh`（會自動升級 yt-dlp）。

**翻譯很慢**
第一次要載入模型會比較久；一般 1–2 分鐘的影片約 30–60 秒（M 系列晶片）。記錄檔在 `~/Library/Application Support/SubtitleScribe/logs/host.log`。

## 使用的開源專案與模型

- [yt-dlp](https://github.com/yt-dlp/yt-dlp)：下載音訊
- [whisper.cpp](https://github.com/ggml-org/whisper.cpp) / [pywhispercpp](https://github.com/absadiki/pywhispercpp)：語音辨識
- [Breeze-ASR-25](https://huggingface.co/MediaTek-Research/Breeze-ASR-25)（聯發科創新基地）；GGML 轉檔來自 [shdennlin/breeze-asr-25-ggml](https://huggingface.co/shdennlin/breeze-asr-25-ggml)
- [Silero VAD](https://huggingface.co/ggml-org/whisper-vad)：偵測有人聲的片段
- [Ollama](https://ollama.com) ＋ [Qwen3](https://ollama.com/library/qwen3)：本機翻譯
- [OpenCC](https://github.com/yichen0831/opencc-python)：簡轉繁（台灣用語）

各模型與工具的授權以其原專案頁面為準。

## 授權

本專案程式碼以 [MIT License](LICENSE) 釋出。
