// content.js：會被「塞進」YouTube 網頁裡執行的程式
// 流程：盯字幕 → 只抓「新出現的字」→ 湊成完整句子 → 翻譯 → 顯示在面板與影片上
// 翻譯引擎：優先用 Chrome 內建翻譯模型（本機、免費、不限次數），不行才用 Google 線上翻譯
// 設定（語言、開關、位置、字級）存在 chrome.storage，設定視窗一改這裡就跟著變
// （LANGS、DEFAULTS 定義在 langs.js）

let settings = { ...DEFAULTS };

// ================= 網站轉接（YouTube／Instagram）=================
// 外掛其他部分只問「現在的影片是哪一支、影片外框在哪、影片編號、影片網址」，
// 各網站怎麼找，集中寫在這裡。之後要支援新網站，只要在這裡加。
const SITE = location.hostname.endsWith("instagram.com") ? "ig" : "yt";

let igPick = { at: 0, v: null };
// IG 一頁有很多支影片：選「正在播、畫面上露出最多」的那支
function pickIgVideo() {
  if (Date.now() - igPick.at < 250 && igPick.v?.isConnected) return igPick.v;
  let best = null, bestScore = 0;
  for (const v of document.querySelectorAll("video")) {
    const r = v.getBoundingClientRect();
    const w = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
    const h = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
    const shown = r.width * r.height ? (w * h) / (r.width * r.height) : 0;
    if (shown < 0.3) continue;
    const score = shown * (v.paused ? 1 : 3);
    if (score > bestScore) { best = v; bestScore = score; }
  }
  igPick = { at: Date.now(), v: best };
  return best;
}

function siteVideo() {
  return SITE === "yt" ? document.querySelector("#movie_player video") : pickIgVideo();
}

function sitePlayerBox(v) {
  if (SITE === "yt") return document.querySelector("#movie_player");
  const box = v?.parentElement;
  if (box && getComputedStyle(box).position === "static") box.style.position = "relative";
  return box;
}

// 影片編號：YouTube 用網址的 v=；IG 用貼文代碼（/reel/代碼/、/p/代碼/）
function siteMediaId() {
  if (SITE === "yt") {
    try { return new URL(location.href).searchParams.get("v"); } catch (e) { return null; }
  }
  const v = pickIgVideo();
  const art = v?.closest("article");
  const a = art?.querySelector('a[href*="/reel/"], a[href*="/p/"]');
  const m1 = a?.getAttribute("href").match(/\/(?:reel|p)\/([\w-]+)/);
  if (m1) return m1[1];
  const m2 = location.pathname.match(/\/(?:reels?|p)\/([\w-]+)/);
  return v && m2 ? m2[1] : null;
}


// ================= 面板 =================
const panel = document.createElement("div");
panel.id = "cc-scribe-panel";
panel.innerHTML = `
  <div class="cc-head">
    <b>字幕抄寫員</b>
    <button id="cc-pip" title="影片＋雙語字幕跳成浮動小視窗">⧉ 小視窗</button>
    <button id="cc-copy">複製全部</button>
    <button id="cc-clear">清空</button>
    <button id="cc-hide">－</button>
  </div>
  <div id="cc-status">
    <div id="cc-engine">翻譯引擎：檢查中…</div>
    <button id="cc-pre" title="先在本機處理整支影片（下載音訊→精準辨識→口語翻譯），好了自動掛上影片">⚡ 預載</button>
    <button id="cc-asr" title="影片沒有字幕時，讓外掛自己聽影片聲音產生字幕">🎙 聽寫</button>
  </div>
  <div id="cc-asrinfo"></div>
  <div id="cc-aiinfo"></div>
  <div id="cc-preinfo"><div class="cc-bar"><i></i></div><span></span></div>
  <div id="cc-now">
    <div class="cc-en">（打開影片的 CC 字幕後，這裡會出現目前那句）</div>
    <div class="cc-zh"></div>
  </div>
  <div id="cc-log"></div>
`;
document.body.appendChild(panel);

const $ = s => panel.querySelector(s);
const engineBox = $("#cc-engine");
const nowEn = $("#cc-now .cc-en");
const nowZh = $("#cc-now .cc-zh");
const logBox = $("#cc-log");

const overlay = document.createElement("div");
overlay.id = "cc-zh-overlay";
function attachOverlay() {
  const player = sitePlayerBox(getVideo());
  if (player && overlay.parentElement !== player) player.appendChild(overlay);
  if (SITE === "yt") addPlayerButton();
  // 影片拖動進度條（倒回／快轉）時，清掉畫面上的舊字幕、聽寫重新開始
  const v = getVideo();
  if (v && !v._ccSeekHooked) {
    v._ccSeekHooked = true;
    v.addEventListener("seeking", onSeek);
    v.addEventListener("timeupdate", () => pre && renderPre());
    v.addEventListener("seeked", () => pre && renderPre());
  }
  checkVideoChange();
}

function onSeek() {
  if (pre) { renderPre(); return; } // 預載字幕依時間點顯示，倒回／快轉自動對上
  clearTimeout(liveTimer); clearTimeout(pauseTimer);
  liveSeq++; liveVer++;
  pending = []; prevWords = [];
  nowEn.textContent = ""; nowZh.textContent = ""; overlay.textContent = "";
  pipSet("", "");
  if (asrOn) resetRecog();
}

// ================= 套用設定 =================
let settingsReady = false;
function applySettings(next) {
  const langChanged = next.target !== settings.target || next.srcLang !== settings.srcLang;
  const srcChanged = next.srcLang !== settings.srcLang;
  const aiChanged = langChanged || next.aiTranslate !== settings.aiTranslate;
  // 第一次讀設定不算「改位置」，不然每次打開網頁都會清掉你拖好的字幕位置
  const posChanged = settingsReady && next.overlayPos !== settings.overlayPos;
  settingsReady = true;
  settings = next;
  if (posChanged && typeof resetOverlayPos === "function") resetOverlayPos(true);
  if (aiChanged) setupAi();
  if (srcChanged && asrOn) restartAsr();          // 換影片語言 → 聽寫用新語言重來
  if (!settings.enabled && asrOn) stopAsr();      // 總開關關掉 → 停止聽寫
  panel.style.display = settings.enabled && settings.showPanel ? "" : "none";
  overlay.style.display = settings.enabled && settings.showOverlay ? "" : "none";
  overlay.classList.toggle("pos-bottom", settings.overlayPos === "bottom");
  overlay.style.fontSize = settings.fontSize + "px";
  // 影片上已經有翻譯 → 面板只顯示原文（避免重複）
  panel.classList.toggle("cc-orig-only", settings.enabled && settings.showOverlay);
  if (langChanged) setupTranslator();
  if (langChanged && currentVid) { detachPre(); checkCache(); } // 換語言 → 換一份預載字幕
}

