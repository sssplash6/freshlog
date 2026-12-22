import {
  ASSIGNMENT_PROGRESS,
  CONFIRM_WINDOW_DAYS,
  PLACEHOLDER_EMAIL_DOMAIN,
  SESSION_ANSWER,
  SESSION_STATUS,
  USER_STATUS,
} from "@/lib/constants";
import { deadlinePassed } from "@/lib/deadlines";
import { formatDate, formatDuration, toDateInputValue } from "@/lib/format";
import { daysAway } from "@/lib/when";

/**
 * Every state the product can be in, in one file.
 *
 * Before this existed, a state was re-derived wherever it was needed: 19 free-text
 * `Chip` labels, `flagsFor()` on the program page, the `Deadline` component, three
 * copies of a progress-to-colour map, and `INTERVIEW_STATUS_META`'s labels that
 * told a student "Student can't make it" about themself. The same fact wore
 * different words and different colours depending on which page you were on, and
 * adding a page meant inventing the wording again.
 *
 * So: a state has ONE type, ONE severity, and its wording is a property of the
 * type and the reader — not of the page. A page asks what is true and renders
 * what it is told.
 *
 * THREE RULES that the rest of the design leans on:
 *
 * 1. `severity` is the only thing that picks a colour, and a glyph and a word
 *    always ride along (see `GLYPH`). Nothing is ever colour-only.
 * 2. `now` arrives on `ViewerContext` and is never read from the clock in here.
 *    Every "is it expired" question in the app used to call `Date.now()` during a
 *    render, which is impure and made the answer depend on when a component
 *    happened to paint.
 * 3. `audience` comes from role and lens — never from authority. What a person
 *    may DO is decided by `lib/authz.ts`; this file decides what they are TOLD.
 *    A dual-role admin reading in mentor lens keeps every one of their rights and
 *    simply gets a mentor's wording.
 */

export type Severity = "neutral" | "ok" | "attention" | "problem";

/**
 * What the reader can do about it.
 *
 * `blocked` is the scarce one: it means an action this person would otherwise
 * take is unavailable, and the status is the reason. Only a `blocked` state may
 * become a `Callout`, at most one per page — which is what stops the three
 * stacked callouts the student home used to open with.
 */
export type Kind = "actionable" | "informational" | "blocked";

/** Who is reading. Not who they are — a dual-role admin is `staff` or `mentor`. */
export type Audience = "staff" | "mentor" | "student";

export type StatusType =
  // A student's account
  | "STUDENT_PENDING_APPROVAL"
  | "STUDENT_NOT_SIGNED_IN"
  | "STUDENT_PLACEHOLDER_EMAIL"
  // Their balance
  | "BALANCE_OVERDRAWN"
  | "BALANCE_NONE"
  | "POOL_UNASSIGNED"
  | "NO_MENTOR"
  | "ALLOCATION_EXPIRING"
  | "ALLOCATION_EXPIRED"
  // A session already logged
  | "SESSION_NO_SHOW"
  | "SESSION_LATE"
  | "SESSION_EXTRA"
  | "SESSION_RESCHEDULED"
  | "SESSION_VOIDED"
  | "SESSION_UNCONFIRMED"
  | "SESSION_CONFIRMED"
  | "SESSION_DISPUTED"
  // A meeting Google Meet measured, waiting to be logged, and the connection
  // that brings them
  | "MEETING_TO_LOG"
  | "GOOGLE_RECONNECT"
  // A piece of planned work
  | "TASK_NOT_STARTED"
  | "TASK_IN_PROGRESS"
  | "TASK_DONE"
  | "TASK_OVERDUE"
  | "TASK_OVER_BUDGET"
  | "TASK_NEEDS_MENTOR"
  // A practice interview between two students
  | "INTERVIEW_BOOKED"
  | "INTERVIEW_TO_MARK"
  | "INTERVIEW_COMPLETED"
  | "INTERVIEW_ABSENT"
  // A mentor's setup
  | "BOOKING_LINK_MISSING"
  | "MENTOR_UNASSIGNED"
  | "MENTOR_NAME_MISSING"
  | "FEEDBACK_LOW"
  // A student another program lent us, or we lent them
  | "EXCHANGE_UNALLOCATED"
  // A program, and the reader themself
  | "PROGRAM_ARCHIVED"
  | "PROGRAM_NO_MENTORS"
  | "STAFF_UNSCOPED"
  | "DIGEST_OFF"
  | "ALL_CLEAR";

/**
 * The four questions an attention list actually answers, plus the two it
 * answers for a mentor or a student.
 *
 * "Active issues" had grown to eleven rows for an admin — an overdraft, an expiry,
 * two signups, a missing email, two unscoped staff, a program with no mentors
 * and twenty-two pairings without a booking link — in one flat list, in
 * whatever order severity happened to put them. Every one of those is real and
 * none of them is the same KIND of job: topping up time, chasing a deadline,
 * answering a person, and finishing a setup are four different afternoons.
 *
 * The words come from the feed below it on the same page
 * (`NOTIFICATION_CATEGORY_LABELS`) wherever they fit, so the two halves of
 * /notifications do not use two vocabularies for one idea. `WAITING` and
 * `SETUP` are the two the feed has no name for, and they exist so `ACCOUNTS`
 * does not become the bucket that holds half the list.
 */
export type StatusGroup =
  | "WAITING"
  | "TIME"
  | "DEADLINES"
  | "SESSIONS"
  | "TASKS"
  | "SETUP";

export const STATUS_GROUP_LABELS: Record<StatusGroup, string> = {
  WAITING: "Waiting on you",
  TIME: "Time",
  DEADLINES: "Deadlines",
  SESSIONS: "Sessions",
  TASKS: "Tasks and agenda",
  SETUP: "Setup",
};

/**
 * Which group each state belongs to, stated once and exhaustively — the same
 * arrangement `CATEGORY_OF` has in constants.ts, and for the same reason: a
 * new `StatusType` cannot land without somebody deciding where it is read.
 */
