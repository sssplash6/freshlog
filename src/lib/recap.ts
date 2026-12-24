/**
 * "Your 2026 on freshlog": the arithmetic, with no database and no server
 * imports, so the page, the share picture and the tests read the same rules.
 *
 * Two rules hold everywhere in it:
 *
 * - It says only good things. Missed and late sessions, unused hours and low
 *   ranks are never counted here, let alone shown. A figure with nothing good
 *   to say is null and its slide is left out, so nobody meets an empty card.
 * - It never guesses. A tie for the busiest month is no busiest month.
 */

export const RECAP_YEAR = 2026;
/** The banner on Home goes away on this day; the page itself stays. */
export const RECAP_BANNER_UNTIL = new Date("2027-02-01T00:00:00Z");
/** Attended sessions before there is a story to tell. Below it, the school's. */
export const RECAP_MIN_SESSIONS = 3;

const DAY = 86_400_000;

export type RecapSide = "student" | "mentor";

/** One attended session, from the reader's side: `person` is who they met. */
export type RecapRow = {
  day: string; // yyyy-mm-dd
  minutes: number;
  person: string;
  program: string;
  purpose: string | null;
};

export type RecapType = { name: string; line: string };

export type RecapFigures = {
  sessions: number;
  minutes: number;
  first: { day: string; person: string };
  /** Every day with a session, in order, once each. */
  days: string[];
  /** 0 to 11, or null when two months tie. */
  busiestMonth: number | null;
  /** Three months to guess between, in calendar order. */
  guess: number[] | null;
  /** 0 is Sunday. Null when two days tie. */
  weekday: { day: number; sessions: number } | null;
  /** The longest run of weeks (Monday to Sunday) with a session in each. */
  streak: number;
  /** Most met first. */
  people: { id: string; sessions: number }[];
  /** The person met over the longest stretch, when it is two months or more. */
  longest: { person: string; from: string; to: string } | null;
  topics: string[];
  type: RecapType;
};

/** The one biggest entry, or null when the top two are level. */
function winner<K>(tally: Map<K, number>): { key: K; n: number } | null {
  const [a, b] = [...tally].sort((x, y) => y[1] - x[1]);
  return a && a[1] !== b?.[1] ? { key: a[0], n: a[1] } : null;
}

function tally<T, K>(rows: readonly T[], key: (row: T) => K, by: (row: T) => number = () => 1): Map<K, number> {
  const out = new Map<K, number>();
  for (const row of rows) out.set(key(row), (out.get(key(row)) ?? 0) + by(row));
  return out;
}

const ms = (day: string) => Date.parse(`${day}T00:00:00Z`);
/** Weeks since the epoch, turning over on Monday (1 January 1970 was a Thursday). */
const week = (day: string) => Math.floor((ms(day) / DAY + 3) / 7);

function longestRun(days: readonly string[]): number {
  let best = 0;
  let run = 0;
  let last: number | null = null;
  for (const w of [...new Set(days.map(week))].sort((a, b) => a - b)) {
    run = last !== null && w === last + 1 ? run + 1 : 1;
    best = Math.max(best, run);
    last = w;
  }
  return best;
}

/** The first that fits, rarest first, so a common trait does not hide a rare one. */
function typeOf(side: RecapSide, f: Omit<RecapFigures, "type">, x: { done: number; programs: number; fullDays: number }): RecapType {
  const top = f.people[0].sessions / f.sessions;
  const regular = f.weekday !== null && f.sessions >= 6 && f.weekday.sessions / f.sessions >= 0.4;
  if (side === "mentor") {
    if (f.streak >= 14) return { name: "The Marathoner", line: "Week after week after week, you were there." };
    if (f.people.length >= 15) return { name: "The Lighthouse", line: "A whole crowd found their way with you." };
    if (x.fullDays >= 5) return { name: "The Powerhouse", line: "Some days you ran one session after another." };
    if (regular) return { name: "The Regular", line: "Same day, same energy. People could count on it." };
    if (x.programs >= 2) return { name: "The Explorer", line: "One program was never going to be enough." };
    if (top >= 0.4) return { name: "The Anchor", line: "Somebody had you in their corner all along." };
    return { name: "The Guide", line: "You showed people the way, one session at a time." };
  }
  if (x.done >= 4) return { name: "The Finisher", line: "You start things. Then you finish them." };
  if (f.streak >= 10) return { name: "The Marathoner", line: "Week after week after week, you kept going." };
  if (x.fullDays >= 4) return { name: "The Sprinter", line: "One session a day? You had time for two." };
  if (regular) return { name: "The Regular", line: "You found your day and made it yours." };
  if (f.people.length >= 4) return { name: "The Team Player", line: "You learned something from everyone." };
  if (x.programs >= 2) return { name: "The Explorer", line: "One program was never going to be enough." };
  if (top >= 0.6) return { name: "The Loyalist", line: "You found your mentor and stuck with them." };
  return { name: "The Spark", line: "You got it going. That is the hardest part." };
}

