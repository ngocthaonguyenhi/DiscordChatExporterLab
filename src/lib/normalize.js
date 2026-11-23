// Converts raw Discord API objects into a stable, documented shape that all
// export formats (HTML, JSON, CSV, TXT) share.
import { CDN, MEDIA_CDN } from "./util.js";

// ---------------------------------------------------------------------------
// Users / channels
// ---------------------------------------------------------------------------

export function displayName(user) {
  if (!user) return "Unknown";
  return user.global_name || user.username || user.id || "Unknown";
}

export function avatarUrl(user) {
  if (!user) return `${CDN}/embed/avatars/0.png`;
  if (user.avatar_url) return user.avatar_url;
  if (user.avatar) {
    const ext = user.avatar.startsWith("a_") ? "gif" : "png";
    return `${CDN}/avatars/${user.id}/${user.avatar}.${ext}?size=64`;
  }
  // Default avatar index for the new username system: (id >> 22) % 6.
  let index = 0;
  try {
    index = Number((BigInt(user.id) >> 22n) % 6n);
  } catch {
    /* ignore */
  }
  return `${CDN}/embed/avatars/${index}.png`;
}

export function normalizeUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    username: u.username,
    global_name: u.global_name || null,
    bot: !!u.bot,
    avatar_url: avatarUrl(u),
  };
}

export function normalizeChannel(channel) {
  if (!channel) return null;
  let name = channel.name;
  if (!name && Array.isArray(channel.recipients)) {
    name = channel.recipients.map(displayName).join(", ");
  }
  let iconUrl = null;
  if (channel.icon) {
    iconUrl = `${CDN}/channel-icons/${channel.id}/${channel.icon}.png?size=128`;
  } else if (Array.isArray(channel.recipients) && channel.recipients.length === 1) {
    iconUrl = avatarUrl(channel.recipients[0]);
  }
  return {
    id: channel.id,
    type: channel.type,
    name: name || channel.id,
    topic: channel.topic || null,
    guild_id: channel.guild_id || null,
    icon_url: iconUrl,
  };
}

/** Server icon URL (or null when the server has no icon). */
export function guildIconUrl(guild) {
  if (!guild || !guild.id || !guild.icon) return null;
  const ext = String(guild.icon).startsWith("a_") ? "gif" : "png";
  return `${CDN}/icons/${guild.id}/${guild.icon}.${ext}?size=128`;
}

/** Up to two initials for a name, used when there is no icon. */
export function initials(name) {
  const words = String(name || "?")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return [...String(name || "").trim()][0] || "?";
  return (words.length === 1 ? [...words[0]].slice(0, 2).join("") : [...words[0]][0] + [...words[1]][0]).toUpperCase();
}

// ---------------------------------------------------------------------------
// Message parts
// ---------------------------------------------------------------------------

function normalizeMedia(x) {
  if (!x || !(x.url || x.proxy_url)) return null;
  return {
    url: x.url || x.proxy_url,
    proxy_url: x.proxy_url || null,
    width: x.width || null,
    height: x.height || null,
  };
}

function normalizeEmoji(e) {
  if (!e || (!e.id && !e.name)) return null;
  return { id: e.id || null, name: e.name || null, animated: !!e.animated };
}

function normalizeAttachment(a) {
  return {
    id: a.id,
    filename: a.filename,
    description: a.description || null,
    url: a.url,
    proxy_url: a.proxy_url || null,
    size: a.size,
    content_type: a.content_type || null,
    width: a.width || null,
    height: a.height || null,
    spoiler: /^SPOILER_/i.test(a.filename || "") || ((a.flags || 0) & 8) === 8,
  };
}

function normalizeEmbed(e) {
  return {
    type: e.type || "rich",
    title: e.title || null,
    description: e.description || null,
    url: e.url || null,
    color: Number.isInteger(e.color) ? e.color : null,
    timestamp: e.timestamp || null,
    author: e.author && e.author.name
      ? { name: e.author.name, url: e.author.url || null, icon_url: e.author.proxy_icon_url || e.author.icon_url || null }
      : null,
    provider: e.provider && e.provider.name ? { name: e.provider.name, url: e.provider.url || null } : null,
    footer: e.footer && e.footer.text
      ? { text: e.footer.text, icon_url: e.footer.proxy_icon_url || e.footer.icon_url || null }
      : null,
    fields: (e.fields || []).map((f) => ({ name: f.name || "", value: f.value || "", inline: !!f.inline })),
    thumbnail: normalizeMedia(e.thumbnail),
    image: normalizeMedia(e.image),
    video: normalizeMedia(e.video),
  };
}

