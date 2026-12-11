/**
 * 시간 유틸리티.
 * - 저장: UTC (Date)
 * - 배송일/시간대: Asia/Seoul 현지 날짜 'YYYY-MM-DD' + 'HH:MM'
 * 한국은 서머타임이 없으므로 KST = UTC+9 고정 offset 을 사용한다.
 */
export const DISPLAY_TZ = 'Asia/Seoul';
const KST_OFFSET_MIN = 9 * 60;

let override: (() => Date) | null = null;

export function now(): Date {
  return override ? override() : new Date();
}

/** 테스트 전용 시계 고정 */
export function setClock(fn: (() => Date) | null): void {
  override = fn;
}

/** UTC Date → 서울 현지 날짜 'YYYY-MM-DD' */
export function seoulDate(d: Date = now()): string {
  const shifted = new Date(d.getTime() + KST_OFFSET_MIN * 60_000);
  return shifted.toISOString().slice(0, 10);
}

/** 'YYYY-MM-DD' + n일 */
export function addDays(date: string, days: number): string {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function maxDate(a: string, b: string): string {
  return a >= b ? a : b;
}

/** 서울 현지 날짜+시각 → UTC Date */
export function seoulDateTime(date: string, hhmm: string): Date {
  const [h, m] = hhmm.split(':').map(Number);
  const utcMs = Date.parse(date + 'T00:00:00Z') + ((h ?? 0) * 60 + (m ?? 0) - KST_OFFSET_MIN) * 60_000;
  return new Date(utcMs);
}

export function hhmmToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

export function minutesToHhmm(min: number): string {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** 0=일 ... 6=토 (서울 기준 날짜 문자열에 대한 요일) */
export function dayOfWeek(date: string): number {
  return new Date(date + 'T00:00:00Z').getUTCDay();
}

export function isWeekend(date: string): boolean {
  const d = dayOfWeek(date);
  return d === 0 || d === 6;
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86_400_000);
}

export function formatSeoul(d: Date | null | undefined, withTime = true): string {
  if (!d) return '-';
  return new Intl.DateTimeFormat('ko-KR', {
    timeZone: DISPLAY_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    ...(withTime ? { hour: '2-digit', minute: '2-digit', hour12: false } : {}),
  }).format(d);
}

export function formatSeoulTime(d: Date | null | undefined): string {
  if (!d) return '-';
  return new Intl.DateTimeFormat('ko-KR', { timeZone: DISPLAY_TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
}
