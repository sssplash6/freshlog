"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";

import { Avatar } from "@/components/avatar";
import { XIcon } from "@/components/icons";
import { RecapShare, type ShareFacts } from "@/components/recap/recap-share";
import { formatDuration, MONTHS } from "@/lib/format";
import { hoursLine, RECAP_YEAR, starAt } from "@/lib/recap";
import type { Recap, RecapPerson } from "@/lib/recap-data";
import styles from "./recap.module.css";

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** The skies, first tap to last. The stylesheet has one block for each. */
const STAGES = 6;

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
  return (
    <>
      <span aria-hidden="true">{n.toLocaleString("en-US")}</span>
      <span className="sr-only">{to.toLocaleString("en-US")}</span>
    </>
  );
}

function Face({ person, className }: { person: RecapPerson; className: string }) {
  return <Avatar person={{ ...person, email: person.name }} className={className} />;
}

/** One star for every day with a session, over a strip of whatever holds it. */
function Stars({ days, className, from, over }: { days: readonly string[]; className: string; from: number; over: number }) {
  return (
    <svg className={className} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      {days.map((day) => {
        const s = starAt(day);
        // A round dot in a stretched box: a zero-length line keeps its caps round.
        return <path key={day} d={`M${(s.x * 100).toFixed(2)} ${(from + s.y * over).toFixed(2)}h.001`} strokeWidth={(1.5 + s.r * 2.2).toFixed(2)} vectorEffect="non-scaling-stroke" />;
      })}
    </svg>
  );
}

