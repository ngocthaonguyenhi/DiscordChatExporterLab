// JSON / CSV / TXT renderers and the format registry.
// The HTML renderer lives in ./html.js; shared normalization in ./normalize.js.
import { toHTML } from "./html.js";
import { toPlainText } from "./markdown.js";
import { buildRenderContext, describeSystemMessage, displayName, isSystemMessage, PLAIN_FORMAT } from "./normalize.js";
import { formatDateTime } from "./util.js";

export { normalizeChannel, normalizeMessage } from "./normalize.js";

function authorLabel(m) {
  return m.author ? displayName(m.author) : "Unknown";
}

// ---------------------------------------------------------------------------
// JSON
// ---------------------------------------------------------------------------

export function toJSON(messages, ctx) {
  const doc = {
    exporter: "discord-message-exporter",
    exported_at: ctx.exportedAt,
    partial: !!ctx.partial,
    guild: ctx.guild || null,
    channel: ctx.channel,
    range: ctx.range || null,
    roles: ctx.roles || {},
    channels: ctx.channels || {},
    message_count: messages.length,
    messages,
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
        m.attachments.map((a) => a.url).join(" "),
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

function indent(text, prefix = "    ") {
  return String(text)
    .split("\n")
    .map((l) => prefix + l)
    .join("\n");
}

function embedLines(e, rc) {
  const lines = [];
  const head = [e.provider && e.provider.name, e.author && e.author.name, e.title].filter(Boolean).join(" | ");
  lines.push(`  [Embed] ${head || e.type}${e.url ? ` <${e.url}>` : ""}`);
  if (e.description) lines.push(indent(toPlainText(e.description, rc)));
  for (const f of e.fields) lines.push(indent(`${toPlainText(f.name, rc)}: ${toPlainText(f.value, rc)}`));
  const img = e.image || e.video || e.thumbnail;
  if (img && !e.title && !e.description) lines.push(indent(img.url));
  if (e.footer) lines.push(indent(e.footer.text));
  return lines;
}

function attachmentLines(list) {
  return list.map((a) => `  [Attachment${a.spoiler ? ", spoiler" : ""}] ${a.filename}: ${a.url}`);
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

  for (const m of messages) {
    const time = formatDateTime(m.timestamp);
    if (isSystemMessage(m)) {
      lines.push(`[${time}] * ${describeSystemMessage(m, PLAIN_FORMAT)}`);
      for (const e of m.embeds) lines.push(...embedLines(e, rc));
      lines.push("");
      continue;
    }

    const edited = m.edited_timestamp ? " (edited)" : "";
    const bot = m.author && m.author.bot ? " [APP]" : "";
    lines.push(`[${time}] ${authorLabel(m)}${bot}${edited}`);

    if (m.interaction) {
      const who = m.interaction.user ? displayName(m.interaction.user) : "Someone";
      lines.push(`  ↪ ${who} used ${m.interaction.name ? "/" + m.interaction.name : "a command"}`);
    } else if (m.reply_to) {
      const ref = m.referenced || byId.get(m.reply_to);
      if (ref) {
        let preview = toPlainText(ref.content, rc).replace(/\s+/g, " ").trim();
        if (preview.length > 80) preview = preview.slice(0, 80) + "…";
        lines.push(`  ↪ Reply to ${displayName(ref.author)}: ${preview || "[attachment]"}`);
      } else {
        lines.push("  ↪ Reply to a deleted message");
      }
    }

    const content = toPlainText(m.content, rc);
    if (content) lines.push(content);

    if (m.forwarded) {
      lines.push("  [Forwarded]");
      if (m.forwarded.content) lines.push(indent(toPlainText(m.forwarded.content, rc)));
      lines.push(...attachmentLines(m.forwarded.attachments).map((l) => "  " + l));
      for (const e of m.forwarded.embeds) lines.push(...embedLines(e, rc).map((l) => "  " + l));
    }

    lines.push(...attachmentLines(m.attachments));
    for (const e of m.embeds) lines.push(...embedLines(e, rc));
    for (const s of m.stickers) lines.push(`  [Sticker] ${s.name}`);
    if (m.poll) {
      lines.push(`  [Poll] ${m.poll.question}${m.poll.finalized ? " (closed)" : ""}`);
      for (const a of m.poll.answers) lines.push(`    - ${a.emoji && !a.emoji.id ? a.emoji.name + " " : ""}${a.text}: ${a.count}`);
    }
    if (m.thread) lines.push(`  [Thread] ${m.thread.name} (${m.thread.message_count} messages)`);
    if (m.reactions.length) lines.push(`  [Reactions] ${m.reactions.map((r) => `${r.emoji} ${r.count}`).join("  ")}`);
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
