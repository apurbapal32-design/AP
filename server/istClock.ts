export interface ISTDateParts {
  dateStr: string;      // YYYY-MM-DD
  timeStr: string;      // HH:MM:SS
  hhmm: string;         // HH:MM
  weekday: string;      // Mon..Sun
  dayOfWeek: number;    // 0=Sun..6=Sat
  hours: number;
  minutes: number;
  seconds: number;
  minutesOfDay: number;
  isWeekend: boolean;
}

export interface SpecialOffDay {
  date: string;
  reason: string;
  addedAt: string;
}

export interface BrokerScheduleStatus {
  dateIST: string;
  timeIST: string;
  weekday: string;
  dayCategory: 'TRADING_DAY' | 'WEEKEND' | 'MARKET_HOLIDAY' | 'SPECIAL_OFF_DAY';
  isTradingDay: boolean;
  isMarketOffDay: boolean;
  isLiveMarket: boolean;
  isPreOpen: boolean;
  isScanWindowOpen: boolean;     // Rule 1: 09:25 - 15:15 IST
  isBtstWindowOpen: boolean;     // Rule 8: 14:45 - 15:20 IST
  isMcxWindowOpen: boolean;      // Rule 9: 09:00 - 23:30 IST
  isMidnightFlushWindow: boolean; // Rule 1: 23:59:00 - 23:59:59 IST
  phaseLabel: string;
  nextEventLabel: string;
  description: string;
  nextTradingDay: string;
  brokerMarketStatus: string;
  specialOffDays: SpecialOffDay[];
}

// Major NSE/BSE holidays (kept minimal and deterministic)
const KNOWN_NSE_HOLIDAYS = new Map<string, string>([
  ['2026-01-26', 'Republic Day'],
  ['2026-03-03', 'Holi'],
  ['2026-03-26', 'Shri Ram Navami'],
  ['2026-03-31', 'Shri Mahavir Jayanti'],
  ['2026-04-03', 'Good Friday'],
  ['2026-04-14', 'Dr. Baba Saheb Ambedkar Jayanti'],
  ['2026-05-01', 'Maharashtra Day'],
  ['2026-08-15', 'Independence Day'],
  ['2026-10-02', 'Mahatma Gandhi Jayanti'],
  ['2026-10-20', 'Dussehra'],
  ['2026-11-10', 'Diwali Balipratipada'],
  ['2026-11-24', 'Prakash Gurpurb Sri Guru Nanak Dev'],
  ['2026-12-25', 'Christmas'],
]);

const specialOffDaysStore = new Map<string, SpecialOffDay>();

export const RULE1_SCAN_START_MIN = 9 * 60 + 25;   // 09:25 IST
export const RULE1_SCAN_END_MIN = 15 * 60 + 15;    // 15:15 IST
export const RULE1_FLUSH_MIN = 23 * 60 + 59;       // 23:59 IST
export const RULE8_BTST_START_MIN = 14 * 60 + 45;  // 14:45 IST
export const RULE8_BTST_END_MIN = 15 * 60 + 20;    // 15:20 IST
export const RULE9_MCX_START_MIN = 9 * 60;         // 09:00 IST
export const RULE9_MCX_END_MIN = 23 * 60 + 30;     // 23:30 IST

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function getISTDateParts(date: Date = new Date()): ISTDateParts {
  // IST is UTC + 5h30m (no DST)
  const istMs = date.getTime() + 5.5 * 60 * 60 * 1000;
  const d = new Date(istMs);
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const hours = d.getUTCHours();
  const minutes = d.getUTCMinutes();
  const seconds = d.getUTCSeconds();
  const dayOfWeek = d.getUTCDay();
  const hh = String(hours).padStart(2, '0');
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');

  return {
    dateStr: `${year}-${month}-${day}`,
    timeStr: `${hh}:${mm}:${ss}`,
    hhmm: `${hh}:${mm}`,
    weekday: WEEKDAYS[dayOfWeek] || 'Monday',
    dayOfWeek,
    hours,
    minutes,
    seconds,
    minutesOfDay: hours * 60 + minutes,
    isWeekend: dayOfWeek === 0 || dayOfWeek === 6,
  };
}