chrome.storage.sync.get(DEFAULTS).then(s => {
  settings.target = null; // 確保第一次一定會建立翻譯器
  applySettings(s);
});
chrome.storage.onChanged.addListener(() => {
  chrome.storage.sync.get(DEFAULTS).then(applySettings);
});

// ================= 翻譯引擎 =================
let localTranslator = null;
let engine = "google";
let setupToken = 0;            // 換語言時，讓還沒跑完的舊設定作廢
let pendingClick = null;

function showEngine(t) {
  const label = LANGS[settings.target]?.label || settings.target;
  engineBox.textContent = `翻譯引擎（→${label}）：${t}`;
}

async function setupTranslator() {
  const token = ++setupToken;
  if (localTranslator?.destroy) localTranslator.destroy();
  localTranslator = null;
  engine = "google";
  if (pendingClick) { document.removeEventListener("click", pendingClick, true); pendingClick = null; }

  if (!("Translator" in self)) { showEngine("Google 線上（這個瀏覽器沒有內建翻譯）"); return; }
  if (srcTr() === settings.target) { showEngine("不需翻譯（影片語言和目標語言相同）"); return; }
  const opts = { sourceLanguage: srcTr(), targetLanguage: settings.target };
  let avail;
  try { avail = await Translator.availability(opts); }
  catch (e) { showEngine("Google 線上（內建翻譯不支援此語言）"); return; }
  if (token !== setupToken) return;
  if (avail === "unavailable") { showEngine("Google 線上（內建翻譯不支援此語言）"); return; }

  const create = async () => {
    pendingClick = null;
    try {
      showEngine("Chrome 內建：下載模型中…");
      const t = await Translator.create({
        ...opts,
        monitor(m) {
          m.addEventListener("downloadprogress", e =>
            token === setupToken && showEngine(`Chrome 內建：下載模型 ${Math.round(e.loaded * 100)}%`));
        }
      });
      if (token !== setupToken) { t.destroy?.(); return; }
      localTranslator = t;
      engine = "local";
      showEngine("Chrome 內建（本機，即時）✓");
    } catch (e) {
      if (token === setupToken) showEngine("Google 線上（內建啟動失敗：" + e.message + "）");
    }
  };

  if (avail === "available") { create(); return; }
  // 第一次要下載模型，Chrome 規定要使用者「點一下」才能開始下載
  showEngine("👉 點一下網頁任何地方，開始下載本機翻譯模型（每種語言只需一次）");
  pendingClick = create;
  document.addEventListener("click", create, { once: true, capture: true });
}

function srcTr() { return SRC_LANGS[settings.srcLang]?.tr || "en"; }

async function translate(text) {
  if (srcTr() === settings.target) return text; // 同語言不用翻
  if (engine === "local" && localTranslator) {
    try { return await localTranslator.translate(text); } catch (e) { /* 失敗就改用 Google */ }
  }
  const tl = LANGS[settings.target]?.google || "zh-TW";
  const res = await chrome.runtime.sendMessage({ type: "translate", text, tl });
  if (!res || !res.ok) throw new Error(res ? res.error : "沒有回應");
  return res.zh;
}

// ================= 讀字幕、抓新字 =================
function readCaption() {
  const parts = document.querySelectorAll(".ytp-caption-segment");
  return Array.from(parts).map(p => p.textContent.trim()).join(" ").replace(/\s+/g, " ").trim();
}

const norm = w => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");

// YouTube 字幕會往上捲：比對「上一次畫面的結尾」和「這次畫面的開頭」重疊多少，只取多出來的字
function newWords(prev, cur) {
  const a = prev.map(norm), b = cur.map(norm);
  for (let k = Math.min(a.length, b.length); k > 0; k--) {
    let same = true;
    for (let i = 0; i < k; i++) if (a[a.length - k + i] !== b[i]) { same = false; break; }
    if (same) return cur.slice(k);
  }
  if (a.join(" ").includes(b.join(" "))) return [];
  return cur;
}

let prevWords = [];
let pending = [];
const sentences = []; // { en, zh, row }

function addSentence(en) {
  const row = document.createElement("div");
  row.className = "cc-row";
  row.innerHTML = `<div class="cc-en"></div><div class="cc-zh">…</div>`;
  row.querySelector(".cc-en").textContent = en;
  logBox.appendChild(row);
  logBox.scrollTop = logBox.scrollHeight;
  const s = { en, zh: "", row, idx: sentences.length, liveVer, ai: false };
  sentences.push(s);
  const zhBox = row.querySelector(".cc-zh");

  // 第一步：快速翻譯，馬上顯示
  translate(en)
    .then(zh => { if (!s.ai) { s.zh = zh; zhBox.textContent = zh; } })
    .catch(e => { if (!s.ai) zhBox.textContent = "（翻譯失敗：" + e.message + "）"; });

  // 第二步：口語 AI（看前 3 句上下文）翻好後，替換成 AI 版本
  if (aiReady()) {
    const context = sentences.slice(Math.max(0, s.idx - 3), s.idx).map(x => x.en);
    aiTranslate(en, context, s.idx).then(zh => {
      if (!zh) return;
      s.ai = true; s.zh = zh;
      zhBox.textContent = "✨ " + zh;
      zhBox.classList.add("cc-ai");
      // 這句之後還沒出現新字幕 → 上方、影片上、小視窗也換成 AI 版本
      if (s.liveVer === liveVer) {
        liveSeq++; // 讓還在路上的快速翻譯作廢，不會蓋掉 AI 版本
        nowZh.textContent = zh; overlay.textContent = zh; pipSet(null, zh);
      }
    }).catch(() => { /* AI 失敗就保留快速翻譯 */ });
  }
}

