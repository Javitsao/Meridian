/**
 * Zero-dependency IANA timezone formatting, offset resolution, and wall-clock parsing
 * utilities using standard ECMAScript Intl.DateTimeFormat.
 */

const VALID_TZ_CACHE = new Map<string, boolean>();
const PARTS_FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();

const WALL_CLOCK_INPUT_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

export function isValidTimeZone(tz: string | null | undefined): tz is string {
  if (typeof tz !== 'string') return false;
  const trimmed = tz.trim();
  if (!trimmed || trimmed.length > 80) return false;
  if (trimmed === 'UTC' || trimmed === 'Etc/UTC') return true;
  const cached = VALID_TZ_CACHE.get(trimmed);
  if (cached !== undefined) return cached;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    VALID_TZ_CACHE.set(trimmed, true);
    return true;
  } catch {
    VALID_TZ_CACHE.set(trimmed, false);
    return false;
  }
}

export function normalizeTimeZone(tz: string | null | undefined): string {
  if (!tz) return 'UTC';
  const trimmed = tz.trim();
  if (trimmed === 'Etc/UTC' || trimmed === 'Etc/GMT' || trimmed === 'GMT') return 'UTC';
  return isValidTimeZone(trimmed) ? trimmed : 'UTC';
}

export function detectBrowserTimeZone(): string {
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return normalizeTimeZone(resolved);
  } catch {
    return 'UTC';
  }
}

function getPartsFormatter(timeZone: string): Intl.DateTimeFormat {
  const safeTz = normalizeTimeZone(timeZone);
  let fmt = PARTS_FORMATTER_CACHE.get(safeTz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: safeTz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    PARTS_FORMATTER_CACHE.set(safeTz, fmt);
  }
  return fmt;
}

interface WallClockParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function extractWallClockParts(epochMs: number, timeZone: string): WallClockParts {
  const safeMs = Number.isFinite(epochMs) ? epochMs : Date.now();
  const safeTz = normalizeTimeZone(timeZone);
  if (safeTz === 'UTC') {
    const d = new Date(safeMs);
    return {
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      hour: d.getUTCHours(),
      minute: d.getUTCMinutes(),
      second: d.getUTCSeconds(),
    };
  }
  const parts = getPartsFormatter(safeTz).formatToParts(new Date(safeMs));
  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const part of parts) {
    if (part.type === 'year') year = Number.parseInt(part.value, 10);
    else if (part.type === 'month') month = Number.parseInt(part.value, 10);
    else if (part.type === 'day') day = Number.parseInt(part.value, 10);
    else if (part.type === 'hour') {
      const h = Number.parseInt(part.value, 10);
      hour = h === 24 ? 0 : h;
    } else if (part.type === 'minute') minute = Number.parseInt(part.value, 10);
    else if (part.type === 'second') second = Number.parseInt(part.value, 10);
  }
  return { year, month, day, hour, minute, second };
}

/**
 * Returns the UTC offset in minutes for `timeZone` at `epochMs` (e.g. +480 for Asia/Taipei, -300 for EST).
 */
export function getTimeZoneOffsetMinutes(epochMs: number, timeZone: string): number {
  const safeTz = normalizeTimeZone(timeZone);
  if (safeTz === 'UTC') return 0;
  const safeMs = Number.isFinite(epochMs) ? epochMs : Date.now();
  const p = extractWallClockParts(safeMs, safeTz);
  const asUtcMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  // Floor safeMs to whole seconds so sub-second milliseconds never skew the offset rounding
  const flooredSafeMs = Math.floor(safeMs / 1000) * 1000;
  return Math.round((asUtcMs - flooredSafeMs) / 60_000);
}

/**
 * Compact UTC offset label for UI badges & timestamps (e.g. "UTC", "UTC+8", "UTC-5", "UTC+5:30").
 */
