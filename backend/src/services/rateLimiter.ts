import type { Redis } from 'ioredis';
import { env } from '../config/env.js';

/**
 * Distributed send coordination, shared by every worker process.
 *
 * All state lives in Redis and every decision is made inside a single Lua
 * script, so check-and-reserve is atomic across workers and the clock used is
 * Redis server time (worker clock skew cannot break spacing).
 *
 * 1. `reserve` hands the job a send slot. Slots per sender are spaced by
 *    MIN_SEND_DELAY_MS and per campaign by the campaign delay. Each slot is
 *    counted against the fixed rate-limit window it falls in (UTC hour by
 *    default). If that window is full for the sender or the campaign, the
 *    slot moves to the next window. Every pending job therefore acquires a
 *    distinct slot with one script call — no thundering herd of re-checks.
 * 2. `commitSend` runs immediately before SMTP submission and enforces the
 *    real gap between *actual* sends, in case a delayed job fired late or
 *    early relative to a neighbour.
 */

const RESERVE_LUA = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local sGap = tonumber(ARGV[1])
local cGap = tonumber(ARGV[2])
local sLimit = tonumber(ARGV[3])
local cLimit = tonumber(ARGV[4])
local windowMs = tonumber(ARGV[5])
local maxWindows = tonumber(ARGV[8])
local minSlot = tonumber(ARGV[9])
-- Idempotency: an email holds at most one counted slot per window. A job that
-- runs again (retry after a transient failure, stalled-job recovery, lost job
-- data) gets its existing reservation back instead of being counted twice.
local emailKey = KEYS[3]
if emailKey ~= '' then
  local existing = redis.call('GET', emailKey)
  if existing then
    local es, escope, ewin = string.match(existing, '^(%-?%d+),(%a*),(%-?%d+)$')
    if es and math.floor(tonumber(es) / windowMs) >= math.floor(now / windowMs) then
      return {es, string.format('%d', now), escope, ewin, '0'}
    end
  end
end
local slot = math.max(now, minSlot, tonumber(redis.call('GET', KEYS[1]) or '0'), tonumber(redis.call('GET', KEYS[2]) or '0'))
local limitedScope = ''
local limitedWindow = -1
for i = 1, maxWindows do
  local w = math.floor(slot / windowMs)
  local sKey = ARGV[6] .. w
  local cKey = ARGV[7] .. w
  local sCount = tonumber(redis.call('GET', sKey) or '0')
  local cCount = tonumber(redis.call('GET', cKey) or '0')
  if sCount < sLimit and cCount < cLimit then
    -- A slot pushed into a later window while the current window is full is
    -- still caused by rate limiting (earlier jobs already crossed the boundary).
    local w0 = math.floor(now / windowMs)
    if limitedWindow < 0 and w > w0 then
      if tonumber(redis.call('GET', ARGV[6] .. w0) or '0') >= sLimit then
        limitedWindow = w0
        limitedScope = 'SENDER'
      elseif tonumber(redis.call('GET', ARGV[7] .. w0) or '0') >= cLimit then
        limitedWindow = w0
        limitedScope = 'CAMPAIGN'
      end
    end
    local expireAt = (w + 2) * windowMs
    redis.call('INCR', sKey)
    redis.call('PEXPIREAT', sKey, expireAt)
    redis.call('INCR', cKey)
    redis.call('PEXPIREAT', cKey, expireAt)
    redis.call('SET', KEYS[1], string.format('%d', slot + sGap), 'PX', sGap + windowMs)
    redis.call('SET', KEYS[2], string.format('%d', slot + cGap), 'PX', cGap + windowMs)
    if emailKey ~= '' then
      redis.call('SET', emailKey, string.format('%d,%s,%d', slot, limitedScope, limitedWindow), 'PX', expireAt - now)
    end
    return {string.format('%d', slot), string.format('%d', now), limitedScope, string.format('%d', limitedWindow), string.format('%d', sCount + 1)}
  end
  if limitedWindow < 0 then
    limitedWindow = w
    if sCount >= sLimit then limitedScope = 'SENDER' else limitedScope = 'CAMPAIGN' end
  end
  slot = (w + 1) * windowMs
