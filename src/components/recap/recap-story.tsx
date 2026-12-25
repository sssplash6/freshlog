"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";

import { XIcon } from "@/components/icons";
import { GLYPHS, LOGO, Logo, Rings } from "@/components/recap/recap-art";
import { RecapShare, type ShareFacts } from "@/components/recap/recap-share";
import { formatDuration, MONTHS } from "@/lib/format";
import { hoursLine, RECAP_YEAR } from "@/lib/recap";
import type { Recap } from "@/lib/recap-data";
import styles from "./recap.module.css";

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** Monday first, as the calendar slide and the school's week have it. */
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const BLUE_RINGS = ["#0a2342", "#f18d06", "#ffd873"];

/** The flat colour a slide stands on. The stylesheet pairs each with its ink. */
type Field = "blue" | "sky" | "orange" | "night" | "sun" | "coral";
type Slide = { key: string; field: Field; body: ReactNode };

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const long = (day: string) => `${MONTHS[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8))}`;
const first = (name: string) => name.split(/\s+/)[0];

/** A figure that runs up to itself. Screen readers are given only where it lands. */
function CountUp({ to }: { to: number }) {
  const [n, setN] = useState(to);
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let frame = 0;
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / 1100);
      setN(Math.round(to * (1 - Math.pow(1 - t, 4))));
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [to]);
  const text = to.toLocaleString("en-US");
  return (
    // Sized by its length, so two digits and four both fill the screen's width.
    <p className={styles.figure} style={{ "--digits": text.replace(",", "").length + (text.includes(",") ? 0.5 : 0) } as CSSProperties}>
      <span aria-hidden="true">{n.toLocaleString("en-US")}</span>
      <span className="sr-only">{text}</span>
    </p>
  );
}

/** A headline as large as its longest word allows: a word never breaks. */
function Head({ children, size = "", as: Tag = "h2" }: { children: string; size?: string; as?: "h1" | "h2" }) {
  const letters = Math.max(...children.split(/\s+/).map((w) => w.length));
  return <Tag className={size} style={{ "--letters": letters } as CSSProperties}>{children}</Tag>;
}

/** A page torn off a wall calendar. */
function Leaf({ day }: { day: string }) {
  return (
    <div className={styles.leaf} aria-hidden="true">
      <b>{MONTHS[Number(day.slice(5, 7)) - 1]}</b>
      <span>{Number(day.slice(8))}</span>
    </div>
  );
}

/** Bars with the slanted roofs of the skyline inside the shield. */
function Skyline({ values, best, labels }: { values: number[]; best?: number; labels?: string[] }) {
  const max = Math.max(...values);
  return (
    <div className={styles.skyline} aria-hidden="true">
      {values.map((v, i) => (
        <div key={i} data-best={i === best || undefined}>
          <i style={{ height: `${v ? 14 + (v / max) * 86 : 5}%`, animationDelay: `${150 + i * 45}ms` }} />
          {labels && <span>{labels[i]}</span>}
        </div>
      ))}
    </div>
  );
}