export const GROUP_OF: Record<StatusType, StatusGroup> = {
  // Somebody is blocked until the reader does something about them.
  STUDENT_PENDING_APPROVAL: "WAITING",
  STUDENT_NOT_SIGNED_IN: "WAITING",
  STUDENT_PLACEHOLDER_EMAIL: "WAITING",
  // A mentor rated low is not a setup gap; it is a person to talk to.
  FEEDBACK_LOW: "WAITING",
  SESSION_DISPUTED: "WAITING",

  // Hours: how much is held, and by whom.
  BALANCE_OVERDRAWN: "TIME",
  BALANCE_NONE: "TIME",
  POOL_UNASSIGNED: "TIME",
  EXCHANGE_UNALLOCATED: "TIME",

  // Hours running out, which is a different job from hours running low.
  ALLOCATION_EXPIRING: "DEADLINES",
  ALLOCATION_EXPIRED: "DEADLINES",

  SESSION_NO_SHOW: "SESSIONS",
  SESSION_LATE: "SESSIONS",
  SESSION_EXTRA: "SESSIONS",
  SESSION_RESCHEDULED: "SESSIONS",
  SESSION_VOIDED: "SESSIONS",
  SESSION_UNCONFIRMED: "SESSIONS",
  SESSION_CONFIRMED: "SESSIONS",
  MEETING_TO_LOG: "SESSIONS",

  TASK_NOT_STARTED: "TASKS",
  TASK_IN_PROGRESS: "TASKS",
  TASK_DONE: "TASKS",
  TASK_OVERDUE: "TASKS",
  TASK_OVER_BUDGET: "TASKS",
  TASK_NEEDS_MENTOR: "TASKS",

  INTERVIEW_BOOKED: "SESSIONS",
  INTERVIEW_TO_MARK: "SESSIONS",
  INTERVIEW_COMPLETED: "SESSIONS",
  INTERVIEW_ABSENT: "SESSIONS",

  // Something was never finished being wired up. None of it is urgent and all
  // of it blocks something else quietly.
  NO_MENTOR: "SETUP",
  BOOKING_LINK_MISSING: "SETUP",
  GOOGLE_RECONNECT: "SETUP",
  MENTOR_UNASSIGNED: "SETUP",
  MENTOR_NAME_MISSING: "SETUP",
  PROGRAM_ARCHIVED: "SETUP",
  PROGRAM_NO_MENTORS: "SETUP",
  STAFF_UNSCOPED: "SETUP",
  DIGEST_OFF: "SETUP",
  // Never grouped: it is the row that means the list is empty.
  ALL_CLEAR: "SETUP",
};

/** The tie-break when two groups hold equally bad news. */
const GROUP_ORDER: StatusGroup[] = [
  "TIME",
  "DEADLINES",
  "WAITING",
  "SESSIONS",
  "TASKS",
  "SETUP",
];

/**
 * Split an attention list into its groups, worst first.
 *
 * Returns null when grouping would cost more than it gives: one group is a
 * heading over the whole list, and a short list is faster to read whole than
 * to read in parts. A mentor's or a student's list is usually both.
 */
export function groupStatuses(
  statuses: Status[]
): { group: StatusGroup; rows: Status[] }[] | null {
  const byGroup = new Map<StatusGroup, Status[]>();
  for (const status of statuses) {
    const group = GROUP_OF[status.type];
    const rows = byGroup.get(group);
    if (rows) rows.push(status);
    else byGroup.set(group, [status]);
  }
  if (byGroup.size < 2 || statuses.length < 5) return null;

  const worst = (rows: Status[]) =>
    Math.min(...rows.map((r) => SEVERITY_RANK[r.severity]));

  return [...byGroup.entries()]
    .map(([group, rows]) => ({ group, rows }))
    .sort(
      (a, b) =>
        worst(a.rows) - worst(b.rows) ||
        GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group)
    );
}

export type Status = {
  type: StatusType;
  severity: Severity;
  kind: Kind;
  /** ≤ 4 words, a formatted figure counting as one. Already in this audience's words. */
  label: string;
  /** ≤ 12 words, says what to do about it. */
  explanation?: string;
  href?: string;
  subject?: { kind: "student" | "mentor" | "program" | "task"; id: string; name: string };
  program?: { id: string; name: string };
  /** Orders rows inside a severity band: soonest or oldest first. */
  at?: Date;
  /** Set only by `rollUp`. */
  count?: number;
  /** The session a SESSION_UNCONFIRMED row asks about. A rolled-up row is about several, and has none. */
  sessionId?: string;
  /**
   * That session's day ("YYYY-MM-DD") and minutes, which `explanation` says in
   * the website's words, for the app to say in its own. None on a roll-up.
   */
  session?: { day: string; minutes: number };
};

export type ViewerContext = {
  audience: Audience;
  userId: string;
  /** Computed once per request, at the query layer. */
  now: Date;
};

/** Sort order for an attention list. Problems first; "ok" last and quiet. */
export const SEVERITY_RANK: Record<Severity, number> = {
  problem: 0,
  attention: 1,
  neutral: 2,
  ok: 3,
};

/**
 * The glyph that rides with every severity, so a status is never colour alone —
 * which is both WCAG 1.4.1 and the only way the two remaining status hues stay
 * legible to a colour-blind reader.
 */
export const GLYPH: Record<Severity, string> = {
  neutral: "○",
  ok: "✓",
  attention: "!",
  problem: "×",
};

/**
 * How far ahead an expiry starts asking for attention, per reader.
 *
 * Different because the useful action is different: a student can book inside a
 * month, a mentor schedules a week out, and staff want a fortnight's warning to
 * top someone up before the time is lost.
 */
export const EXPIRY_WINDOW_DAYS = { staff: 14, mentor: 7, student: 30 } as const;

const DAY = 24 * 60 * 60 * 1000;
/** Whole days since something happened. Negative for a date in the future. */
const daysSince = (date: Date, now: Date) => (now.getTime() - date.getTime()) / DAY;

/**
 * Everything a label might need to interpolate.
 *
 * One loose bag rather than a per-type parameter map: every producer lives in
 * this file, so a missing figure is a local mistake caught by this file's tests,
 * and thirty type-level entries would buy compile-time safety inside a single
 * module that already has a test asserting each type renders.
 */
type Detail = {
  minutes?: number;
  date?: Date | null;
  name?: string | null;
  closedAs?: "held" | "cancelled";
};

const dur = (d: Detail) => formatDuration(Math.abs(d.minutes ?? 0));
const when = (d: Detail) => (d.date ? formatDate(d.date) : "soon");

type Voice = {
  kind: Kind;
  label: (d: Detail) => string;
  explanation?: (d: Detail) => string;
  /**
   * This audience's wording when `rollUp` collapses several into one row.
   *
   * Needed because the shared `many` below is written in staff vocabulary, and
   * it leaked: a student with five link-less mentors read "5 pairings have no
   * booking link" on their own home page. A pairing is a row in a staff table.
   */
  many?: (count: number) => string;
};

type Meta = {
  severity: Severity;
  /**
   * Present only for the audiences that see this state at all. An absent
   * audience never gets the status — which is how a student is spared "Needs a
   * real email" and a mentor is spared "Low rating".
   */
    voices: Partial<Record<Audience, Voice>>;
  /** The default roll-up wording, overridden per audience by `Voice.many`. */
  many?: (count: number) => string;
};

