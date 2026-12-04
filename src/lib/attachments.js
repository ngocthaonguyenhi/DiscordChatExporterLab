// Attachment classification, collection, concurrent downloading, and ZIP packaging.
import { formatDateTime, sanitizeFilename, sleep } from "./util.js";
import { ZipWriter } from "./zip.js";

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|bmp|ico|svg)$/i;
const VIDEO_EXT = /\.(mp4|webm|mov|m4v|mkv|ogv|avi)$/i;
const AUDIO_EXT = /\.(mp3|ogg|oga|opus|wav|flac|m4a|aac)$/i;

export const MEDIA_CATEGORIES = ["image", "video", "audio", "file"];

/**
 * Classify an attachment into `"image"` | `"video"` | `"audio"` | `"file"`.
 * Falls back to filename extension for older Discord messages without `content_type`.
 */
export function classifyAttachment(a) {
  const ct = String((a && a.content_type) || "").toLowerCase();
  if (ct.startsWith("image/")) return "image";
  if (ct.startsWith("video/")) return "video";
  if (ct.startsWith("audio/")) return "audio";
  const name = String((a && a.filename) || (a && a.url) || "").split("?")[0];
  if (IMAGE_EXT.test(name)) return "image";
  if (VIDEO_EXT.test(name)) return "video";
  if (AUDIO_EXT.test(name)) return "audio";
  return "file";
}

function isDiscordCdn(url) {
  try {
    const u = new URL(url);
    return (
      u.hostname === "cdn.discordapp.com" ||
      u.hostname === "media.discordapp.net" ||
      u.hostname.endsWith(".discordapp.com") ||
      u.hostname.endsWith(".discordapp.net")
    );
  } catch {
    return false;
  }
}

function filenameFromUrl(url, fallback = "media") {
  try {
    const u = new URL(url);
    const last = decodeURIComponent(u.pathname.split("/").pop() || "");
    return sanitizeFilename(last, fallback);
  } catch {
    return fallback;
  }
}

function splitExt(filename) {
  const idx = filename.lastIndexOf(".");
  if (idx <= 0 || idx === filename.length - 1) return [filename, ""];
  return [filename.slice(0, idx), filename.slice(idx)];
}

function uniqueArchivePath(dir, rawFilename, usedPaths) {
  const safe = sanitizeFilename(rawFilename, "attachment");
  const [stem, ext] = splitExt(safe);
  let candidate = `${dir}/${safe}`;
  let counter = 2;
  while (usedPaths.has(candidate.toLowerCase())) {
    candidate = `${dir}/${stem} (${counter})${ext}`;
    counter++;
  }
  usedPaths.add(candidate.toLowerCase());
  return candidate;
}

/**
 * Summarize attachment counts & total known bytes by category across messages.
 * @param {object[]} messages
 */
export function summarizeAttachments(messages) {
  const summary = {
    total: 0,
    bytes: 0,
    byCategory: { image: 0, video: 0, audio: 0, file: 0 },
    embedsAndStickers: 0,
  };
  const seenUrls = new Set();

  const visitAtt = (a) => {
    if (!a || !a.url || seenUrls.has(a.url)) return;
    seenUrls.add(a.url);
    const cat = classifyAttachment(a);
    summary.total++;
    summary.byCategory[cat] = (summary.byCategory[cat] || 0) + 1;
    if (Number.isFinite(a.size) && a.size > 0) summary.bytes += a.size;
  };

  const visitExtraUrl = (url) => {
    if (!url || seenUrls.has(url) || !isDiscordCdn(url)) return;
    seenUrls.add(url);
    summary.embedsAndStickers++;
  };

  for (const m of messages) {
    for (const a of m.attachments || []) visitAtt(a);
    if (m.forwarded) {
      for (const a of m.forwarded.attachments || []) visitAtt(a);
    }
    for (const s of m.stickers || []) visitExtraUrl(s.url);
    for (const e of m.embeds || []) {
      if (e.image) visitExtraUrl(e.image.proxy_url || e.image.url);
      if (e.video) visitExtraUrl(e.video.proxy_url || e.video.url);
      if (e.thumbnail && !e.image) visitExtraUrl(e.thumbnail.proxy_url || e.thumbnail.url);
    }
  }
  return summary;
}

/**
 * Collect downloadable media items from chronological messages.
 * @param {object[]} messages
 * @param {{categories?: Set<string>|string[], includeEmbeds?: boolean}} [options]
 */
