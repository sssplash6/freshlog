import Link from "next/link";
import { Suspense } from "react";

import { AttentionList } from "@/components/attention-list";
import { Avatar } from "@/components/avatar";
import { PersonCell } from "@/components/person-chip";
import { ProgramChip } from "@/components/program-chip";
import { LinkButton } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { MentorTaskDoneButton } from "@/components/forms/mentor-task-forms";
import { MentorTaskDue } from "@/components/mentor-task-due";
import { PayCardSlot } from "@/components/pay-card-slot";
import { CheckIcon, ChevronRightIcon } from "@/components/icons";
import { PageTitle, Section } from "@/components/ui/section";
import { StatStrip } from "@/components/ui/stat-strip";
import { TabLinks } from "@/components/ui/segmented";
import { DeadlineText } from "@/components/ui/status-chip";
import { LinkRow } from "@/components/ui/link-row";
import { FILL_CELL, Table, Td, type Column } from "@/components/ui/table";
import { cn } from "@/lib/cn";
import { USER_STATUS } from "@/lib/constants";
import { requireMentor } from "@/lib/dal";
import { formatBalance, formatDate, formatDaysAgo, formatDuration } from "@/lib/format";
import { profileOf } from "@/lib/profile";
import { balanceOf, mentorHomeView, nameOf } from "@/lib/screens/mentor-home";
import { EXPIRY_WINDOW_DAYS } from "@/lib/status";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Home" };

/** Students shown before the table offers to unfold the rest. */
const CASELOAD_ROWS = 8;

/** Rows of the bell's list repeated on Home; the rest stay behind the bell. */
const ATTENTION_ROWS = 4;

/** Meet calls to confirm listed on Home; the rest are on /notifications. */
const CONFIRM_ROWS = 6;

const TONE = {
  danger: "font-semibold text-danger-ink",
  ink: "text-ink",
  muted: "font-normal text-muted-fg",
} as const;

/**
 * The caseload's columns.
 *
 * Program is drawn only when the rows actually span more than one, the same
 * rule `AllocationsTable` follows: a mentor who works in one program would
 * otherwise read their own program's name down every line of the table, and a
 * mentor who has just narrowed to one with the tabs above would read the
 * answer to the question they just asked. It matters the rest of the time
 * because a student can be enrolled twice — two rows, one name, two balances —
 * and without the column those two rows look like a duplicate.
 *
 * Level is the same rule one step down, for a mentor in an institute: every
 * row is the one program, and the level is what tells their students apart.
 *
 * Every column but the name has a fixed width. Unfolding the rest of the
 * caseload — a longer name, a date with a year — used to shift every column
 * 40px sideways under the reader's eye.
 */
function studentColumns(showProgram: boolean, showLevel: boolean): Column[] {
  return [
    { label: "Student", sort: "student" },
    ...(showProgram
      ? [{ label: "Program", sort: "program", className: "w-52" } as Column]
      : []),
    ...(showLevel
      ? [{ label: "Level", sort: "level", className: "w-36" } as Column]
      : []),
    {
      label: "Remaining with you",
      align: "right",
      sort: "remaining",
      emphasis: "key",
      className: "w-40",
    },
    { label: "Use by", sort: "deadline", className: "w-40" },
    // Hidden below `xl` (it was `lg`): with the rail beside it a 1,024px laptop
    // gives the table ~770px, and the five columns that were left still came to
    // 860 — the last session and the chevron were cut off the edge. A name is
    // what the row is for.
    { label: "Last session", sort: "seen", className: "w-36 max-xl:sm:hidden" },
    { label: "", className: "w-14" },
  ];
}

/**
 * A mentor's Monday morning.
 *
 * The page it replaces opened with a greeting banner, then six lifetime
 * figures — sessions logged, time delivered, programs — then a grid of program
 * islands, then the diary, then a log of what had already happened, then a
 * nine-column table, then a booking-link form, then the log-a-session form.
 * About 2,400px on a phone, and none of the first 1,000px answered the
 * question a mentor opens this page with.
 *
 * That question is three parts: what needs my answer, who is running out of
 * time, and how much is left. The first is the top of the bell's list — only
 * when there is something on it, and never more than a few rows, with the rest
 * behind the bell. The second is the caseload, in the order of who needs the
 * mentor first. The third is the strip.
 */