/**
 * The table. Severity and wording live here; which states are TRUE is decided by
 * the producers below.
 *
 * Two entries deliberately contradict the written spec, both for the same
 * reason. `STUDENT_PENDING_APPROVAL` and `BALANCE_NONE` were specified as
 * invisible to a mentor while also being the mentor's reason they cannot log a
 * session — but a status nobody can see cannot explain a disabled button. A
 * mentor gets told, as `blocked`. Only the first is still a refusal:
 * `logSession` turns away a non-ACTIVE student, but since 05b5da3 a mentor
 * with no allocation logs anyway — the meeting draws the student's bank or
 * unassigned pool, or overdraws, warned — so that row says they still can.
 */
const META: Record<StatusType, Meta> = {
  STUDENT_PENDING_APPROVAL: {
    severity: "attention",
    voices: {
      staff: {
        kind: "actionable",
        label: () => "Pending approval",
        explanation: () => "They signed up themselves. Approve, then allocate time.",
      },
      mentor: {
        kind: "blocked",
        label: () => "Pending approval",
        explanation: () => "You cannot log time until an admin approves them.",
      },
      student: {
        kind: "blocked",
        label: () => "Awaiting approval",
        explanation: () => "An admin is reviewing your registration.",
      },
    },
    many: (n) => `${n} students awaiting approval`,
  },

  STUDENT_NOT_SIGNED_IN: {
    severity: "neutral",
    voices: {
      staff: { kind: "informational", label: () => "Not signed in" },
      mentor: { kind: "informational", label: () => "Not signed in" },
    },
    many: (n) => `${n} students have never signed in`,
  },

  STUDENT_PLACEHOLDER_EMAIL: {
    severity: "attention",
    voices: {
      staff: {
        kind: "actionable",
        label: () => "Needs a real email",
        explanation: () => "Imported without one, so they cannot sign in yet.",
      },
    },
    many: (n) => `${n} students cannot sign in yet`,
  },

  BALANCE_OVERDRAWN: {
    severity: "problem",
    voices: {
      staff: {
        kind: "actionable",
        label: (d) => `Over by ${dur(d)}`,
        explanation: () => "More time was logged than was ever granted.",
      },
      mentor: { kind: "informational", label: (d) => `Over by ${dur(d)}` },
      student: {
        kind: "informational",
        label: (d) => `Over by ${dur(d)}`,
        explanation: () => "Your program can grant more time.",
      },
    },
    many: (n) => `${n} students are overdrawn`,
  },

  BALANCE_NONE: {
    severity: "attention",
    voices: {
      staff: {
        kind: "actionable",
        label: () => "No time allocated",
        explanation: () => "Allocate time from a mentor on their page.",
      },
      mentor: {
        kind: "blocked",
        label: () => "No time with you",
        explanation: () => "An admin allocates it. You can still log a meeting meanwhile.",
      },
      student: {
        kind: "informational",
        label: () => "No time yet",
        // The next step is waiting, and saying so is the step: without the
        // second sentence a student with a 0m ring has no way to tell "being
        // arranged" from "forgotten".
        explanation: () => "Your team is still arranging it. You'll hear when it's ready.",
      },
    },
    many: (n) => `${n} students have no time allocated`,
  },

  POOL_UNASSIGNED: {
    severity: "neutral",
    voices: {
      staff: {
        kind: "informational",
        label: (d) => `${dur(d)} unassigned`,
        explanation: () => "Granted before a mentor was chosen.",
      },
      mentor: {
        kind: "informational",
        label: (d) => `${dur(d)} unassigned`,
        explanation: () => "Any mentor here may log against it; logging claims it.",
      },
      // "Unassigned" is ledger-speak for a pool row; to the student it is time
      // they have, waiting on a name.
      student: {
        kind: "informational",
        label: (d) => `${dur(d)} awaiting a mentor`,
        explanation: () => "Your team is choosing who you'll spend it with.",
      },
    },
  },

  NO_MENTOR: {
    severity: "attention",
    voices: {
      staff: {
        kind: "actionable",
        label: () => "No mentor yet",
        explanation: () => "Allocate their time from a mentor to pair them.",
      },
      student: {
        kind: "informational",
        label: () => "No mentor yet",
        explanation: () => "Your program pairs you with one first.",
      },
    },
    many: (n) => `${n} students have no mentor`,
  },

  ALLOCATION_EXPIRING: {
    severity: "attention",
    voices: {
      staff: {
        kind: "actionable",
        label: (d) => `${dur(d)} expires ${when(d)}`,
      },
      mentor: {
        kind: "actionable",
        label: (d) => `${dur(d)} expires ${when(d)}`,
        explanation: () => "Schedule a meeting before it is lost.",
      },
      student: {
        kind: "actionable",
        label: (d) => `${dur(d)} expires ${when(d)}`,
        explanation: () => "Book a session before then to use it.",
      },
    },
    many: (n) => `${n} allocations expire soon`,
  },

  ALLOCATION_EXPIRED: {
    severity: "problem",
    voices: {
      // Actionable for staff: the row's own sentence asks them to grant more,
      // and counting it as information made the bell's "6" sit over 8 rows.
      staff: {
        kind: "actionable",
        label: (d) => `${dur(d)} expired unused`,
      },
      mentor: {
        kind: "blocked",
        label: (d) => `${dur(d)} expired unused`,
      },
      student: {
        kind: "informational",
        label: (d) => `${dur(d)} expired unused`,
        explanation: () => "It passed its use-by date. Ask about replacing it.",
      },
    },
    many: (n) => `${n} students lost time to an expiry`,
  },

  SESSION_NO_SHOW: {
    severity: "attention",
    voices: {
      staff: { kind: "informational", label: () => "No-show, time charged" },
      mentor: { kind: "informational", label: () => "No-show, time charged" },
      // The why, on the row: "time charged" alone read as a penalty with no
      // reason given.
      student: {
        kind: "informational",
        label: () => "Missed, time charged",
        explanation: () =>
          "It wasn't cancelled in time, so the time counts as used.",
      },
    },
  },

  SESSION_LATE: {
    severity: "neutral",
    voices: {
      staff: { kind: "informational", label: () => "Came late" },
      mentor: { kind: "informational", label: () => "Came late" },
      student: { kind: "informational", label: () => "Started late" },
    },
  },

  SESSION_UNCONFIRMED: {
    severity: "attention",
    voices: {
      // The student and nobody else.
      //
      // Staff and mentors used to be told too, and it put an amber "Not
      // confirmed yet" on nearly every row of the sessions log — three hundred
      // of them, on a page read by scanning down the figures. A chip that is
      // true of almost everything says nothing about anything, and this one
      // marked the ORDINARY state: a session is unconfirmed from the moment it
      // is logged, and most students never answer at all. Neither reader could
      // act on it either way.
      //
      // The state is not gone. It is a question, and it stays where it can be
      // answered: the student's own list, where it is actionable and where
      // being asked is the point. A dispute still reaches the mentor as
      // SESSION_DISPUTED, which is the half that was ever news.
      student: {
        kind: "actionable",
        label: () => "Confirm this session",
        explanation: () => "Say whether it happened, and how it went.",
      },
    },
    many: (n) => `${n} sessions are waiting to be confirmed`,
  },

  SESSION_CONFIRMED: {
    severity: "ok",
    voices: {
      staff: { kind: "informational", label: () => "Confirmed" },
      mentor: { kind: "informational", label: () => "Confirmed" },
      student: { kind: "informational", label: () => "You confirmed this" },
    },
  },

  SESSION_DISPUTED: {
    severity: "problem",
    voices: {
      staff: {
        kind: "actionable",
        label: () => "Disputed",
        explanation: () => "Edit or void the session, or ask them what happened.",
      },
      mentor: {
        kind: "informational",
        label: () => "Disputed",
        explanation: () => "An admin corrects it. Their note says what is wrong.",
      },
      student: { kind: "informational", label: () => "You raised this" },
    },
    many: (n) => `${n} sessions are disputed`,
  },

  SESSION_EXTRA: {
    severity: "neutral",
    voices: {
      staff: { kind: "informational", label: () => "Extra, no time charged" },
      mentor: { kind: "informational", label: () => "Extra, no time charged" },
      student: { kind: "informational", label: () => "Extra, no time charged" },
    },
  },

  SESSION_RESCHEDULED: {
    severity: "neutral",
    voices: {
      staff: { kind: "informational", label: () => "Rescheduled, no time charged" },
      mentor: { kind: "informational", label: () => "Rescheduled, no time charged" },
      student: { kind: "informational", label: () => "Rescheduled, no time charged" },
    },
  },

  SESSION_VOIDED: {
    severity: "neutral",
    voices: {
      staff: { kind: "informational", label: () => "Voided, time returned" },
      mentor: { kind: "informational", label: () => "Voided, time returned" },
      student: { kind: "informational", label: () => "Voided, time returned" },
    },
  },

  // Students, and staff on /interviews: whether two students met, never what
  // they said. Mentors have no voice here.
  INTERVIEW_BOOKED: {
    severity: "neutral",
    voices: {
      staff: { kind: "informational", label: () => "Booked" },
      mentor: { kind: "informational", label: () => "Booked" },
      student: { kind: "informational", label: () => "Booked" },
    },
  },

  // The time has passed and neither student has said it happened. Attention,
  // not a problem: the notes form is behind this, and it is the one thing the
  // reader can do about it.
  INTERVIEW_TO_MARK: {
    severity: "attention",
    voices: {
      staff: { kind: "informational", label: () => "Not marked done" },
      // A mentor in the interview does what a student in it does.
      mentor: {
        kind: "actionable",
        label: () => "Not marked done",
        explanation: () => "Start the interview, or mark it done to write your notes.",
      },
      student: {
        kind: "actionable",
        label: () => "Not marked done",
        explanation: () => "Start the interview, or mark it done to write your notes.",
      },
    },
  },

  INTERVIEW_COMPLETED: {
    severity: "ok",
    voices: {
      staff: { kind: "informational", label: () => "Completed" },
      mentor: { kind: "informational", label: () => "Completed" },
      student: { kind: "informational", label: () => "Completed" },
    },
  },

  // The partner did not join and was marked absent. Closed, not a problem for
  // the reader, who did turn up.
  INTERVIEW_ABSENT: {
    severity: "neutral",
    voices: {
      staff: { kind: "informational", label: () => "No-show" },
      mentor: { kind: "informational", label: () => "Absent" },
      student: { kind: "informational", label: () => "Absent" },
    },
  },

  TASK_NOT_STARTED: {
    severity: "neutral",
    voices: {
      staff: { kind: "informational", label: () => "Not started" },
      mentor: { kind: "informational", label: () => "Not started" },
      student: { kind: "informational", label: () => "Not started" },
    },
  },

  TASK_IN_PROGRESS: {
    severity: "neutral",
    voices: {
      staff: { kind: "informational", label: () => "In progress" },
      mentor: { kind: "informational", label: () => "In progress" },
      student: { kind: "informational", label: () => "In progress" },
    },
  },

  TASK_DONE: {
    severity: "ok",
    voices: {
      staff: { kind: "informational", label: () => "Done" },
      mentor: { kind: "informational", label: () => "Done" },
      student: { kind: "informational", label: () => "Done" },
    },
  },

  TASK_OVERDUE: {
    severity: "attention",
    voices: {
      staff: { kind: "actionable", label: (d) => `Due ${when(d)}, not done` },
      mentor: {
        kind: "actionable",
        label: (d) => `Due ${when(d)}, not done`,
        explanation: () => "Log progress, or ask an admin to move the date.",
      },
      student: {
        kind: "actionable",
        label: (d) => `Was due ${when(d)}`,
        // The next step, not a verdict: "Still outstanding." read like a red
        // pen and told nobody what to do.
        explanation: () => "Update your progress, or tell your mentor if you're stuck.",
      },
    },
    many: (n) => `${n} tasks are overdue`,
  },

  TASK_OVER_BUDGET: {
    severity: "problem",
    voices: {
      staff: { kind: "informational", label: (d) => `${dur(d)} over budget` },
      mentor: { kind: "informational", label: (d) => `${dur(d)} over budget` },
    },
  },

  TASK_NEEDS_MENTOR: {
    severity: "attention",
    voices: {
      staff: {
        kind: "actionable",
        label: () => "Needs a mentor",
        explanation: () => "Budgeted, but on nobody's list yet.",
      },
      mentor: { kind: "informational", label: () => "Needs a mentor" },
      student: { kind: "informational", label: () => "Mentor to be confirmed" },
    },
    many: (n) => `${n} agenda items need a mentor`,
  },

  BOOKING_LINK_MISSING: {
    severity: "attention",
    voices: {
      // Not staff. It was an amber chip beside nine of fourteen mentors on a
      // program page — a setup step the reader looking at it cannot perform,
      // true of most of the list, and so saying nothing about any of them.
      // The mentor still gets it, where it is theirs to fix.
      mentor: {
        kind: "actionable",
        label: () => "No booking link",
        explanation: () => "Students cannot book you until you add one.",
      },
      student: {
        kind: "informational",
        label: () => "No booking link yet",
        explanation: () => "Email them to find a time instead.",
        many: (n) => `${n} mentors have not shared a calendar`,
      },
    },
    many: (n) => `${n} pairings have no booking link`,
  },

  // Mentor only, and only theirs: a meeting nobody else can log for them
  // without the form, and a connection nobody else can make. No `many` — each
  // meeting is its own row, because each is a different student and day, and
  // a roll-up's dismiss would silence every meeting still to come.
  MEETING_TO_LOG: {
    severity: "attention",
    voices: {
      mentor: {
        kind: "actionable",
        label: () => "To confirm",
        explanation: (d) => `${dur(d)} on ${when(d)}, measured by Google Meet.`,
      },
    },
  },

  GOOGLE_RECONNECT: {
    severity: "attention",
    voices: {
      mentor: {
        kind: "actionable",
        label: () => "Google disconnected",
        explanation: () => "Reconnect in Settings so your meetings keep arriving.",
      },
    },
  },

  MENTOR_UNASSIGNED: {
    severity: "attention",
    voices: {
      staff: {
        kind: "actionable",
        label: () => "Not in any program",
        explanation: () => "They signed in but cannot work until assigned.",
      },
      mentor: {
        kind: "blocked",
        label: () => "Waiting for a program",
        explanation: () => "An admin assigns you before you can log sessions.",
      },
    },
    many: (n) => `${n} mentors are not in any program`,
  },

  MENTOR_NAME_MISSING: {
    severity: "attention",
    voices: {
      staff: { kind: "informational", label: () => "Name missing" },
      mentor: {
        kind: "actionable",
        label: () => "Name missing",
        explanation: () => "Add your full name so students know who you are.",
      },
    },
  },

  FEEDBACK_LOW: {
    severity: "attention",
    voices: {
      staff: {
        kind: "actionable",
        label: () => "Low rating",
        explanation: () => "Worth reading before it becomes a pattern.",
      },
    },
    many: (n) => `${n} mentors are rated low`,
  },

  EXCHANGE_UNALLOCATED: {
    severity: "attention",
    voices: {
      staff: {
        kind: "actionable",
        label: (d) => `${dur(d)} to allocate`,
        explanation: () =>
          "Another program sent them for these hours. Put them on a mentor.",
      },
      // The sender, who is waiting to hear that somebody took it on. Nothing
      // for them to do about it — the host program allocates — so it is news
      // rather than a job, and it clears itself the moment the hours land.
      mentor: {
        kind: "informational",
        label: (d) => `${dur(d)} not allocated yet`,
        explanation: () => "The host program has not put these hours on a mentor.",
      },
    },
    many: (n) => `${n} exchanges have hours to allocate`,
  },

  PROGRAM_ARCHIVED: {
    severity: "neutral",
    voices: {
      staff: { kind: "informational", label: () => "Archived" },
      mentor: { kind: "informational", label: () => "Archived" },
    },
  },

  PROGRAM_NO_MENTORS: {
    severity: "attention",
    voices: {
      staff: {
        kind: "actionable",
        label: () => "No mentors",
        explanation: () => "Nobody can be allocated time here yet.",
      },
    },
    many: (n) => `${n} programs have no mentors`,
  },

  STAFF_UNSCOPED: {
    severity: "problem",
    voices: {
      staff: {
        kind: "blocked",
        label: () => "No programs granted",
        explanation: () => "A platform admin grants you a program to work in.",
      },
    },
  },

  DIGEST_OFF: {
    severity: "neutral",
    voices: {
      staff: { kind: "informational", label: () => "Weekly email off" },
      mentor: { kind: "informational", label: () => "Weekly email off" },
      student: { kind: "informational", label: () => "Weekly email off" },
    },
  },

  ALL_CLEAR: {
    severity: "ok",
    voices: {
      staff: { kind: "informational", label: () => "No active issues" },
      mentor: { kind: "informational", label: () => "No active issues" },
      student: { kind: "informational", label: () => "No active issues" },
    },
  },
};

