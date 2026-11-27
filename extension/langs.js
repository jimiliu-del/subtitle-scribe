// langs.js：共用設定（設定視窗 popup 和網頁裡的 content.js 都會用到）

// 可選的翻譯語言：local = Chrome 內建翻譯用的代碼，google = Google 翻譯用的代碼
// ai = 告訴 AI 要翻成什麼（英文描述）；aiLang = Chrome 內建 AI 的輸出語言代碼
const LANGS = {
  "zh-Hant": { label: "繁體中文", google: "zh-TW", aiLang: "zh",
               ai: "Traditional Chinese as spoken in Taiwan (use everyday Taiwanese Mandarin wording and Traditional characters only)" },
  "zh":      { label: "簡體中文", google: "zh-CN", aiLang: "zh", ai: "Simplified Chinese (Mainland China colloquial)" },
  "ja":      { label: "日文",     google: "ja", aiLang: "ja", ai: "Japanese (natural spoken style)" },
  "ko":      { label: "韓文",     google: "ko", aiLang: "ko", ai: "Korean (natural spoken style)" },
  "vi":      { label: "越南文",   google: "vi", aiLang: "vi", ai: "Vietnamese (natural spoken style)" },
  "th":      { label: "泰文",     google: "th", aiLang: "th", ai: "Thai (natural spoken style)" },
  "id":      { label: "印尼文",   google: "id", aiLang: "id", ai: "Indonesian (natural spoken style)" }
};

// 影片語言（聽寫用的語言，也是翻譯的「原文」語言）
// asr = 語音辨識用的代碼，tr = Chrome 內建翻譯用的代碼
const SRC_LANGS = {
  "en-US": { label: "英文",     tr: "en" },
  "zh-TW": { label: "中文（台灣）", tr: "zh-Hant" },
  "ja-JP": { label: "日文",     tr: "ja" },
  "ko-KR": { label: "韓文",     tr: "ko" },
  "vi-VN": { label: "越南文",   tr: "vi" },
  "th-TH": { label: "泰文",     tr: "th" },
  "id-ID": { label: "印尼文",   tr: "id" },
  "es-ES": { label: "西班牙文", tr: "es" },
  "pt-BR": { label: "葡萄牙文（巴西）", tr: "pt" }
};

// 預設值（第一次安裝、或還沒改過設定時用這些）
const DEFAULTS = {
  enabled: true,       // 總開關
  srcLang: "en-US",    // 影片講什麼語言
  target: "zh-Hant",   // 翻譯成哪種語言
  aiTranslate: true,   // 口語 AI 翻譯（Chrome 內建 AI，會看上下文、懂俚語）
  showPanel: true,     // 右側面板
  showOverlay: true,   // 影片上的翻譯字幕
  overlayPos: "top",   // top = 影片上方；bottom = 影片下方（英文字幕上面）
  fontSize: 26         // 影片上翻譯字幕的字級（px）
};
