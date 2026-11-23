// Small, dependency-free helpers shared by the popup and export pages.

export const DISCORD_EPOCH = 1420070400000n;

/** Parse https://discord.com/channels/<guildId|@me>/<channelId>[/<messageId>] */
export function parseChannelUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.hostname !== "discord.com" && !parsed.hostname.endsWith(".discord.com")) return null;
  const match = parsed.pathname.match(/^\/channels\/(@me|\d{15,25})\/(\d{15,25})(?:\/|$)/);
  if (!match) return null;
  return { guildId: match[1], channelId: match[2] };
}

export function isSnowflake(value) {
  return typeof value === "string" && /^\d{15,25}$/.test(value);
}

/** Convert a JS timestamp (ms) into the smallest snowflake at that instant. */
export function dateToSnowflake(ms) {
  const value = BigInt(Math.floor(ms)) - DISCORD_EPOCH;
  return (value < 0n ? 0n : value << 22n).toString();
}

export function snowflakeToMs(id) {
  return Number((BigInt(id) >> 22n) + DISCORD_EPOCH);
}

export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(abortError());
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, Math.max(0, ms));
    function onAbort() {
      clearTimeout(timer);
      reject(abortError());
    }
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function abortError() {
  return new DOMException("The operation was aborted.", "AbortError");
}

/** Make a string safe for use as a file name on Windows/macOS/Linux. */
export function sanitizeFilename(name, fallback = "export") {
  const cleaned = String(name || "")
    .replace(/[\u0000-\u001f<>:"/\\|?*\u007f]+/g, "_")
    .replace(/\s+/g, " ")
    .replace(/^[ .]+|[ .]+$/g, "")
    .slice(0, 120);
  return cleaned || fallback;
}

export function pad2(n) {
  return String(n).padStart(2, "0");
}

/** Local time formatted as YYYY-MM-DD HH:mm:ss */
export function formatDateTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return (
    `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ` +
    `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
  );
}

export const CDN = "https://cdn.discordapp.com";
export const MEDIA_CDN = "https://media.discordapp.net";

export function emojiUrl(id, animated = false, size = 48) {
  return `${CDN}/emojis/${id}.${animated ? "gif" : "png"}?size=${size}`;
}

/** Discord integer color -> "#rrggbb" (null for 0 / missing). */
export function colorToHex(color) {
  if (!Number.isInteger(color) || color <= 0) return null;
  return "#" + color.toString(16).padStart(6, "0");
}

/** Discord integer color -> "r,g,b" (for rgba()). */
export function colorToRgb(color) {
  if (!Number.isInteger(color) || color <= 0) return null;
  return `${(color >> 16) & 255},${(color >> 8) & 255},${color & 255}`;
}

/** Own-property lookup that works for plain objects (ids are numeric strings). */
export function lookup(obj, key) {
  return obj && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
}