/**
 * Build one status, in this audience's words — or `null` when this audience is
 * never told about it. Every producer goes through here, so no page can invent a
 * label or pick a severity of its own.
 */
export function status(
  type: StatusType,
  v: ViewerContext,
  detail: Detail = {},
  extra: Pick<Status, "href" | "subject" | "program" | "at"> = {}
): Status | null {
  const meta = META[type];
  const voice = meta.voices[v.audience];
  if (!voice) return null;
  return {
    type,
    severity: meta.severity,
    kind: voice.kind,
    label: voice.label(detail),
    ...(voice.explanation ? { explanation: voice.explanation(detail) } : {}),
    ...extra,
  };
}

/** Severity for a type, without building a status. For sorting a mixed list. */
export const severityOf = (type: StatusType): Severity => META[type].severity;

/**
 * Severity for a state that may be the ordinary one.
 *
 * The attendance and time-kind tables leave `status` unset for "attended" and
 * "in plan", because an ordinary session has nothing to announce. A caller
 * mapping such a table wants grey rather than a branch.
 */
export const severityOrNeutral = (type: StatusType | undefined): Severity =>
  type ? severityOf(type) : "neutral";

/** Every type, for the tests that hold the copy rules. */
export const STATUS_TYPES = Object.keys(META) as StatusType[];

