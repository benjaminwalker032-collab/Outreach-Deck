export const AGENCY_TIMEZONE = 'Asia/Karachi';

export function formatPKTDateTime(input: Date | string | number = new Date()): string {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return '';

  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: AGENCY_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const map: Record<string, string> = {};
  for (const part of parts) {
    map[part.type] = part.value;
  }

  return `${map.year}-${map.month}-${map.day} ${map.hour}:${map.minute}:${map.second} PKT`;
}

export function formatPKTDate(input: Date | string | number = new Date()): string {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return '';

  return new Intl.DateTimeFormat('en-CA', {
    timeZone: AGENCY_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function getPKTToday(): string {
  return formatPKTDate(new Date());
}

export function extractPKTDateFromStamp(stamp: string): string {
  if (!stamp) return '';
  const match = stamp.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : '';
}

export function parsePKTDateTimeToMs(stamp: string): number | null {
  if (!stamp) return null;
  const fullMatch = stamp
    .trim()
    .match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (fullMatch) {
    const [, datePart, hh, mm, ss = '00'] = fullMatch;
    const ms = Date.parse(`${datePart}T${hh}:${mm}:${ss}+05:00`);
    return Number.isNaN(ms) ? null : ms;
  }
  const dateOnly = extractPKTDateFromStamp(stamp);
  if (dateOnly) {
    const ms = Date.parse(`${dateOnly}T00:00:00+05:00`);
    return Number.isNaN(ms) ? null : ms;
  }
  return null;
}

export function addDaysPKT(dateStr: string, days: number): string {
  const clean = extractPKTDateFromStamp(dateStr);
  if (!clean) return '';
  const [y, m, d] = clean.split('-').map(Number);
  const utc = Date.UTC(y, m - 1, d + days, 7, 0, 0);
  return formatPKTDate(new Date(utc));
}

export function daysBetweenPKT(fromDateStr: string, toDateStr: string = getPKTToday()): number {
  const fromClean = extractPKTDateFromStamp(fromDateStr);
  const toClean = extractPKTDateFromStamp(toDateStr);
  if (!fromClean || !toClean) return 0;
  const fromMs = Date.parse(`${fromClean}T00:00:00+05:00`);
  const toMs = Date.parse(`${toClean}T00:00:00+05:00`);
  if (Number.isNaN(fromMs) || Number.isNaN(toMs)) return 0;
  return Math.floor((toMs - fromMs) / (1000 * 60 * 60 * 24));
}

const COUNTRY_TIMEZONES: Record<string, string> = {
  spain: 'Europe/Madrid',
  españa: 'Europe/Madrid',
  es: 'Europe/Madrid',
  'united kingdom': 'Europe/London',
  uk: 'Europe/London',
  'united states': 'America/New_York',
  usa: 'America/New_York',
  us: 'America/New_York',
  germany: 'Europe/Berlin',
  deutschland: 'Europe/Berlin',
  france: 'Europe/Paris',
  italy: 'Europe/Rome',
  italia: 'Europe/Rome',
  portugal: 'Europe/Lisbon',
  netherlands: 'Europe/Amsterdam',
  mexico: 'America/Mexico_City',
  méxico: 'America/Mexico_City',
  argentina: 'America/Argentina/Buenos_Aires',
  colombia: 'America/Bogota',
  chile: 'America/Santiago',
  peru: 'America/Lima',
  canada: 'America/Toronto',
  australia: 'Australia/Sydney',
  pakistan: 'Asia/Karachi',
  uae: 'Asia/Dubai',
  india: 'Asia/Kolkata',
};

export function getRecipientTimezone(country: string): string {
  const normalized = (country || '').trim().toLowerCase();
  if (!normalized || normalized === 'unknown') {
    return 'Europe/Madrid'; // Default agency primary market when unknown
  }
  for (const [key, tz] of Object.entries(COUNTRY_TIMEZONES)) {
    if (normalized.includes(key)) return tz;
  }
  return 'Europe/Madrid';
}

export function getRecipientBusinessHoursInfo(country: string): {
  inBusinessHours: boolean;
  localTimeLabel: string;
  timeZone: string;
} {
  const timeZone = getRecipientTimezone(country);
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);

  const map: Record<string, string> = {};
  for (const p of parts) map[p.type] = p.value;

  const weekday = map.weekday || 'Mon';
  const hour = Number(map.hour || '12');
  const minute = Number(map.minute || '0');
  const isWeekday = !['Sat', 'Sun'].includes(weekday);
  const totalMinutes = hour * 60 + minute;
  const inBusinessHours = isWeekday && totalMinutes >= 9 * 60 && totalMinutes <= 17 * 60 + 30;

  return {
    inBusinessHours,
    localTimeLabel: `${weekday} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} (${timeZone})`,
    timeZone,
  };
}