function flushSentences(force = false) {
  let start = 0;
  for (let i = 0; i < pending.length; i++) {
    if (/[.?!。？！]["')\]]?$/.test(pending[i])) {
      addSentence(pending.slice(start, i + 1).join(" "));
      start = i + 1;
    }
  }
  pending = pending.slice(start);
  if (pending.length && (force || pending.length >= 25)) {
    addSentence(pending.join(" "));
    pending = [];
  }
}

// ================= 即時顯示目前那句 =================
let liveTimer = null, pauseTimer = null, liveSeq = 0, liveVer = 0;

function updateLive(screenText) {
  liveVer++;
  nowEn.textContent = screenText;
  pipSet(screenText, null);
  clearTimeout(liveTimer);
  liveTimer = setTimeout(async () => {
    const seq = ++liveSeq;
    try {
      const zh = await translate(screenText);
      if (seq !== liveSeq) return;
      nowZh.textContent = zh;
      overlay.textContent = zh;
      pipSet(null, zh);
    } catch (e) { /* 即時那行失敗就算了，紀錄裡會重試 */ }
  }, engine === "local" ? 150 : 500);
}

function onChange() {
  if (!settings.enabled) return; // 總開關關掉：什麼都不做
  attachOverlay();
  const text = readCaption();
  if (!text) return;
  lastCaptionAt = Date.now();
  if (asrOn || pre) return;      // 聽寫中或已掛預載字幕：不讀 YouTube 字幕，避免重複
  const cur = text.split(" ");
  if (cur.join(" ") === prevWords.join(" ")) return;

  pending.push(...newWords(prevWords, cur));
  prevWords = cur;
  flushSentences();
  updateLive(text);

  clearTimeout(pauseTimer);
  pauseTimer = setTimeout(() => flushSentences(true), 2000);
}

new MutationObserver(onChange).observe(document.body, {
  childList: true, subtree: true, characterData: true
});

// ================= 按鈕 =================
const copyBtn = $("#cc-copy");
copyBtn.onclick = () => {
  const out = sentences.map(s => s.en + "\n" + (s.zh || "")).join("\n\n");
  navigator.clipboard.writeText(out);
  copyBtn.textContent = "已複製 ✓";
  setTimeout(() => (copyBtn.textContent = "複製全部"), 1500);
};
$("#cc-clear").onclick = () => {
  sentences.length = 0; pending = []; prevWords = [];
  logBox.innerHTML = ""; nowEn.textContent = ""; nowZh.textContent = ""; overlay.textContent = "";
  pipSet("", "");
};
$("#cc-hide").onclick = () => panel.classList.toggle("cc-min");
$("#cc-pip").onclick = togglePip;

// ================= 子母畫面（第 4 階段）=================
// 原理：Chrome 的「文件子母畫面」可以開一個永遠浮在最上層的小視窗，裡面放任何網頁內容。
// 我們把 YouTube 的 <video> 搬進小視窗，再在影片下方疊兩行字幕（原文＋翻譯）。
// YouTube 本身照常在原分頁產生英文字幕，我們繼續在原分頁讀字幕、翻譯，再把結果寫進小視窗。
// 小視窗關掉時，把影片搬回原本的位置。

let pipWin = null;
let pipEn = null, pipZh = null;
let videoHome = null;       // 影片原本位置的記號，關閉時搬回這裡
let videoOldStyle = "";

function pipSet(en, zh) {
  if (!pipWin) return;
  if (en !== null) pipEn.textContent = en;
  if (zh !== null) pipZh.textContent = zh;
}

async function togglePip() {
  if (pipWin) { pipWin.close(); return; }
  if (!("documentPictureInPicture" in window)) {
    alert("這個瀏覽器不支援文件子母畫面（需要 Chrome 116 以上）。");
    return;
  }
  const video = siteVideo();
  if (!video) { alert("找不到影片，請在 YouTube 影片頁使用。"); return; }

  pipWin = await documentPictureInPicture.requestWindow({ width: 640, height: 400 });
  const doc = pipWin.document;
  doc.title = "字幕抄寫員";

  const style = doc.createElement("style");
  style.textContent = `
    html, body { margin: 0; height: 100%; background: #000; overflow: hidden;
                 font-family: -apple-system, "PingFang TC", sans-serif; }
    video { position: absolute !important; inset: 0 !important; left: 0 !important; top: 0 !important;
            width: 100% !important; height: 100% !important; object-fit: contain; cursor: pointer; }
    #subs { position: absolute; left: 0; right: 0; bottom: 4%; text-align: center;
            pointer-events: none; padding: 0 4%; }
    #subs div { display: inline-block; max-width: 100%; background: rgba(0,0,0,.7);
                border-radius: 6px; padding: 2px 10px; margin-top: 4px; }
    #subs div:empty { display: none; }
    #en { color: #fff;    font-size: clamp(13px, 3.6vw, 26px); }
    #zh { color: #ffd54f; font-size: clamp(16px, 4.6vw, 34px); font-weight: 600; }
    #hint { position: absolute; top: 8px; left: 10px; color: #fff; font-size: 12px;
            background: rgba(0,0,0,.6); padding: 2px 8px; border-radius: 4px;
            opacity: 0; transition: opacity .3s; }
    body:hover #hint { opacity: 1; }
  `;
  doc.head.appendChild(style);

  // 記住影片原本的位置，再搬進小視窗
  videoHome = document.createComment("cc-video-home");
  video.parentNode.insertBefore(videoHome, video);
  videoOldStyle = video.getAttribute("style") || "";
  doc.body.appendChild(video);

  const subs = doc.createElement("div");
  subs.id = "subs";
  subs.innerHTML = `<div id="en"></div><br><div id="zh"></div>`;
  doc.body.appendChild(subs);
  pipEn = doc.getElementById("en");
  pipZh = doc.getElementById("zh");
  pipEn.textContent = nowEn.textContent;
  pipZh.textContent = nowZh.textContent;

  const hint = doc.createElement("div");
  hint.id = "hint";
  hint.textContent = "點影片：播放／暫停　← →：倒退／快轉 5 秒";
  doc.body.appendChild(hint);

  // 小視窗裡的操作
  video.addEventListener("click", pipClick);
  doc.addEventListener("keydown", pipKey);

  $("#cc-pip").textContent = "⧉ 收回";
  setPipButtonState(true);

  // 小視窗被關掉（按 X 或 togglePip）→ 影片搬回原位
  pipWin.addEventListener("pagehide", () => {
    video.removeEventListener("click", pipClick);
    if (videoHome && videoHome.parentNode) {
      videoHome.parentNode.insertBefore(video, videoHome);
      videoHome.remove();
    }
    video.setAttribute("style", videoOldStyle);
    window.dispatchEvent(new Event("resize")); // 讓 YouTube 重新排版影片大小
    pipWin = null; pipEn = null; pipZh = null; videoHome = null;
    $("#cc-pip").textContent = "⧉ 小視窗";
    setPipButtonState(false);
  });
}

function pipClick(e) {
  const v = e.currentTarget;
  v.paused ? v.play() : v.pause();
}
function pipKey(e) {
  const v = pipWin?.document.querySelector("video");
  if (!v) return;
  if (e.key === " ") { e.preventDefault(); v.paused ? v.play() : v.pause(); }
  if (e.key === "ArrowLeft") v.currentTime -= 5;
  if (e.key === "ArrowRight") v.currentTime += 5;
}

// YouTube 播放列右下角也放一個按鈕（面板收起來時也能開小視窗）
// 圖示：參考 Apple SF Symbols「pip.enter」的線條風格（大框＋右下小框＋指向小框的箭頭）
const PIP_ICON = `
<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor"
     stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <rect x="2.5" y="4.5" width="19" height="15" rx="3.5"/>
  <rect x="12.5" y="12" width="6.5" height="5" rx="1.4" fill="currentColor" stroke="none"/>
  <path d="M6.5 8.5 L10.5 12.5"/>
  <path d="M10.5 9.3 V12.5 H7.3"/>
</svg>`;

function addPlayerButton() {
  const bar = document.querySelector("#movie_player .ytp-right-controls");
  if (!bar || bar.querySelector(".cc-pip-btn")) return;
  const btn = document.createElement("button");
  btn.className = "cc-pip-btn" + (pipWin ? " cc-on" : "");
  btn.title = "雙語字幕小視窗（字幕抄寫員）";
  btn.setAttribute("aria-label", btn.title);
  btn.innerHTML = PIP_ICON;
  btn.onclick = togglePip;
  bar.prepend(btn);
  requestAnimationFrame(alignPlayerButton);
}

// 讓按鈕跟旁邊 YouTube 按鈕的「中線」對齊（YouTube 改版、全螢幕時都重新對一次）
function alignPlayerButton() {
  const btn = document.querySelector(".cc-pip-btn");
  if (!btn) return;
  const ref = btn.parentElement.querySelector("button:not(.cc-pip-btn)");
  if (!ref || !ref.offsetHeight) return;
  btn.style.marginTop = "0px";
  const r = ref.getBoundingClientRect(), b = btn.getBoundingClientRect();
  const diff = (r.top + r.height / 2) - (b.top + b.height / 2);
  btn.style.marginTop = Math.round(diff) + "px";
}
window.addEventListener("resize", () => requestAnimationFrame(alignPlayerButton));
document.addEventListener("fullscreenchange", () => setTimeout(alignPlayerButton, 300));

function setPipButtonState(on) {
  document.querySelector(".cc-pip-btn")?.classList.toggle("cc-on", on);
}

// ================= 聽寫（第 5 階段）=================
// 影片沒有字幕時：把 YouTube 影片的「聲音」接到 Chrome 內建語音辨識，
// 聽出來的文字丟進和字幕一樣的流程（面板、翻譯、影片上的字、小視窗）。
// 優先用「本機」語音模型（不上傳聲音）；不支援就用 Google 雲端辨識。

let asrOn = false;
let recog = null;
let asrTrack = null;
let lastCaptionAt = 0;
const asrBtn = $("#cc-asr");
const asrInfo = $("#cc-asrinfo");

function showAsr(t) { asrInfo.textContent = t ? "🎙 " + t : ""; }

function getVideo() {
  return pipWin?.document.querySelector("video") || siteVideo();
}

// 問 Chrome：這個語言能不能在本機辨識？需要的話下載模型
// （這個功能較新，不同版本的 Chrome 名稱不同，兩種都試）
async function tryLocalAsr(SR, lang) {
  try {
    if (SR.available && SR.install) {
      const st = await SR.available({ langs: [lang], processLocally: true });
      if (st === "available") return true;
      if (st === "downloadable" || st === "downloading") {
        showAsr("下載本機語音模型中…（第一次較久）");
        return await SR.install({ langs: [lang], processLocally: true });
      }
      return false;
    }
    if (SR.availableOnDevice && SR.installOnDevice) {
      const st = await SR.availableOnDevice(lang);
      if (st === "available") return true;
      if (st === "downloadable" || st === "downloading") {
        showAsr("下載本機語音模型中…（第一次較久）");
        return await SR.installOnDevice(lang);
      }
    }
  } catch (e) { /* 不支援就用雲端 */ }
  return false;
}

async function startAsr() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { showAsr("這個瀏覽器沒有語音辨識功能"); return; }

  const video = getVideo();
  if (!video) { showAsr("找不到影片"); return; }
  if (video.paused) { showAsr("請先按播放，再按聽寫"); return; }

  // 1) 取出影片的聲音
  try {
    const stream = video.captureStream ? video.captureStream() : null;
    asrTrack = stream?.getAudioTracks()[0] || null;
  } catch (e) { asrTrack = null; }
  if (!asrTrack) { showAsr("抓不到影片聲音（瀏覽器不允許擷取這支影片的聲音）"); return; }

  // 2) 建立語音辨識
  recog = new SR();
  recog.lang = settings.srcLang;
  recog.continuous = true;      // 持續聽
  recog.interimResults = true;  // 邊聽邊出字（還沒定案的也先顯示）

  let mode = "雲端";
  if ("processLocally" in recog && await tryLocalAsr(SR, settings.srcLang)) {
    recog.processLocally = true;
    mode = "本機";
  }

  // 3) 收到辨識結果 → 定案的句子存進紀錄，沒定案的只更新「目前這句」
  recog.onresult = onAsrResult;
  recog.onerror = e => {
    const why = {
      "not-allowed": "瀏覽器不允許（可能要在網址列左邊允許權限）",
      "audio-capture": "抓不到聲音",
      "network": "連不到雲端辨識服務",
      "language-not-supported": "不支援這個語言",
      "no-speech": null // 一段時間沒聲音，會自動重新開始，不用顯示
    }[e.error];
    if (why !== null) showAsr("錯誤：" + (why || e.error));
  };
  // 辨識會不定時自己結束（例如靜音太久），聽寫開著就自動接上
  recog.onend = () => {
    if (!asrOn) return;
    setTimeout(() => { if (asrOn) beginRecog(); }, 300);
  };

  asrOn = true;
  pending = []; prevWords = [];
  asrBtn.classList.add("cc-on");
  asrBtn.textContent = "■ 停止";
  showAsr(`聽寫中（${SRC_LANGS[settings.srcLang]?.label}，${mode}辨識）`);
  beginRecog();
}