export function collectAttachments(messages, { categories = MEDIA_CATEGORIES, includeEmbeds = false } = {}) {
  const allowed = categories instanceof Set ? categories : new Set(categories);
  const byUrl = new Map();
  const usedPaths = new Set();

  const add = ({ url, proxyUrl = null, filename, size = 0, category, timestamp, sourceUrls = [] }) => {
    if (!url) return;
    const existing = byUrl.get(url);
    if (existing) {
      for (const u of sourceUrls) if (u) existing.allUrls.add(u);
      return;
    }
    if (!allowed.has(category)) return;
    const localPath = uniqueArchivePath("attachments", filename, usedPaths);
    const allUrls = new Set([url, proxyUrl, ...sourceUrls].filter(Boolean));
    byUrl.set(url, {
      url,
      proxyUrl,
      filename: localPath.slice("attachments/".length),
      localPath,
      size: Number.isFinite(size) && size > 0 ? size : 0,
      category,
      timestamp: timestamp || null,
      allUrls,
    });
  };

  const addMessageAtt = (a, timestamp) => {
    if (!a || !(a.url || a.proxy_url)) return;
    const category = classifyAttachment(a);
    add({
      url: a.url || a.proxy_url,
      proxyUrl: a.proxy_url || null,
      filename: a.filename || filenameFromUrl(a.url || a.proxy_url, "attachment"),
      size: a.size,
      category,
      timestamp,
      sourceUrls: [a.url, a.proxy_url],
    });
  };

  const addEmbedMedia = (media, timestamp, fallbackName) => {
    if (!media) return;
    const primary = media.proxy_url && isDiscordCdn(media.proxy_url) ? media.proxy_url : media.url;
    if (!primary || !isDiscordCdn(primary)) return;
    const filename = filenameFromUrl(primary, fallbackName);
    const category = classifyAttachment({ filename });
    add({
      url: primary,
      proxyUrl: media.url && isDiscordCdn(media.url) ? media.url : null,
      filename,
      size: 0,
      category,
      timestamp,
      sourceUrls: [media.url, media.proxy_url],
    });
  };

  for (const m of messages) {
    for (const a of m.attachments || []) addMessageAtt(a, m.timestamp);
    if (m.forwarded) {
      for (const a of m.forwarded.attachments || []) addMessageAtt(a, m.forwarded.timestamp || m.timestamp);
    }
    if (includeEmbeds) {
      for (const s of m.stickers || []) {
        if (s.url && isDiscordCdn(s.url)) {
          const extMatch = s.url.split("?")[0].match(/\.[a-z0-9]{2,5}$/i);
          const filename = `${sanitizeFilename(s.name, "sticker")}${extMatch ? extMatch[0] : ".png"}`;
          add({
            url: s.url,
            filename,
            category: "image",
            timestamp: m.timestamp,
            sourceUrls: [s.url],
          });
        }
      }
      for (const e of m.embeds || []) {
        if (e.video) addEmbedMedia(e.video, m.timestamp, "embed_video.mp4");
        if (e.image) addEmbedMedia(e.image, m.timestamp, "embed_image.png");
        else if (e.thumbnail) addEmbedMedia(e.thumbnail, m.timestamp, "embed_thumb.png");
      }
    }
  }

  return [...byUrl.values()];
}

async function fetchOneBlob(item, { signal, maxRetries = 2 }) {
  const candidates = [item.url, item.proxyUrl].filter(Boolean);
  let lastErr = null;

  for (const targetUrl of candidates) {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const res = await fetch(targetUrl, { credentials: "omit", signal });
        if (res.status === 429) {
          const retry = parseFloat(res.headers.get("retry-after") || "1");
          await sleep((Number.isFinite(retry) ? retry : 1) * 1000 + 200, signal);
          continue;
        }
        if (res.status >= 500 && attempt < maxRetries) {
          await sleep(600 * 2 ** attempt, signal);
          continue;
        }
        if (!res.ok) {
          lastErr = new Error(`HTTP ${res.status}`);
          break; // Try proxyUrl if 403/404 on primary URL
        }
        return await res.blob();
      } catch (err) {
        if (err && err.name === "AbortError") throw err;
        lastErr = err;
        if (attempt < maxRetries) await sleep(600 * 2 ** attempt, signal);
      }
    }
  }
  throw lastErr || new Error("Download failed");
}

