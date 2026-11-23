// Self-contained, Discord-styled HTML export.
import { escapeHtml, isJumboable, renderMarkdown, safeUrl, toPlainText } from "./markdown.js";
import { avatarUrl, buildRenderContext, describeSystemMessage, displayName, isSystemMessage } from "./normalize.js";
import { colorToHex, emojiUrl, formatDateTime } from "./util.js";

const GROUP_WINDOW_MS = 7 * 60 * 1000;

const attr = (v) => escapeHtml(v);
const src = (url) => escapeHtml(safeUrl(url));
const ext = `target="_blank" rel="noopener noreferrer"`;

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

function renderAttachment(a) {
  const type = a.content_type || "";
  const href = src(a.url);
  const media = src(a.proxy_url || a.url);
  const alt = attr(a.description || a.filename);
  let html;
  if (type.startsWith("image/")) {
    html = `<a href="${href}" ${ext}><img class="att-img" src="${media}" alt="${alt}" title="${alt}" loading="lazy"></a>`;
  } else if (type.startsWith("video/")) {
    html = `<video class="att-img" src="${media}" controls preload="metadata"></video>`;
  } else if (type.startsWith("audio/")) {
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

function renderAttachments(list) {
  if (!list || !list.length) return "";
  return `<div class="attachments">${list.map(renderAttachment).join("")}</div>`;
}

function renderStickers(list) {
  if (!list || !list.length) return "";
  return list
    .map((s) =>
      s.url
        ? `<img class="sticker" src="${src(s.url)}" alt="${attr(s.name)}" title="${attr(s.name)}" loading="lazy">`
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
    return `<video class="att-img gifv" src="${src(mediaUrl(e.video))}" autoplay loop muted playsinline></video>`;
  }
  if ((e.type === "image" || (e.type === "rich" && imageOnly)) && (e.image || e.thumbnail) && imageOnly) {
    const media = mediaUrl(e.image) || mediaUrl(e.thumbnail);
    return `<a href="${src(e.url || media)}" ${ext}><img class="att-img" src="${src(media)}" alt="" loading="lazy"></a>`;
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
    ? `<a href="${src(e.thumbnail.url)}" ${ext}><img class="embed-thumbnail" src="${src(mediaUrl(e.thumbnail))}" alt="" loading="lazy"></a>`
    : "";

  let media = "";
  if (e.image) {
    media = `<a href="${src(e.image.url)}" ${ext}><img class="embed-image" src="${src(mediaUrl(e.image))}" alt="" loading="lazy"></a>`;
  } else if (isVideo) {
    const poster = mediaUrl(e.thumbnail);
    media = poster
      ? `<a class="embed-video" href="${src(e.url || mediaUrl(e.video))}" ${ext}><img src="${src(poster)}" alt="" loading="lazy"><span class="play">▶</span></a>`
      : `<video class="embed-image" src="${src(mediaUrl(e.video))}" controls preload="metadata"></video>`;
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
    renderAttachments(f.attachments) +
    renderEmbeds(f.embeds, rc) +
    renderStickers(f.stickers) +
    (f.timestamp ? `<div class="forward-time">${escapeHtml(formatDateTime(f.timestamp))}</div>` : "") +
    `</div>`
  );
}

function renderBody(m, rc) {
  return [
    renderContent(m.content, m.embeds, m.edited_timestamp, rc),
    renderForwarded(m.forwarded, rc),
    renderAttachments(m.attachments),
    renderEmbeds(m.embeds, rc),
    renderStickers(m.stickers),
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

const CSS = `
:root { color-scheme: dark; }
* { box-sizing: border-box; }
body { margin: 0; background: #313338; color: #dbdee1; font: 16px/1.375 "gg sans", "Noto Sans", "Helvetica Neue", Helvetica, Arial, sans-serif; }
a { color: #00a8fc; text-decoration: none; } a:hover { text-decoration: underline; }
header { position: sticky; top: 0; z-index: 2; background: #313338; padding: 12px 16px; border-bottom: 1px solid #1f2023; box-shadow: 0 1px 0 rgba(0,0,0,.2); }
header h1 { margin: 0; font-size: 16px; color: #f2f3f5; }
header p { margin: 2px 0 0; font-size: 12px; color: #949ba4; }
main { padding: 8px 0 40px; }
.muted { color: #949ba4; }

.divider { display: flex; align-items: center; margin: 24px 16px 8px; color: #949ba4; font-size: 12px; font-weight: 600; }
.divider::before, .divider::after { content: ""; flex: 1; height: 1px; background: #3f4147; }
.divider span { padding: 0 8px; }

.msg { position: relative; padding: 2px 48px 2px 72px; min-height: 22px; }
.msg.group-start { margin-top: 17px; }
.divider + .msg { margin-top: 0; }
.msg:hover { background: #2e3035; }
.msg-main { position: relative; min-width: 0; }
.avatar { position: absolute; left: -56px; top: 2px; width: 40px; height: 40px; border-radius: 50%; }
.meta { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px; }
.author { font-weight: 500; color: #f2f3f5; }
.time { font-size: 12px; color: #949ba4; margin-left: 4px; }
.bot-tag { align-self: center; background: #5865f2; color: #fff; font-size: 10px; font-weight: 600; line-height: 15px; padding: 0 4px; border-radius: 3px; }
.hover-time { position: absolute; left: 0; width: 64px; text-align: center; font-size: 11px; line-height: 22px; color: #949ba4; visibility: hidden; }
.msg.cont:hover .hover-time { visibility: visible; }
.edited { font-size: 10px; color: #949ba4; }

.reply { position: relative; display: flex; align-items: center; gap: 4px; margin-bottom: 4px; font-size: 14px; line-height: 18px; color: #b5bac1; min-width: 0; }
.reply::before { content: ""; position: absolute; left: -38px; top: 8px; width: 33px; height: 13px; border-left: 2px solid #4e5058; border-top: 2px solid #4e5058; border-top-left-radius: 6px; }
.reply-avatar { width: 16px; height: 16px; border-radius: 50%; flex: none; }
.reply-author { font-weight: 500; color: #f2f3f5; opacity: .8; flex: none; }
.reply-content { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #b5bac1; min-width: 0; }
a.reply-content:hover { color: #f2f3f5; text-decoration: none; }

.content { overflow-wrap: anywhere; }
.content.jumbo { font-size: 44px; line-height: 1.2; }
.emoji { width: 22px; height: 22px; vertical-align: bottom; object-fit: contain; }
.jumbo .emoji { width: 48px; height: 48px; }
.content h1, .content h2, .content h3, .embed-description h1, .embed-description h2, .embed-description h3 { margin: 8px 0 4px; color: #f2f3f5; line-height: 1.375; font-weight: 700; }
.content h1 { font-size: 24px; } .content h2 { font-size: 20px; } .content h3 { font-size: 16px; }
.subtext { display: block; font-size: 12px; color: #949ba4; }
.content ul, .content ol, .embed-description ul, .embed-description ol { margin: 4px 0 0 16px; padding: 0 0 0 8px; }
blockquote { position: relative; margin: 0; padding: 0 8px 0 12px; }
blockquote::before { content: ""; position: absolute; left: 0; top: 0; bottom: 0; width: 4px; border-radius: 4px; background: #4e5058; }
code.inline { font-family: "gg mono", "Source Code Pro", Consolas, Menlo, Monaco, "Courier New", monospace; font-size: 85%; background: #2b2d31; border: 1px solid #1e1f22; border-radius: 4px; padding: 0 .2em; white-space: pre-wrap; }
pre.codeblock { margin: 6px 0 0; max-width: 90%; background: #2b2d31; border: 1px solid #1e1f22; border-radius: 4px; padding: 8px; overflow-x: auto; white-space: pre-wrap; font: 14px/1.125rem "gg mono", "Source Code Pro", Consolas, Menlo, Monaco, "Courier New", monospace; color: #dbdee1; }

.mention { background: rgba(88,101,242,.3); color: #c9cdfb; border-radius: 3px; padding: 0 2px; font-weight: 500; unicode-bidi: plaintext; }
.mention:hover { background: #5865f2; color: #fff; }
.mention.role:hover { filter: brightness(1.2); }
.timestamp { background: rgba(255,255,255,.06); border-radius: 3px; padding: 0 2px; }

.spoiler input, .spoiler-media input { display: none; }
.spoiler-text { border-radius: 4px; padding: 0 2px; background: rgba(255,255,255,.1); }
.spoiler input:not(:checked) + .spoiler-text { background: #1e1f22; color: transparent; cursor: pointer; }
.spoiler input:not(:checked) + .spoiler-text * { opacity: 0; pointer-events: none; }
.spoiler-media { position: relative; display: inline-block; cursor: pointer; overflow: hidden; border-radius: 8px; }
.spoiler-media-inner { display: block; }
.spoiler-media input:not(:checked) ~ .spoiler-media-inner { filter: blur(44px); pointer-events: none; }
.spoiler-tag { position: absolute; top: 50%; left: 50%; transform: translate(-50%,-50%); background: rgba(0,0,0,.6); color: #fff; font-size: 15px; font-weight: 600; padding: 8px 12px; border-radius: 20px; }
.spoiler-media input:checked ~ .spoiler-tag { display: none; }

.attachments, .embeds { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; margin-top: 4px; }
.att-img { display: block; max-width: min(550px, 100%); max-height: 350px; border-radius: 8px; margin-top: 4px; }
.att-file { padding: 10px; background: #2b2d31; border: 1px solid #1e1f22; border-radius: 8px; width: min(432px, 100%); }
.att-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.att-row a { overflow-wrap: anywhere; }
.att-icon { font-size: 30px; line-height: 1; }
.att-size { font-size: 12px; color: #949ba4; }
.att-audio audio { width: 100%; margin-top: 8px; }
.sticker { display: block; width: 160px; height: 160px; object-fit: contain; margin-top: 4px; }
.sticker-missing { color: #949ba4; font-style: italic; }

.embed { max-width: 520px; background: #2b2d31; border-left: 4px solid #1e1f22; border-radius: 4px; padding: 8px 16px 16px 12px; margin-top: 4px; }
.embed-body { display: flex; gap: 16px; }
.embed-main { flex: 1; min-width: 0; }
.embed-provider { margin-top: 8px; font-size: 12px; color: #b5bac1; } .embed-provider a { color: #b5bac1; }
.embed-author { display: flex; align-items: center; gap: 8px; margin-top: 8px; font-size: 14px; font-weight: 600; color: #f2f3f5; } .embed-author a { color: #f2f3f5; }
.embed-author-icon { width: 24px; height: 24px; border-radius: 50%; }
.embed-title { margin-top: 8px; font-size: 16px; font-weight: 600; color: #f2f3f5; }
.embed-description { margin-top: 8px; font-size: 14px; line-height: 1.125rem; overflow-wrap: anywhere; }
.embed-fields { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); gap: 8px; margin-top: 8px; }
.embed-field { min-width: 0; font-size: 14px; line-height: 1.125rem; }
.embed-field-name { font-weight: 600; color: #f2f3f5; margin-bottom: 2px; }
.embed-thumbnail { display: block; max-width: 80px; max-height: 80px; border-radius: 4px; margin-top: 8px; object-fit: contain; }
.embed-image { display: block; max-width: 100%; max-height: 300px; border-radius: 4px; margin-top: 16px; }
.embed-video { position: relative; display: inline-block; margin-top: 16px; }
.embed-video img { display: block; max-width: 100%; max-height: 300px; border-radius: 4px; }
.play { position: absolute; inset: 0; margin: auto; width: 48px; height: 48px; border-radius: 50%; background: rgba(0,0,0,.65); color: #fff; display: flex; align-items: center; justify-content: center; font-size: 20px; }
.embed-footer { display: flex; align-items: center; gap: 8px; margin-top: 8px; font-size: 12px; color: #b5bac1; }
.embed-footer-icon { width: 20px; height: 20px; border-radius: 50%; }

.forward { margin-top: 4px; padding-left: 12px; border-left: 4px solid #4e5058; border-radius: 4px; }
.forward-label { font-size: 13px; color: #949ba4; }
.forward-time { font-size: 12px; color: #949ba4; margin-top: 2px; }

.reactions { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
.reaction { display: inline-flex; align-items: center; gap: 6px; background: #2b2d31; border: 1px solid transparent; border-radius: 8px; padding: 2px 6px; font-size: 14px; }
.reaction .emoji { width: 16px; height: 16px; }
.reaction-count { font-size: 14px; font-weight: 500; color: #b5bac1; }

.poll { width: min(440px, 100%); background: #2b2d31; border: 1px solid #1e1f22; border-radius: 8px; padding: 12px 16px; margin-top: 4px; }
.poll-question { font-weight: 600; color: #f2f3f5; }
.poll-sub { font-size: 12px; color: #949ba4; margin: 4px 0 8px; }
.poll-answer { position: relative; display: flex; justify-content: space-between; gap: 8px; padding: 8px 12px; margin-bottom: 8px; border-radius: 8px; background: #1e1f22; overflow: hidden; }
.poll-bar { position: absolute; left: 0; top: 0; bottom: 0; background: rgba(88,101,242,.35); }
.poll-answer.winner .poll-bar { background: rgba(35,165,90,.45); }
.poll-text, .poll-count { position: relative; }
.poll-count { font-size: 13px; color: #b5bac1; white-space: nowrap; }

.thread-chip { display: inline-block; margin-top: 4px; padding: 6px 10px; background: #2b2d31; border-radius: 8px; font-size: 14px; }

.msg.system { color: #949ba4; }
.sys-icon { position: absolute; left: 28px; top: 2px; width: 18px; text-align: center; font-size: 15px; }
.sys-icon.green { color: #23a55a; } .sys-icon.red { color: #f23f43; } .sys-icon.pink { color: #ff73fa; }
.sys-text .author { color: #f2f3f5; }
`;

export function toHTML(messages, ctx) {
  const rc = buildRenderContext(messages, ctx);
  const title = ctx.guild ? `${ctx.guild.name} / #${ctx.channel.name}` : ctx.channel.name;
  const byId = new Map(messages.map((m) => [m.id, m]));
  const parts = [];
  let prev = null;
  let prevDay = null;

  for (const m of messages) {
    const day = dayLabel(m.timestamp);
    if (day !== prevDay) {
      parts.push(`<div class="divider" role="separator"><span>${escapeHtml(day)}</span></div>`);
      prevDay = day;
      prev = null;
    }
    if (isSystemMessage(m)) {
      parts.push(renderSystem(m, rc, byId));
      prev = null;
    } else {
      parts.push(renderMessage(m, prev, rc, byId));
      prev = m;
    }
  }

  const range = ctx.range && (ctx.range.after || ctx.range.before)
    ? ` · ${ctx.range.after ? escapeHtml(formatDateTime(ctx.range.after)) : "…"} → ${ctx.range.before ? escapeHtml(formatDateTime(ctx.range.before)) : "…"}`
    : "";
  const topic = ctx.channel.topic ? `<p>${renderMarkdown(ctx.channel.topic, rc, { inline: true })}</p>` : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data:; media-src https:; style-src 'unsafe-inline'">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)}</title>
<style>${CSS}</style>
</head>
<body>
<header>
  <h1>${escapeHtml(title)}</h1>
  ${topic}
  <p>${messages.length} messages · exported ${escapeHtml(formatDateTime(ctx.exportedAt))}${range}${ctx.partial ? " · <strong>partial export</strong>" : ""}</p>
</header>
<main>
${parts.join("\n")}
</main>
</body>
</html>
`;
}