// ---- 把辨識結果切成短句 ----
// 本機辨識遇到音樂、沒停頓時，會一直不「定案」，字越積越長。
// 所以自己切：碰到標點、或累積超過 16 個字就切一句；停頓 1.2 秒也切。
// asrDone 記錄每段結果「已經切出去幾個字」，畫面上只顯示還沒切的部分。
let asrDone = new Map();
let asrLast = { idx: -1, words: [] };
let asrPauseTimer = null;
const ASR_MAX = 16;

function commitAsr(idx, words, upto) {
  const done = asrDone.get(idx) || 0;
  if (upto <= done) return;
  addSentence(words.slice(done, upto).join(" "));
  asrDone.set(idx, upto);
}

function onAsrResult(e) {
  for (let i = e.resultIndex; i < e.results.length; i++) {
    const r = e.results[i];
    const words = r[0].transcript.trim().split(/\s+/).filter(Boolean);
    let done = asrDone.get(i) || 0;
    if (done > words.length) { done = words.length; asrDone.set(i, done); } // 辨識器改寫了前面的字

    if (r.isFinal) {
      commitAsr(i, words, words.length);
      if (words.length > done) updateLive(words.slice(done).join(" "));
      continue;
    }
    // 還沒定案：太長就先切掉前面一段（優先切在標點後）
    while (words.length - done > ASR_MAX) {
      let cut = -1;
      for (let k = done + 5; k < done + ASR_MAX; k++) if (/[.?!,]$/.test(words[k])) cut = k;
      if (cut < 0) cut = done + ASR_MAX - 4;
      commitAsr(i, words, cut + 1);
      done = cut + 1;
    }
    const rest = words.slice(done);
    if (rest.length) updateLive(rest.join(" "));
    asrLast = { idx: i, words };
    clearTimeout(asrPauseTimer);
    asrPauseTimer = setTimeout(() => commitAsr(asrLast.idx, asrLast.words, asrLast.words.length), 1200);
  }
}

