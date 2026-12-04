// The one time zone of a workspace: CONTAINER_TIMEZONE in config.conf, else the backend machine's own.
// The clock of 定时, the times the App, the phone and the command line show, and TZ in the containers
// all follow it (workspaceTimeZone in conf.ts reads it).

/** The zone of the machine the backend runs on. */
export function systemTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/** Whether Intl knows the zone (an IANA name such as Asia/Shanghai, or UTC). */
export function validTimeZone(zone: string): boolean {
  if (!zone) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true; } catch { return false; }
}

/** Wall-clock parts of a moment in a zone. `weekday`: 0 (Sunday) … 6, as Date.getDay(). */
export interface ZonedParts { year: number; month: number; day: number; hour: number; minute: number; weekday: number }

const formatters = new Map<string, Intl.DateTimeFormat>();
export function zonedParts(date: Date, zone: string): ZonedParts {
  let format = formatters.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short' });
    formatters.set(zone, format);
  }
  const parts = Object.fromEntries(format.formatToParts(date).map(part => [part.type, part.value]));
  return {
    year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), hour: Number(parts.hour) % 24, minute: Number(parts.minute),
    weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(String(parts.weekday)),
  };
}

/**
 * The moment a zone's clock reads year-month-day hour:minute (month 1-12; a day past the month's end rolls over).
 * A time that a spring-forward gap skips comes out an hour later; one an autumn fold repeats, the first of the two.
 */
export function zonedTime(zone: string, year: number, month: number, day: number, hour: number, minute: number): Date {
  const wanted = Date.UTC(year, month - 1, day, hour, minute);
  const offsetAt = (instant: number): number => {
    const parts = zonedParts(new Date(instant), zone);
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) - Math.floor(instant / 60_000) * 60_000;
  };
  // The offsets just before and after the moment: the earlier reading wins in a fold, a gap moves forward.
  const early = wanted - offsetAt(wanted - 86_400_000);
  const late = wanted - offsetAt(wanted + 86_400_000);
  const reads = (instant: number): boolean => instant + offsetAt(instant) === wanted;
  if (reads(Math.min(early, late))) return new Date(Math.min(early, late));
  if (reads(Math.max(early, late))) return new Date(Math.max(early, late));
  return new Date(Math.max(early, late));
}

/** 12-01 09:00 in the zone, for the command line. */
export function shortZonedTime(date: Date, zone: string): string {
  if (!Number.isFinite(date.getTime())) return '';
  const parts = zonedParts(date, zone);
  const two = (value: number): string => String(value).padStart(2, '0');
  return two(parts.month) + '-' + two(parts.day) + ' ' + two(parts.hour) + ':' + two(parts.minute);
}
