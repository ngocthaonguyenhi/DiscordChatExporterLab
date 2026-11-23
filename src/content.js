// Isolated-world content script.
//
// Receives the session token from src/inject.js and keeps it in memory only.
// It is handed out exclusively to this extension's own pages (popup/export),
// via chrome.runtime messaging, which web pages cannot access.
(() => {
  "use strict";

  let token = null;

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== "dme-inject" || data.type !== "token") return;
    if (typeof data.token === "string") token = data.token;
  });

  // In case inject.js already captured the token before we were listening.
  window.postMessage({ source: "dme-content", type: "request-token" }, window.location.origin);

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) return;
    if (message && message.type === "dme:get-token") {
      sendResponse({ token });
    }
  });
})();
