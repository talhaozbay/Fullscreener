// Tam Sayfa Ekran Görüntüsü
// 1) Sekmeye Chrome DevTools Protocol ile bağlanır.
// 2) Sayfadaki iç kaydırma kutularının ne kadar taştığını ölçer.
// 3) Sanal ekranı o kadar uzatır (tekrar tekrar, yeni yüklenen içerik için).
// 4) Seçilen moda göre:
//    "single": tek uzun PNG (çok uzunsa parçalara bölünür)
//    "pages":  normal ekran boyunda sayfa sayfa PNG'ler, tek bir ZIP içinde

importScripts("zip.js");

const MAX_SEGMENT_DEVICE_PX = 16000; // tek bir PNG'nin en fazla yüksekliği (fiziksel piksel)
const MAX_TOTAL_CSS_PX = 60000;      // güvenlik sınırı: sanal ekran en fazla bu kadar uzar
const SETTLE_MS = 800;               // her uzatmadan sonra sayfanın yerleşmesi için bekleme
const MAX_ROUNDS = 10;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const send = (target, method, params = {}) =>
  chrome.debugger.sendCommand(target, method, params);

// Sayfanın içinde çalışır: en çok taşan kaydırma kutusunu ve sayfa ölçülerini döndürür.
function measurePage() {
  let extra = 0;
  for (const el of document.querySelectorAll("*")) {
    if (el.clientHeight < 50 || el.clientWidth < 200) continue;
    const oy = getComputedStyle(el).overflowY;
    if (oy !== "auto" && oy !== "scroll" && oy !== "overlay") continue;
    const e = el.scrollHeight - el.clientHeight;
    if (e > extra) extra = e;
  }
  const doc = document.scrollingElement || document.documentElement;
  return {
    extra,
    docHeight: Math.max(doc.scrollHeight, document.body ? document.body.scrollHeight : 0),
    width: window.innerWidth,
    height: window.innerHeight,
    dpr: window.devicePixelRatio || 1,
  };
}

function scrollEverythingToTop() {
  window.scrollTo(0, 0);
  for (const el of document.querySelectorAll("*")) {
    if (el.scrollTop) el.scrollTop = 0;
  }
  return true;
}

async function evaluate(target, fn) {
  const res = await send(target, "Runtime.evaluate", {
    expression: `(${fn.toString()})()`,
    returnByValue: true,
    awaitPromise: true,
  });
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.text);
  return res.result.value;
}

function setBadge(tabId, text, color = "#2563eb") {
  chrome.action.setBadgeBackgroundColor({ tabId, color });
  chrome.action.setBadgeText({ tabId, text });
}

function fileBase(url) {
  let host = "sayfa";
  try { if (url) host = new URL(url).hostname.replace(/^www\./, "") || host; } catch {}
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
  return `ekran-${host.replace(/[^a-z0-9.-]/gi, "_")}-${stamp}`;
}

async function shoot(target, y, width, height) {
  const { data } = await send(target, "Page.captureScreenshot", {
    format: "png",
    fromSurface: true,
    captureBeyondViewport: false,
    clip: { x: 0, y, width, height, scale: 1 },
  });
  return data;
}

async function capture(tab, mode) {
  const target = { tabId: tab.id };
  setBadge(tab.id, "...");

  try {
    await chrome.debugger.attach(target, "1.3");
  } catch (e) {
    setBadge(tab.id, "!", "#dc2626");
    chrome.action.setTitle({ tabId: tab.id, title: "Bu sayfaya bağlanılamadı: " + e.message });
    return;
  }

  try {
    await evaluate(target, scrollEverythingToTop);
    let m = await evaluate(target, measurePage);
    const width = m.width;
    const dpr = m.dpr;
    const screenHeight = m.height; // "pages" modunda her sayfanın yüksekliği

    // Sanal ekranı adım adım uzat: her turda kalan taşma kadar büyüt.
    let height = Math.max(m.docHeight, m.height + m.extra);
    let prevExtra = m.extra;
    for (let i = 0; i < MAX_ROUNDS; i++) {
      height = Math.min(height, MAX_TOTAL_CSS_PX);
      await send(target, "Emulation.setDeviceMetricsOverride", {
        width, height, deviceScaleFactor: dpr, mobile: false,
      });
      await sleep(SETTLE_MS);
      m = await evaluate(target, measurePage);
      const grow = Math.max(m.extra, m.docHeight - height);
      if (grow < 2 || height >= MAX_TOTAL_CSS_PX) break;
      // Taşma azalmıyorsa sabit yükseklikli bir kutudur (ör. açılır menü); uzatmayı bırak.
      if (m.extra > 0 && m.extra >= prevExtra) break;
      prevExtra = m.extra;
      height += grow;
    }

    await evaluate(target, scrollEverythingToTop);
    await sleep(300);

    const base = fileBase(tab.url);
    let summary;

    if (mode === "pages") {
      // Normal ekran boyunda sayfa sayfa çek, hepsini tek ZIP'e koy.
      const files = [];
      const count = Math.ceil(height / screenHeight);
      const digits = String(count).length < 2 ? 2 : String(count).length;
      for (let i = 0; i < count; i++) {
        const y = i * screenHeight;
        const h = Math.min(screenHeight, height - y);
        if (h < 2) break;
        const data = await shoot(target, y, width, h);
        files.push({
          name: `${base}/sayfa-${String(i + 1).padStart(digits, "0")}.png`,
          data: base64ToBytes(data),
        });
      }
      const zip = makeZip(files);
      await chrome.downloads.download({
        url: "data:application/zip;base64," + bytesToBase64(zip),
        filename: `${base}.zip`,
      });
      summary = `${files.length} sayfa, ZIP olarak kaydedildi`;
      setBadge(tab.id, String(files.length), "#16a34a");
    } else {
      // Tek uzun görüntü (tarayıcı sınırı aşılırsa parçalara bölünür).
      const segCss = Math.floor(MAX_SEGMENT_DEVICE_PX / dpr);
      const parts = [];
      for (let y = 0; y < height; y += segCss) {
        parts.push(await shoot(target, y, width, Math.min(segCss, height - y)));
      }
      for (let i = 0; i < parts.length; i++) {
        await chrome.downloads.download({
          url: "data:image/png;base64," + parts[i],
          filename: parts.length > 1 ? `${base}-parca${i + 1}.png` : `${base}.png`,
        });
      }
      summary = `${Math.round(height)}px yükseklik, ${parts.length} dosya`;
      setBadge(tab.id, parts.length > 1 ? String(parts.length) : "✓", "#16a34a");
    }

    chrome.action.setTitle({ tabId: tab.id, title: "Kaydedildi: " + summary });
  } catch (e) {
    console.error(e);
    setBadge(tab.id, "!", "#dc2626");
    chrome.action.setTitle({ tabId: tab.id, title: "Hata: " + e.message });
  } finally {
    try { await send(target, "Emulation.clearDeviceMetricsOverride"); } catch {}
    try { await chrome.debugger.detach(target); } catch {}
    setTimeout(() => chrome.action.setBadgeText({ tabId: tab.id, text: "" }), 4000);
  }
}

// Popup'tan gelen seçim
chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "capture" && msg.tab && msg.tab.id != null) {
    capture(msg.tab, msg.mode === "pages" ? "pages" : "single");
  }
});