/** The year on a page: a square for every day, lit where there was a session. */
function YearGrid({ days }: { days: string[] }) {
  const lit = new Set(days);
  const from = Math.min(Number(days[0].slice(5, 7)) - 1, 6);
  let order = 0;
  return (
    <div className={styles.year} role="img" aria-label={`${count(days.length, "day")} with a session, from ${long(days[0])} to ${long(days[days.length - 1])}.`}>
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
                    style={{ ...(d === 0 && { gridColumnStart: lead + 1 }), ...(on && { animationDelay: `${300 + order++ * 25}ms` }) }}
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

function Guess({ months, answer }: { months: number[]; answer: number }) {
  const [picked, setPicked] = useState<number | null>(null);
  return (
    <>
      <h2>{picked === null ? "Which month was your busiest?" : MONTHS[answer]}</h2>
      {picked === null ? (
        <div className={styles.choices}>
          {months.map((m) => (
            <button key={m} type="button" onClick={() => setPicked(m)} className={styles.choice}>
              {MONTHS[m]}
            </button>
          ))}
        </div>
      ) : (
        <p>{picked === answer ? "You knew it. That was your busiest month." : `Not ${MONTHS[picked]} this time. ${MONTHS[answer]} was your busiest.`}</p>
      )}
    </>
  );
}

function SchoolSlide({ recap, alone }: { recap: Recap; alone: boolean }) {
  const { school } = recap;
  return (
    <>
      <h2>{alone ? "Here is what we did together" : "You were part of something bigger"}</h2>
      <p className={styles.figure}>
        <CountUp to={school.sessions} />
      </p>
      <p>
        sessions across the academy, between {count(school.students, "student")} and {count(school.mentors, "mentor")}. That is{" "}
        {school.hours.toLocaleString("en-US")} hours together.
      </p>
      {school.biggest && (
        <p>
          Our biggest day was {long(school.biggest.day)}, with {count(school.biggest.sessions, "session")}.
        </p>
      )}
    </>
  );
}

/** The slides this person has something to say on, in order. */
function slidesOf(recap: Recap): { key: string; body: ReactNode }[] {
  const { mine: f, people, side } = recap;
  const mentor = side === "mentor";
  const hello = recap.firstName ? `${recap.firstName}, ` : "";
  const school = (alone: boolean) => ({ key: "school", body: <SchoolSlide recap={recap} alone={alone} /> });

  if (!f) {
    return [
      { key: "hello", body: <><h1>{hello}this was 2026 on freshlog</h1><p>Your own story is just getting started. This one is about all of us.</p></> },
      school(true),
      { key: "next", body: <><h2>2027 is yours</h2><p>{mentor ? "Your first sessions will be the start of next year's story." : "A few sessions in, and you will have a sky of your own here."}</p></> },
    ];
  }

  const [top, ...rest] = f.people.map((p) => ({ ...p, person: people[p.id] }));
  const hours = Math.floor(f.minutes / 60);
  const compare = hoursLine(f.minutes);
  const share: ShareFacts = {
    title: recap.firstName ? `${recap.firstName}’s 2026` : "My 2026",
    hours: hours > 0 ? String(hours) : String(f.sessions),
    hoursLabel: hours > 0 ? (mentor ? "hours given" : "hours of mentoring") : "sessions",
    facts: [
      hours > 0 ? count(f.sessions, "session") : null,
      f.streak >= 3 ? `${f.streak} weeks in a row` : null,
      f.people.length >= 2 ? (mentor ? `${f.people.length} students` : `${f.people.length} mentors`) : null,
    ].filter((x) => x !== null),
    type: f.type.name,
    days: f.days,
  };

  return [
    { key: "hello", body: <><h1>{hello}this was your 2026</h1><p>{mentor ? "A look back at the hours you gave, and who you gave them to." : "A look back at your year on freshlog."}</p></> },
    {
      key: "first",
      body: (
        <>
          <Face person={people[f.first.person]} className={styles.face} />
          <h2>It started on {long(f.first.day)}</h2>
          <p>Your first session on freshlog was with {mentor ? first(people[f.first.person].name) : people[f.first.person].name}.</p>
        </>
      ),
    },
    {
      key: "hours",
      body: (
        <>
          <h2>{mentor ? "You gave" : "You put in"}</h2>
          <p className={styles.figure}><CountUp to={hours > 0 ? hours : f.sessions} /></p>
          <p>
            {hours > 0 ? `${hours === 1 ? "hour" : "hours"} ${mentor ? "to your students" : "with your mentors"}. ${formatDuration(f.minutes)} exactly, over ${count(f.sessions, "session")}.` : "sessions this year."}
          </p>
          {compare && <p>{compare}</p>}
        </>
      ),
    },
    { key: "year", body: <><h2>{f.days.length === 1 ? "The day you showed up" : `The ${f.days.length} days you showed up`}</h2><YearGrid days={f.days} /></> },
    f.busiestMonth !== null && {
      key: "month",
      body: f.guess ? <Guess months={f.guess} answer={f.busiestMonth} /> : <><h2>{MONTHS[f.busiestMonth]} was your busiest month</h2><p>That is when it all came together.</p></>,
    },
    f.weekday && {
      key: "weekday",
      body: <><h2>{WEEKDAYS[f.weekday.day]}s were yours</h2><p>{f.weekday.sessions} of your {f.sessions} sessions fell on a {WEEKDAYS[f.weekday.day]}.</p></>,
    },
    f.streak >= 3 && {
      key: "run",
      body: <><h2>You kept it going for</h2><p className={styles.figure}><CountUp to={f.streak} /></p><p>weeks in a row, with a session in every single one.</p></>,
    },
    {
      key: "people",
      body: (
        <>
          <Face person={top.person} className={styles.face} />
          <h2>{mentor ? (rest.length ? "The people you showed up for" : `You showed up for ${first(top.person.name)}`) : rest.length ? "Your team this year" : `You and ${first(top.person.name)}`}</h2>
          <p>
            {mentor ? first(top.person.name) : top.person.name} was {rest.length ? "there the most" : "there"}, with {count(top.sessions, "session")}.
            {!mentor && rest.length > 0 && ` ${count(f.people.length, "mentor")} helped you along the way.`}
          </p>
          {rest.length > 0 && (
            <ul className={styles.team}>
              {rest.slice(0, 11).map((p) => (
                <li key={p.id}><Face person={p.person} className={styles.small} />{first(p.person.name)}</li>
              ))}
              {rest.length > 11 && <li>and {rest.length - 11} more</li>}
            </ul>
          )}
        </>
      ),
    },
    mentor && f.longest && {
      key: "longest",
      body: (
        <>
          <Face person={people[f.longest.person]} className={styles.face} />
          <h2>You and {first(people[f.longest.person].name)} went the distance</h2>
          <p>From {long(f.longest.from)} to {long(f.longest.to)}, your longest stretch with one student this year.</p>
        </>
      ),
    },
    f.topics.length > 0 && {
      key: "topics",
      body: <><h2>{f.topics.length > 1 ? "What you worked on most" : "What you worked on"}</h2><ol className={styles.topics}>{f.topics.map((t) => <li key={t}>{t}</li>)}</ol></>,
    },
    {
      key: "type",
      body: (
        <div className={styles.card}>
          <Stars days={f.days} className={styles.cardSky} from={4} over={92} />
          <p>Your 2026 type</p>
          <h2>{f.type.name}</h2>
          <p>{f.type.line}</p>
        </div>
      ),
    },
    school(false),
    mentor && { key: "thanks", body: <><h2>Thank you</h2><p>Every one of those hours was somebody&apos;s essay, exam or big decision. It mattered that you were there.</p></> },
    { key: "share", body: <><h2 className={styles.shareTitle}>Your sky, {f.days.length} {f.days.length === 1 ? "star" : "stars"}</h2><RecapShare facts={share} /></> },
  ].filter((s) => !!s);
}

/**
 * The story. Nothing moves on by itself: the reader taps the right side for
 * the next slide and the left for the one before, or uses the arrow keys or
 * the two buttons.
 *
 * Behind every slide is one sky. Its sun goes down over the story and the
 * stars that come out are the days with a session, which is the picture they
 * can keep at the end.
 */
export function RecapStory({ recap, home }: { recap: Recap; home: string }) {
  const slides = useMemo(() => slidesOf(recap), [recap]);
  const [at, setAt] = useState(0);
  const last = slides.length - 1;
  const go = (by: number) => setAt((n) => Math.min(last, Math.max(0, n + by)));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The arrows choose a sky while one of its buttons has the focus.
      if (e.target instanceof HTMLInputElement) return;
      const by = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (by) setAt((n) => Math.min(last, Math.max(0, n + by)));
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

  const along = last ? at / last : 0;
  const stage = Math.min(STAGES - 1, Math.floor(along * STAGES));
  const slide = slides[at];

  return (
    <main className={styles.sky} data-stage={stage} data-at={slide.key} style={{ "--along": along } as CSSProperties} onClick={onTap}>
      <div className={styles.sun} aria-hidden="true" />
      {/* The top of the sky only: lower down they ran through the words. */}
      <Stars days={recap.mine?.days ?? []} className={styles.stars} from={8} over={22} />

      <header className={styles.top}>
        <div className={styles.progress} role="img" aria-label={`Slide ${at + 1} of ${slides.length}`}>
          {slides.map((s, i) => <span key={s.key} data-done={i <= at || undefined} />)}
        </div>
        <Link href={home} aria-label="Close" className={styles.close}><XIcon className="h-5 w-5" /></Link>
      </header>

      <div className={styles.stage} aria-live="polite">
        <section key={slide.key} className={styles.slide} data-slide={slide.key}>{slide.body}</section>
      </div>

      <footer className={styles.foot}>
        <button type="button" onClick={() => go(-1)} disabled={at === 0} className={styles.quiet}>Back</button>
        {at < last ? (
          <button type="button" onClick={() => go(1)} className={styles.action}>{at === 0 ? "Start" : "Next"}</button>
        ) : (
          <Link href={home} className={styles.quiet}>Done</Link>
        )}
      </footer>
    </main>
  );
}
