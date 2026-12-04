// Self-contained HTML export: a chat-log page with light/dark themes and no scripts.
import { classifyAttachment } from "./attachments.js";
import { escapeHtml, isJumboable, renderMarkdown, safeUrl, toPlainText } from "./markdown.js";
import { avatarUrl, buildRenderContext, describeSystemMessage, displayName, initials, isSystemMessage } from "./normalize.js";
import { colorToHex, emojiUrl, formatDateTime, lookup } from "./util.js";

const GROUP_WINDOW_MS = 7 * 60 * 1000;

const attr = (v) => escapeHtml(v);
const src = (url) => escapeHtml(safeUrl(url));
const ext = `target="_blank" rel="noopener noreferrer"`;

function resolveAsset(url, rc) {
  if (!url) return "#";
  const map = rc && rc.localAssets;
  if (map) {
    const local = map instanceof Map ? map.get(url) : lookup(map, url);
    if (typeof local === "string" && /^attachments\/[^\\<>"]+$/.test(local) && !local.includes("..")) {
      return local.split("/").map(encodeURIComponent).join("/");
    }
  }
  return safeUrl(url);
}

const asset = (url, rc) => escapeHtml(resolveAsset(url, rc));

function formatSize(bytes) {
  if (!Number.isFinite(bytes)) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(2)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function dayLabel(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
}

function emojiHtml(e, size = 22) {
  if (!e) return "";
  if (e.id) {
    const label = attr(`:${e.name}:`);
    return `<img class="emoji" src="${src(emojiUrl(e.id, e.animated, size * 2))}" alt="${label}" title="${label}" loading="lazy">`;
  }
  return escapeHtml(e.name || "");
}

function spoilerWrap(innerHtml) {
  return `<label class="spoiler-media"><input type="checkbox"><span class="spoiler-media-inner">${innerHtml}</span><span class="spoiler-tag">SPOILER</span></label>`;
}

// ---------------------------------------------------------------------------
// Attachments, stickers, reactions, polls
// ---------------------------------------------------------------------------

function renderAttachment(a, rc) {
  const kind = classifyAttachment(a);
  const href = asset(a.url, rc);
  const media = asset(a.proxy_url || a.url, rc);
  const alt = attr(a.description || a.filename);
  let html;
  if (kind === "image") {
    html = `<a href="${href}" ${ext}><img class="att-img" src="${media}" alt="${alt}" title="${alt}" loading="lazy"></a>`;
  } else if (kind === "video") {
    html =
      `<div class="att-video-wrap"><video class="att-img" src="${media}" controls preload="metadata"></video>` +
      `<div class="att-video-meta"><a href="${href}" ${ext}>${escapeHtml(a.filename)}</a>` +
      `${a.size ? ` <span class="att-size">(${formatSize(a.size)})</span>` : ""}</div></div>`;
  } else if (kind === "audio") {
    html =
      `<div class="att-file att-audio"><div class="att-row"><span class="att-icon">🎵</span><div><a href="${href}" ${ext}>${escapeHtml(a.filename)}</a>` +
      `<div class="att-size">${formatSize(a.size)}</div></div></div><audio src="${media}" controls preload="none"></audio></div>`;
  } else {
    html =
      `<div class="att-file"><div class="att-row"><span class="att-icon">📄</span><div><a href="${href}" ${ext}>${escapeHtml(a.filename)}</a>` +
      `<div class="att-size">${formatSize(a.size)}</div></div></div></div>`;
  }
  return a.spoiler ? spoilerWrap(html) : html;
}

function renderAttachments(list, rc) {
  if (!list || !list.length) return "";
  return `<div class="attachments">${list.map((a) => renderAttachment(a, rc)).join("")}</div>`;
}

function renderStickers(list, rc) {
  if (!list || !list.length) return "";
  return list
    .map((s) =>
      s.url
        ? `<img class="sticker" src="${asset(s.url, rc)}" alt="${attr(s.name)}" title="${attr(s.name)}" loading="lazy">`
        : `<div class="sticker-missing">[Sticker: ${escapeHtml(s.name)}]</div>`
    )
    .join("");
}

function renderReactions(list) {
  if (!list || !list.length) return "";
  const items = list.map((r) => {
    const icon = r.emoji_id
      ? emojiHtml({ id: r.emoji_id, name: (r.emoji || "").replace(/^:|:$/g, ""), animated: r.animated }, 16)
      : escapeHtml(r.emoji);
    return `<span class="reaction">${icon}<span class="reaction-count">${escapeHtml(r.count)}</span></span>`;
  });
  return `<div class="reactions">${items.join("")}</div>`;
}

function renderPoll(p, rc) {
  if (!p) return "";
  const total = p.answers.reduce((sum, a) => sum + a.count, 0);
  const max = Math.max(0, ...p.answers.map((a) => a.count));
  const answers = p.answers
    .map((a) => {
      const pct = total ? Math.round((a.count * 100) / total) : 0;
      const win = p.finalized && max > 0 && a.count === max ? " winner" : "";
      return (
        `<div class="poll-answer${win}"><div class="poll-bar" style="width:${pct}%"></div>` +
        `<span class="poll-text">${emojiHtml(a.emoji, 20)} ${escapeHtml(a.text)}</span>` +
        `<span class="poll-count">${a.count} · ${pct}%</span></div>`
      );
    })
    .join("");
  const status = p.finalized ? "Poll closed" : p.expiry ? `Ends ${escapeHtml(formatDateTime(p.expiry))}` : "";
  return (
    `<div class="poll"><div class="poll-question">${renderMarkdown(p.question, rc, { inline: true })}</div>` +
    `<div class="poll-sub">${p.allow_multiselect ? "Select one or more answers" : "Select one answer"}</div>` +
    `${answers}<div class="poll-sub">${total} ${total === 1 ? "vote" : "votes"}${status ? " · " + status : ""}</div></div>`
  );
}

// ---------------------------------------------------------------------------
// Embeds
// ---------------------------------------------------------------------------

const mediaUrl = (m) => (m ? m.proxy_url || m.url : null);

function fieldColumns(fields) {
  // Discord puts up to 3 consecutive inline fields on one row (12-column grid).
  const cols = new Array(fields.length);
  let group = [];
  const flush = () => {
    const span = 12 / group.length;
    group.forEach((idx, k) => (cols[idx] = `${1 + k * span} / ${1 + (k + 1) * span}`));
    group = [];
  };
  fields.forEach((f, i) => {
    if (f.inline) {
      group.push(i);
      if (group.length === 3) flush();
    } else {
      if (group.length) flush();
      cols[i] = "1 / 13";
    }
  });
  if (group.length) flush();
  return cols;
}

function renderEmbed(e, rc) {
  const imageOnly = !e.title && !e.description && !e.author && !e.fields.length && !e.footer;

  // Plain image / gif links render as bare media, like Discord.
  if (e.type === "gifv" && e.video) {
    return `<video class="att-img gifv" src="${asset(mediaUrl(e.video), rc)}" autoplay loop muted playsinline></video>`;
  }
  if ((e.type === "image" || (e.type === "rich" && imageOnly)) && (e.image || e.thumbnail) && imageOnly) {
    const media = mediaUrl(e.image) || mediaUrl(e.thumbnail);
    return `<a href="${asset(e.url || media, rc)}" ${ext}><img class="att-img" src="${asset(media, rc)}" alt="" loading="lazy"></a>`;
  }

  const color = colorToHex(e.color);
  const style = color ? ` style="border-left-color:${color}"` : "";
  const main = [];

  if (e.provider) {
    main.push(
      `<div class="embed-provider">${e.provider.url ? `<a href="${src(e.provider.url)}" ${ext}>${escapeHtml(e.provider.name)}</a>` : escapeHtml(e.provider.name)}</div>`
    );
  }
  if (e.author) {
    const icon = e.author.icon_url ? `<img class="embed-author-icon" src="${src(e.author.icon_url)}" alt="" loading="lazy">` : "";
    const name = e.author.url ? `<a href="${src(e.author.url)}" ${ext}>${escapeHtml(e.author.name)}</a>` : escapeHtml(e.author.name);
    main.push(`<div class="embed-author">${icon}<span>${name}</span></div>`);
  }
  if (e.title) {
    const title = renderMarkdown(e.title, rc, { inline: true });
    main.push(`<div class="embed-title">${e.url ? `<a href="${src(e.url)}" ${ext}>${title}</a>` : title}</div>`);
  }
  if (e.description) {
    main.push(`<div class="embed-description">${renderMarkdown(e.description, rc)}</div>`);
  }
  if (e.fields.length) {
    const cols = fieldColumns(e.fields);
    main.push(
      `<div class="embed-fields">${e.fields
        .map(
          (f, i) =>
            `<div class="embed-field" style="grid-column:${cols[i]}"><div class="embed-field-name">${renderMarkdown(f.name, rc, { inline: true })}</div>` +
            `<div class="embed-field-value">${renderMarkdown(f.value, rc)}</div></div>`
        )
        .join("")}</div>`
    );
  }

  const isVideo = e.type === "video" && (e.thumbnail || e.video);
  const thumb = !isVideo && e.thumbnail && !e.image
    ? `<a href="${asset(e.thumbnail.url, rc)}" ${ext}><img class="embed-thumbnail" src="${asset(mediaUrl(e.thumbnail), rc)}" alt="" loading="lazy"></a>`
    : "";

  let media = "";
  if (e.image) {
    media = `<a href="${asset(e.image.url, rc)}" ${ext}><img class="embed-image" src="${asset(mediaUrl(e.image), rc)}" alt="" loading="lazy"></a>`;
  } else if (isVideo) {
    const poster = mediaUrl(e.thumbnail);
    media = poster
      ? `<a class="embed-video" href="${asset(e.url || mediaUrl(e.video), rc)}" ${ext}><img src="${asset(poster, rc)}" alt="" loading="lazy"><span class="play">▶</span></a>`
      : `<video class="embed-image" src="${asset(mediaUrl(e.video), rc)}" controls preload="metadata"></video>`;
  }

  let footer = "";
  if (e.footer || e.timestamp) {
    const icon = e.footer && e.footer.icon_url ? `<img class="embed-footer-icon" src="${src(e.footer.icon_url)}" alt="" loading="lazy">` : "";
    const text = e.footer ? escapeHtml(e.footer.text) : "";
    const ts = e.timestamp ? escapeHtml(formatDateTime(e.timestamp)) : "";
    footer = `<div class="embed-footer">${icon}<span>${text}${text && ts ? " • " : ""}${ts}</span></div>`;
  }

  return (
    `<div class="embed"${style}><div class="embed-body"><div class="embed-main">${main.join("")}</div>${thumb}</div>` +
    `${media}${footer}</div>`
  );
}

function renderEmbeds(list, rc) {
  if (!list || !list.length) return "";
  return `<div class="embeds">${list.map((e) => renderEmbed(e, rc)).join("")}</div>`;
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

function edited(ts) {
  return ts ? ` <span class="edited" title="${attr(formatDateTime(ts))}">(edited)</span>` : "";
}

/** Hide content that is only a link already shown as an image/gif embed. */
function contentIsJustMediaLink(content, embeds) {
  const c = content.trim();
  return /^https?:\/\/\S+$/.test(c) && embeds.some((e) => (e.type === "image" || e.type === "gifv") && e.url === c);
}

function renderContent(content, embeds, editedTs, rc) {
  if (!content || contentIsJustMediaLink(content, embeds)) {
    return editedTs ? `<div class="content">${edited(editedTs).trim()}</div>` : "";
  }
  const jumbo = isJumboable(content) ? " jumbo" : "";
  return `<div class="content${jumbo}">${renderMarkdown(content, rc)}${edited(editedTs)}</div>`;
}

function renderForwarded(f, rc) {
  if (!f) return "";
  return (
    `<div class="forward"><div class="forward-label">↱ <em>Forwarded</em></div>` +
    renderContent(f.content, f.embeds, f.edited_timestamp, rc) +
    renderAttachments(f.attachments, rc) +
    renderEmbeds(f.embeds, rc) +
    renderStickers(f.stickers, rc) +
    (f.timestamp ? `<div class="forward-time">${escapeHtml(formatDateTime(f.timestamp))}</div>` : "") +
    `</div>`
  );
}

function renderBody(m, rc) {
  return [
    renderContent(m.content, m.embeds, m.edited_timestamp, rc),
    renderForwarded(m.forwarded, rc),
    renderAttachments(m.attachments, rc),
    renderEmbeds(m.embeds, rc),
    renderStickers(m.stickers, rc),
    renderPoll(m.poll, rc),
    m.thread
      ? `<div class="thread-chip">🧵 <strong>${escapeHtml(m.thread.name)}</strong> <span class="muted">${escapeHtml(m.thread.message_count)} messages</span></div>`
      : "",
    renderReactions(m.reactions),
  ].join("");
}

function renderReplyBar(m, rc, byId) {
  if (m.interaction) {
    const u = m.interaction.user;
    const avatar = u ? `<img class="reply-avatar" src="${src(avatarUrl(u))}" alt="" loading="lazy">` : "";
    const cmd = m.interaction.name ? ` used <span class="mention command">/${escapeHtml(m.interaction.name)}</span>` : " used a command";
    return `<div class="reply">${avatar}<span class="reply-author">${escapeHtml(u ? displayName(u) : "Someone")}</span><span class="reply-content">${cmd}</span></div>`;
  }
  if (!m.reply_to) return "";

  let ref = m.referenced;
  const local = byId.get(m.reply_to);
  if (!ref && local) {
    ref = { id: local.id, author: local.author, content: local.content, has_attachments: local.attachments.length > 0 || local.embeds.length > 0 };
  }
  if (!ref) {
    return `<div class="reply"><span class="reply-content muted"><em>Original message was deleted</em></span></div>`;
  }

  let preview = toPlainText(ref.content, rc).replace(/\s+/g, " ").trim();
  if (preview.length > 150) preview = preview.slice(0, 150) + "…";
  const previewHtml = preview ? escapeHtml(preview) : ref.has_attachments ? "<em>Click to see attachment</em>" : "";
  const inner = byId.has(ref.id)
    ? `<a class="reply-content" href="#m${attr(ref.id)}">${previewHtml || "<em>Jump to message</em>"}</a>`
    : `<span class="reply-content">${previewHtml}</span>`;
  return (
    `<div class="reply"><img class="reply-avatar" src="${src(avatarUrl(ref.author))}" alt="" loading="lazy">` +
    `<span class="reply-author">${escapeHtml(displayName(ref.author))}</span>${inner}</div>`
  );
}

function renderMessage(m, prev, rc, byId) {
  const id = attr(m.id);
  const time = formatDateTime(m.timestamp);
  const grouped =
    prev &&
    prev.author &&
    m.author &&
    prev.author.id === m.author.id &&
    !m.reply_to &&
    !m.interaction &&
    new Date(m.timestamp) - new Date(prev.timestamp) < GROUP_WINDOW_MS;

  if (grouped) {
    return (
      `<div class="msg cont" id="m${id}"><span class="hover-time" title="${attr(time)}">${escapeHtml(time.slice(11, 16))}</span>` +
      `<div class="msg-main">${renderBody(m, rc)}</div></div>`
    );
  }

  const name = m.author ? displayName(m.author) : "Unknown";
  const bot = m.author && m.author.bot ? `<span class="bot-tag">APP</span>` : "";
  return (
    `<div class="msg group-start" id="m${id}">${renderReplyBar(m, rc, byId)}<div class="msg-main">` +
    `<img class="avatar" src="${src(avatarUrl(m.author))}" alt="" loading="lazy">` +
    `<div class="meta"><span class="author" title="${attr(m.author ? m.author.username : "")}">${escapeHtml(name)}</span>${bot}` +
    `<span class="time" title="${attr(time)}">${escapeHtml(time)}</span></div>` +
    `${renderBody(m, rc)}</div></div>`
  );
}

const HTML_FORMAT = {
  user: (n) => `<span class="author">${escapeHtml(n)}</span>`,
  strong: (s) => `<strong>${escapeHtml(s)}</strong>`,
  text: (s) => escapeHtml(s),
};

const SYSTEM_ICONS = {
  1: ["→", "green"],
  2: ["←", "red"],
  3: ["📞", ""],
  4: ["✎", ""],
  5: ["✎", ""],
  6: ["📌", ""],
  7: ["→", "green"],
  8: ["◆", "pink"],
  9: ["◆", "pink"],
  10: ["◆", "pink"],
  11: ["◆", "pink"],
  18: ["#", ""],
  24: ["⛨", ""],
  46: ["📊", ""],
};

function renderSystem(m, rc, byId) {
  const id = attr(m.id);
  const time = formatDateTime(m.timestamp);
  const [icon, cls] = SYSTEM_ICONS[m.type] || ["•", ""];
  let text = describeSystemMessage(m, HTML_FORMAT);
  if (m.type === 6 && m.reference && m.reference.message_id && byId.has(m.reference.message_id)) {
    text += ` <a href="#m${attr(m.reference.message_id)}">See message</a>`;
  }
  const known = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 18]);
  const extra = known.has(m.type) ? "" : renderContent(m.content, m.embeds, null, rc) + renderEmbeds(m.embeds, rc);
  return (
    `<div class="msg system group-start" id="m${id}"><span class="sys-icon ${cls}">${icon}</span><div class="msg-main">` +
    `<span class="sys-text">${text}</span><span class="time" title="${attr(time)}">${escapeHtml(time)}</span>${extra}</div></div>`
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

// Two palettes; the page follows the OS theme and a CSS-only switch flips it.
const DARK_VARS = `
  --bg: #0d0f14; --chat: #15171e; --surface: #1c1f28; --surface-2: #242834; --border: #2a2e3a;
  --text: #dde0e8; --text-strong: #f6f7fb; --muted: #8b91a3; --link: #4cc2ff;
  --accent: #2dd4bf; --accent-2: #38bdf8; --accent-ink: #04201d; --hover: rgba(255,255,255,.028);
  --mention-bg: rgba(56,189,248,.16); --mention-fg: #7dd3fc; --mention-hover: #0284c7;
  --code-bg: #101217; --quote: #3a3f4d; --spoiler: #0a0b0f; --shadow: 0 10px 30px rgba(0,0,0,.35);
  color-scheme: dark;`;

const LIGHT_VARS = `
  --bg: #eef1f6; --chat: #ffffff; --surface: #f4f6fa; --surface-2: #e8ebf2; --border: #e0e4ec;
  --text: #2a2e39; --text-strong: #0f1218; --muted: #697083; --link: #0b6fc0;
  --accent: #0d9488; --accent-2: #0284c7; --accent-ink: #ffffff; --hover: rgba(15,18,24,.035);
  --mention-bg: rgba(2,132,199,.12); --mention-fg: #0369a1; --mention-hover: #0284c7;
  --code-bg: #f1f3f8; --quote: #c8cdd9; --spoiler: #22252e; --shadow: 0 10px 30px rgba(20,30,60,.08);
  color-scheme: light;`;

const CSS = `
:root {${DARK_VARS} }
:root:has(#theme:checked) {${LIGHT_VARS} }
@media (prefers-color-scheme: light) {
  :root {${LIGHT_VARS} }
  :root:has(#theme:checked) {${DARK_VARS} }
}
:root[data-theme="light"] {${LIGHT_VARS} }
:root[data-theme="dark"] {${DARK_VARS} }
* { box-sizing: border-box; }
html { scroll-behavior: smooth; scroll-padding-top: 72px; }
body { margin: 0; background: var(--bg); color: var(--text); font: 15px/1.4 "Inter", "Segoe UI", "Noto Sans", "Helvetica Neue", Arial, sans-serif; -webkit-font-smoothing: antialiased; }
a { color: var(--link); text-decoration: none; } a:hover { text-decoration: underline; }
.muted { color: var(--muted); }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

/* ---- top bar ---------------------------------------------------------- */
.topbar { position: sticky; top: 0; z-index: 5; display: flex; align-items: center; gap: 12px; padding: 10px 20px; background: color-mix(in srgb, var(--bg) 82%, transparent); backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px); border-bottom: 1px solid var(--border); }
.brand { display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 600; color: var(--muted); white-space: nowrap; }
.brand-mark { width: 22px; height: 22px; border-radius: 7px; background: linear-gradient(135deg, var(--accent), var(--accent-2)); display: grid; place-items: center; color: var(--accent-ink); font-size: 13px; font-weight: 800; }
.topbar-title { flex: 1; min-width: 0; font-size: 14px; font-weight: 600; color: var(--text-strong); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tb-btn { display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 12px; border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--text); font-size: 12px; font-weight: 600; cursor: pointer; user-select: none; white-space: nowrap; }
.tb-btn:hover { background: var(--surface-2); text-decoration: none; }
.tb-menu { position: relative; }
.tb-menu > summary { list-style: none; } .tb-menu > summary::-webkit-details-marker { display: none; }
.tb-menu[open] > summary { background: var(--surface-2); }
.tb-pop { position: absolute; right: 0; top: 38px; width: 240px; max-height: 60vh; overflow: auto; padding: 6px; background: var(--chat); border: 1px solid var(--border); border-radius: 12px; box-shadow: var(--shadow); }
.tb-pop a { display: flex; justify-content: space-between; gap: 8px; padding: 6px 10px; border-radius: 8px; color: var(--text); font-size: 13px; }
.tb-pop a:hover { background: var(--surface); text-decoration: none; }
.tb-pop a span { color: var(--muted); font-variant-numeric: tabular-nums; }
.theme-icon::before { content: "☾"; } :root:has(#theme:checked) .theme-icon::before { content: "☀"; }
@media (prefers-color-scheme: light) { .theme-icon::before { content: "☀"; } :root:has(#theme:checked) .theme-icon::before { content: "☾"; } }

/* ---- hero ------------------------------------------------------------- */
.wrap { max-width: 1180px; margin: 0 auto; padding: 24px 20px 48px; }
.hero { display: flex; gap: 20px; align-items: flex-start; padding: 22px; background: var(--chat); border: 1px solid var(--border); border-radius: 18px; box-shadow: var(--shadow); }
.hero-icon { flex: none; width: 76px; height: 76px; border-radius: 22px; object-fit: cover; background: linear-gradient(135deg, var(--accent), var(--accent-2)); color: var(--accent-ink); display: grid; place-items: center; font-size: 26px; font-weight: 800; }
.hero-main { flex: 1; min-width: 0; }
.hero-kicker { font-size: 12px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); }
.hero h1 { margin: 2px 0 0; font-size: 24px; line-height: 1.25; color: var(--text-strong); overflow-wrap: anywhere; }
.hero h1 .hash { color: var(--muted); font-weight: 500; margin-right: 2px; }
.hero-topic { margin: 6px 0 0; color: var(--text); font-size: 14px; }
.hero-link { display: inline-block; margin-top: 6px; font-size: 13px; overflow-wrap: anywhere; }
.chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
.chip { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px; background: var(--surface); border: 1px solid var(--border); font-size: 12px; color: var(--text); }
.chip b { color: var(--text-strong); font-variant-numeric: tabular-nums; }
.chip.warn { background: rgba(251,191,36,.12); border-color: rgba(251,191,36,.35); color: #f59e0b; }
.people { margin-top: 14px; }
.people > summary { cursor: pointer; font-size: 13px; font-weight: 600; color: var(--muted); }
.people ul { display: flex; flex-wrap: wrap; gap: 6px; margin: 10px 0 0; padding: 0; list-style: none; }
.people li { display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px 3px 3px; border-radius: 999px; background: var(--surface); font-size: 13px; }
.people li img { width: 22px; height: 22px; border-radius: 50%; }
.people li span { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }

/* ---- chat ------------------------------------------------------------- */
.chat { margin-top: 18px; padding: 6px 0 22px; background: var(--chat); border: 1px solid var(--border); border-radius: 18px; overflow: hidden; }
.empty { padding: 48px 20px; text-align: center; color: var(--muted); }
.page-foot { margin-top: 18px; text-align: center; font-size: 12px; color: var(--muted); }
body.embedded { background: var(--chat); }
body.embedded .chat { margin: 0; border: 0; border-radius: 0; }

.divider { display: flex; align-items: center; margin: 22px 20px 6px; color: var(--muted); font-size: 12px; font-weight: 600; }
.divider::before, .divider::after { content: ""; flex: 1; height: 1px; background: var(--border); }
.divider span { padding: 2px 10px; border: 1px solid var(--border); border-radius: 999px; background: var(--chat); }

.msg { position: relative; padding: 2px 48px 2px 76px; min-height: 22px; }
.msg.group-start { margin-top: 14px; }
.divider + .msg { margin-top: 4px; }
.msg:hover { background: var(--hover); }
.msg:target { background: color-mix(in srgb, var(--accent) 12%, transparent); box-shadow: inset 2px 0 0 var(--accent); }
.msg-main { position: relative; min-width: 0; }
.avatar { position: absolute; left: -58px; top: 2px; width: 40px; height: 40px; border-radius: 50%; background: var(--surface-2); }
.meta { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px; }
.author { font-weight: 600; color: var(--text-strong); }
.time { font-size: 12px; color: var(--muted); margin-left: 4px; font-variant-numeric: tabular-nums; }
.bot-tag { align-self: center; background: linear-gradient(135deg, var(--accent), var(--accent-2)); color: var(--accent-ink); font-size: 10px; font-weight: 700; line-height: 15px; padding: 0 5px; border-radius: 4px; }
.hover-time { position: absolute; left: 0; width: 68px; text-align: center; font-size: 11px; line-height: 22px; color: var(--muted); visibility: hidden; font-variant-numeric: tabular-nums; }
.msg.cont:hover .hover-time { visibility: visible; }
.edited { font-size: 10px; color: var(--muted); }

.reply { position: relative; display: flex; align-items: center; gap: 5px; margin-bottom: 4px; font-size: 13px; line-height: 18px; color: var(--muted); min-width: 0; }
.reply::before { content: ""; position: absolute; left: -40px; top: 8px; width: 34px; height: 12px; border-left: 2px solid var(--quote); border-top: 2px solid var(--quote); border-top-left-radius: 6px; }
.reply-avatar { width: 16px; height: 16px; border-radius: 50%; flex: none; }
.reply-author { font-weight: 600; color: var(--text-strong); opacity: .85; flex: none; }
.reply-content { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--muted); min-width: 0; }
a.reply-content:hover { color: var(--text-strong); text-decoration: none; }

.content { overflow-wrap: anywhere; }
.content.jumbo { font-size: 44px; line-height: 1.2; }
.emoji { width: 22px; height: 22px; vertical-align: bottom; object-fit: contain; }
.jumbo .emoji { width: 48px; height: 48px; }
.content h1, .content h2, .content h3, .embed-description h1, .embed-description h2, .embed-description h3 { margin: 8px 0 4px; color: var(--text-strong); line-height: 1.375; font-weight: 700; }
.content h1 { font-size: 24px; } .content h2 { font-size: 20px; } .content h3 { font-size: 16px; }
.subtext { display: block; font-size: 12px; color: var(--muted); }
.content ul, .content ol, .embed-description ul, .embed-description ol { margin: 4px 0 0 16px; padding: 0 0 0 8px; }
blockquote { position: relative; margin: 0; padding: 0 8px 0 12px; }
blockquote::before { content: ""; position: absolute; left: 0; top: 0; bottom: 0; width: 4px; border-radius: 4px; background: var(--quote); }
code.inline { font-family: "JetBrains Mono", "Cascadia Code", Consolas, Menlo, Monaco, "Courier New", monospace; font-size: 85%; background: var(--code-bg); border: 1px solid var(--border); border-radius: 5px; padding: 0 .25em; white-space: pre-wrap; }
pre.codeblock { margin: 6px 0 0; max-width: 90%; background: var(--code-bg); border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; overflow-x: auto; white-space: pre-wrap; font: 13.5px/1.5 "JetBrains Mono", "Cascadia Code", Consolas, Menlo, Monaco, "Courier New", monospace; color: var(--text); }

.mention { background: var(--mention-bg); color: var(--mention-fg); border-radius: 4px; padding: 0 3px; font-weight: 500; unicode-bidi: plaintext; }
.mention:hover { background: var(--mention-hover); color: #fff; }
.mention.role:hover { filter: brightness(1.2); }
.timestamp { background: var(--surface-2); border-radius: 4px; padding: 0 3px; }

.spoiler input, .spoiler-media input { display: none; }
.spoiler-text { border-radius: 4px; padding: 0 2px; background: var(--surface-2); }
.spoiler input:not(:checked) + .spoiler-text { background: var(--spoiler); color: transparent; cursor: pointer; }
.spoiler input:not(:checked) + .spoiler-text * { opacity: 0; pointer-events: none; }
.spoiler-media { position: relative; display: inline-block; cursor: pointer; overflow: hidden; border-radius: 10px; }
.spoiler-media-inner { display: block; }
.spoiler-media input:not(:checked) ~ .spoiler-media-inner { filter: blur(44px); pointer-events: none; }
.spoiler-tag { position: absolute; top: 50%; left: 50%; transform: translate(-50%,-50%); background: rgba(0,0,0,.65); color: #fff; font-size: 13px; font-weight: 700; letter-spacing: .05em; padding: 8px 14px; border-radius: 999px; }
.spoiler-media input:checked ~ .spoiler-tag { display: none; }

.attachments, .embeds { display: flex; flex-direction: column; align-items: flex-start; gap: 6px; margin-top: 4px; }
.att-img { display: block; max-width: min(550px, 100%); max-height: 350px; border-radius: 10px; margin-top: 4px; background: var(--surface); }
.att-video-wrap { display: flex; flex-direction: column; gap: 3px; max-width: min(550px, 100%); }
.att-video-meta { font-size: 12px; overflow-wrap: anywhere; }
.att-file { padding: 10px 12px; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; width: min(432px, 100%); }
.att-row { display: flex; align-items: center; gap: 10px; min-width: 0; }
.att-row a { overflow-wrap: anywhere; font-weight: 500; }
.att-icon { font-size: 28px; line-height: 1; }
.att-size { font-size: 12px; color: var(--muted); }
.att-audio audio { width: 100%; margin-top: 8px; }
.sticker { display: block; width: 160px; height: 160px; object-fit: contain; margin-top: 4px; }
.sticker-missing { color: var(--muted); font-style: italic; }

.embed { max-width: 520px; background: var(--surface); border: 1px solid var(--border); border-left: 4px solid var(--surface-2); border-radius: 8px; padding: 8px 16px 16px 12px; margin-top: 4px; }
.embed-body { display: flex; gap: 16px; }
.embed-main { flex: 1; min-width: 0; }
.embed-provider { margin-top: 8px; font-size: 12px; color: var(--muted); } .embed-provider a { color: var(--muted); }
.embed-author { display: flex; align-items: center; gap: 8px; margin-top: 8px; font-size: 14px; font-weight: 600; color: var(--text-strong); } .embed-author a { color: var(--text-strong); }
.embed-author-icon { width: 24px; height: 24px; border-radius: 50%; }
.embed-title { margin-top: 8px; font-size: 15px; font-weight: 700; color: var(--text-strong); }
.embed-description { margin-top: 8px; font-size: 14px; line-height: 1.3; overflow-wrap: anywhere; }
.embed-fields { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); gap: 8px; margin-top: 8px; }
.embed-field { min-width: 0; font-size: 14px; line-height: 1.3; }
.embed-field-name { font-weight: 700; color: var(--text-strong); margin-bottom: 2px; }
.embed-thumbnail { display: block; max-width: 80px; max-height: 80px; border-radius: 6px; margin-top: 8px; object-fit: contain; }
.embed-image { display: block; max-width: 100%; max-height: 300px; border-radius: 6px; margin-top: 16px; }
.embed-video { position: relative; display: inline-block; margin-top: 16px; }
.embed-video img { display: block; max-width: 100%; max-height: 300px; border-radius: 6px; }
.play { position: absolute; inset: 0; margin: auto; width: 48px; height: 48px; border-radius: 50%; background: rgba(0,0,0,.65); color: #fff; display: flex; align-items: center; justify-content: center; font-size: 20px; }
.embed-footer { display: flex; align-items: center; gap: 8px; margin-top: 8px; font-size: 12px; color: var(--muted); }
.embed-footer-icon { width: 20px; height: 20px; border-radius: 50%; }

.forward { margin-top: 4px; padding-left: 12px; border-left: 4px solid var(--quote); border-radius: 4px; }
.forward-label { font-size: 13px; color: var(--muted); }
.forward-time { font-size: 12px; color: var(--muted); margin-top: 2px; }

.reactions { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 6px; }
.reaction { display: inline-flex; align-items: center; gap: 6px; background: var(--surface); border: 1px solid var(--border); border-radius: 999px; padding: 2px 9px; font-size: 14px; }
.reaction .emoji { width: 16px; height: 16px; }
.reaction-count { font-size: 13px; font-weight: 600; color: var(--muted); font-variant-numeric: tabular-nums; }

.poll { width: min(440px, 100%); background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 12px 16px; margin-top: 4px; }
.poll-question { font-weight: 700; color: var(--text-strong); }
.poll-sub { font-size: 12px; color: var(--muted); margin: 4px 0 8px; }
.poll-answer { position: relative; display: flex; justify-content: space-between; gap: 8px; padding: 8px 12px; margin-bottom: 8px; border-radius: 10px; background: var(--chat); border: 1px solid var(--border); overflow: hidden; }
.poll-bar { position: absolute; left: 0; top: 0; bottom: 0; background: color-mix(in srgb, var(--accent-2) 28%, transparent); }
.poll-answer.winner .poll-bar { background: color-mix(in srgb, var(--accent) 38%, transparent); }
.poll-text, .poll-count { position: relative; }
.poll-count { font-size: 13px; color: var(--muted); white-space: nowrap; }

.thread-chip { display: inline-block; margin-top: 4px; padding: 6px 12px; background: var(--surface); border: 1px solid var(--border); border-radius: 10px; font-size: 14px; }

.msg.system { color: var(--muted); }
.sys-icon { position: absolute; left: 30px; top: 2px; width: 18px; text-align: center; font-size: 15px; }
.sys-icon.green { color: #22c55e; } .sys-icon.red { color: #ef4444; } .sys-icon.pink { color: #f472b6; }
.sys-text .author { color: var(--text-strong); }

@media (max-width: 640px) {
  .wrap { padding: 12px 10px 32px; }
  .hero { flex-direction: column; gap: 12px; padding: 16px; }
  .hero-icon { width: 56px; height: 56px; border-radius: 16px; font-size: 20px; }
  .msg { padding-right: 12px; padding-left: 64px; }
  .avatar { left: -50px; width: 36px; height: 36px; }
  .reply::before { left: -32px; width: 26px; }
  .brand span { display: none; }
}
@media print {
  :root, :root:has(#theme:checked) {${LIGHT_VARS} }
  .topbar, .people { display: none; }
  body, .chat, .hero { background: #fff; box-shadow: none; }
}
`;

function dayKey(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "unknown";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Link to the channel in Discord's web app. */
export function channelUrl(ctx) {
  const guildId = ctx.guild && ctx.guild.id ? ctx.guild.id : "@me";
  return `https://discord.com/channels/${guildId}/${ctx.channel.id}`;
}

/** Message counts per author, most active first. */
function participants(messages) {
  const map = new Map();
  for (const m of messages) {
    if (!m.author || isSystemMessage(m)) continue;
    const entry = map.get(m.author.id) || { user: m.author, count: 0 };
    entry.count++;
    map.set(m.author.id, entry);
  }
  return [...map.values()].sort((a, b) => b.count - a.count);
}

function renderHero(messages, ctx, rc, people) {
  const name = ctx.guild ? ctx.guild.name : "Direct messages";
  const iconUrl = (ctx.guild && ctx.guild.icon_url) || ctx.channel.icon_url;
  const icon = iconUrl
    ? `<img class="hero-icon" src="${src(iconUrl)}" alt="">`
    : `<div class="hero-icon" aria-hidden="true">${escapeHtml(initials(ctx.guild ? ctx.guild.name : ctx.channel.name))}</div>`;
  const hash = ctx.guild ? `<span class="hash">#</span>` : "";
  const topic = ctx.channel.topic ? `<p class="hero-topic">${renderMarkdown(ctx.channel.topic, rc, { inline: true })}</p>` : "";
  const url = channelUrl(ctx);

  const first = messages.length ? messages[0].timestamp : null;
  const last = messages.length ? messages[messages.length - 1].timestamp : null;
  const span = first ? `${escapeHtml(formatDateTime(first).slice(0, 10))} → ${escapeHtml(formatDateTime(last).slice(0, 10))}` : "—";
  const attachments = messages.reduce((n, m) => n + m.attachments.length + (m.forwarded ? m.forwarded.attachments.length : 0), 0);
  const range = ctx.range && (ctx.range.after || ctx.range.before)
    ? `<span class="chip">Filter <b>${ctx.range.after ? escapeHtml(formatDateTime(ctx.range.after)) : "…"} → ${ctx.range.before ? escapeHtml(formatDateTime(ctx.range.before)) : "…"}</b></span>`
    : "";

  const chips = [
    `<span class="chip"><b>${messages.length.toLocaleString("en-US")}</b> messages</span>`,
    `<span class="chip"><b>${people.length.toLocaleString("en-US")}</b> participants</span>`,
    `<span class="chip"><b>${attachments.toLocaleString("en-US")}</b> attachments</span>`,
    `<span class="chip">${span}</span>`,
    range,
    `<span class="chip">Exported <b>${escapeHtml(formatDateTime(ctx.exportedAt))}</b></span>`,
    ctx.partial ? `<span class="chip warn">Partial export</span>` : "",
  ].join("");

  const list = people
    .slice(0, 100)
    .map((p) => `<li><img src="${src(avatarUrl(p.user))}" alt="" loading="lazy">${escapeHtml(displayName(p.user))}<span>${p.count.toLocaleString("en-US")}</span></li>`)
    .join("");
  const peopleBlock = people.length
    ? `<details class="people"><summary>Participants (${people.length.toLocaleString("en-US")})</summary><ul>${list}</ul></details>`
    : "";

  return (
    `<section class="hero">${icon}<div class="hero-main"><div class="hero-kicker">${escapeHtml(name)}</div>` +
    `<h1>${hash}${escapeHtml(ctx.channel.name)}</h1>${topic}` +
    `<a class="hero-link" href="${src(url)}" ${ext}>${escapeHtml(url)} ↗</a>` +
    `<div class="chips">${chips}</div>${peopleBlock}</div></section>`
  );
}

/**
 * Render a self-contained HTML page.
 * @param {object[]} messages normalized messages, oldest first
 * @param {object} ctx export context (guild, channel, roles, channels, ...)
 * @param {{embedded?: boolean}} [options] `embedded` renders only the message list (used for the live preview)
 */
export function toHTML(messages, ctx, options = {}) {
  const rc = buildRenderContext(messages, ctx);
  rc.localAssets = ctx.localAssets || null;
  const title = ctx.guild ? `${ctx.guild.name} / #${ctx.channel.name}` : ctx.channel.name;
  const byId = new Map(messages.map((m) => [m.id, m]));
  const parts = [];
  const days = [];
  let prev = null;
  let prevDay = null;

  for (const m of messages) {
    const day = dayLabel(m.timestamp);
    if (day !== prevDay) {
      const key = dayKey(m.timestamp);
      days.push({ key, label: day, count: 0 });
      parts.push(`<div class="divider" role="separator" id="d-${attr(key)}"><span>${escapeHtml(day)}</span></div>`);
      prevDay = day;
      prev = null;
    }
    days[days.length - 1].count++;
    if (isSystemMessage(m)) {
      parts.push(renderSystem(m, rc, byId));
      prev = null;
    } else {
      parts.push(renderMessage(m, prev, rc, byId));
      prev = m;
    }
  }

  const chat = `<main class="chat" id="messages">${parts.length ? parts.join("\n") : `<div class="empty">No messages in this export.</div>`}</main>`;
  const head =
    `<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n` +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' https: data: blob:; media-src 'self' https: blob:; style-src 'unsafe-inline'">\n` +
    `<meta name="referrer" content="no-referrer">\n<meta name="generator" content="discord-message-exporter">\n` +
    `<title>${escapeHtml(title)}</title>\n<style>${CSS}</style>`;

  if (options.embedded) {
    const dataTheme = options.theme ? ` data-theme="${attr(options.theme)}"` : "";
    return `<!DOCTYPE html>\n<html lang="en"${dataTheme}>\n<head>\n${head}\n</head>\n<body class="embedded">\n${chat}\n</body>\n</html>\n`;
  }

  const people = participants(messages);
  const dayLinks = days
    .map((d) => `<a href="#d-${attr(d.key)}">${escapeHtml(d.label)}<span>${d.count.toLocaleString("en-US")}</span></a>`)
    .join("");
  const jump = days.length > 1
    ? `<details class="tb-menu"><summary class="tb-btn">Jump to date</summary><nav class="tb-pop">${dayLinks}</nav></details>`
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
${head}
</head>
<body id="top">
<input type="checkbox" id="theme" class="sr-only" aria-label="Switch light/dark theme">
<header class="topbar">
  <div class="brand"><span class="brand-mark" aria-hidden="true">↓</span><span>Message Exporter</span></div>
  <div class="topbar-title">${escapeHtml(title)}</div>
  ${jump}
  <a class="tb-btn" href="#top">↑ Top</a>
  <a class="tb-btn" href="#end">↓ End</a>
  <label class="tb-btn" for="theme" title="Switch light/dark theme"><span class="theme-icon" aria-hidden="true"></span>Theme</label>
</header>
<div class="wrap">
${renderHero(messages, ctx, rc, people)}
${chat}
<p class="page-foot" id="end">Generated by Message Exporter · open source, local-only · not affiliated with Discord Inc.</p>
</div>
</body>
</html>
`;
}
