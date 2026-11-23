// Runs in the page's MAIN world at document_start.
//
// Discord's web client sends the user's session token in the `Authorization`
// header of its own API requests. We observe that header and hand it to the
// extension's isolated content script via window.postMessage.
//
// Unlike some other exporters, the token is NEVER written to the DOM
// (e.g. as a `data-token` attribute) and is never sent anywhere except
// discord.com.
(() => {
  "use strict";

  const SOURCE_INJECT = "dme-inject";
  const SOURCE_CONTENT = "dme-content";
  let lastToken = null;

  function post(token) {
    window.postMessage(
      { source: SOURCE_INJECT, type: "token", token },
      window.location.origin
    );
  }

  function report(value) {
    if (typeof value !== "string" || value.length < 20) return;
    if (value === lastToken) return;
    lastToken = value;
    post(value);
  }

  // The content script may load after the first API call; let it ask again.
  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (data && data.source === SOURCE_CONTENT && data.type === "request-token" && lastToken) {
      post(lastToken);
    }
  });

  // --- XMLHttpRequest (used by Discord for most API calls) ---
  const originalSetRequestHeader = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    try {
      if (typeof name === "string" && name.toLowerCase() === "authorization") {
        report(value);
      }
    } catch (_) {
      /* never break the page */
    }
    return originalSetRequestHeader.apply(this, arguments);
  };

  // --- fetch (fallback) ---
  const originalFetch = window.fetch;
  if (typeof originalFetch === "function") {
    window.fetch = function (input, init) {
      try {
        let value = null;
        const headers = init && init.headers;
        if (headers instanceof Headers) {
          value = headers.get("authorization");
        } else if (Array.isArray(headers)) {
          const pair = headers.find((h) => String(h[0]).toLowerCase() === "authorization");
          value = pair ? pair[1] : null;
        } else if (headers && typeof headers === "object") {
          for (const key of Object.keys(headers)) {
            if (key.toLowerCase() === "authorization") value = headers[key];
          }
        }
        if (!value && typeof Request !== "undefined" && input instanceof Request) {
          value = input.headers.get("authorization");
        }
        if (value) report(value);
      } catch (_) {
        /* never break the page */
      }
      return originalFetch.apply(this, arguments);
    };
  }
})();