export function formatTimeZoneOffsetLabel(
  timeZone: string,
  referenceMs: number = Date.now(),
): string {
  const safeTz = normalizeTimeZone(timeZone);
  if (safeTz === 'UTC') return 'UTC';
  const offsetMin = getTimeZoneOffsetMinutes(referenceMs, safeTz);
  if (offsetMin === 0) return 'UTC';
  const sign = offsetMin > 0 ? '+' : '-';
  const absMin = Math.abs(offsetMin);
  const hours = Math.floor(absMin / 60);
  const mins = absMin % 60;
  return mins === 0
    ? `UTC${sign}${hours}`
    : `UTC${sign}${hours}:${String(mins).padStart(2, '0')}`;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * Format epoch ms as `YYYY-MM-DD HH:MM:SS <OFFSET>` in the requested IANA timezone.
 * When `timeZone === 'UTC'`, returns exact `YYYY-MM-DD HH:MM:SS UTC`.
 */
export function formatTimestampInTimeZone(epochMs: number, timeZone: string = 'UTC'): string {
  const safeMs = Number.isFinite(epochMs) ? epochMs : Date.now();
  const safeTz = normalizeTimeZone(timeZone);
  const p = extractWallClockParts(safeMs, safeTz);
  const tzLabel = formatTimeZoneOffsetLabel(safeTz, safeMs);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)} ${tzLabel}`;
}

/**
 * Format epoch ms as `HH:MM <OFFSET>` (for flight departure/arrival schedule displays).
 */
export function formatHmInTimeZone(epochMs: number, timeZone: string = 'UTC'): string {
  const safeMs = Number.isFinite(epochMs) ? epochMs : Date.now();
  const safeTz = normalizeTimeZone(timeZone);
  const p = extractWallClockParts(safeMs, safeTz);
  const tzLabel = formatTimeZoneOffsetLabel(safeTz, safeMs);
  return `${pad2(p.hour)}:${pad2(p.minute)} ${tzLabel}`;
}

/**
 * Format epoch ms as compact `HH:MM:SS` (with trailing `Z` when UTC) for slider bounds.
 */
export function formatCompactClockInTimeZone(epochMs: number, timeZone: string = 'UTC'): string {
  const safeMs = Number.isFinite(epochMs) ? epochMs : Date.now();
  const safeTz = normalizeTimeZone(timeZone);
  const p = extractWallClockParts(safeMs, safeTz);
  return `${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}${safeTz === 'UTC' ? 'Z' : ''}`;
}

/**
 * Format epoch ms for `<input type="datetime-local">` (`YYYY-MM-DDTHH:mm`) in `timeZone`.
 */
export function formatDateTimeInputInTimeZone(epochMs: number, timeZone: string = 'UTC'): string {
  const safeMs = Number.isFinite(epochMs) ? epochMs : Date.now();
  const safeTz = normalizeTimeZone(timeZone);
  const p = extractWallClockParts(safeMs, safeTz);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}T${pad2(p.hour)}:${pad2(p.minute)}`;
}

/**
 * Parse a `<input type="datetime-local">` wall-clock string (`YYYY-MM-DDTHH:mm[:ss]`)
 * interpreted in `timeZone` back into UTC epoch ms. Rejects invalid calendar dates (e.g. Feb 30).
 */
export function parseDateTimeInputInTimeZone(
  raw: string,
  timeZone: string = 'UTC',
): number | null {
  const trimmed = raw.trim();
  const match = WALL_CLOCK_INPUT_RE.exec(trimmed);
  if (!match) return null;
  const year = Number.parseInt(match[1]!, 10);
  const month = Number.parseInt(match[2]!, 10);
  const day = Number.parseInt(match[3]!, 10);
  const hour = Number.parseInt(match[4]!, 10);
  const minute = Number.parseInt(match[5]!, 10);
  const second = match[6] ? Number.parseInt(match[6], 10) : 0;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }

  // Validate exact Gregorian calendar date (rejects Feb 29 on non-leap years, Feb 30, Apr 31)
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, second);
  if (!Number.isFinite(utcGuess)) return null;
  const check = new Date(utcGuess);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }

  const safeTz = normalizeTimeZone(timeZone);
  if (safeTz === 'UTC') {
    return utcGuess;
  }

  // Two-pass fixed-point offset resolution handles DST transitions accurately
  const offset1 = getTimeZoneOffsetMinutes(utcGuess, safeTz);
  const candidate1 = utcGuess - offset1 * 60_000;
  const offset2 = getTimeZoneOffsetMinutes(candidate1, safeTz);
  return utcGuess - offset2 * 60_000;
}