export function formatIST12Hour(timeStr: string): string {
  if (!timeStr || timeStr === '--') return '--';
  const parts = timeStr.split(':').map(Number);
  if (parts.length < 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) return timeStr;
  const h24 = parts[0];
  const m = String(parts[1]).padStart(2, '0');
  const s = parts.length >= 3 && Number.isFinite(parts[2]) ? `:${String(parts[2]).padStart(2, '0')}` : '';
  const suffix = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${String(h12).padStart(2, '0')}:${m}${s} ${suffix}`;
}

export function timeStringToSeconds(t?: string | null): number {
  if (!t || t === '--') return 0;
  const cleaned = String(t).trim().toUpperCase().replace(/\s*IST$/, '');
  const isPM = cleaned.includes('PM');
  const isAM = cleaned.includes('AM');
  const numPart = cleaned.replace(/AM|PM/g, '').trim();
  const parts = numPart.split(':').map((x) => Number(x));
  if (parts.length < 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) return 0;
  let h = parts[0];
  const m = parts[1];
  const s = parts.length >= 3 && Number.isFinite(parts[2]) ? parts[2] : 0;
  if (isPM && h < 12) h += 12;
  if (isAM && h === 12) h = 0;
  return h * 3600 + m * 60 + s;
}

export function getSpecialOffDays(): SpecialOffDay[] {
  return Array.from(specialOffDaysStore.values()).sort((a, b) => a.date.localeCompare(b.date));
}

export function addSpecialOffDay(date: string, reason: string): SpecialOffDay {
  const cleanDate = String(date || '').trim().slice(0, 10);
  const cleanReason = String(reason || 'Special Market Off Day').trim().slice(0, 120);
  const entry: SpecialOffDay = {
    date: cleanDate,
    reason: cleanReason,
    addedAt: new Date().toISOString(),
  };
  specialOffDaysStore.set(cleanDate, entry);
  return entry;
}

export function removeSpecialOffDay(date: string): boolean {
  return specialOffDaysStore.delete(String(date || '').trim().slice(0, 10));
}

function computeNextTradingDay(fromDate: Date): string {
  const probe = new Date(fromDate.getTime());
  for (let i = 1; i <= 10; i++) {
    probe.setTime(fromDate.getTime() + i * 24 * 60 * 60 * 1000);
    const p = getISTDateParts(probe);
    if (!p.isWeekend && !KNOWN_NSE_HOLIDAYS.has(p.dateStr) && !specialOffDaysStore.has(p.dateStr)) {
      return `${p.dateStr} (${p.weekday})`;
    }
  }
  return 'Next NSE Session';
}

export function getBrokerSchedule(now: Date = new Date()): BrokerScheduleStatus {
  const ist = getISTDateParts(now);
  const specialOff = specialOffDaysStore.get(ist.dateStr);
  const holidayName = KNOWN_NSE_HOLIDAYS.get(ist.dateStr);

  let dayCategory: BrokerScheduleStatus['dayCategory'] = 'TRADING_DAY';
  let description = 'Regular NSE Equity, F&O & MCX Commodities Trading Session (Rules 1–9 Active).';
  if (specialOff) {
    dayCategory = 'SPECIAL_OFF_DAY';
    description = `Special Off Day: ${specialOff.reason}. Scanners remain ready with last verified session snapshot.`;
  } else if (holidayName) {
    dayCategory = 'MARKET_HOLIDAY';
    description = `NSE Market Holiday (${holidayName}). Scanners remain ready with verified closing intelligence.`;
  } else if (ist.isWeekend) {
    dayCategory = 'WEEKEND';
    description = `Weekend (${ist.weekday}). NSE/MCX live order books closed; terminal active in review & replay mode.`;
  }

  const isTradingDay = dayCategory === 'TRADING_DAY';
  const isMarketOffDay = !isTradingDay;
  const min = ist.minutesOfDay;

  const isPreOpen = isTradingDay && min >= 9 * 60 && min < 9 * 60 + 15;
  const isLiveMarket = isTradingDay && min >= 9 * 60 + 15 && min <= 15 * 60 + 30;
  const isScanWindowOpen = isTradingDay && min >= RULE1_SCAN_START_MIN && min <= RULE1_SCAN_END_MIN;
  const isBtstWindowOpen = isTradingDay && min >= RULE8_BTST_START_MIN && min <= RULE8_BTST_END_MIN;
  const isMcxWindowOpen = isTradingDay && min >= RULE9_MCX_START_MIN && min <= RULE9_MCX_END_MIN;
  const isMidnightFlushWindow = min >= RULE1_FLUSH_MIN;

  let phaseLabel = 'POST-MARKET LOCKED (UNTIL 23:59 IST)';
  let nextEventLabel = '23:59 IST Daily Flush';
  let brokerMarketStatus = 'CLOSED';

  if (isMidnightFlushWindow) {
    phaseLabel = '23:59 IST DAILY FLUSH ACTIVE';
    nextEventLabel = 'Next Scan 09:25 IST';
    brokerMarketStatus = 'MIDNIGHT_FLUSH';
  } else if (isMarketOffDay) {
    phaseLabel = `${dayCategory.replace(/_/g, ' ')} • READY`;
    nextEventLabel = 'Next Trading Day 09:25 IST';
    brokerMarketStatus = 'HOLIDAY_OR_WEEKEND';
  } else if (min < 9 * 60) {
    phaseLabel = 'PRE-MARKET STANDBY';
    nextEventLabel = 'MCX 09:00 • NSE Scan 09:25 IST';
    brokerMarketStatus = 'PRE_MARKET';
  } else if (min < RULE1_SCAN_START_MIN) {
    phaseLabel = 'NSE OPEN • AWAITING 09:25 RULE 1';
    nextEventLabel = 'Rule 1 Scan Starts 09:25 IST';
    brokerMarketStatus = isPreOpen ? 'PRE_OPEN' : 'OPEN_PRE_SCAN';
  } else if (isScanWindowOpen) {
    phaseLabel = isBtstWindowOpen
      ? 'LIVE SCAN + RULE 8 BTST (14:45–15:20)'
      : 'RULE 1 LIVE SCAN ACTIVE (09:25–15:15)';
    nextEventLabel = isBtstWindowOpen ? 'BTST Window Closes 15:20 IST' : 'Rule 1 Window Ends 15:15 IST';
    brokerMarketStatus = 'NORMAL_OPEN';
  } else if (isBtstWindowOpen) {
    phaseLabel = 'RULE 8 BTST WINDOW (14:45–15:20 IST)';
    nextEventLabel = 'NSE Closes 15:30 • Flush 23:59 IST';
    brokerMarketStatus = 'BTST_WINDOW';
  } else {
    phaseLabel = isMcxWindowOpen
      ? 'NSE LOCKED • MCX RULE 9 LIVE (09:00–23:30)'
      : 'SESSION LOCKED (UNTIL 23:59 FLUSH)';
    nextEventLabel = isMcxWindowOpen ? 'MCX Closes 23:30 • Flush 23:59 IST' : '23:59 IST Daily Flush';
    brokerMarketStatus = isMcxWindowOpen ? 'MCX_ONLY_OPEN' : 'POST_MARKET';
  }

  return {
    dateIST: ist.dateStr,
    timeIST: ist.timeStr,
    weekday: ist.weekday,
    dayCategory,
    isTradingDay,
    isMarketOffDay,
    isLiveMarket,
    isPreOpen,
    isScanWindowOpen,
    isBtstWindowOpen,
    isMcxWindowOpen,
    isMidnightFlushWindow,
    phaseLabel,
    nextEventLabel,
    description,
    nextTradingDay: computeNextTradingDay(now),
    brokerMarketStatus,
    specialOffDays: getSpecialOffDays(),
  };
}