// ---------------------------------------------------------------------------
// Producers — what is TRUE about a thing. One per kind of thing in the domain.
// ---------------------------------------------------------------------------

export type StudentStatusInput = {
  id: string;
  name: string | null;
  email: string;
  /** `USER_STATUS`. */
  accountStatus: string;
  telegramUsername: string | null;
  allottedMinutes: number;
  remainingMinutes: number;
  forfeitedMinutes: number;
  /** Live, unassigned pool minutes. */
  poolMinutes?: number;
  /**
   * The soonest use-by date still ahead, and only the minutes that expire ON
   * it — from `soonestExpiry` in `lib/deadlines.ts`.
   *
   * One object rather than two fields, because two fields disagreed: this took
   * `nextDeadline` on its own and paired it with `remainingMinutes`, so a
   * student with 2h ending on the 20th and 43h 30m ending in 2027 was told
   * "45h 30m expires September 20". A date and an amount that mean different
   * things must not be assemblable into one sentence by accident.
   */
  expiring?: { minutes: number; date: Date } | null;
  mentorCount?: number;
  program?: { id: string; name: string };
};

/**
 * The three time states a student's figures can be in, as one predicate the
 * bell and the roster's `?time=` filter both ask.
 *
 * The filter used to be its own SQL guess — "has a grant dated in the past" —
 * while the bell's row asked whether any time was actually LOST. A grant spent
 * to the last minute before its date matched the first and not the second, so
 * "5 students lost time to an expiry" opened a list of seven.
 */
export type TimeState = "none" | "expiring" | "expired";