/** The year on a page: a square for every day, lit where there was a session. */
function YearGrid({ days }: { days: string[] }) {
  const lit = new Set(days);
  const from = Math.min(Number(days[0].slice(5, 7)) - 1, 6);
  let order = 0;
  return (
    <div className={styles.year} data-wide={from < 6 || undefined} role="img" aria-label={`${count(days.length, "day")} with a session, from ${long(days[0])} to ${long(days[days.length - 1])}.`}>
      {MONTHS.slice(from).map((name, i) => {
        const m = from + i;
        const lead = (new Date(Date.UTC(RECAP_YEAR, m, 1)).getUTCDay() + 6) % 7;
        const size = new Date(Date.UTC(RECAP_YEAR, m + 1, 0)).getUTCDate();
        return (
          <div key={name}>
            <p>{name}</p>
            <div className={styles.month}>
              {Array.from({ length: size }, (_, d) => {
                const day = `${RECAP_YEAR}-${String(m + 1).padStart(2, "0")}-${String(d + 1).padStart(2, "0")}`;
                const on = lit.has(day);
                return (
                  <i
                    key={day}
                    data-lit={on || undefined}
                    style={{ ...(d === 0 && { gridColumnStart: lead + 1 }), ...(on && { animationDelay: `${300 + order++ * Math.min(25, 900 / days.length)}ms` }) }}
                  />
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function Month({ months, answer, guess }: { months: number[]; answer: number; guess: number[] | null }) {
  const [picked, setPicked] = useState<number | null>(null);
  if (guess && picked === null) {
    return (
      <>
        <Head>Which month was your busiest?</Head>
        <div className={styles.choices}>
          {guess.map((m) => (
            <button key={m} type="button" onClick={() => setPicked(m)}>
              {MONTHS[m]}
            </button>
          ))}
        </div>
      </>
    );
  }
  const from = Math.min(months.findIndex((n) => n > 0), 6);
  return (
    <>
      <Skyline values={months.slice(from)} best={answer - from} labels={MONTHS.slice(from).map((m) => m[0])} />
      <Head size={styles.huge}>{MONTHS[answer]}</Head>
      <p>
        {picked === null ? "" : picked === answer ? "You knew it. " : `Not ${MONTHS[picked]} this time. `}
        {MONTHS[answer]} had {count(months[answer], "session")}, more than any other month.
      </p>
    </>
  );
}

function SchoolSlide({ recap, alone }: { recap: Recap; alone: boolean }) {
  const { school } = recap;
  return (
    <>
      <Logo className={styles.lockup} />
      <Head>{alone ? "Here is what we did together" : "You were part of all this"}</Head>
      <CountUp to={school.sessions} />
      <p>
        sessions between {count(school.students, "student")} and {count(school.mentors, "mentor")}. That is {school.hours.toLocaleString("en-US")} hours together.
        {school.biggest && ` Our biggest day was ${long(school.biggest.day)}, with ${count(school.biggest.sessions, "session")}.`}
      </p>
    </>
  );
}

/** The slides this person has something to say on, in order. */
function slidesOf(recap: Recap): Slide[] {
  const { mine: f, people, side } = recap;
  const mentor = side === "mentor";
  const school = (alone: boolean): Slide => ({ key: "school", field: "orange", body: <SchoolSlide recap={recap} alone={alone} /> });
  const hello = (title: string, line: string): Slide => ({
    key: "hello",
    field: "blue",
    body: (
      <>
        <Rings colors={BLUE_RINGS} count={9} className={styles.rings}>
          <g transform="translate(79.85 80) scale(0.84) translate(-79.85 -80)" fill="#124b84">
            <path d={LOGO[0]} /><path d={LOGO[1]} />
          </g>
        </Rings>
        <Head as="h1">{title}</Head>
        <p>{line}</p>
      </>
    ),
  });

  if (!f) {
    return [
      hello(recap.firstName ? `${recap.firstName}, this was our 2026` : "This was our 2026", "Your own story is just getting started. This one is about all of us."),
      school(true),
      {
        key: "next",
        field: "sun",
        body: <><Skyline values={[1, 2, 3, 4, 5, 6, 7]} best={6} /><Head size={styles.huge}>2027 is yours</Head><p>{mentor ? "Your first sessions will be the start of next year\u2019s story." : "A few sessions in, and there will be a crest here with your name on it."}</p></>,
      },
    ];
  }

  const [top, ...rest] = f.people.map((p) => ({ ...p, person: people[p.id] }));
  const hours = Math.floor(f.minutes / 60);
  const compare = hoursLine(f.minutes);
  const share: ShareFacts = {
    title: recap.firstName ? `${recap.firstName}\u2019s 2026` : "My 2026",
    hours: hours > 0 ? String(hours) : String(f.sessions),
    hoursLabel: hours > 0 ? (mentor ? "hours given" : "hours of mentoring") : "sessions",
    facts: [
      hours > 0 ? count(f.sessions, "session") : null,
      f.streak >= 3 ? `${f.streak} weeks in a row` : null,
      f.people.length >= 2 ? (mentor ? `${f.people.length} students` : `${f.people.length} mentors`) : null,
    ].filter((x) => x !== null),
    type: f.type.name,
  };
  const begun = people[f.first.person];

  return [
    hello(recap.firstName ? `${recap.firstName}, this was your 2026` : "This was your 2026", mentor ? "The hours you gave, and who you gave them to." : "Your year on freshlog, start to finish."),
    {
      key: "first",
      field: "sky",
      body: (
        <>
          <Leaf day={f.first.day} />
          <Head>{`It started on ${long(f.first.day)}`}</Head>
          <p>Your first session on freshlog was with {mentor ? first(begun.name) : begun.name}.</p>
        </>
      ),
    },
    {
      key: "hours",
      field: "orange",
      body: (
        <>
          <Head>{mentor ? "You gave" : "You put in"}</Head>
          <CountUp to={hours > 0 ? hours : f.sessions} />
          <Head>{hours === 0 ? "sessions" : hours === 1 ? "hour" : "hours"}</Head>
          <p>
            {hours > 0 && `${formatDuration(f.minutes)} exactly, over ${count(f.sessions, "session")}. `}
            {compare}
          </p>
        </>
      ),
    },
    { key: "year", field: "night", body: <><Head>{f.days.length === 1 ? "The day you showed up" : `${f.days.length} days you showed up`}</Head><YearGrid days={f.days} /></> },
    f.busiestMonth !== null && { key: "month", field: "sun", body: <Month months={f.months} answer={f.busiestMonth} guess={f.guess} /> },
    f.weekday && {
      key: "weekday",
      field: "blue",
      body: (
        <>
          <Skyline values={WEEK.map((d) => f.week[d])} best={WEEK.indexOf(f.weekday.day)} labels={WEEK.map((d) => WEEKDAYS[d][0])} />
          <Head size={styles.huge}>{`${WEEKDAYS[f.weekday.day]}s`}</Head>
          <p>were yours. {f.weekday.sessions} of your {f.sessions} sessions fell on one.</p>
        </>
      ),
    },
    f.streak >= 3 && {
      key: "run",
      field: "coral",
      body: (
        <>
          <CountUp to={f.streak} />
          <Head>weeks in a row</Head>
          <p>A session in every single one of them.</p>
          <Skyline values={Array.from({ length: f.streak }, (_, i) => i + 1)} />
        </>
      ),
    },
    {
      key: "people",
      field: "sky",
      body: (
        <>
          <Head>{mentor ? "The people you showed up for" : rest.length ? "Your team this year" : "Your mentor this year"}</Head>
          <ol className={styles.names}>
            {f.people.slice(0, 5).map((p) => {
              const name = first(people[p.id].name);
              return (
                <li key={p.id} style={{ "--letters": name.length + 3 } as CSSProperties}>
                  <span>{name}</span>
                  <span>{p.sessions}<span className="sr-only"> {p.sessions === 1 ? "session" : "sessions"}</span></span>
                </li>
              );
            })}
          </ol>
          <p>
            {mentor ? first(top.person.name) : top.person.name} was there {rest.length ? "the most" : "for you"}, with {count(top.sessions, "session")}.
            {f.people.length > 5 && ` And there were ${f.people.length - 5} more.`}
          </p>
        </>
      ),
    },
    mentor && f.longest && {
      key: "longest",
      field: "orange",
      body: (
        <>
          <div className={styles.leaves}>
            <Leaf day={f.longest.from} />
            <Leaf day={f.longest.to} />
          </div>
          <Head>{`You and ${first(people[f.longest.person].name)} went the distance`}</Head>
          <p>From {long(f.longest.from)} to {long(f.longest.to)}, your longest stretch with one student this year.</p>
        </>
      ),
    },
    f.topics.length > 0 && {
      key: "topics",
      field: "night",
      body: <><Head>{f.topics.length > 1 ? "What you worked on most" : "What you worked on"}</Head><ol className={styles.topics}>{f.topics.map((t) => <li key={t}>{t}</li>)}</ol></>,
    },
    {
      key: "type",
      field: "blue",
      body: (
        <>
          <Rings colors={BLUE_RINGS} count={9} className={styles.rings}>
            <path d={GLYPHS[f.type.name]} transform="translate(24.85 25) scale(1.1)" className={styles.glyph} />
          </Rings>
          <p>This year, you were</p>
          <Head size={styles.huge}>{f.type.name}</Head>
          <p>{f.type.line}</p>
        </>
      ),
    },
    school(false),
    mentor && {
      key: "thanks",
      field: "sun",
      body: (
        <>
          <Rings colors={["#f18d06", "#ffffff", "#124b84"]} count={9} className={styles.rings}>
            <path d={GLYPHS["The Loyalist"]} transform="translate(24.85 25) scale(1.1)" className={styles.glyph} style={{ stroke: "#ffd873" }} />
          </Rings>
          <Head size={styles.huge}>Thank you</Head>
          <p>Every one of those hours was somebody&apos;s essay, exam or big decision. It mattered that you were there.</p>
        </>
      ),
    },
    { key: "share", field: "night", body: <RecapShare facts={share} /> },
  ].filter((s): s is Slide => !!s);
}

/**
 * The story. Nothing moves on by itself: the reader taps the right side for
 * the next slide and the left for the one before, or uses the arrow keys or
 * the two buttons.
 *
 * Every slide is one flat colour, one big thing, and the academy's logo. The
 * next colour climbs over the last with the slanted edge of the skyline in
 * the shield, which is where the bars and the crests come from too.
 */
export function RecapStory({ recap, home }: { recap: Recap; home: string }) {
  const slides = useMemo(() => slidesOf(recap), [recap]);
  const last = slides.length - 1;
  const [{ at, from }, setAt] = useState({ at: 0, from: 0 });
  const go = (by: number) => setAt((s) => ({ at: Math.min(last, Math.max(0, s.at + by)), from: s.at }));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The arrows choose a colour while one of its buttons has the focus.
      if (e.target instanceof HTMLInputElement) return;
      const by = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (by) setAt((s) => ({ at: Math.min(last, Math.max(0, s.at + by)), from: s.at }));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [last]);

  const onTap = (e: MouseEvent<HTMLElement>) => {
    if ((e.target as HTMLElement).closest("a, button, label, input, canvas")) return;
    // A drag that selected some words was not a tap.
    if (window.getSelection()?.toString()) return;
    const box = e.currentTarget.getBoundingClientRect();
    go(e.clientX - box.left < box.width * 0.33 ? -1 : 1);
  };

  const slide = slides[at];

  return (
    <main className={styles.room}>
      <div className={styles.stage} data-field={slides[from].field} onClick={onTap}>
        <div key={slide.key} className={styles.field} data-field={slide.field}>
          <header className={styles.top}>
            <div className={styles.progress} role="img" aria-label={`Slide ${at + 1} of ${slides.length}`}>
              {slides.map((s, i) => <span key={s.key} data-done={i <= at || undefined} />)}
            </div>
            <Logo className={styles.logo} />
          </header>
          <div className={styles.scroll} aria-live="polite">
            <section className={styles.slide} data-slide={slide.key}>{slide.body}</section>
          </div>
        </div>
        <Link href={home} aria-label="Close" className={styles.close} data-field={slide.field}><XIcon className="h-5 w-5" /></Link>
        <footer className={styles.foot} data-field={slide.field}>
          <button type="button" onClick={() => go(-1)} disabled={at === 0} className={styles.quiet}>Back</button>
          {at < last ? (
            <button type="button" onClick={() => go(1)} className={styles.action}>{at === 0 ? "Start" : "Next"}</button>
          ) : (
            <Link href={home} className={styles.quiet}>Done</Link>
          )}
        </footer>
      </div>
    </main>
  );
}
