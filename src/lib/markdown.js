// Discord-flavored markdown -> safe HTML (and plain-text mention resolution).
//
// Supported: **bold**, *italic*, _italic_, __underline__, ~~strike~~,
// ||spoiler||, `code`, ```code blocks```, > quotes, >>> quotes, # headings,
// -# subtext, - lists, 1. lists, [masked](links), <autolinks>, bare URLs,
// <@user>, <@&role>, <#channel>, </command:id>, @everyone/@here,
// <:custom:emoji>, <t:unix:style> timestamps, and \escapes.
//
// Every piece of user text goes through escapeHtml(); every URL goes through
// safeUrl() (http/https only). The output contains no scripts.
import { colorToHex, colorToRgb, emojiUrl, lookup } from "./util.js";

export function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Only allow http(s) URLs into href/src attributes. */
export function safeUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : "#";
  } catch {
    return "#";
  }
}

// ---------------------------------------------------------------------------
// Timestamps  <t:1700000000:R>
// ---------------------------------------------------------------------------

const RELATIVE_UNITS = [
  ["year", 31536000],
  ["month", 2592000],
  ["day", 86400],
  ["hour", 3600],
  ["minute", 60],
  ["second", 1],
];

export function formatTimestampTag(unixSeconds, style = "f", nowMs = Date.now()) {
  const d = new Date(unixSeconds * 1000);
  if (Number.isNaN(d.getTime())) return String(unixSeconds);
  const time = { hour: "2-digit", minute: "2-digit" };
  try {
    switch (style) {
      case "t":
        return d.toLocaleTimeString(undefined, time);
      case "T":
        return d.toLocaleTimeString(undefined, { ...time, second: "2-digit" });
      case "d":
        return d.toLocaleDateString(undefined, { year: "numeric", month: "2-digit", day: "2-digit" });
      case "D":
        return d.toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
      case "F":
        return d.toLocaleString(undefined, { weekday: "long", year: "numeric", month: "long", day: "numeric", ...time });
      case "R": {
        const diff = (d.getTime() - nowMs) / 1000;
        const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
        for (const [unit, secs] of RELATIVE_UNITS) {
          if (Math.abs(diff) >= secs || unit === "second") return rtf.format(Math.round(diff / secs), unit);
        }
        return "";
      }
      default:
        return d.toLocaleString(undefined, { year: "numeric", month: "long", day: "numeric", ...time });
    }
  } catch {
    return d.toISOString();
  }
}

// ---------------------------------------------------------------------------
// Plain text (TXT / CSV / reply previews)
// ---------------------------------------------------------------------------

function roleLabel(role) {
  if (!role) return "@unknown-role";
  return role.name.startsWith("@") ? role.name : "@" + role.name;
}