export function timeStateHolds(
  state: TimeState,
  s: Pick<StudentStatusInput, "allottedMinutes" | "forfeitedMinutes" | "expiring">,
  v: Pick<ViewerContext, "audience" | "now">
): boolean {
  if (state === "none") return s.allottedMinutes === 0;
  if (state === "expired") return s.forfeitedMinutes > 0;
  if (!s.expiring || s.expiring.minutes <= 0) return false;
  // In Tashkent days, as `DeadlineText` draws the date. Counted from the stored
  // instant, 05:00 on the last day, the row went quiet for that day's last
  // nineteen hours while the time was still there to lose, and nothing warned.
  if (deadlinePassed(s.expiring.date, v.now.getTime())) return false;
  return daysAway(s.expiring.date, v.now) <= EXPIRY_WINDOW_DAYS[v.audience];
}

export function studentStatuses(
  s: StudentStatusInput,
  v: ViewerContext
): Status[] {
  const subject = {
    kind: "student" as const,
    id: s.id,
    name: s.name ?? s.email,
  };
    // A student reading their own rows is not a subject to be named, and
  // `/students/<id>` is a staff route that only bounces them home: every row
  // was a link that navigated to the page it was already on, captioned with
  // the reader's own name. Staff and mentors get both; the student gets
  // neither, and the page supplies its own destinations.
  const extra =
    v.audience === "student"
      ? {}
      : {
          subject,
          // The program the row is tagged with is the one the student's page
          // should lead back to, for a student who is in several.
          href: `/students/${s.id}${s.program ? `?from=${s.program.id}` : ""}`,
          ...(s.program ? { program: s.program } : {}),
        };
  const of = (type: StatusType, detail: Detail = {}, at?: Date) =>
    status(type, v, detail, at ? { ...extra, at } : extra);

  const out: (Status | null)[] = [];

  if (s.accountStatus === USER_STATUS.PENDING) {
    out.push(of("STUDENT_PENDING_APPROVAL"));
  } else if (!s.telegramUsername) {
    // Never having set a Telegram handle is the only signal we have that a
    // registered student has not yet completed a first sign-in.
    out.push(of("STUDENT_NOT_SIGNED_IN"));
  }
  if (s.email.endsWith(`@${PLACEHOLDER_EMAIL_DOMAIN}`)) {
    out.push(of("STUDENT_PLACEHOLDER_EMAIL"));
  }

  if (s.remainingMinutes < 0) {
    out.push(of("BALANCE_OVERDRAWN", { minutes: s.remainingMinutes }));
  }
  // One state for a pairing with no grant that a log has overdrawn: "Over by"
  // says it, and "No time with you" beside it read as a second, contradictory
  // fact (freshlog-mobile audit MEN-113).
  if (timeStateHolds("none", s, v) && s.remainingMinutes >= 0) {
    out.push(of("BALANCE_NONE"));
  }
  if (timeStateHolds("expired", s, v)) {
    out.push(of("ALLOCATION_EXPIRED", { minutes: s.forfeitedMinutes }));
  }
  if ((s.poolMinutes ?? 0) > 0) {
    out.push(of("POOL_UNASSIGNED", { minutes: s.poolMinutes }));
  }
  if (s.allottedMinutes > 0 && s.mentorCount === 0) {
    out.push(of("NO_MENTOR"));
  }

  // Only time that is still spendable can expire, and only the time actually
  // behind THIS date: `soonestExpiry` has already excluded passed deadlines,
  // empty grants and every grant that runs later, so nothing here needs to
  // consult the total balance.
  if (s.expiring && timeStateHolds("expiring", s, v)) {
    out.push(
      of(
        "ALLOCATION_EXPIRING",
        { minutes: s.expiring.minutes, date: s.expiring.date },
        s.expiring.date
      )
    );
  }

  return out.filter((x): x is Status => x !== null);
}

export type MentorStatusInput = {
  id: string;
  name: string | null;
  email: string;
  /** `USER_STATUS`. */
  accountStatus: string;
  programCount: number;
  /** Pairings with no booking link set. */
  pairingsMissingLink: number;
  averageRating?: number | null;
  ratingCount?: number;
};

/** Below this a mentor's average is worth an admin reading the comments. */
export const LOW_RATING = 3.5;
/** Fewer ratings than this is not yet a pattern. */
const LOW_RATING_MIN_COUNT = 3;

export function mentorStatuses(m: MentorStatusInput, v: ViewerContext): Status[] {
  const extra = {
    subject: { kind: "mentor" as const, id: m.id, name: m.name ?? m.email },
    href: `/mentors/${m.id}`,
  };
  const of = (type: StatusType, detail: Detail = {}) => status(type, v, detail, extra);
  const out: (Status | null)[] = [];

  if (!m.name?.trim()) out.push(of("MENTOR_NAME_MISSING"));
  if (m.programCount === 0 || m.accountStatus === USER_STATUS.UNASSIGNED) {
    out.push(of("MENTOR_UNASSIGNED"));
  } else if (m.pairingsMissingLink > 0) {
    // Only worth saying once they have somewhere to be booked for.
    out.push(of("BOOKING_LINK_MISSING"));
  }
  if (
    m.averageRating != null &&
    m.averageRating < LOW_RATING &&
    (m.ratingCount ?? 0) >= LOW_RATING_MIN_COUNT
  ) {
    out.push(of("FEEDBACK_LOW"));
  }

  return out.filter((x): x is Status => x !== null);
}

export type ProgramStatusInput = {
  id: string;
  name: string;
  /** `ACTIVE` | `ARCHIVED`. Absent until the program-status migration lands. */
  status?: string;
  mentorCount: number;
  studentCount: number;
};

export function programStatuses(p: ProgramStatusInput, v: ViewerContext): Status[] {
  const extra = {
    subject: { kind: "program" as const, id: p.id, name: p.name },
    program: { id: p.id, name: p.name },
    href: `/programs/${p.id}`,
  };
  const out: (Status | null)[] = [];

  if (p.status === "ARCHIVED") out.push(status("PROGRAM_ARCHIVED", v, {}, extra));
  // A program with nobody in it is simply new, not broken.
  if (p.mentorCount === 0 && p.studentCount > 0) {
    out.push(status("PROGRAM_NO_MENTORS", v, {}, extra));
  }

  return out.filter((x): x is Status => x !== null);
}

/**
 * A student one program lent another, read by either end.
 *
 * One state, and it is the only one an exchange can be in that anybody has to
 * act on: hours were promised and nobody in the host program holds them yet.
 * Everything else about an exchange — how much is left, when it expires, who is
 * delivering it — is the ordinary ledger, which already has words of its own.
 *
 * The program tag is the HOST, whichever end is reading: that is where the
 * hours are and where the row is settled.
 */