// 倒回／快轉時：丟掉舊的辨識，重新開始聽
function resetRecog() {
  clearTimeout(asrPauseTimer);
  asrDone = new Map();
  asrLast = { idx: -1, words: [] };
  try { recog?.abort(); } catch (e) {} // abort 後 onend 會自動重新開始
}

function beginRecog() {
  asrDone = new Map();
  asrLast = { idx: -1, words: [] };
  try {
    // 新版 Chrome：start() 可以直接吃一條聲音（影片的聲音），不用麥克風
    recog.start(asrTrack);
  } catch (e) {
    if (String(e.message).includes("already")) return;
    showAsr("錯誤：這個版本的 Chrome 不支援直接聽影片聲音（" + e.message + "）");
    stopAsr(true);
  }
}

function stopAsr(keepMsg) {
  asrOn = false;
  clearTimeout(asrPauseTimer);
  try { recog?.stop(); } catch (e) {}
  recog = null;
  asrTrack?.stop?.();
  asrTrack = null;
  asrBtn.classList.remove("cc-on");
  asrBtn.textContent = "🎙 聽寫";
  if (!keepMsg) showAsr("");
  flushSentences(true);
}

function restartAsr() { stopAsr(); startAsr(); }

asrBtn.onclick = () => (asrOn ? stopAsr() : startAsr());

// 自動提示：影片播放超過 8 秒都沒看到 YouTube 字幕 → 讓聽寫按鈕閃一下提醒
setInterval(() => {
  const v = getVideo();
  const noCaptions = v && !v.paused && v.currentTime > 8 && Date.now() - lastCaptionAt > 8000;
  asrBtn.classList.toggle("cc-pulse", !!(noCaptions && !asrOn && !pre && settings.enabled));
}, 2000);

// ================= 口語 AI 翻譯（Chrome 內建 AI：Gemini Nano，本機執行）=================
// 一般翻譯是逐句直翻，不懂俚語、不看上下文。這裡把「前幾句＋這一句」交給 AI，
// 請它翻成自然口語、俚語照語氣翻，並依上下文修正聽寫聽錯的字。
// AI 比較慢，所以先顯示快速翻譯，AI 翻好再替換（前面標 ✨）。

let aiBase = null;           // 已設定好角色說明的 AI 對話，每句複製一份來用
let aiToken = 0;
let aiPendingClick = null;
let aiQueue = Promise.resolve();
const aiInfo = $("#cc-aiinfo");

function showAi(t) { aiInfo.textContent = t ? "✨ " + t : ""; }
function aiReady() { return !!aiBase && settings.aiTranslate && srcTr() !== settings.target; }

function aiSystemPrompt() {
  const target = LANGS[settings.target]?.ai || settings.target;
  return [
    "You are a professional subtitle translator for films, TV and online videos.",
    `Translate the line marked CURRENT into ${target}.`,
    "Rules:",
    "- Make it sound like natural spoken dialogue a native viewer would actually say, not a literal word-by-word translation.",
    "- Translate slang, idioms and profanity by meaning, keeping the same tone and rudeness. Do not soften, censor or explain.",
    "- The source comes from automatic speech recognition and may contain mis-heard words. Use the context to infer what was really said (for example, \"got my herd dead my nails dead\" means \"got my hair did, my nails did\", i.e. had my hair and nails done).",
    "- Use the PREVIOUS lines only as context; do not translate them.",
    "- Output only the translation of CURRENT on a single line: no quotes, no notes, no original text."
  ].join("\n");
}

