// background.js：外掛的「後台」，備用的 Google 線上翻譯
// （主要翻譯用 Chrome 內建本機模型；這裡只在本機模型不能用時才會被叫到。
//  備援時字幕文字會送到 Google 翻譯，README 的「隱私」段有說明）
// 一次只送一句（排隊），被擋（429/500）就等一下自動重試，避免狂送被封

const cache = new Map();
let queue = Promise.resolve();
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function fetchTranslate(text, tl) {
  const url =
    "https://translate.googleapis.com/translate_a/single" +
    "?client=gtx&sl=auto&tl=" + encodeURIComponent(tl) + "&dt=t&q=" + encodeURIComponent(text);
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url);
    if (res.ok) {
      const data = await res.json();
      return data[0].map(seg => seg[0]).join("");
    }
    if (res.status === 429 || res.status >= 500) { await sleep(800 * (attempt + 1)); continue; }
    throw new Error("翻譯服務回應 " + res.status);
  }
  throw new Error("翻譯服務忙碌，重試 3 次仍失敗");
}

function translate(text, tl) {
  const key = tl + "|" + text;
  if (cache.has(key)) return Promise.resolve(cache.get(key));
  const job = queue.then(async () => {
    const out = await fetchTranslate(text, tl);
    cache.set(key, out);
    await sleep(150);
    return out;
  });
  queue = job.catch(() => {});
  return job;
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.type !== "translate") return;
  translate(msg.text, msg.tl || "zh-TW")
    .then(zh => reply({ ok: true, zh }))
    .catch(err => reply({ ok: false, error: String(err.message || err) }));
  return true;
});

// ================= 預載翻譯：外掛 ⇄ 本機程式的中繼站 =================
// 網頁（content.js）開一條 "preload" 通道過來 → 這裡連到本機預載程式（helper/preload_host.py）
// 進度訊息轉回網頁；完成時跳 macOS 通知。就算中途關掉分頁，本機程式也會做完並存進快取。

const HOST = "com.subtitle_scribe.preload";
const jobs = new Map(); // 同一支影片＋語言只跑一個工作

function notify(title, message) {
  try {
    chrome.notifications.create({ type: "basic", iconUrl: "icon128.png", title, message, priority: 2 });
  } catch (e) {}
}

function hostError(raw) {
  const m = String(raw || "");
  if (/not found|Specified native messaging host/i.test(m))
    return "找不到本機預載程式：請先執行專案裡的 install.sh，再完全關閉並重開 Chrome";
  if (/Access to the specified native messaging host is forbidden/i.test(m))
    return "本機預載程式拒絕連線（外掛 ID 不符，請用專案裡的 extension 資料夾載入）";
  return m || "本機預載程式意外中斷";
}

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== "preload") return;
  port.onMessage.addListener(msg => {
    const key = [msg.videoId, msg.src, msg.target].join("|");

    // 只查快取：開一次、問完就關
    if (msg.cmd === "get") {
      let native;
      try { native = chrome.runtime.connectNative(HOST); } catch (e) { return; }
      native.onMessage.addListener(m => { try { port.postMessage(m); } catch (e) {} native.disconnect(); });
      native.onDisconnect.addListener(() => void chrome.runtime.lastError);
      native.postMessage(msg);
      return;
    }

    if (msg.cmd !== "preload") return;
    let job = jobs.get(key);
    if (!job) {
      let native;
      try { native = chrome.runtime.connectNative(HOST); }
      catch (e) { port.postMessage({ type: "error", msg: hostError(e.message) }); return; }
      job = { native, ports: new Set(), last: null, title: msg.title || "" };
      jobs.set(key, job);
      native.onMessage.addListener(m => {
        job.last = m;
        for (const p of job.ports) { try { p.postMessage(m); } catch (e) {} }
        if (m.type === "done" || m.type === "error") {
          if (m.type === "done" && !m.cached) notify("✅ 預載翻譯完成", (m.title || job.title) + "\n字幕已掛上影片");
          if (m.type === "error") notify("⚠️ 預載翻譯失敗", m.msg || "");
          jobs.delete(key);
          native.disconnect();
        }
      });
      native.onDisconnect.addListener(() => {
        const err = chrome.runtime.lastError?.message;
        if (jobs.get(key) === job) {
          const m = { type: "error", msg: hostError(err) };
          for (const p of job.ports) { try { p.postMessage(m); } catch (e) {} }
          notify("⚠️ 預載翻譯失敗", m.msg);
          jobs.delete(key);
        }
      });
      native.postMessage(msg);
    }
    job.ports.add(port);
    if (job.last) port.postMessage(job.last);
    port.onDisconnect.addListener(() => job.ports.delete(port));
  });
});