const STICKER_EXT = { 1: "png", 2: "png", 4: "gif" }; // 3 = Lottie (not renderable)

function normalizeSticker(s) {
  const ext = STICKER_EXT[s.format_type];
  return {
    id: s.id,
    name: s.name,
    format_type: s.format_type || null,
    url: ext ? `${MEDIA_CDN}/stickers/${s.id}.${ext}?size=160` : null,
  };
}

function normalizeReaction(r) {
  const emoji = normalizeEmoji(r.emoji) || { id: null, name: "?", animated: false };
  return {
    emoji: emoji.id ? `:${emoji.name}:` : emoji.name,
    emoji_id: emoji.id,
    animated: emoji.animated,
    count: r.count || 0,
  };
}

function mentionMap(users) {
  const out = {};
  for (const u of users || []) if (u && u.id) out[u.id] = displayName(u);
  return out;
}

function normalizePoll(p) {
  if (!p) return null;
  const counts = new Map(((p.results && p.results.answer_counts) || []).map((c) => [c.id, c.count || 0]));
  return {
    question: (p.question && p.question.text) || "",
    allow_multiselect: !!p.allow_multiselect,
    expiry: p.expiry || null,
    finalized: !!(p.results && p.results.is_finalized),
    answers: (p.answers || []).map((a) => ({
      id: a.answer_id,
      text: (a.poll_media && a.poll_media.text) || "",
      emoji: normalizeEmoji(a.poll_media && a.poll_media.emoji),
      count: counts.get(a.answer_id) || 0,
    })),
  };
}

function normalizeReferenced(r) {
  if (!r) return null;
  return {
    id: r.id,
    author: normalizeUser(r.author),
    content: r.content || "",
    mentions: mentionMap(r.mentions),
    has_attachments: (r.attachments || []).length > 0 || (r.embeds || []).length > 0 || (r.sticker_items || []).length > 0,
  };
}

function normalizeSnapshot(m) {
  const snap = m.message_snapshots && m.message_snapshots[0] && m.message_snapshots[0].message;
  if (!snap) return null;
  return {
    content: snap.content || "",
    timestamp: snap.timestamp || null,
    edited_timestamp: snap.edited_timestamp || null,
    mentions: mentionMap(snap.mentions),
    attachments: (snap.attachments || []).map(normalizeAttachment),
    embeds: (snap.embeds || []).map(normalizeEmbed),
    stickers: (snap.sticker_items || []).map(normalizeSticker),
  };
}

function normalizeInteraction(m) {
  const legacy = m.interaction;
  const meta = m.interaction_metadata;
  if (!legacy && !meta) return null;
  return {
    name: (legacy && legacy.name) || (meta && meta.name) || null,
    user: normalizeUser((legacy && legacy.user) || (meta && meta.user)),
  };
}

// ---------------------------------------------------------------------------
// Message
// ---------------------------------------------------------------------------

export const MESSAGE_TYPE = {
  DEFAULT: 0,
  RECIPIENT_ADD: 1,
  RECIPIENT_REMOVE: 2,
  CALL: 3,
  CHANNEL_NAME_CHANGE: 4,
  CHANNEL_ICON_CHANGE: 5,
  CHANNEL_PINNED_MESSAGE: 6,
  USER_JOIN: 7,
  GUILD_BOOST: 8,
  GUILD_BOOST_TIER_1: 9,
  GUILD_BOOST_TIER_2: 10,
  GUILD_BOOST_TIER_3: 11,
  CHANNEL_FOLLOW_ADD: 12,
  THREAD_CREATED: 18,
  REPLY: 19,
  CHAT_INPUT_COMMAND: 20,
  THREAD_STARTER_MESSAGE: 21,
  CONTEXT_MENU_COMMAND: 23,
  AUTO_MODERATION_ACTION: 24,
  POLL_RESULT: 46,
};

