const buttons = document.querySelectorAll(".option");
const note = document.getElementById("note");
let activeTab = null;

chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
  activeTab = tab;
  const url = (tab && tab.url) || "";
  if (/^(chrome|edge|about|chrome-extension|devtools):/i.test(url) ||
      url.startsWith("https://chromewebstore.google.com")) {
    buttons.forEach((b) => (b.disabled = true));
    note.textContent = "Chrome bu sayfanın görüntüsünün alınmasına izin vermiyor. Normal bir web sayfasında deneyin.";
    note.classList.add("error");
  }
});

function start(mode) {
  if (!activeTab || buttons[0].disabled) return;
  chrome.runtime.sendMessage({
    type: "capture",
    mode,
    tab: { id: activeTab.id, url: activeTab.url },
  });
  window.close();
}

buttons.forEach((b) => b.addEventListener("click", () => start(b.dataset.mode)));

document.addEventListener("keydown", (e) => {
  if (e.key === "1") start("single");
  if (e.key === "2") start("pages");
});