async function setupAi() {
  const token = ++aiToken;
  try { aiBase?.destroy?.(); } catch (e) {}
  aiBase = null;
  if (aiPendingClick) { document.removeEventListener("click", aiPendingClick, true); aiPendingClick = null; }

  if (!settings.aiTranslate || srcTr() === settings.target) { showAi(""); return; }
  if (!("LanguageModel" in self)) { showAi("口語 AI：這個瀏覽器沒有內建 AI，先用快速翻譯"); return; }

  const outLang = LANGS[settings.target]?.aiLang || "en";
  const inLang = srcTr().split("-")[0];
  let opts = {
    expectedInputs: [{ type: "text", languages: [inLang] }],
    expectedOutputs: [{ type: "text", languages: [outLang] }]
  };
  let note = "";
  let avail;
  try { avail = await LanguageModel.availability(opts); } catch (e) { avail = "unavailable"; }
  if (avail === "unavailable") {
    // 官方沒列這個輸出語言 → 不指定語言再試一次（多半還是能翻，但品質較不保證）
    opts = {};
    note = "（Chrome 官方未支援此語言輸出，品質可能不穩）";
    try { avail = await LanguageModel.availability(); } catch (e) { avail = "unavailable"; }
  }
  if (token !== aiToken) return;
  if (avail === "unavailable") { showAi("口語 AI：這台電腦不支援 Chrome 內建 AI，先用快速翻譯"); return; }

  const create = async () => {
    aiPendingClick = null;
    try {
      showAi("口語 AI：準備模型中…");
      const m = await LanguageModel.create({
        ...opts,
        initialPrompts: [{ role: "system", content: aiSystemPrompt() }],
        monitor(mon) {
          mon.addEventListener("downloadprogress", e =>
            token === aiToken && showAi(`口語 AI：下載模型 ${Math.round(e.loaded * 100)}%（檔案好幾 GB，只需一次）`));
        }
      });
      if (token !== aiToken) { m.destroy?.(); return; }
      aiBase = m;
      showAi("口語 AI 已啟用（本機）" + note);
    } catch (e) {
      if (token === aiToken) showAi("口語 AI 啟動失敗（" + e.message + "），先用快速翻譯");
    }
  };

  if (avail === "available") { create(); return; }
  // 第一次要下載模型，Chrome 規定要使用者「點一下」才能開始
  showAi("👉 點一下網頁任何地方，開始下載口語 AI 模型（好幾 GB，只需一次）");
  aiPendingClick = create;
  document.addEventListener("click", create, { once: true, capture: true });
}

// 一次翻一句（排隊）；如果講話太快、排太多，跳過太舊的句子（保留快速翻譯）
function aiTranslate(en, context, idx) {
  const job = aiQueue.then(async () => {
    if (!aiReady()) return null;
    if (sentences.length - 1 - idx > 4) return null;
    const session = await aiBase.clone();
    try {
      const prompt = (context.length ? "PREVIOUS:\n" + context.join("\n") + "\n\n" : "") + "CURRENT:\n" + en;
      return cleanAi(await session.prompt(prompt));
    } finally {
      session.destroy?.();
    }
  });
  aiQueue = job.catch(() => {});
  return job;
}

// 清掉 AI 偶爾多加的標籤、引號、說明
function cleanAi(t) {
  const line = String(t || "").split("\n").map(x => x.trim())
    .find(x => x && !/^(PREVIOUS|CURRENT)\s*[:：]?$/i.test(x)) || "";
  return line
    .replace(/^(CURRENT|Translation|翻譯|譯文)\s*[:：]\s*/i, "")
    .replace(/^["“「『]+|["”」』]+$/g, "")
    .trim();
}

// ================= 面板可以拖拉 =================
// 按住標題列拖動；位置記在這台電腦（chrome.storage.local），下次打開還在原處
(function makeDraggable() {
  const head = panel.querySelector(".cc-head");
  head.style.cursor = "grab";
  let start = null;

  function place(left, top) {
    const w = panel.offsetWidth, h = panel.offsetHeight;
    left = Math.min(Math.max(8, left), window.innerWidth - w - 8);
    top = Math.min(Math.max(8, top), window.innerHeight - Math.min(h, 60) - 8);
    panel.style.left = left + "px";
    panel.style.top = top + "px";
    panel.style.right = "auto";
  }

  head.addEventListener("pointerdown", e => {
    if (e.target.closest("button")) return; // 按到按鈕就不是拖拉
    const r = panel.getBoundingClientRect();
    start = { x: e.clientX, y: e.clientY, left: r.left, top: r.top };
    head.setPointerCapture(e.pointerId);
    head.style.cursor = "grabbing";
    panel.classList.add("cc-dragging");
    e.preventDefault();
  });
  head.addEventListener("pointermove", e => {
    if (!start) return;
    place(start.left + e.clientX - start.x, start.top + e.clientY - start.y);
  });
  head.addEventListener("pointerup", () => {
    if (!start) return;
    start = null;
    head.style.cursor = "grab";
    panel.classList.remove("cc-dragging");
    const r = panel.getBoundingClientRect();
    try { chrome.storage.local.set({ panelPos: { left: r.left, top: r.top } }); } catch (e) {}
  });

  // 載入上次的位置
  try {
    chrome.storage.local.get("panelPos").then(({ panelPos }) => {
      if (panelPos) place(panelPos.left, panelPos.top);
    });
  } catch (e) {}
  // 視窗縮小時，別讓面板跑到畫面外
  window.addEventListener("resize", () => {
    if (panel.style.left) place(parseFloat(panel.style.left), parseFloat(panel.style.top));
  });
})();

// ================= 預載翻譯（第 6 階段）=================
// 按「⚡ 預載」→ 背景程式連到本機預載程式（helper/preload_host.py）：
//   下載音訊 → Whisper 精準辨識（附時間點）→ qwen3 看整段上下文口語翻譯
// 完成後：跳通知、把整支影片的字幕依時間點掛上影片；倒回、快轉都對得上。
// 處理過的影片會存快取，下次打開同一支影片自動掛上。

let pre = null;            // { segments:[{s,e,en,zh}], rows:[...] }
let preIdx = -1;
let currentVid = null;
let preRunning = false;
const preBtn = $("#cc-pre");
const preInfo = $("#cc-preinfo");
const preBar = preInfo.querySelector("i");
const preText = preInfo.querySelector("span");
const PRE_TITLE = preBtn.title;

