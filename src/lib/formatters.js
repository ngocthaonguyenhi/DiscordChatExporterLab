// JSON / CSV / TXT renderers and the format registry.
// The HTML renderer lives in ./html.js; shared normalization in ./normalize.js.
import { toHTML } from "./html.js";
import { toPlainText } from "./markdown.js";
import { buildRenderContext, describeSystemMessage, displayName, isSystemMessage, PLAIN_FORMAT } from "./normalize.js";
import { formatDateTime, lookup } from "./util.js";

export { normalizeChannel, normalizeMessage } from "./normalize.js";

function authorLabel(m) {
  return m.author ? displayName(m.author) : "Unknown";
}

function localAsset(ctx, url) {
  if (!ctx || !ctx.localAssets || !url) return null;
  const map = ctx.localAssets;
  return (map instanceof Map ? map.get(url) : lookup(map, url)) || null;
}

function mapAttachmentJson(a, ctx) {
  const lp = localAsset(ctx, a.url) || localAsset(ctx, a.proxy_url);
  return lp ? { ...a, local_path: lp } : a;
}

// ---------------------------------------------------------------------------
// JSON
// ---------------------------------------------------------------------------

export function toJSON(messages, ctx) {
  const outMessages =
    ctx && ctx.localAssets
      ? messages.map((m) => ({
          ...m,
          attachments: m.attachments.map((a) => mapAttachmentJson(a, ctx)),
          forwarded: m.forwarded
            ? { ...m.forwarded, attachments: m.forwarded.attachments.map((a) => mapAttachmentJson(a, ctx)) }
            : null,
        }))
      : messages;
  const doc = {
    exporter: "discord-message-exporter",
    exported_at: ctx.exportedAt,
    partial: !!ctx.partial,
    guild: ctx.guild || null,
    channel: ctx.channel,
    range: ctx.range || null,
    roles: ctx.roles || {},
    channels: ctx.channels || {},
    message_count: outMessages.length,
    messages: outMessages,
  };
  return JSON.stringify(doc, null, 2);
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

export function csvCell(value) {
  let s = value == null ? "" : String(value);
  // Prevent formula injection when opened in spreadsheet software.
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
}

export function toCSV(messages, ctx = {}) {
  const rc = buildRenderContext(messages, ctx);
  const header = [
    "id",
    "type",
    "timestamp",
    "edited_timestamp",
    "author_id",
    "author_username",
    "author_name",
    "content",
    "attachments",
    "embeds",
    "reactions",
    "reply_to",
    "pinned",
  ];
  const rows = [header.map(csvCell).join(",")];
  for (const m of messages) {
    const content = isSystemMessage(m) ? describeSystemMessage(m, PLAIN_FORMAT) : toPlainText(m.content, rc);
    rows.push(
      [
        m.id,
        m.type,
        m.timestamp,
        m.edited_timestamp || "",
        m.author ? m.author.id : "",
        m.author ? m.author.username : "",
        authorLabel(m),
        content,
        m.attachments.map((a) => localAsset(ctx, a.url) || a.url).join(" "),
        m.embeds.map((e) => e.title || e.url || e.type).join(" | "),
        m.reactions.map((r) => `${r.emoji} ${r.count}`).join(" "),
        m.reply_to || "",
        m.pinned ? "true" : "false",
      ]
        .map(csvCell)
        .join(",")
    );
  }
  // BOM so Excel detects UTF-8 (Vietnamese, emoji, ...).
  return "\ufeff" + rows.join("\r\n") + "\r\n";
}

// ---------------------------------------------------------------------------
// TXT
// ---------------------------------------------------------------------------

function collapseInline(text) {
  return String(text || "")
    .replace(/\r?\n+/g, " / ")
    .replace(/\s+/g, " ")
    .trim();
}

function formatAttachmentsInline(list, ctx) {
  if (!list || !list.length) return "";
  if (list.length === 1) {
    const a = list[0];
    const target = localAsset(ctx, a.url) || a.url;
    return `Attachment${a.spoiler ? ", spoiler" : ""}: ${a.filename} <${target}>`;
  }
  const items = list
    .map((a) => `${a.spoiler ? "[spoiler] " : ""}${a.filename} <${localAsset(ctx, a.url) || a.url}>`)
    .join(", ");
  return `Attachments: ${items}`;
}

function formatEmbedInline(e, rc) {
  const head = [e.provider && e.provider.name, e.author && e.author.name, e.title].filter(Boolean).join(" | ");
  const base = `${head || e.type}${e.url ? ` <${e.url}>` : ""}`;
  const details = [];
  if (e.description) details.push(collapseInline(toPlainText(e.description, rc)));
  if (e.fields && e.fields.length) {
    details.push(
      e.fields
        .map((f) => `${collapseInline(toPlainText(f.name, rc))}: ${collapseInline(toPlainText(f.value, rc))}`)
        .join("; ")
    );
  }
  const img = e.image || e.video || e.thumbnail;
  if (img && !e.title && !e.description) details.push(img.url);
  if (e.footer && e.footer.text) details.push(collapseInline(e.footer.text));
  return `Embed: ${base}${details.length ? " — " + details.join(" | ") : ""}`;
}

function formatForwardedInline(f, rc, ctx) {
  const parts = [];
  if (f.content) {
    const text = collapseInline(toPlainText(f.content, rc));
    if (text) parts.push(text);
  }
  const att = formatAttachmentsInline(f.attachments, ctx);
  if (att) parts.push(att);
  for (const e of f.embeds || []) parts.push(formatEmbedInline(e, rc));
  if (f.stickers && f.stickers.length) {
    parts.push(`Sticker: ${f.stickers.map((s) => s.name).join(", ")}`);
  }
  return `Forwarded: ${parts.join(" | ") || "[empty]"}`;
}

function formatPollInline(p) {
  const answers = (p.answers || [])
    .map((a) => `${a.emoji && !a.emoji.id ? a.emoji.name + " " : ""}${a.text}: ${a.count}`)
    .join(", ");
  return `Poll: ${collapseInline(p.question)}${p.finalized ? " [closed]" : ""}${answers ? " — " + answers : ""}`;
}

function formatMessageExtras(m, rc, byId, ctx) {
  const extras = [];

  if (m.interaction) {
    const who = m.interaction.user ? displayName(m.interaction.user) : "Someone";
    extras.push(`(Command: ${who} used ${m.interaction.name ? "/" + m.interaction.name : "a command"})`);
  } else if (m.reply_to) {
    const ref = m.referenced || byId.get(m.reply_to);
    if (ref) {
      let preview = toPlainText(ref.content, rc).replace(/\s+/g, " ").trim();
      if (preview.length > 80) preview = preview.slice(0, 80) + "…";
      if (!preview) {
        const hasMedia =
          ref.has_attachments ||
          (ref.attachments && ref.attachments.length > 0) ||
          (ref.embeds && ref.embeds.length > 0) ||
          (ref.stickers && ref.stickers.length > 0);
        preview = hasMedia ? "[attachment]" : "[empty]";
      }
      extras.push(`(Reply to ${displayName(ref.author)}: ${preview})`);
    } else {
      extras.push("(Reply: Original message was deleted)");
    }
  }

  if (m.forwarded) extras.push(`(${formatForwardedInline(m.forwarded, rc, ctx)})`);

  const att = formatAttachmentsInline(m.attachments, ctx);
  if (att) extras.push(`(${att})`);

  for (const e of m.embeds) extras.push(`(${formatEmbedInline(e, rc)})`);

  if (m.stickers.length === 1) {
    extras.push(`(Sticker: ${m.stickers[0].name})`);
  } else if (m.stickers.length > 1) {
    extras.push(`(Stickers: ${m.stickers.map((s) => s.name).join(", ")})`);
  }

  if (m.poll) extras.push(`(${formatPollInline(m.poll)})`);
  if (m.thread) extras.push(`(Thread: ${m.thread.name}, ${m.thread.message_count} messages)`);
  if (m.reactions.length) extras.push(`(Reactions: ${m.reactions.map((r) => `${r.emoji} ${r.count}`).join(", ")})`);
  if (m.edited_timestamp) extras.push("(edited)");
  if (m.pinned) extras.push("(pinned)");

  return extras;
}

export function toTXT(messages, ctx) {
  const rc = buildRenderContext(messages, ctx);
  const byId = new Map(messages.map((m) => [m.id, m]));
  const lines = [];
  const title = ctx.guild ? `${ctx.guild.name} / #${ctx.channel.name}` : ctx.channel.name;
  lines.push(title);
  if (ctx.channel.topic) lines.push(`Topic: ${toPlainText(ctx.channel.topic, rc)}`);
  lines.push(`Exported: ${formatDateTime(ctx.exportedAt)} - ${messages.length} messages${ctx.partial ? " (partial)" : ""}`);
  lines.push("=".repeat(60));
  lines.push("");

  const knownSys = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 18]);

  for (const m of messages) {
    const time = formatDateTime(m.timestamp);
    if (isSystemMessage(m)) {
      const sysParts = [`* ${describeSystemMessage(m, PLAIN_FORMAT)}`];
      if (!knownSys.has(m.type) && m.content) {
        const sysContent = toPlainText(m.content, rc);
        if (sysContent) sysParts.push(sysContent);
      }
      for (const e of m.embeds) sysParts.push(`(${formatEmbedInline(e, rc)})`);
      lines.push(`${sysParts.join(" - ")} [${time}]`);
      lines.push("");
      continue;
    }

    const bot = m.author && m.author.bot ? " [APP]" : "";
    const content = toPlainText(m.content, rc);
    const extras = formatMessageExtras(m, rc, byId, ctx);
    let middle = "";
    if (content && extras.length) middle = `${content} - ${extras.join(" - ")}`;
    else if (content) middle = content;
    else if (extras.length) middle = extras.join(" - ");
    else middle = "[empty]";

    lines.push(`${authorLabel(m)}${bot}: ${middle} [${time}]`);
    lines.push("");
  }
  return lines.join("\n");
}

export const FORMATS = {
  html: { ext: "html", mime: "text/html;charset=utf-8", render: toHTML },
  json: { ext: "json", mime: "application/json;charset=utf-8", render: toJSON },
  csv: { ext: "csv", mime: "text/csv;charset=utf-8", render: toCSV },
  txt: { ext: "txt", mime: "text/plain;charset=utf-8", render: toTXT },
};
