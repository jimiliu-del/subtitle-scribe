// popup.js：點外掛圖示跳出的設定視窗
// 讀出目前設定 → 顯示在畫面上 → 使用者一改就存進 chrome.storage
// （content.js 會監聽 chrome.storage 的變化，所以影片頁會立刻跟著改）

const $ = id => document.getElementById(id);

// 把語言清單放進下拉選單
for (const [code, info] of Object.entries(LANGS)) {
  const opt = document.createElement("option");
  opt.value = code;
  opt.textContent = info.label;
  $("target").appendChild(opt);
}

for (const [code, info] of Object.entries(SRC_LANGS)) {
  const opt = document.createElement("option");
  opt.value = code;
  opt.textContent = info.label;
  $("srcLang").appendChild(opt);
}

// 拉桿左邊塗藍色的長度
function paintSlider() {
  const r = $("fontSize");
  const p = ((r.value - r.min) / (r.max - r.min)) * 100;
  r.style.setProperty("--p", p + "%");
  $("fontSizeVal").textContent = r.value + "px";
}

function setSeg(value) {
  for (const b of $("overlayPos").querySelectorAll("button")) {
    b.classList.toggle("on", b.dataset.v === value);
  }
}

function render(s) {
  $("enabled").checked = s.enabled;
  $("target").value = s.target;
  $("srcLang").value = s.srcLang;
  $("aiTranslate").checked = s.aiTranslate;
  $("showPanel").checked = s.showPanel;
  $("showOverlay").checked = s.showOverlay;
  setSeg(s.overlayPos);
  $("fontSize").value = s.fontSize;
  paintSlider();
  $("details").classList.toggle("off", !s.enabled);
}

let savedTimer;
function save(patch) {
  chrome.storage.sync.set(patch);
  $("saved").classList.add("show");
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => $("saved").classList.remove("show"), 1200);
}

chrome.storage.sync.get(DEFAULTS).then(render);

$("enabled").onchange = e => { save({ enabled: e.target.checked }); $("details").classList.toggle("off", !e.target.checked); };
$("target").onchange = e => save({ target: e.target.value });
$("srcLang").onchange = e => save({ srcLang: e.target.value });
$("aiTranslate").onchange = e => save({ aiTranslate: e.target.checked });
$("showPanel").onchange = e => save({ showPanel: e.target.checked });
$("showOverlay").onchange = e => save({ showOverlay: e.target.checked });
$("overlayPos").onclick = e => {
  const v = e.target.dataset?.v;
  if (!v) return;
  setSeg(v);
  save({ overlayPos: v });
};
$("fontSize").oninput = e => {
  paintSlider();
  save({ fontSize: Number(e.target.value) });
};