function videoIdNow() {
  return siteMediaId();
}

function fmt(sec) {
  sec = Math.floor(sec);
  return Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2, "0");
}

function showPre(text, pct) {
  preInfo.classList.toggle("on", !!text);
  preText.textContent = text || "";
  preBar.parentElement.style.display = pct == null ? "none" : "";
  if (pct != null) preBar.style.width = Math.max(2, pct) + "%";
}

function preMsg(cmd) {
  return {
    // 只送「網站＋影片代碼＋語言代碼」；網址和翻譯指示由本機程式自己組，不信任外部傳入的內容
    cmd, site: SITE, videoId: currentVid,
    src: settings.srcLang, target: settings.target,
    sameLang: srcTr() === settings.target,
    title: document.title.replace(/^\(\d+\)\s*/, "").replace(/ - YouTube$/, "")
  };
}

function openPort(onMsg) {
  const port = chrome.runtime.connect({ name: "preload" });
  port.onMessage.addListener(onMsg);
  return port;
}

// 換影片（YouTube 換影片不會重新整理網頁）→ 卸下舊字幕、查新影片有沒有快取
function checkVideoChange() {
  const vid = videoIdNow();
  if (vid === currentVid) return;
  const wasAsr = asrOn;
  currentVid = vid;
  if (wasAsr) stopAsr();
  detachPre();
  preRunning = false;
  preBtn.classList.remove("cc-busy");
  preBtn.textContent = "⚡ 預載";
  showPre("");
  if (vid) checkCache();
  if (wasAsr && vid) setTimeout(startAsr, 300); // IG 滑到下一支：自動改聽新影片
}

function checkCache() {
  const vid = currentVid;
  if (!vid) return;
  try {
    const port = openPort(m => {
      if (vid === currentVid && m.type === "done" && !pre) attachPre(m, true);
      port.disconnect();
    });
    port.postMessage(preMsg("get"));
  } catch (e) { /* 外掛剛重載時會失敗，忽略 */ }
}

// 進度：三個階段合成一條進度條（下載 0–10%、辨識 10–60%、翻譯 60–100%）
const STAGES = { download: ["下載音訊", 0, 10], asr: ["精準辨識", 10, 60], translate: ["口語翻譯", 60, 100] };

function startPre() {
  if (!currentVid) { showPre("⚠️ 請在 YouTube 影片頁使用"); return; }
  if (pre) { // 已掛上 → 這顆按鈕變成「卸下」
    detachPre();
    showPre("已卸下預載字幕，回到即時模式");
    setTimeout(() => !pre && !preRunning && showPre(""), 2500);
    return;
  }
  if (preRunning) return;
  preRunning = true;
  preBtn.textContent = "⏳ 處理中";
  preBtn.classList.add("cc-busy");
  showPre("⚡ 連接本機預載程式…", 0);
  const vid = currentVid;
  let port;
  try {
    port = openPort(m => {
      if (vid !== currentVid) return;
      if (m.type === "progress") {
        const [name, a, b] = STAGES[m.stage] || [m.msg, 0, 100];
        const pct = a + (b - a) * m.pct / 100;
        showPre(`⚡ ${m.msg && m.msg.includes("重試") ? m.msg : name + "中…"} ${Math.round(pct)}%`, pct);
      } else if (m.type === "done") {
        preRunning = false;
        preBtn.classList.remove("cc-busy");
        attachPre(m, m.cached);
        port.disconnect();
      } else if (m.type === "error") {
        preRunning = false;
        preBtn.classList.remove("cc-busy");
        preBtn.textContent = "⚡ 預載";
        showPre("⚠️ " + m.msg);
        port.disconnect();
      }
    });
    port.postMessage(preMsg("preload"));
  } catch (e) {
    preRunning = false;
    preBtn.classList.remove("cc-busy");
    preBtn.textContent = "⚡ 預載";
    showPre("⚠️ 外掛剛更新過，請重新整理這個網頁（⌘R）");
  }
}
preBtn.onclick = startPre;

function attachPre(m, fromCache) {
  if (asrOn) stopAsr();
  pre = { segments: m.segments || [], rows: [] };
  preIdx = -1;
  panel.classList.add("cc-pre-on"); // 收起用不到的狀態列（翻譯引擎、口語 AI、聽寫）
  preBtn.textContent = "✕ 卸下";
  preBtn.title = "卸下預載字幕，回到即時模式";

  // 紀錄區換成整支影片的字幕清單：點一句就跳到那個時間
  logBox.innerHTML = "";
  pre.rows = pre.segments.map(s => {
    const row = document.createElement("div");
    row.className = "cc-row cc-seg";
    row.innerHTML = `<div class="cc-en"><b class="cc-ts"></b><span></span></div><div class="cc-zh"></div>`;
    row.querySelector(".cc-ts").textContent = fmt(s.s);
    row.querySelector(".cc-en span").textContent = s.en;
    row.querySelector(".cc-zh").textContent = s.zh || "";
    row.onclick = () => { const v = getVideo(); if (v) v.currentTime = s.s + 0.01; };
    logBox.appendChild(row);
    return row;
  });
  showPre(fromCache
    ? `✅ 已掛上預載字幕（之前處理過，共 ${pre.segments.length} 句）`
    : `✅ 預載完成，已掛上影片（${pre.segments.length} 句，花了 ${m.seconds} 秒）`);
  if (!fromCache) toast("✅ 預載翻譯完成，字幕已掛上影片");
  renderPre();
}

function detachPre() {
  if (!pre) return;
  pre = null;
  preIdx = -1;
  panel.classList.remove("cc-pre-on");
  logBox.innerHTML = "";
  sentences.length = 0;
  nowEn.textContent = ""; nowZh.textContent = ""; overlay.textContent = "";
  pipSet("", "");
  preBtn.textContent = "⚡ 預載";
  preBtn.title = PRE_TITLE;
}

// 找出現在時間點對應的那一句（二分搜尋）
function findSeg(t) {
  const a = pre.segments;
  let lo = 0, hi = a.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid].s <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans >= 0 && t <= a[ans].e + 0.4 ? ans : -1;
}