export default async function MentorHomePage({
  searchParams,
}: {
  searchParams: Promise<{
    program?: string;
    level?: string;
    students?: string;
    sort?: string;
    dir?: string;
  }>;
}) {
  const user = await requireMentor();
  // "Show me the rest of them", in the URL, so it survives a reload and can be
  // linked. The whole caseload on the page it is already on beats a second
  // address for the same nine rows.
  const { program = "", level = "", students: studentRows, sort, dir } = await searchParams;
  const showAllStudents = studentRows === "all";
  // The page's reading, as `lib/screens/mentor-home.ts` does it for this page and the app alike.
  const {
    viewer,
    attention,
    adminTasks,
    openAdminTasks,
    assignments,
    lastSeen,
    programs,
    selected,
    levelOf,
    caseloadLevels,
    selectedLevel,
    inView,
    claimRows,
    remaining,
    completed,
    showProgram,
    showLevel,
    asked,
    sortedCaseload,
  } = await mentorHomeView(user, { program, level, sort, dir }, new Date(), profileOf);
  const caseloadRows = showAllStudents
    ? sortedCaseload
    : sortedCaseload.slice(0, CASELOAD_ROWS);

  // Nothing granted and nothing delivered: the strip would be two zeroes.
  const hasFigures = completed > 0 || remaining !== 0;

  // This page's own address, with both of its states kept: a mentor who
  // narrowed to one program must not be thrown back to all of them for asking
  // to see more rows, and switching program must not silently re-fold them.
  const homeHref = (opts: { program?: string; level?: string; all?: boolean }) => {
    const q = new URLSearchParams();
    if (opts.program) q.set("program", opts.program);
    if (opts.level) q.set("level", opts.level);
    if (opts.all) q.set("students", "all");
    // The three states compose. Narrowing to one program while the table is
    // ordered by use-by must not silently put it back in the page's own order:
    // a reader who asked one question does not expect answering a second to
    // cancel the first.
    if (asked) {
      q.set("sort", asked.key);
      q.set("dir", asked.dir);
    }
    const query = q.toString();
    return query ? `/mentor?${query}` : "/mentor";
  };

  // Meet calls waiting for the mentor's yes, apart from everything else the
  // bell holds (`Attention.toConfirm`). Each is one student and one day, so
  // they are listed one by one and open, not folded like Needs you.
  const toConfirm = attention.toConfirm ?? [];
  const needsYou = attention.rest ?? attention;

  // The bell's list, cut to its first few rows. Everything it holds is still
  // one tap away; Home only has to say that something is waiting and what.
  const attentionTotal = needsYou.statuses.length + needsYou.spilled;

  return (
    <div className="space-y-4">
      <PageTitle
        eyebrow="Mentor"
        title="Home"
        subtitle={
          // The programs, and only when there is no figure strip below to say
          // more than they do. A mentor holding no time at all is the one
          // reader for whom "0 min completed · 0 min remaining" is a true
          // sentence that says nothing except that the page could not think of
          // anything to tell them.
          hasFigures ? undefined : programs.size > 0 ? (
            [...programs.values()].join(" · ")
          ) : undefined
        }
        actions={
          // Not above "No programs yet": with no program there is nobody to
          // log a meeting with, and the form would say so one page later.
          assignments.length > 0 ? (
            <LinkButton href="/sessions/new" className="w-full sm:w-auto">
              Log a session
            </LinkButton>
          ) : undefined
        }
      />

      {/* The mentor's own two numbers, and the only two they asked for: what
          they have delivered, and what is still theirs to deliver. Exact, not
          `formatRough`: a mentor spends against this balance, and "35+ hours"
          above a row saying 38h 45m read as two different figures. */}
      {hasFigures && (
        <StatStrip
          lead={{
            label: "Remaining",
            value: formatBalance(remaining),
            tone: remaining > 0 ? "hours" : remaining < 0 ? "danger" : "muted",
          }}
          items={[
            { label: "Completed", value: formatDuration(completed), icon: <CheckIcon className="h-4 w-4" /> },
          ]}
        />
      )}

      {/* A mentor paid by the hour: this month's pay, live, from FreshWeek
          (src/shared/hours-live). Outside the app's mirrored data on purpose:
          it is its own read, streamed in so FreshWeek never slows Home down,
          and it renders nothing for a mentor with no rate. */}
      <Suspense fallback={null}>
        <PayCardSlot user={user} />
      </Suspense>

      {/* Only when something is waiting. An empty "Needs you" on every visit
          is a section a mentor learns to scroll past, and then they scroll past
          it on the day it has something in it. */}
      {toConfirm.length > 0 && (
        <AttentionList
          title="Sessions to be confirmed"
          statuses={toConfirm.slice(0, CONFIRM_ROWS)}
          dismissible={attention.dismissible}
          {...(toConfirm.length > CONFIRM_ROWS
            ? { moreHref: "/notifications#to-confirm", moreLabel: `See all ${toConfirm.length}` }
            : {})}
        />
      )}

      {needsYou.statuses.length > 0 && (
        <AttentionList
          title="Needs you"
          collapsible
          statuses={needsYou.statuses.slice(0, ATTENTION_ROWS)}
          dismissible={attention.dismissible}
          {...(attentionTotal > ATTENTION_ROWS
            ? { moreHref: "/notifications", moreLabel: `See all ${attentionTotal}` }
            : {})}
        />
      )}

      {/* Only when an admin has set something. Open first, then what this
          mentor ticked off in the last fortnight, so a mistaken tick can be
          taken back from the same place it was made. */}
      {adminTasks.length > 0 && (
        <Section title="From your program admins" count={openAdminTasks || undefined}>
          <ul className="divide-y divide-line">
            {adminTasks.map((a) => {
              const done = Boolean(a.completedAt);
              return (
                <li
                  key={a.id}
                  className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-4 py-3 sm:px-5"
                >
                  <div className="min-w-0 flex-1">
                    <p
                      className={cn(
                        "text-body font-semibold",
                        done ? "text-muted-fg line-through" : "text-ink"
                      )}
                    >
                      {a.task.title}
                    </p>
                    <p className="mt-0.5 text-xs text-muted-fg">
                      Due{" "}
                      <MentorTaskDue
                        dueOn={a.task.dueOn}
                        now={viewer.now}
                        done={done}
                        className="text-xs"
                      />
                      {" · "}
                      {a.task.program.name}
                      {" · from "}
                      {a.task.createdBy.name ?? a.task.createdBy.email}
                    </p>
                    {a.task.note && (
                      <p className="mt-1.5 whitespace-pre-line text-sm text-ink">{a.task.note}</p>
                    )}
                    {a.task.students.length > 0 && (
                      <p className="mt-1.5 text-xs text-muted-fg">
                        About{" "}
                        {a.task.students.map((s, i) => (
                          <span key={s.studentId}>
                            {i > 0 && ", "}
                            <Link
                              href={`/students/${s.student.id}`}
                              className="font-medium text-brand hover:underline"
                            >
                              {s.student.user.name ?? s.student.user.email}
                            </Link>
                          </span>
                        ))}
                      </p>
                    )}
                  </div>
                  <MentorTaskDoneButton assigneeId={a.id} done={done} />
                </li>
              );
            })}
          </ul>
        </Section>
      )}

      <Section
        title="Your students"
        count={inView.length || undefined}
        // The program tabs sit under the title rather than beside it. Beside
        // it, on a phone, three program names wrapped into a second row of
        // tabs and pushed the "All 13" link onto a line of its own.
        eyebrow={
          programs.size > 1 ? (
            // Scrolls sideways instead of wrapping. The arbitrary-variant
            // classes reach the track itself, which `cn` cannot override from
            // a `className` (it joins, it does not merge).
            <div className="scroll-x -mx-1 mt-1.5 px-1 [&>nav]:max-w-none [&>nav]:flex-nowrap [&>nav>a]:shrink-0 [&>nav>a]:whitespace-nowrap">
              <TabLinks
                label="Program"
                items={[
                  { href: homeHref({ all: showAllStudents }), label: "All" },
                  ...[...programs.entries()].map(([id, name]) => ({
                    href: homeHref({ program: id, all: showAllStudents }),
                    label: name,
                  })),
                ]}
              />
            </div>
          ) : caseloadLevels.length > 1 ? (
            // An institute mentor's one program never draws the tabs above, so
            // its levels take their place, on the same track.
            <div className="scroll-x -mx-1 mt-1.5 px-1 [&>nav]:max-w-none [&>nav]:flex-nowrap [&>nav>a]:shrink-0 [&>nav>a]:whitespace-nowrap">
              <TabLinks
                label="Level"
                items={[
                  { href: homeHref({ all: showAllStudents }), label: "All" },
                  ...caseloadLevels.map((l) => ({
                    href: homeHref({ level: l.id, all: showAllStudents }),
                    label: l.name,
                  })),
                ]}
              />
            </div>
          ) : undefined
        }
        action={
          // Unfolds the rest of the caseload HERE rather than navigating:
          // opening the rest of a list you are reading should not cost you the
          // page. One link in both states, worded as the two halves of one
          // toggle — it was "All 13 →" one way and an arrowless "First 8" back.
          inView.length > CASELOAD_ROWS ? (
            <Link
              href={homeHref({ program: selected, level: selectedLevel, all: !showAllStudents })}
              scroll={false}
              className="inline-flex min-h-11 items-center text-xs font-medium text-brand transition-colors hover:underline"
            >
              {showAllStudents ? "Show fewer" : `Show all ${inView.length}`}
            </Link>
          ) : undefined
        }
      >
        {caseloadRows.length === 0 ? (
          <EmptyState
            framed={false}
            variant={assignments.length === 0 ? "blocked" : "healthy"}
            title={
              assignments.length === 0
                ? "No programs yet"
                : "Nobody holds time with you"
            }
          >
            {assignments.length === 0
              ? "An admin has to add you to a program."
              : "An admin allocates it. You can still log a meeting with anyone in your programs."}
          </EmptyState>
        ) : (
          <>
            {/* A phone row is two lines: who, then the one sentence about
                their time. The table's stacked rows repeated four labels under
                every name, so a student took 172px and one fitted on screen. */}
            <ul className="divide-y divide-line sm:hidden">
              {caseloadRows.map((s) => {
                const balance = balanceOf(s);
                return (
                  <li key={`${s.profile.id}:${s.program.id}`}>
                    <Link
                      href={`/students/${s.profile.id}`}
                      transitionTypes={["nav-forward"]}
                      className="flex min-h-14 items-center gap-3 px-4 py-2.5 transition-colors active:bg-fill"
                    >
                      <Avatar
                        person={{
                          id: s.profile.user.id,
                          name: s.profile.user.name,
                          email: s.profile.user.email,
                          avatarUpdatedAt: s.profile.user.avatarUpdatedAt,
                        }}
                        className="h-8 w-8 shrink-0 text-caption"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex min-w-0 items-baseline gap-2">
                          <span className="min-w-0 truncate text-body font-semibold text-ink">
                            {nameOf(s)}
                          </span>
                          {/* Beside the name, not at the end of the line under
                              it: behind a long use-by date it was cut to "Advanc…". */}
                          {showLevel && levelOf(s) && (
                            <span className="shrink-0 text-xs text-muted-fg">
                              {levelOf(s)?.name}
                            </span>
                          )}
                          {s.profile.user.status !== USER_STATUS.ACTIVE && (
                            <span className="shrink-0 text-xs text-muted-fg">
                              not approved
                            </span>
                          )}
                        </span>
                        <span className="mt-0.5 block min-w-0 truncate text-xs text-muted-fg">
                          <span className={cn("tabular-nums", TONE[balance.tone])}>
                            {balance.text}
                            {balance.rank === 1 && " left"}
                          </span>
                          {s.deadline && balance.rank < 2 && (
                            <>
                              {" · "}
                              {balance.rank === 1 ? "use by " : ""}
                              <DeadlineText
                                deadline={s.deadline}
                                now={viewer.now}
                                within={EXPIRY_WINDOW_DAYS.mentor}
                                className={balance.rank === 0 ? "font-normal text-muted-fg" : undefined}
                              />
                            </>
                          )}
                          {showProgram && ` · ${s.program.name}`}
                        </span>
                      </span>
                      <ChevronRightIcon className="h-4 w-4 shrink-0 text-muted-fg" />
                    </Link>
                  </li>
                );
              })}
            </ul>

            <Table columns={studentColumns(showProgram, showLevel)} framed={false} label="Your students" className="max-sm:hidden">
              {caseloadRows.map((s) => {
                const balance = balanceOf(s);
                const seen = lastSeen.get(s.profile.id);
                return (
                  // The whole row opens, so the row that tints on hover is the
                  // row that opens. It tinted everywhere and opened only from
                  // the name and a 32px chevron.
                  <LinkRow
                    key={`${s.profile.id}:${s.program.id}`}
                    href={`/students/${s.profile.id}`}
                    transitionTypes={["nav-forward"]}
                  >
                    <Td className={FILL_CELL}>
                      <PersonCell
                        person={{
                          id: s.profile.user.id,
                          name: s.profile.user.name,
                          email: s.profile.user.email,
                          avatarUpdatedAt: s.profile.user.avatarUpdatedAt,
                        }}
                        href={`/students/${s.profile.id}`}
                        secondary={false}
                      >
                        {s.profile.user.status !== USER_STATUS.ACTIVE && (
                          <span className="shrink-0 text-xs font-normal text-muted-fg">
                            not approved
                          </span>
                        )}
                      </PersonCell>
                    </Td>
                    {showProgram && (
                      <Td>
                        <span className="flex min-w-0">
                          <ProgramChip program={s.program} variant="tag" />
                        </span>
                      </Td>
                    )}
                    {showLevel && (
                      <Td className="whitespace-nowrap">
                        {levelOf(s)?.name ?? <span className="text-muted-fg">—</span>}
                      </Td>
                    )}
                    <Td align="right" tone="key" className="whitespace-nowrap tabular-nums">
                      <span className={TONE[balance.tone]}>{balance.text}</span>
                    </Td>
                    <Td>
                      <DeadlineText
                        deadline={s.deadline}
                        now={viewer.now}
                        // A mentor's own window: they schedule a week out, so
                        // amber a fortnight early is a warning they cannot use.
                        within={EXPIRY_WINDOW_DAYS.mentor}
                      />
                    </Td>
                    <Td className="whitespace-nowrap max-xl:sm:hidden">
                      {seen ? (
                        <span className="last-seen flex flex-col">
                          <span className="text-ink">{formatDate(seen)}</span>
                          <span className="text-xs text-muted-fg">
                            {formatDaysAgo(seen, viewer.now)}
                          </span>
                        </span>
                      ) : (
                        <span className="text-muted-fg">—</span>
                      )}
                    </Td>
                    <Td align="right" corner>
                      <Link
                        href={`/students/${s.profile.id}`}
                        transitionTypes={["nav-forward"]}
                        aria-label={`Open ${nameOf(s)}`}
                        className="-my-2 inline-flex h-8 w-8 items-center justify-center rounded-lg align-middle text-muted-fg transition-colors hover:text-brand"
                      >
                        <ChevronRightIcon className="h-4 w-4" />
                      </Link>
                    </Td>
                  </LinkRow>
                );
              })}
            </Table>
          </>
        )}
      </Section>

      {claimRows.length > 0 && (
        <Section
          title="Time to claim"
          count={claimRows.length}
          caption="Not assigned to any mentor yet. Log a session with one of them and the time is yours."
        >
          <ul className="divide-y divide-line">
            {claimRows.map((s) => {
              const balance = balanceOf(s);
              return (
                <li key={`${s.profile.id}:${s.program.id}`}>
                  <Link
                    href={`/students/${s.profile.id}`}
                    transitionTypes={["nav-forward"]}
                    className="flex min-h-14 items-center gap-3 px-4 py-2.5 transition-colors hover:bg-fill active:bg-fill sm:px-5"
                  >
                    <Avatar
                      person={{
                        id: s.profile.user.id,
                        name: s.profile.user.name,
                        email: s.profile.user.email,
                        avatarUpdatedAt: s.profile.user.avatarUpdatedAt,
                      }}
                      className="h-8 w-8 shrink-0 text-caption"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block min-w-0 truncate text-body font-semibold text-ink">
                        {nameOf(s)}
                      </span>
                      <span className="mt-0.5 block min-w-0 truncate text-xs text-muted-fg">
                        <span className={cn("tabular-nums", TONE[balance.tone])}>
                          {balance.text}
                        </span>
                        {s.deadline && (
                          <>
                            {" · use by "}
                            <DeadlineText
                              deadline={s.deadline}
                              now={viewer.now}
                              within={EXPIRY_WINDOW_DAYS.mentor}
                            />
                          </>
                        )}
                        {programs.size > 1 && ` · ${s.program.name}`}
                      </span>
                    </span>
                    <ChevronRightIcon className="h-4 w-4 shrink-0 text-muted-fg" />
                  </Link>
                </li>
              );
            })}
          </ul>
        </Section>
      )}
    </div>
  );
}
