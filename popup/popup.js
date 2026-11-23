import { parseChannelUrl } from "../src/lib/util.js";

const $ = (id) => document.getElementById(id);
const SETTINGS_KEY = "popupSettings";

function showStatus(text, kind = "") {
  const el = $("status");
  el.textContent = text;
  el.className = `status ${kind}`;
  el.hidden = false;
}

async function loadSettings() {
  try {
    const { [SETTINGS_KEY]: s } = await chrome.storage.local.get(SETTINGS_KEY);
    if (!s) return;
    if (Array.isArray(s.formats)) {
      for (const box of document.querySelectorAll('input[name="format"]')) {
        box.checked = s.formats.includes(box.value);
      }
    }
    if (Number.isFinite(s.limit)) $("limit").value = String(s.limit);
  } catch {
    /* ignore */
  }
}

function readDate(id) {
  const value = $(id).value;
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

async function main() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const location = tab && tab.url ? parseChannelUrl(tab.url) : null;
  if (!location) {
    showStatus("Open a Discord channel or DM in this tab (discord.com/channels/...) and try again.", "error");
    return;
  }

  let response = null;
  try {
    response = await chrome.tabs.sendMessage(tab.id, { type: "dme:get-token" });
  } catch {
    showStatus("The extension is not connected to this tab yet. Reload the Discord tab (F5) and try again.", "error");
    return;
  }
  if (!response || !response.token) {
    showStatus("Waiting for Discord to make a request. Switch to another channel and back, or reload the tab.", "warn");
    return;
  }

  $("channel").textContent =
    location.guildId === "@me" ? `DM ${location.channelId}` : `${location.guildId} / ${location.channelId}`;
  await loadSettings();
  $("form").hidden = false;

  $("form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const formats = [...document.querySelectorAll('input[name="format"]:checked')].map((b) => b.value);
    if (formats.length === 0) {
      showStatus("Pick at least one format.", "error");
      return;
    }
    const afterMs = readDate("after");
    const beforeMs = readDate("before");
    if (afterMs && beforeMs && afterMs >= beforeMs) {
      showStatus('"From" must be earlier than "To".', "error");
      return;
    }
    const limit = Math.max(0, Math.floor(Number($("limit").value) || 0));

    await chrome.storage.local.set({ [SETTINGS_KEY]: { formats, limit } });

    const params = new URLSearchParams({
      tabId: String(tab.id),
      guildId: location.guildId,
      channelId: location.channelId,
      formats: formats.join(","),
      limit: String(limit),
    });
    if (afterMs) params.set("after", String(afterMs));
    if (beforeMs) params.set("before", String(beforeMs));

    await chrome.tabs.create({ url: chrome.runtime.getURL(`export/export.html?${params}`) });
    window.close();
  });
}

main().catch((err) => showStatus(String(err && err.message ? err.message : err), "error"));
