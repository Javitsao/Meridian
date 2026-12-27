import { describe, expect, it } from 'vitest';
import {
  formatCompactClockInTimeZone,
  formatDateTimeInputInTimeZone,
  formatHmInTimeZone,
  formatTimeZoneOffsetLabel,
  formatTimestampInTimeZone,
  getTimeZoneOffsetMinutes,
  isValidTimeZone,
  normalizeTimeZone,
  parseDateTimeInputInTimeZone,
} from './timezone';

describe('IANA timezone formatting & wall-clock conversion utilities', () => {
  it('validates IANA timezones and computes exact UTC offsets including half-hour & DST zones', () => {
    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('Asia/Taipei')).toBe(true);
    expect(isValidTimeZone('Asia/Kolkata')).toBe(true);
    expect(isValidTimeZone('America/New_York')).toBe(true);
    expect(isValidTimeZone('Not/A_Zone')).toBe(false);
    expect(normalizeTimeZone('Not/A_Zone')).toBe('UTC');

    const winterMs = Date.UTC(2026, 0, 15, 12, 0, 0);
    const summerMs = Date.UTC(2026, 6, 15, 12, 0, 0);
    expect(getTimeZoneOffsetMinutes(winterMs, 'UTC')).toBe(0);
    expect(getTimeZoneOffsetMinutes(winterMs, 'Asia/Taipei')).toBe(480);
    expect(getTimeZoneOffsetMinutes(winterMs, 'Asia/Kolkata')).toBe(330);
    expect(getTimeZoneOffsetMinutes(winterMs, 'America/New_York')).toBe(-300);
    expect(getTimeZoneOffsetMinutes(summerMs, 'America/New_York')).toBe(-240);

    expect(formatTimeZoneOffsetLabel('UTC', winterMs)).toBe('UTC');
    expect(formatTimeZoneOffsetLabel('Asia/Taipei', winterMs)).toBe('UTC+8');
    expect(formatTimeZoneOffsetLabel('Asia/Kolkata', winterMs)).toBe('UTC+5:30');
    expect(formatTimeZoneOffsetLabel('America/New_York', winterMs)).toBe('UTC-5');
    expect(formatTimeZoneOffsetLabel('America/New_York', summerMs)).toBe('UTC-4');
  });

  it('formats full timestamps, flight HM times, compact slider clocks, and round-trips datetime-local inputs accurately', () => {
    // 2024-04-02 23:58:12 UTC = 2024-04-03 07:58:12 UTC+8 (Hualien M7.4 earthquake)
    const hualienQuakeMs = Date.UTC(2024, 3, 2, 23, 58, 12);
    expect(formatTimestampInTimeZone(hualienQuakeMs, 'UTC')).toBe('2024-04-02 23:58:12 UTC');
    expect(formatTimestampInTimeZone(hualienQuakeMs, 'Asia/Taipei')).toBe(
      '2024-04-03 07:58:12 UTC+8',
    );
    expect(formatHmInTimeZone(hualienQuakeMs, 'UTC')).toBe('23:58 UTC');
    expect(formatHmInTimeZone(hualienQuakeMs, 'Asia/Taipei')).toBe('07:58 UTC+8');
    expect(formatCompactClockInTimeZone(hualienQuakeMs, 'UTC')).toBe('23:58:12Z');
    expect(formatCompactClockInTimeZone(hualienQuakeMs, 'Asia/Taipei')).toBe('07:58:12');

    // Round-trip datetime-local formatting & parsing across UTC, Asia/Taipei, and America/New_York (DST)
    const targetMs = Date.UTC(2026, 6, 15, 14, 30, 0);
    expect(formatDateTimeInputInTimeZone(targetMs, 'Asia/Taipei')).toBe('2026-07-15T22:30');
    expect(parseDateTimeInputInTimeZone('2026-07-15T22:30', 'Asia/Taipei')).toBe(targetMs);
    expect(formatDateTimeInputInTimeZone(targetMs, 'America/New_York')).toBe('2026-07-15T10:30');
    expect(parseDateTimeInputInTimeZone('2026-07-15T10:30', 'America/New_York')).toBe(targetMs);

    // Nonexistent calendar dates still rejected cleanly
    expect(parseDateTimeInputInTimeZone('2026-02-29T12:00', 'Asia/Taipei')).toBeNull();
    expect(parseDateTimeInputInTimeZone('2026-02-30T12:00', 'UTC')).toBeNull();
  });
});