/**
 * Download attachment items concurrently with caching, pause/resume, and partial-stop safety.
 * @param {ReturnType<typeof collectAttachments>} items
 * @param {{
 *   concurrency?: number,
 *   signal?: AbortSignal,
 *   waitWhilePaused?: () => Promise<void>|null,
 *   cache?: Map<string, Blob>,
 *   onProgress?: (p: {done: number, total: number, failed: number, bytes: number, current: string}) => void
 * }} [options]
 */
export async function downloadAttachments(
  items,
  { concurrency = 4, signal, waitWhilePaused, cache = new Map(), onProgress } = {}
) {
  const downloaded = [];
  const skipped = [];
  const localAssets = new Map();
  let cursor = 0;
  let done = 0;
  let bytes = 0;
  let aborted = false;

  const report = (current = "") => {
    if (typeof onProgress === "function") {
      onProgress({ done, total: items.length, failed: skipped.length, bytes, current });
    }
  };

  report("");

  async function worker() {
    while (!aborted) {
      if (waitWhilePaused) {
        const p = waitWhilePaused();
        if (p) await p;
      }
      if (signal && signal.aborted) {
        aborted = true;
        return;
      }
      const index = cursor++;
      if (index >= items.length) return;
      const item = items[index];

      try {
        let blob = cache.get(item.url);
        if (!blob) {
          blob = await fetchOneBlob(item, { signal });
          cache.set(item.url, blob);
        }
        downloaded.push({ item, blob });
        bytes += blob.size;
        for (const u of item.allUrls) localAssets.set(u, item.localPath);
      } catch (err) {
        if (err && err.name === "AbortError") {
          aborted = true;
          return;
        }
        skipped.push({ item, reason: err && err.message ? err.message : String(err) });
      } finally {
        if (!aborted) {
          done++;
          report(item.filename);
        }
      }
    }
  }

  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, () => worker());
  await Promise.all(workers);

  downloaded.sort((a, b) => items.indexOf(a.item) - items.indexOf(b.item));
  return { downloaded, skipped, localAssets, bytes, aborted };
}

function formatSkippedReport(skipped) {
  const lines = [
    "# Some attachments could not be downloaded (expired link, deleted file, or network error).",
    "# time\tfilename\treason\turl",
  ];
  for (const { item, reason } of skipped) {
    lines.push(`${formatDateTime(item.timestamp)}\t${item.filename}\t${reason}\t${item.url}`);
  }
  return lines.join("\n") + "\n";
}

/** Build a standalone `attachments.zip` containing all downloaded files + an index manifest. */
export async function buildAttachmentsZip(downloaded, skipped = []) {
  const zip = new ZipWriter();
  const indexLines = ["# index\tcategory\tsize_bytes\ttimestamp\tpath\toriginal_url"];
  let i = 1;
  for (const { item, blob } of downloaded) {
    const mtime = item.timestamp ? new Date(item.timestamp) : new Date();
    await zip.addFile(item.localPath, blob, Number.isNaN(mtime.getTime()) ? new Date() : mtime);
    indexLines.push(`${i++}\t${item.category}\t${blob.size}\t${formatDateTime(item.timestamp)}\t${item.localPath}\t${item.url}`);
  }
  await zip.addFile("attachments/_index.tsv", indexLines.join("\n") + "\n");
  if (skipped.length) {
    await zip.addFile("attachments/_skipped.txt", formatSkippedReport(skipped));
  }
  return zip.toBlob();
}

/**
 * Build a complete offline archive `.zip` containing rendered chat exports (HTML/JSON/CSV/TXT)
 * rewritten to reference local `attachments/...` files alongside the downloaded media.
 */
export async function buildOfflineArchiveZip({ messages, ctx, formats, formatRegistry, baseName, downloaded, skipped = [], localAssets }) {
  const zip = new ZipWriter();
  const offlineCtx = { ...ctx, localAssets };
  const keys = formats && formats.length ? formats : ["html"];

  for (const key of keys) {
    const fmt = formatRegistry[key];
    if (!fmt) continue;
    const rendered = fmt.render(messages, offlineCtx);
    await zip.addFile(`${baseName}.${fmt.ext}`, rendered);
  }

  for (const { item, blob } of downloaded) {
    const mtime = item.timestamp ? new Date(item.timestamp) : new Date();
    await zip.addFile(item.localPath, blob, Number.isNaN(mtime.getTime()) ? new Date() : mtime);
  }

  if (skipped.length) {
    await zip.addFile("attachments/_skipped.txt", formatSkippedReport(skipped));
  }
  return zip.toBlob();
}