/** Longest agenda title that still reads as a title; some are whole paragraphs. */
const TOPIC_MAX = 48;

export function recapFigures(side: RecapSide, rows: readonly RecapRow[], doneTasks = 0): RecapFigures | null {
  if (rows.length < RECAP_MIN_SESSIONS) return null;
  const sorted = [...rows].sort((a, b) => a.day.localeCompare(b.day));
  const days = [...new Set(sorted.map((r) => r.day))];
  const month = (r: RecapRow) => Number(r.day.slice(5, 7)) - 1;

  const months = tally(sorted, month);
  const busiest = winner(months);
  const others = [...months.keys()].filter((m) => m !== busiest?.key);
  const weekday = winner(tally(sorted, (r) => new Date(ms(r.day)).getUTCDay()));

  const time = tally(sorted, (r) => r.person, (r) => r.minutes);
  const people = [...tally(sorted, (r) => r.person)]
    .map(([id, sessions]) => ({ id, sessions }))
    .sort((a, b) => b.sessions - a.sessions || time.get(b.id)! - time.get(a.id)!);

  const spans = people
    .map(({ id }) => {
      const met = sorted.filter((r) => r.person === id);
      return { person: id, from: met[0].day, to: met[met.length - 1].day };
    })
    .sort((a, b) => ms(b.to) - ms(b.from) - (ms(a.to) - ms(a.from)));
  const longest = ms(spans[0].to) - ms(spans[0].from) >= 60 * DAY ? spans[0] : null;

  const topics = [...tally(sorted.filter((r) => r.purpose && r.purpose.trim().length <= TOPIC_MAX), (r) => r.purpose!.trim(), (r) => r.minutes)]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([name]) => name);

  const figures = {
    sessions: sorted.length,
    minutes: sorted.reduce((n, r) => n + r.minutes, 0),
    first: { day: sorted[0].day, person: sorted[0].person },
    days,
    busiestMonth: busiest?.key ?? null,
    // The winner beside its two neighbours in the tally, so it is a real question.
    guess: busiest && others.length >= 2 ? [busiest.key, ...others.slice(-2)].sort((a, b) => a - b) : null,
    weekday: weekday && weekday.n >= 2 ? { day: weekday.key, sessions: weekday.n } : null,
    streak: longestRun(days),
    people,
    longest,
    topics,
  };
  const full = side === "mentor" ? 4 : 2;
  const fullDays = [...tally(sorted, (r) => r.day).values()].filter((n) => n >= full).length;
  const programs = new Set(sorted.map((r) => r.program)).size;
  return { ...figures, type: typeOf(side, figures, { done: doneTasks, programs, fullDays }) };
}

/** A size to compare the hours with. Null where every honest one is a small one. */
export function hoursLine(minutes: number): string | null {
  const hours = minutes / 60;
  if (hours >= 48) return `That is ${Math.floor(hours / 24)} full days and nights, without a break.`;
  if (hours >= 24) return "That is more than a full day and night, without a break.";
  if (hours >= 3) return `That is ${Math.floor(hours / 1.5)} football matches, back to back.`;
  return null;
}

/**
 * Where a day sits in the sky: one star per day with a session, left to right
 * through the year. The same day is always in the same place, so the picture
 * somebody saves is the sky they just watched.
 */
export function starAt(day: string): { x: number; y: number; r: number } {
  const n = Math.round((ms(day) - Date.UTC(RECAP_YEAR, 0, 1)) / DAY);
  // Whole-number mixing, not Math.sin: the server and the phone must agree to
  // the last digit, and a plain multiple lined the stars up in stripes.
  const spread = (k: number) => {
    let h = Math.imul(n + 1, 0x9e3779b1) ^ Math.imul(k, 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    h = Math.imul(h ^ (h >>> 13), 0x297a2d39);
    return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32;
  };
  // Most sessions fall in the second half of the year, so it gets more of the sky.
  const along = Math.pow(n / 365, 2.2);
  return { x: 0.04 + 0.92 * ((along + spread(37) * 0.35) % 1), y: spread(61), r: 0.6 + spread(23) * 0.8 };
}
