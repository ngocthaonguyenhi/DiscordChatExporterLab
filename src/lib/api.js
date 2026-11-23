// Minimal Discord REST client with rate-limit handling.
import { dateToSnowflake, isSnowflake, sleep } from "./util.js";

const API_BASE = "https://discord.com/api/v9";

export class DiscordApiError extends Error {
  constructor(status, message, body) {
    super(message);
    this.name = "DiscordApiError";
    this.status = status;
    this.body = body;
  }
}

export class DiscordClient {
  /**
   * @param {string} token Discord session token.
   * @param {{signal?: AbortSignal, minDelayMs?: number, maxRetries?: number}} [options]
   */
  constructor(token, { signal, minDelayMs = 300, maxRetries = 6 } = {}) {
    if (!token) throw new Error("Missing Discord token.");
    this.token = token;
    this.signal = signal;
    this.minDelayMs = minDelayMs;
    this.maxRetries = maxRetries;
    this.nextAllowedAt = 0;
    /** Called with (waitMs) whenever we are rate limited. */
    this.onRateLimit = null;
  }

  async request(path) {
    let lastError = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      await sleep(this.nextAllowedAt - Date.now(), this.signal);

      let res;
      try {
        res = await fetch(API_BASE + path, {
          headers: { Authorization: this.token },
          credentials: "omit",
          signal: this.signal,
        });
      } catch (err) {
        if (err && err.name === "AbortError") throw err;
        lastError = err;
        await sleep(1000 * 2 ** attempt, this.signal);
        continue;
      }

      this.nextAllowedAt = Date.now() + this.minDelayMs;

      // Respect bucket headers proactively.
      const remaining = res.headers.get("x-ratelimit-remaining");
      const resetAfter = parseFloat(res.headers.get("x-ratelimit-reset-after") || "");
      if (remaining === "0" && Number.isFinite(resetAfter)) {
        this.nextAllowedAt = Math.max(this.nextAllowedAt, Date.now() + resetAfter * 1000 + 50);
      }

      if (res.status === 429) {
        const body = await res.json().catch(() => ({}));
        let retryAfter = Number(body && body.retry_after);
        if (!Number.isFinite(retryAfter)) retryAfter = Number(res.headers.get("retry-after"));
        if (!Number.isFinite(retryAfter) || retryAfter < 0) retryAfter = 1;
        const waitMs = retryAfter * 1000 + 250;
        if (typeof this.onRateLimit === "function") this.onRateLimit(waitMs);
        this.nextAllowedAt = Date.now() + waitMs;
        lastError = new DiscordApiError(429, "Rate limited", body);
        continue;
      }

      if (res.status >= 500) {
        lastError = new DiscordApiError(res.status, `Discord server error (${res.status})`);
        await sleep(1000 * 2 ** attempt, this.signal);
        continue;
      }

      if (!res.ok) {
        const body = await res.json().catch(() => null);
        const detail = body && body.message ? `: ${body.message}` : "";
        throw new DiscordApiError(res.status, describeStatus(res.status) + detail, body);
      }

      return res.json();
    }
    throw lastError || new Error("Request failed after retries.");
  }

  getChannel(channelId) {
    assertSnowflake(channelId, "channelId");
    return this.request(`/channels/${channelId}`);
  }

  getGuild(guildId) {
    assertSnowflake(guildId, "guildId");
    return this.request(`/guilds/${guildId}`);
  }

  getGuildChannels(guildId) {
    assertSnowflake(guildId, "guildId");
    return this.request(`/guilds/${guildId}/channels`);
  }

  /**
   * Yields batches of messages, newest first, walking backwards in time.
   * @param {string} channelId
   * @param {{afterMs?: number|null, beforeMs?: number|null, limit?: number}} [options]
   */
  async *iterateMessages(channelId, { afterMs = null, beforeMs = null, limit = 0 } = {}) {
    assertSnowflake(channelId, "channelId");
    let before = beforeMs ? dateToSnowflake(beforeMs) : null;
    const afterId = afterMs ? BigInt(dateToSnowflake(afterMs)) : null;
    let total = 0;

    while (true) {
      const query = new URLSearchParams({ limit: "100" });
      if (before) query.set("before", before);
      const batch = await this.request(`/channels/${channelId}/messages?${query}`);
      if (!Array.isArray(batch) || batch.length === 0) return;

      let out = afterId === null ? batch : batch.filter((m) => BigInt(m.id) >= afterId);
      let done = out.length < batch.length || batch.length < 100;

      if (limit > 0 && total + out.length >= limit) {
        out = out.slice(0, limit - total);
        done = true;
      }

      total += out.length;
      if (out.length) yield out;
      if (done) return;
      before = batch[batch.length - 1].id;
    }
  }
}

function assertSnowflake(value, name) {
  if (!isSnowflake(value)) throw new Error(`Invalid ${name}: ${value}`);
}

function describeStatus(status) {
  switch (status) {
    case 401:
      return "Unauthorized - your Discord session is invalid. Reload Discord and try again";
    case 403:
      return "Forbidden - you do not have permission to read this channel's history";
    case 404:
      return "Channel not found";
    default:
      return `Discord API error ${status}`;
  }
}