export type ExchangeStatusInput = {
  id: string;
  student: { id: string; name: string };
  toProgram: { id: string; name: string };
  /** The cap the sender promised. */
  minutes: number;
  /** What the host has put on its mentors so far. */
  allocatedMinutes: number;
  deadline: Date;
};

export function exchangeStatuses(
  e: ExchangeStatusInput,
  v: ViewerContext
): Status[] {
  const unallocated = e.minutes - e.allocatedMinutes;
  if (unallocated <= 0) return [];
  const row = status(
    "EXCHANGE_UNALLOCATED",
    v,
    { minutes: unallocated, date: e.deadline, name: e.student.name },
    {
      subject: { kind: "student" as const, id: e.student.id, name: e.student.name },
      program: e.toProgram,
      href: `/students/${e.student.id}`,
      at: e.deadline,
    }
  );
  return row ? [row] : [];
}

export type TaskStatusInput = {
  id: string;
  purpose: string;
  /** `ASSIGNMENT_PROGRESS`. */
  progress: string;
  mentorId: string | null;
  minuteLimit: number | null;
  loggedMinutes: number;
  /**
   * A real due date. Null until the free-text `deadline` column is split into
   * `dueNote` + `dueOn`, so `TASK_OVERDUE` stays dormant until then rather than
   * guessing at "March-May".
   */
    dueOn?: Date | null;
  student?: { id: string; name: string };
  program?: { id: string; name: string };
};

export function taskStatuses(t: TaskStatusInput, v: ViewerContext): Status[] {
    const extra = {
    ...(t.student
      ? {
          subject: { kind: "student" as const, id: t.student.id, name: t.student.name },
          href: `/students/${t.student.id}`,
        }
      : // With no student to name, the task names itself. A row reading
        // "Overdue" with nothing beside it is a row about nothing.
        { subject: { kind: "task" as const, id: t.id, name: t.purpose } }),
    // Named for the same reason a student's row names it: a staff list spans
    // programs, and a row without one leaves the reader to guess whose it is.
    ...(t.program ? { program: t.program } : {}),
  };
  const of = (type: StatusType, detail: Detail = {}, at?: Date) =>
    status(type, v, detail, at ? { ...extra, at } : extra);
  const out: (Status | null)[] = [];

  const done = t.progress === ASSIGNMENT_PROGRESS.DONE;
  out.push(
    of(
      done
        ? "TASK_DONE"
        : t.progress === ASSIGNMENT_PROGRESS.IN_PROGRESS
          ? "TASK_IN_PROGRESS"
          : "TASK_NOT_STARTED"
    )
  );

  if (!t.mentorId) out.push(of("TASK_NEEDS_MENTOR"));
  if (!done && t.dueOn && deadlinePassed(t.dueOn, v.now.getTime())) {
    out.push(of("TASK_OVERDUE", { date: t.dueOn }, t.dueOn));
  }
  // Work given beyond its budget still counts toward the task, so this is a
  // fact about the plan rather than about the hours.
  if (t.minuteLimit != null && t.loggedMinutes > t.minuteLimit) {
    out.push(of("TASK_OVER_BUDGET", { minutes: t.loggedMinutes - t.minuteLimit }));
  }

  return out.filter((x): x is Status => x !== null);
}

export type SessionStatusInput = {
  attended: boolean;
  late: boolean;
  /** `SESSION_STATUS`. */
  status: string;
  withinPlan: boolean;
  /** `SESSION_ANSWER`, or null while the student has not answered. */
  studentAnswer?: string | null;
  /** The day it was logged, for the window the row keeps asking inside. */
  date?: Date;
};

/**
 * What a logged session says about itself. Exception states only — a plain,
 * attended, in-plan session gets no chip at all, which is what removes the
 * green "Logged" badge from every row of the sessions table.
 */
export function sessionStatuses(s: SessionStatusInput, v: ViewerContext): Status[] {
  const out: (Status | null)[] = [];

  if (s.status === SESSION_STATUS.VOIDED) out.push(status("SESSION_VOIDED", v));
  else if (s.status === SESSION_STATUS.RESCHEDULED) {
    out.push(status("SESSION_RESCHEDULED", v));
  } else {
    if (!s.attended) out.push(status("SESSION_NO_SHOW", v));
    else if (s.late) out.push(status("SESSION_LATE", v));
  }
  if (!s.withinPlan) out.push(status("SESSION_EXTRA", v));

  // What the student said about it, and — while it is still recent and still
  // live — that they have not said anything. Only for a session that charged
  // something: an extra hour given on top of the plan moved no balance, so
  // there is nothing for a student to be asked to agree with.
  if (s.status === SESSION_STATUS.ACTIVE && s.withinPlan) {
    if (s.studentAnswer === SESSION_ANSWER.CONFIRMED) {
      out.push(status("SESSION_CONFIRMED", v));
    } else if (s.studentAnswer === SESSION_ANSWER.DISPUTED) {
      out.push(status("SESSION_DISPUTED", v));
    } else if (
      // A month, then the row stops asking. An unanswered session from March is
      // not a job anybody is going to do, and a permanent chip on every old row
      // is a chip that stops meaning anything.
      s.date &&
      daysSince(s.date, v.now) <= CONFIRM_WINDOW_DAYS
    ) {
      out.push(status("SESSION_UNCONFIRMED", v));
    }
  }

  return out.filter((x): x is Status => x !== null);
}

export type MeetDraftStatusInput = {
  id: string;
  student: { id: string; name: string };
  program: { id: string; name: string } | null;
  minutes: number;
  /** The meeting's day, as UTC midnight — the way `Session.date` is stored. */
  date: Date;
  startsAt: Date;
  attendance: string | null;
};

/**
 * A meeting Google Meet measured and the mentor has not logged yet.
 *
 * The row links to the ordinary log form with the draft in its URL — the
 * form's own draft mechanism — so saving it is the same act as logging by
 * hand, under the same checks. `studentProfileId` rather than `?student=`,
 * which would make the form's Back lead to the student instead of Home.
 *
 * The subject's id is the DRAFT's, not the student's: it is what a dismissal
 * is keyed on, and dismissing one meeting must not silence that student's
 * next one.
 */
export function meetDraftStatuses(d: MeetDraftStatusInput, v: ViewerContext): Status[] {
  const q = new URLSearchParams({
    studentProfileId: d.student.id,
    minutes: String(d.minutes),
    date: toDateInputValue(d.date),
  });
  if (d.program) q.set("programId", d.program.id);
  if (d.attendance) q.set("attendance", d.attendance);
  const row = status(
    "MEETING_TO_LOG",
    v,
    { minutes: d.minutes, date: d.date },
    {
      href: `/sessions/new?${q}`,
      subject: { kind: "student", id: d.id, name: d.student.name },
      ...(d.program ? { program: d.program } : {}),
      at: d.startsAt,
    }
  );
  return row ? [row] : [];
}