function renderPre() {
  const v = getVideo();
  if (!v || !pre) return;
  const i = findSeg(v.currentTime);
  if (i === preIdx) return;
  if (preIdx >= 0) pre.rows[preIdx]?.classList.remove("cc-cur");
  preIdx = i;
  const s = i >= 0 ? pre.segments[i] : null;
  nowEn.textContent = s ? s.en : "";
  nowZh.textContent = s ? s.zh : "";
  overlay.textContent = s ? s.zh : "";
  pipSet(s ? s.en : "", s ? s.zh : "");
  if (s) {
    const row = pre.rows[i];
    row.classList.add("cc-cur");
    if (!logBox.matches(":hover")) { // 滑鼠在清單上時不自動捲，方便你瀏覽
      const top = row.offsetTop - logBox.offsetTop - logBox.clientHeight / 2 + row.offsetHeight / 2;
      logBox.scrollTo({ top, behavior: "smooth" });
    }
  }
}

// 頁面上方的提示泡泡
function toast(text) {
  const t = document.createElement("div");
  t.className = "cc-toast";
  t.textContent = text;
  document.body.appendChild(t);
  requestAnimationFrame(() => t.classList.add("show"));
  setTimeout(() => { t.classList.remove("show"); setTimeout(() => t.remove(), 400); }, 4000);
}

// 複製全部：預載模式下複製整支影片的雙語字幕（附時間）
const _copyLive = copyBtn.onclick;
copyBtn.onclick = () => {
  if (!pre) return _copyLive();
  const out = pre.segments.map(s => `[${fmt(s.s)}] ${s.en}\n${s.zh || ""}`).join("\n\n");
  navigator.clipboard.writeText(out);
  copyBtn.textContent = "已複製 ✓";
  setTimeout(() => (copyBtn.textContent = "複製全部"), 1500);
};
// 已掛預載字幕時按聽寫 → 先卸下
const _asrClick = asrBtn.onclick;
asrBtn.onclick = () => { if (pre) detachPre(); _asrClick(); };

// IG：影片開始播放（例如滑到下一支）時，馬上把字幕框移到那支影片上
if (SITE === "ig") {
  document.addEventListener("play", () => { igPick.at = 0; attachOverlay(); }, true);
  window.addEventListener("scroll", () => { clearTimeout(window._ccScrollT); window._ccScrollT = setTimeout(() => { igPick.at = 0; attachOverlay(); }, 200); }, { passive: true });
}

// ================= 影片上的字幕可以拖動 =================
// 按住字幕拖到想要的位置（以影片外框的百分比記錄，影片放大縮小也對得上）；
// YouTube、Instagram 各記各的位置。雙擊字幕回到預設位置。
const OV_KEY = "overlayPos_" + SITE;
let overlayCustom = null; // { x: 水平中心 %, y: 上緣 % }

function applyOverlayPos() {
  if (overlayCustom) {
    overlay.style.left = overlayCustom.x + "%";
    overlay.style.top = overlayCustom.y + "%";
    overlay.style.bottom = "auto";
  } else {
    overlay.style.left = overlay.style.top = overlay.style.bottom = "";
  }
}

function resetOverlayPos(silent) {
  overlayCustom = null;
  applyOverlayPos();
  try { chrome.storage.local.remove(OV_KEY); } catch (e) {}
  if (!silent) toast("字幕已回到預設位置");
}

try {
  chrome.storage.local.get(OV_KEY).then(r => { overlayCustom = r[OV_KEY] || null; applyOverlayPos(); });
} catch (e) {}

// 做法：在整個網頁最外層「搶先」攔截按下的動作——只要按在字幕範圍內，就由我們接手，
// 不讓 IG／YouTube 收到（IG 在影片上蓋了一層透明的點擊層，字幕本身收不到滑鼠）。
(function makeOverlayDraggable() {
  let start = null, swallow = false, swallowTimer = 0, lastClick = 0;
  overlay.title = "拖動可移動字幕位置；雙擊回到預設位置";
  const hit = e => {
    if (!overlay.parentElement || !overlay.textContent || overlay.style.display === "none") return false;
    const r = overlay.getBoundingClientRect();
    return r.width > 0 && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  };
  const block = e => { e.stopImmediatePropagation(); e.stopPropagation(); e.preventDefault(); };
  window.addEventListener("pointerdown", e => {
    if (e.button !== 0 || !hit(e)) return;
    block(e);
    const box = overlay.parentElement.getBoundingClientRect(), r = overlay.getBoundingClientRect();
    start = { x: e.clientX, y: e.clientY, cx: r.left + r.width / 2 - box.left, ty: r.top - box.top, box, moved: false };
    swallow = true; clearTimeout(swallowTimer);
    overlay.classList.add("cc-dragging");
  }, true);
  window.addEventListener("pointermove", e => {
    if (!start) return;
    block(e);
    const { box } = start;
    if (Math.abs(e.clientX - start.x) + Math.abs(e.clientY - start.y) > 3) start.moved = true;
    const half = overlay.offsetWidth / 2;
    const cx = Math.min(Math.max(start.cx + e.clientX - start.x, half), box.width - half);
    const ty = Math.min(Math.max(start.ty + e.clientY - start.y, 0), box.height - overlay.offsetHeight);
    overlayCustom = { x: +(cx / box.width * 100).toFixed(2), y: +(ty / box.height * 100).toFixed(2) };
    applyOverlayPos();
  }, true);
  const end = e => {
    if (!start) return;
    block(e);
    const moved = start.moved;
    start = null;
    overlay.classList.remove("cc-dragging");
    if (moved && overlayCustom) { try { chrome.storage.local.set({ [OV_KEY]: overlayCustom }); } catch (err) {} }
    if (!moved) { // 沒拖動＝單純點一下；連點兩下回預設位置
      const now = Date.now();
      if (now - lastClick < 400) { lastClick = 0; resetOverlayPos(false); } else lastClick = now;
    }
    swallowTimer = setTimeout(() => { swallow = false; }, 400);
  };
  window.addEventListener("pointerup", end, true);
  window.addEventListener("pointercancel", end, true);
  // 按下到放開之間的滑鼠／點擊事件全部吞掉，影片才不會被暫停
  for (const ev of ["mousedown", "mouseup", "click", "dblclick", "contextmenu"]) {
    window.addEventListener(ev, e => { if (swallow || (ev !== "contextmenu" && hit(e))) block(e); }, true);
  }
})();