/** Resolve mentions, custom emoji and timestamps to readable text. Markdown is kept as-is. */
export function toPlainText(text, ctx = {}) {
  return String(text || "")
    .replace(/<@!?(\d{15,25})>/g, (_, id) => "@" + (lookup(ctx.users, id) || "unknown-user"))
    .replace(/<@&(\d{15,25})>/g, (_, id) => roleLabel(lookup(ctx.roles, id)))
    .replace(/<#(\d{15,25})>/g, (_, id) => "#" + (lookup(ctx.channels, id) || "unknown"))
    .replace(/<\/([^:<>]{1,100}):\d{15,25}>/g, "/$1")
    .replace(/<a?:(\w{2,32}):\d{15,25}>/g, ":$1:")
    .replace(/<t:(-?\d{1,17})(?::([tTdDfFR]))?>/g, (_, ts, style) =>
      formatTimestampTag(Number(ts), style || "f", ctx.now)
    );
}

// ---------------------------------------------------------------------------
// Jumbo emoji (messages that contain only emoji)
// ---------------------------------------------------------------------------

const EMOJI_ONLY_RE =
  /^(?:\s|<a?:\w{2,32}:\d{15,25}>|\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|\u200d|\ufe0f|\u20e3|[#*0-9](?=\ufe0f?\u20e3))+$/u;
const EMOJI_COUNT_RE =
  /<a?:\w{2,32}:\d{15,25}>|\p{Regional_Indicator}{2}|[#*0-9]\ufe0f?\u20e3|\p{Extended_Pictographic}(?:\p{Emoji_Modifier}|\ufe0f)?(?:\u200d\p{Extended_Pictographic}(?:\p{Emoji_Modifier}|\ufe0f)?)*/gu;

export function isJumboable(text) {
  const s = String(text || "").trim();
  if (!s || !EMOJI_ONLY_RE.test(s)) return false;
  const count = (s.match(EMOJI_COUNT_RE) || []).length;
  return count > 0 && count <= 30;
}

// ---------------------------------------------------------------------------
// Markdown -> HTML
// ---------------------------------------------------------------------------

const MAX_DEPTH = 16;

function link(url, innerHtml) {
  return `<a href="${escapeHtml(safeUrl(url))}" target="_blank" rel="noopener noreferrer">${innerHtml}</a>`;
}

const em = (m, st) => `<em>${parse(m[1], st)}</em>`;

function list(ordered) {
  return (m, st) => {
    const marker = ordered ? /^\d{1,9}\. +/ : /^[*-] +/;
    const items = m[0].replace(/\n$/, "").split("\n").map((line) => line.replace(marker, ""));
    const tag = ordered ? "ol" : "ul";
    const start = ordered ? parseInt(m[0], 10) : 1;
    const startAttr = ordered && start !== 1 ? ` start="${start}"` : "";
    return `<${tag}${startAttr}>${items.map((i) => `<li>${parse(i, st)}</li>`).join("")}</${tag}>`;
  };
}

/**
 * Rule flags:
 *  block     only at the start of a line, never in inline mode
 *  noQuote   not inside another quote
 *  noLink    not inside a link label
 *  wordStart previous char must not be a letter/digit
 */
const RULES = [
  { re: /\\([^0-9A-Za-z\s])/y, render: (m) => escapeHtml(m[1]) },
  {
    re: /```(?:([a-z0-9_+\-.#]+?)\n)?\n*([^\n][\s\S]*?)\n*```\n?/iy,
    render: (m) =>
      `<pre class="codeblock"><code${m[1] ? ` data-lang="${escapeHtml(m[1])}"` : ""}>${escapeHtml(m[2])}</code></pre>`,
  },
  { re: /(`+)([\s\S]*?[^`])\1(?!`)/y, render: (m) => `<code class="inline">${escapeHtml(m[2].trim())}</code>` },

  // Block rules
  {
    block: true,
    re: /(#{1,3}) +([^\n]*\S)[ \t]*(?:\n|$)/y,
    render: (m, st) => `<h${m[1].length}>${parse(m[2], st)}</h${m[1].length}>`,
  },
  { block: true, re: /-# +([^\n]*\S)[ \t]*(?:\n|$)/y, render: (m, st) => `<span class="subtext">${parse(m[1], st)}</span>` },
  {
    block: true,
    noQuote: true,
    re: />>>[ \n]([\s\S]*)/y,
    render: (m, st) => `<blockquote>${parse(m[1], { ...st, inQuote: true })}</blockquote>`,
  },
  {
    block: true,
    noQuote: true,
    re: /> [^\n]*(?:\n> [^\n]*)*(?:\n|$)/y,
    render: (m, st) =>
      `<blockquote>${parse(m[0].replace(/\n$/, "").replace(/^> /gm, ""), { ...st, inQuote: true })}</blockquote>`,
  },
  { block: true, re: /(?:[*-] +[^\n]*\S[^\n]*(?:\n|$))+/y, render: list(false) },
  { block: true, re: /(?:\d{1,9}\. +[^\n]*\S[^\n]*(?:\n|$))+/y, render: list(true) },

  // Inline formatting
  {
    re: /\|\|([\s\S]+?)\|\|/y,
    render: (m, st) =>
      `<label class="spoiler"><input type="checkbox"><span class="spoiler-text">${parse(m[1], st)}</span></label>`,
  },
  { re: /\*\*([\s\S]+?)\*\*(?!\*)/y, render: (m, st) => `<strong>${parse(m[1], st)}</strong>` },
  { re: /__([\s\S]+?)__(?!_)/y, render: (m, st) => `<u>${parse(m[1], st)}</u>` },
  { re: /\*(?=\S)((?:\*\*|\\[\s\S]|\s+(?:\\[\s\S]|[^\s*\\]|\*\*)|[^\s*\\])+?)\*(?!\*)/y, render: em },
  { wordStart: true, re: /_((?:__|\\[\s\S]|[^\\_])+?)_(?![A-Za-z0-9_])/y, render: em },
  { re: /~~([\s\S]+?)~~/y, render: (m, st) => `<s>${parse(m[1], st)}</s>` },

  // Links
  {
    noLink: true,
    re: /\[((?:\\[\s\S]|[^\\[\]])+)\]\(\s*<?(https?:\/\/[^\s<>()]+(?:\([^\s<>()]*\)[^\s<>()]*)*)>?\s*\)/y,
    render: (m, st) => link(m[2], parse(m[1], { ...st, inLink: true })),
  },
  { noLink: true, re: /<(https?:\/\/[^\s>]+)>/y, render: (m) => link(m[1], escapeHtml(m[1])) },

  // Discord entities
  {
    re: /<(a?):(\w{2,32}):(\d{15,25})>/y,
    render: (m) => {
      const label = escapeHtml(`:${m[2]}:`);
      return `<img class="emoji" src="${escapeHtml(emojiUrl(m[3], m[1] === "a"))}" alt="${label}" title="${label}" loading="lazy">`;
    },
  },
  {
    re: /<t:(-?\d{1,17})(?::([tTdDfFR]))?>/y,
    render: (m, st) => {
      const ts = Number(m[1]);
      const full = formatTimestampTag(ts, "F", st.ctx.now);
      return `<span class="timestamp" title="${escapeHtml(full)}">${escapeHtml(formatTimestampTag(ts, m[2] || "f", st.ctx.now))}</span>`;
    },
  },
  {
    re: /<@!?(\d{15,25})>/y,
    render: (m, st) => {
      const name = lookup(st.ctx.users, m[1]);
      return `<span class="mention" title="${escapeHtml(m[1])}">@${escapeHtml(name || "unknown-user")}</span>`;
    },
  },
  {
    re: /<@&(\d{15,25})>/y,
    render: (m, st) => {
      const role = lookup(st.ctx.roles, m[1]);
      const hex = role && colorToHex(role.color);
      const style = hex ? ` style="color:${hex};background-color:rgba(${colorToRgb(role.color)},0.1)"` : "";
      return `<span class="mention role"${style}>${escapeHtml(roleLabel(role))}</span>`;
    },
  },
  {
    re: /<#(\d{15,25})>/y,
    render: (m, st) => `<span class="mention channel">#${escapeHtml(lookup(st.ctx.channels, m[1]) || "unknown")}</span>`,
  },
  { re: /<\/([^:<>\n]{1,100}):(\d{15,25})>/y, render: (m) => `<span class="mention command">/${escapeHtml(m[1])}</span>` },
  { noLink: true, re: /https?:\/\/[^\s<]+[^<.,:;"')\]\s]/y, render: (m) => link(m[0], escapeHtml(m[0])) },
  { re: /@(everyone|here)(?![A-Za-z0-9_])/y, render: (m) => `<span class="mention">@${m[1]}</span>` },
  { re: /\n/y, render: () => "<br>" },
];

// Characters at which a rule may start (block rules are checked at line starts).
const TRIGGER_RE = /[\\`*_~|[<@h\n]/g;

function parse(src, st) {
  if (st.depth > MAX_DEPTH) return escapeHtml(src).replace(/\n/g, "<br>");
  const inner = { ...st, depth: st.depth + 1 };
  let out = "";
  let pos = 0;

  while (pos < src.length) {
    const lineStart = pos === 0 || src[pos - 1] === "\n";
    let matched = false;

    for (const rule of RULES) {
      if (rule.block && (!lineStart || st.inline)) continue;
      if (rule.noQuote && st.inQuote) continue;
      if (rule.noLink && st.inLink) continue;
      if (rule.wordStart && pos > 0 && /[\p{L}\p{N}]/u.test(src[pos - 1])) continue;
      rule.re.lastIndex = pos;
      const m = rule.re.exec(src);
      if (!m || m[0].length === 0) continue;
      out += rule.render(m, inner);
      pos += m[0].length;
      matched = true;
      break;
    }

    if (!matched) {
      TRIGGER_RE.lastIndex = pos + 1;
      const next = TRIGGER_RE.exec(src);
      const end = next ? next.index : src.length;
      out += escapeHtml(src.slice(pos, end));
      pos = end;
    }
  }
  return out;
}

/**
 * @param {string} text  raw Discord message text
 * @param {{users?:object, roles?:object, channels?:object, now?:number}} ctx lookup tables
 * @param {{inline?: boolean}} [options] inline: no block elements (titles, field names)
 */
export function renderMarkdown(text, ctx = {}, options = {}) {
  return parse(String(text == null ? "" : text), {
    ctx: { users: {}, roles: {}, channels: {}, now: Date.now(), ...ctx },
    inline: !!options.inline,
    inQuote: false,
    inLink: false,
    depth: 0,
  });
}