// ---------------------------------------------------------------------------
// Presentation of a whole list
// ---------------------------------------------------------------------------

/** Problems first, then soonest within a band. Stable for equal rows. */
export function sortStatuses(list: Status[]): Status[] {
  return [...list].sort((a, b) => {
    const bySeverity = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (bySeverity !== 0) return bySeverity;
    if (a.at && b.at) return a.at.getTime() - b.at.getTime();
    if (a.at) return -1;
    if (b.at) return 1;
    return 0;
  });
}

/**
 * Collapse a run of identical states into one row.
 *
 * This is what keeps a first screen calm regardless of the data. Ten imported
 * students with no allocation are ten true `BALANCE_NONE` statuses; printed in
 * full they are a wall of red that buries the one thing that is actually
 * unusual. Collapsed they are a single honest line — "10 students have no time
 * allocated →" — that hides the rows but never the magnitude.
 *
 * A group at or under the threshold stays expanded, because three named students
 * are more useful than the sentence "3 students…".
 */
/**
 * Where a rolled-up row goes: the filtered list holding exactly its rows.
 *
 * Only the types whose whole group IS a filter appear here. A roll-up of
 * meetings or tasks has no list yet that says the same thing, and a link that
 * lands on a nearly-right list is worse than a row that does not offer one —
 * the reader cannot tell which rows are the eight they tapped.
 */
const ROLLED_UP_LIST: Partial<Record<StatusType, string>> = {
  STUDENT_PENDING_APPROVAL: "/students?status=pending",
  STUDENT_NOT_SIGNED_IN: "/students?status=not-signed-in",
  BALANCE_NONE: "/students?time=none",
  ALLOCATION_EXPIRING: "/students?time=expiring",
  ALLOCATION_EXPIRED: "/students?time=expired",
  MENTOR_UNASSIGNED: "/mentors?status=unassigned",
  BOOKING_LINK_MISSING: "/mentors?link=missing",
};

export function rollUp(
  list: Status[],
  v: ViewerContext,
  opts: { threshold?: number } = {}
): Status[] {
  const threshold = opts.threshold ?? 3;
  // Keyed by type AND program. The rolled row names a program and links to
  // that program's filtered list, so its count must be that program's: keyed
  // by type alone, "8 students have no time allocated · Master's Program"
  // counted every program's students under whichever came first, and the
  // link it offered held four of the eight.
  const groups = new Map<string, Status[]>();
  for (const s of list) {
    const key = `${s.type}:${s.program?.id ?? ""}`;
    const group = groups.get(key);
    if (group) group.push(s);
    else groups.set(key, [s]);
  }

  const out: Status[] = [];
  for (const group of groups.values()) {
    const type = group[0].type;
        // This reader's wording first: a roll-up is still a sentence said to
    // somebody, and the shared fallback is written for staff.
    const many = META[type].voices[v.audience]?.many ?? META[type].many;
    if (group.length <= threshold || !many) {
      out.push(...group);
      continue;
    }
        // The subject is dropped because the row is about a count, not a person:
    // "8 students are overdrawn" names nobody, and captioning the row with one
    // arbitrary student of the eight was an arbitrary choice dressed up as an
    // answer. The href is not dropped any more — it is the filtered list, which
    // is the one destination that holds exactly the eight.
    const { program, at, severity, kind } = group[0];
    const list = ROLLED_UP_LIST[type];
    out.push({
      type,
      severity,
      kind,
      label: many(group.length),
      count: group.length,
      ...(list
        ? { href: program ? `${list}&program=${program.id}` : list }
        : {}),
      ...(program ? { program } : {}),
            ...(at ? { at } : {}),
    });
  }
  return sortStatuses(out);
}

/**
 * What an attention list renders: rolled up and sorted.
 *
 * Informational rows are kept and sorted below the actionable ones, because
 * §6.2 puts two of them in a mentor's list on purpose ("awaiting the student's
 * answer", "pending approval"): a mentor who cannot log a session needs the
 * reason on the same screen as the disabled control. They do not count toward
 * the section's badge — a list of three things you cannot act on is not a list
 * of three things to do.
 *
 * It returns an empty array when there is nothing, and does NOT insert an
 * `ALL_CLEAR` row. It used to, and that was a mistake: `AttentionList` already
 * renders its own `empty` text, so every page had to filter the injected row
 * back out — both pages built against it did, independently — and a page is
 * the thing that knows whether the right words are "No active issues" or
 * "Nothing to do right now". `ALL_CLEAR` stays in the model for a caller that
 * genuinely wants an all-clear row in a list of rows.
 */
/**
 * A reader's dismissals, as the predicate that drops their rows.
 *
 * Keyed the way the table is — type plus the subject it is about — so that
 * dismissing "Not in any program" for one mentor says nothing about the next
 * mentor in the same state. A rolled-up row has no subject and dismisses the
 * whole roll-up, which is the only thing it could mean.
 */
export type Dismissals = ReadonlySet<string>;

export function dismissalKey(type: string, subjectId?: string | null): string {
  return `${type}:${subjectId ?? ""}`;
}

export function notDismissed(dismissed: Dismissals) {
  return (s: Status) => !dismissed.has(dismissalKey(s.type, s.subject?.id));
}

export function attentionList(
  list: Status[],
  v: ViewerContext,
  opts: { threshold?: number; limit?: number } = {}
): Status[] {
  const actionable = rollUp(
    list.filter((s) => s.kind !== "informational"),
    v,
    opts
  );
  const informational = rollUp(
    list.filter((s) => s.kind === "informational"),
    v,
    opts
  );

  const rows = [...actionable, ...informational];
  return opts.limit ? rows.slice(0, opts.limit) : rows;
}

/** How many rows in a list actually ask something of the viewer. */
export function actionableCount(list: Status[]): number {
  return list.filter((s) => s.kind === "actionable").length;
}

/**
 * A row about the reader themself, addressed to the reader.
 *
 * `studentStatuses` names its subject and links it at `/students/<id>`, which
 * is right for the staff and mentor lists it also feeds and wrong twice over
 * for a student reading their own: the subject is the person holding the
 * phone, and the link leads to a page that redirects a student straight back
 * to their own. The one destination that helps is the page where the time can
 * actually be spent, so an expiry points there and everything else points
 * nowhere.
 */
export function aboutMe(s: Status): Status {
  return {
    ...s,
    subject: undefined,
    href: s.type === "ALLOCATION_EXPIRING" ? "/student/book" : undefined,
  };
}
