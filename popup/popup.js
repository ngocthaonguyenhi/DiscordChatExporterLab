import { DiscordClient } from "../src/lib/api.js";
import { guildIconUrl, normalizeChannel } from "../src/lib/normalize.js";
import { setIcon } from "../src/ui/dom.js";
import { parseChannelUrl } from "../src/lib/util.js";

const $ = (id) => document.getElementById(id);
const SETTINGS_KEY = "popupSettings";
const PRESETS = { all: 0, "1d": 1, "7d": 7, "30d": 30 };
const DAY_MS = 24 * 60 * 60 * 1000;

function showState(kind, title, text, action) {
  $("state").hidden = false;
  $("form").hidden = true;
  $("state-notice").className = `notice ${kind}`;
  $("state-title").textContent = title;
  $("state-text").textContent = text;
  const btn = $("state-action");
  if (action) {
    btn.textContent = action.label;
    btn.className = `btn btn-block ${action.primary ? "btn-primary" : ""}`;
    btn.onclick = action.run;
    btn.hidden = false;
  } else {
    btn.hidden = true;
  }
}

function showFormError(text) {
  $("form-error-text").textContent = text;
  $("form-error").hidden = !text;
}

function selectedRange() {
  const checked = document.querySelector('input[name="range"]:checked');
  return checked ? checked.value : "all";
}

function syncRangeUi() {
  $("custom-range").hidden = selectedRange() !== "custom";
}

function syncMediaUi() {
  $("media-options").hidden = !$("save-media").checked;
}

async function loadSettings() {
  try {
    const { [SETTINGS_KEY]: s } = await chrome.storage.local.get(SETTINGS_KEY);
    if (!s) return;
    if (Array.isArray(s.formats)) {
      for (const box of document.querySelectorAll('input[name="format"]')) box.checked = s.formats.includes(box.value);
    }
    if (Number.isFinite(s.limit)) $("limit").value = String(s.limit);
    if (typeof s.auto === "boolean") $("auto").checked = s.auto;
    if (typeof s.saveMedia === "boolean") $("save-media").checked = s.saveMedia;
    if (Array.isArray(s.mediaTypes)) {
      for (const box of document.querySelectorAll('input[name="mtype"]')) box.checked = s.mediaTypes.includes(box.value);
    }
    if (typeof s.includeEmbeds === "boolean") $("include-embeds").checked = s.includeEmbeds;
    if (typeof s.range === "string") {
      const radio = document.querySelector(`input[name="range"][value="${CSS.escape(s.range)}"]`);
      if (radio) radio.checked = true;
    }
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

/** Show the server / channel names. Purely cosmetic: failures fall back to ids. */
async function describeTarget(token, loc) {
  const isDm = loc.guildId === "@me";
  $("target-guild").textContent = isDm ? "Direct messages" : `Server ${loc.guildId}`;
  $("target-channel").textContent = isDm ? `Conversation ${loc.channelId}` : `#${loc.channelId}`;
  setIcon($("target-icon"), null, isDm ? "DM" : "#");
  try {
    const client = new DiscordClient(token, { minDelayMs: 0, maxRetries: 1 });
    const channel = normalizeChannel(await client.getChannel(loc.channelId));
    $("target-channel").textContent = isDm ? channel.name : `#${channel.name}`;
    if (isDm) {
      setIcon($("target-icon"), channel.icon_url, channel.name);
      return;
    }
    const guild = await client.getGuild(loc.guildId);
    $("target-guild").textContent = guild.name;
    setIcon($("target-icon"), guildIconUrl(guild), guild.name);
  } catch {
    /* keep the fallback labels */
  }
}

async function main() {
  try {
    $("version").textContent = `v${chrome.runtime.getManifest().version} · local-only`;
  } catch {
    /* ignore */
  }

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const loc = tab && tab.url ? parseChannelUrl(tab.url) : null;
  if (!loc) {
    showState("info", "Open a conversation first", "Go to a Discord channel or DM (discord.com/channels/…) in this tab, then click the extension again.", {
      label: "Open Discord",
      primary: true,
      run: async () => {
        await chrome.tabs.create({ url: "https://discord.com/channels/@me" });
        window.close();
      },
    });
    return;
  }

  const reload = {
    label: "Reload Discord tab",
    primary: true,
    run: async () => {
      await chrome.tabs.reload(tab.id);
      window.close();
    },
  };

  let response = null;
  try {
    response = await chrome.tabs.sendMessage(tab.id, { type: "dme:get-token" });
  } catch {
    showState("warn", "Not connected yet", "The extension was installed or updated after this tab was opened. Reload the tab and try again.", reload);
    return;
  }
  if (!response || !response.token) {
    showState("warn", "Waiting for Discord", "Discord hasn't made a request yet. Switch to another channel and back, or reload the tab.", reload);
    return;
  }

  await loadSettings();
  syncRangeUi();
  syncMediaUi();
  $("state").hidden = true;
  $("form").hidden = false;
  describeTarget(response.token, loc);

  for (const radio of document.querySelectorAll('input[name="range"]')) radio.addEventListener("change", syncRangeUi);
  $("save-media").addEventListener("change", syncMediaUi);
  for (const el of document.querySelectorAll("input")) {
    el.addEventListener("input", () => showFormError(""));
    el.addEventListener("change", () => showFormError(""));
  }

  $("form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const formats = [...document.querySelectorAll('input[name="format"]:checked')].map((b) => b.value);
    const saveMedia = $("save-media").checked;
    const mediaTypes = [...document.querySelectorAll('input[name="mtype"]:checked')].map((b) => b.value);
    const includeEmbeds = $("include-embeds").checked;
    if (formats.length === 0 && !saveMedia) return showFormError("Pick at least one format or enable attachment archiving.");
    if (saveMedia && mediaTypes.length === 0 && !includeEmbeds) {
      return showFormError("Pick at least one attachment type (Images, Videos, Audio, Files, or Embeds).");
    }

    const range = selectedRange();
    let afterMs = null;
    let beforeMs = null;
    if (range === "custom") {
      afterMs = readDate("after");
      beforeMs = readDate("before");
      if (!afterMs && !beforeMs) return showFormError("Choose a start and/or end date, or pick another range.");
      if (afterMs && beforeMs && afterMs >= beforeMs) return showFormError('"From" must be earlier than "To".');
    } else if (PRESETS[range]) {
      afterMs = Date.now() - PRESETS[range] * DAY_MS;
    }
    const limit = Math.max(0, Math.floor(Number($("limit").value) || 0));
    const auto = $("auto").checked;

    $("submit").disabled = true;
    await chrome.storage.local.set({
      [SETTINGS_KEY]: { formats, limit, auto, range, saveMedia, mediaTypes, includeEmbeds },
    });

    const params = new URLSearchParams({
      tabId: String(tab.id),
      guildId: loc.guildId,
      channelId: loc.channelId,
      formats: formats.join(","),
      limit: String(limit),
      auto: auto ? "1" : "0",
      media: saveMedia ? "1" : "0",
      mtypes: mediaTypes.join(","),
      embeds: includeEmbeds ? "1" : "0",
    });
    if (afterMs) params.set("after", String(afterMs));
    if (beforeMs) params.set("before", String(beforeMs));

    await chrome.tabs.create({ url: chrome.runtime.getURL(`export/export.html?${params}`) });
    window.close();
  });
}

main().catch((err) => showState("error", "Something went wrong", String(err && err.message ? err.message : err)));