const NORMAL_TYPES = new Set([0, 19, 20, 23]);

export function isSystemMessage(m) {
  return !NORMAL_TYPES.has(m.type);
}

export function normalizeMessage(m) {
  const ref = m.message_reference || null;
  return {
    id: m.id,
    type: m.type,
    timestamp: m.timestamp,
    edited_timestamp: m.edited_timestamp || null,
    pinned: !!m.pinned,
    author: normalizeUser(m.author),
    content: m.content || "",
    mentions: mentionMap(m.mentions),
    mention_roles: m.mention_roles || [],
    mention_everyone: !!m.mention_everyone,
    attachments: (m.attachments || []).map(normalizeAttachment),
    embeds: (m.embeds || []).map(normalizeEmbed),
    stickers: (m.sticker_items || []).map(normalizeSticker),
    reactions: (m.reactions || []).map(normalizeReaction),
    reference: ref
      ? { type: ref.type || 0, message_id: ref.message_id || null, channel_id: ref.channel_id || null, guild_id: ref.guild_id || null }
      : null,
    reply_to: m.type === 19 && ref ? ref.message_id || null : null,
    referenced: m.type === 19 ? normalizeReferenced(m.referenced_message) : null,
    forwarded: ref && ref.type === 1 ? normalizeSnapshot(m) : null,
    interaction: normalizeInteraction(m),
    poll: normalizePoll(m.poll),
    thread: m.thread ? { id: m.thread.id, name: m.thread.name, message_count: m.thread.message_count || 0 } : null,
  };
}

/**
 * Lookup tables used to resolve <@user>, <@&role> and <#channel> mentions.
 * @param {object[]} messages normalized messages
 * @param {{roles?: object, channels?: object, exportedAt?: string}} ctx
 */
export function buildRenderContext(messages, ctx = {}) {
  const users = {};
  const add = (u) => {
    if (u && u.id) users[u.id] = displayName(u);
  };
  for (const m of messages) {
    Object.assign(users, m.mentions);
    if (m.referenced) Object.assign(users, m.referenced.mentions);
    if (m.forwarded) Object.assign(users, m.forwarded.mentions);
  }
  for (const m of messages) {
    add(m.author);
    if (m.referenced) add(m.referenced.author);
    if (m.interaction) add(m.interaction.user);
  }
  return {
    users,
    roles: ctx.roles || {},
    channels: ctx.channels || {},
    now: Date.parse(ctx.exportedAt) || Date.now(),
  };
}

/**
 * Describe a system message (join, pin, boost, ...).
 * `f` decides the output flavor: { user(name), strong(text), text(text) }.
 */
export function describeSystemMessage(m, f) {
  const authorName = m.author ? displayName(m.author) : "Unknown";
  const who = f.user(authorName);
  const mentioned = Object.values(m.mentions || {});
  const target = mentioned.length ? f.user(mentioned[0]) : f.text("someone");
  const t = f.text;
  switch (m.type) {
    case 1:
      return who + t(" added ") + target + t(" to the group.");
    case 2:
      return mentioned.length && mentioned[0] !== authorName
        ? who + t(" removed ") + target + t(" from the group.")
        : who + t(" left the group.");
    case 3:
      return who + t(" started a call.");
    case 4:
      return who + t(" changed the channel name: ") + f.strong(m.content);
    case 5:
      return who + t(" changed the channel icon.");
    case 6:
      return who + t(" pinned a message to this channel.");
    case 7:
      return who + t(" joined the server.");
    case 8:
      return who + t(" just boosted the server!");
    case 9:
    case 10:
    case 11:
      return who + t(` just boosted the server! The server has achieved Level ${m.type - 8}!`);
    case 12:
      return who + t(" added ") + f.strong(m.content) + t(" to this channel.");
    case 18:
      return who + t(" started a thread: ") + f.strong(m.content);
    case 21:
      return t("Thread starter message");
    case 24:
      return t("AutoMod took action on a message.");
    case 46:
      return who + t("'s poll has closed.");
    default:
      return who + t(` sent a system message (type ${m.type}).`);
  }
}

export const PLAIN_FORMAT = { user: (n) => n, strong: (s) => s, text: (s) => s };