end
return {'-1', string.format('%d', now), limitedScope, string.format('%d', limitedWindow), '0'}
`;

const COMMIT_LUA = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local sGap = tonumber(ARGV[1])
local cGap = tonumber(ARGV[2])
local sLast = tonumber(redis.call('GET', KEYS[1]) or '-1')
local cLast = tonumber(redis.call('GET', KEYS[2]) or '-1')
local wait = 0
if sLast >= 0 then wait = math.max(wait, sLast + sGap - now) end
if cLast >= 0 then wait = math.max(wait, cLast + cGap - now) end
if wait > 0 then return {string.format('%d', wait), string.format('%d', now)} end
redis.call('SET', KEYS[1], string.format('%d', now), 'PX', math.max(sGap, 1000) * 2)
redis.call('SET', KEYS[2], string.format('%d', now), 'PX', math.max(cGap, 1000) * 2)
return {'0', string.format('%d', now)}
`;

export interface SendScope {
  senderId: string;
  campaignId: string;
  senderGapMs: number;
  campaignGapMs: number;
  senderLimit: number;
  campaignLimit: number;
}

export interface Reservation {
  /** Epoch ms of the reserved slot, or null if no capacity within the lookahead. */
  slot: number | null;
  /** Redis server time when the reservation was made. */
  now: number;
  /** Set when a full window had to be skipped to find capacity. */
  limited: { scope: 'SENDER' | 'CAMPAIGN'; windowStart: number; windowEnd: number } | null;
}

const MAX_LOOKAHEAD_WINDOWS = 48;

export class RateLimiter {
  constructor(
    private readonly redis: Redis,
    private readonly windowMs: number = env.RATE_LIMIT_WINDOW_MS,
    private readonly prefix: string = `${env.QUEUE_PREFIX}:rl`,
  ) {}

  private keys(scope: SendScope) {
    const s = `${this.prefix}:sender:{${scope.senderId}}`;
    const c = `${this.prefix}:campaign:{${scope.campaignId}}`;
    return {
      senderNext: `${s}:next`,
      campaignNext: `${c}:next`,
      senderLast: `${s}:last`,
      campaignLast: `${c}:last`,
      senderCountPrefix: `${s}:count:`,
      campaignCountPrefix: `${c}:count:`,
    };
  }

  /**
   * Reserves a send slot. With `emailId`, the reservation is idempotent: an
   * email already holding a slot in the current or a later window gets that
   * slot back and is not counted against the limit again.
   */
  async reserve(scope: SendScope, notBefore = 0, emailId?: string): Promise<Reservation> {
    const k = this.keys(scope);
    const res = (await this.redis.eval(
      RESERVE_LUA,
      3,
      k.senderNext,
      k.campaignNext,
      emailId ? `${this.prefix}:email:{${emailId}}` : '',
      scope.senderGapMs,
      scope.campaignGapMs,
      scope.senderLimit,
      scope.campaignLimit,
      this.windowMs,
      k.senderCountPrefix,
      k.campaignCountPrefix,
      MAX_LOOKAHEAD_WINDOWS,
      Math.max(0, Math.floor(notBefore)),
    )) as [string, string, string, string, string];
    const [slotStr, nowStr, limitedScope, limitedWindowStr] = res;
    const slot = Number(slotStr);
    const limitedWindow = Number(limitedWindowStr);
    return {
      slot: slot >= 0 ? slot : null,
      now: Number(nowStr),
      limited:
        limitedWindow >= 0 && (limitedScope === 'SENDER' || limitedScope === 'CAMPAIGN')
          ? {
              scope: limitedScope,
              windowStart: limitedWindow * this.windowMs,
              windowEnd: (limitedWindow + 1) * this.windowMs,
            }
          : null,
    };
  }

  /** Returns 0 when the send may proceed now (and records it), otherwise the ms to wait. */
  async commitSend(scope: SendScope): Promise<{ waitMs: number; now: number }> {
    const k = this.keys(scope);
    const [wait, now] = (await this.redis.eval(
      COMMIT_LUA,
      2,
      k.senderLast,
      k.campaignLast,
      scope.senderGapMs,
      scope.campaignGapMs,
    )) as [string, string];
    return { waitMs: Number(wait), now: Number(now) };
  }

  windowIndex(ms: number): number {
    return Math.floor(ms / this.windowMs);
  }

  /** Current window counters — used by tests and the status API. */
  async usage(senderId: string, atMs: number): Promise<number> {
    const w = this.windowIndex(atMs);
    const v = await this.redis.get(`${this.prefix}:sender:{${senderId}}:count:${w}`);
    return Number(v ?? 0);
  }
}
