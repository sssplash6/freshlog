import "server-only";

import { createHash, timingSafeEqual } from "node:crypto";

import { logSession } from "@/lib/actions/sessions";
import { actAs } from "@/lib/acting-as";
import { ATTENDANCE, SESSION_STATUS } from "@/lib/constants";
import { prisma } from "@/lib/prisma";
import { reachablePrograms } from "@/lib/queries";

/**
 * Consultations logged in the Admissions Program dashboard ("apdash", at
 * ap.freshlog.net), arriving here so a mentor logs each meeting once.
 *
 * The dashboard runs the program's consultation rounds. Freshlog keeps the
 * hours: what a student holds, what a mentor delivered, what is paid. So every
 * consultation a mentor logs there is pushed here by the dashboard's own
 * worker, one request per meeting:
 *
 *   POST /api/integrations/apdash/v1/sessions
 *   Authorization: Bearer <APDASH_API_SECRET>
 *   { version: 1, source: "apdash", loggedSessionId, occurredAt, minutes,
 *     outcome: "conducted" | "no-show" | "excused", note,
 *     mentor: { email, name }, student: { email, name },
 *     program: { id, name }, ... }
 *
 *   201 { id }                    logged now; `id` is the Session here
 *   200 { id, duplicate: true }   had it already; nothing was written
 *   400 { error }                 not a payload this endpoint reads
 *   401 / 503                     wrong secret / no secret configured here
 *   409 { error }                 the same meeting is being logged right now
 *   422 { error, field? }         readable, but Freshlog will not log it:
 *                                 nobody here has that email, the mentor
 *                                 does not reach the student, a future date…
 *
 * The meeting is logged by `logSession`, run as the mentor (`actAs`), as the
 * Google Meet sync does. Nothing here decides what a meeting charges, which
 * allocation it draws, or who is told: the gates, the ledger, the student's
 * notice and their right to dispute it are the ones a mentor pressing Save
 * gets. What this file adds is who the people are (by email, the one thing
 * both apps share) and that a meeting sent twice is logged once.
 *
 * The dashboard's three outcomes are three of Freshlog's four: conducted is
 * Attended, a no-show is Absent (charged, as here), and excused is
 * Rescheduled — the student was let off, so no time is charged. Every one is
 * in-plan: a consultation is the time the student's program gave them.
 */

export const APDASH_SOURCE = "apdash";

/**
 * How long an empty claim may sit before the next arrival treats it as an
 * attempt that died. A log takes well under a second; the sender gives up on
 * a reply after eight.
 */
export const STALE_CLAIM_MS = 2 * 60_000;

/** Every answer from here: JSON, never cached anywhere. */
export function apdashJson(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * Null when the call carries the secret; otherwise the refusal to send.
 * The same gate as the payroll API (lib/payroll-api/server.ts): unset → 503
 * for everyone, wrong or missing → 401, compared as two SHA-256 digests in
 * constant time.
 */
export function apdashRefusal(request: Request): Response | null {
  const secret = process.env.APDASH_API_SECRET;
  if (!secret) {
    return apdashJson({ error: "APDASH_API_SECRET is not configured on this deployment." }, 503);
  }
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer (.+)$/.exec(header);
  const given = createHash("sha256").update(match ? match[1] : "").digest();
  const expected = createHash("sha256").update(secret).digest();
  if (!match || !timingSafeEqual(given, expected)) {
    return apdashJson({ error: "Unauthorized." }, 401);
  }
  return null;
}

const OUTCOME_ATTENDANCE: Record<string, string> = {
  conducted: ATTENDANCE.ATTENDED,
  "no-show": ATTENDANCE.ABSENT,
  excused: ATTENDANCE.RESCHEDULED,
};

/** One consultation, as read from the dashboard's payload. */
export type ApdashSession = {
  loggedSessionId: string;
  /** The program's own calendar day, `YYYY-MM-DD`. */
  day: string;
  minutes: number;
  outcome: keyof typeof OUTCOME_ATTENDANCE;
  note: string | null;
  mentor: { email: string; name: string | null };
  student: { email: string | null; name: string };
  program: { id: string; name: string };
};

const text = (value: unknown, max: number): string | undefined =>
  typeof value === "string" && value.trim() !== "" && value.length <= max ? value.trim() : undefined;

/** The payload, or what is wrong with it. Unknown fields are ignored. */
export function parseApdashSession(
  body: unknown
): { ok: true; value: ApdashSession } | { ok: false; error: string } {
  const bad = (error: string) => ({ ok: false as const, error });
  if (typeof body !== "object" || body === null) return bad("Send a JSON object.");
  const b = body as Record<string, unknown>;
  if (b.version !== 1) return bad("Only version 1 is understood here.");
  if (b.source !== APDASH_SOURCE) return bad(`source must be "${APDASH_SOURCE}".`);

  const loggedSessionId = text(b.loggedSessionId, 200);
  if (!loggedSessionId) return bad("loggedSessionId is required.");

  // A day, or a day and a time of day: the dashboard sends "T12:00" for a log
  // with no time. Only the day is kept — a Session is dated, not timed.
  const when = typeof b.occurredAt === "string" ? b.occurredAt.trim() : "";
  const day = /^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?$/.exec(when)?.[1];
  if (!day || Number.isNaN(Date.parse(`${day}T00:00:00.000Z`))) {
    return bad("occurredAt must be YYYY-MM-DD or YYYY-MM-DDTHH:MM.");
  }
  if (!Number.isInteger(b.minutes) || (b.minutes as number) < 1) {
    return bad("minutes must be a whole number above zero.");
  }
  const outcome = typeof b.outcome === "string" ? b.outcome : "";
  if (!(outcome in OUTCOME_ATTENDANCE)) {
    return bad('outcome must be "conducted", "no-show" or "excused".');
  }
  if (b.note != null && (typeof b.note !== "string" || b.note.length > 10_000)) {
    return bad("note must be text of at most 10,000 characters.");
  }

  const mentor = (b.mentor ?? {}) as Record<string, unknown>;
  const student = (b.student ?? {}) as Record<string, unknown>;
  const program = (b.program ?? {}) as Record<string, unknown>;
  const mentorEmail = text(mentor.email, 320);
  if (!mentorEmail) return bad("mentor.email is required.");
  const studentName = text(student.name, 200);
  if (!studentName) return bad("student.name is required.");
  const programId = text(program.id, 200);
  const programName = text(program.name, 200);
  if (!programId || !programName) return bad("program.id and program.name are required.");

  return {
    ok: true,
    value: {
      loggedSessionId,
      day,
      minutes: b.minutes as number,
      outcome,
      note: typeof b.note === "string" && b.note.trim() !== "" ? b.note.trim() : null,
      mentor: { email: mentorEmail, name: text(mentor.name, 200) ?? null },
      student: { email: text(student.email, 320) ?? null, name: studentName },
      program: { id: programId, name: programName },
    },
  };
}

/**
 * Where each dashboard program's consultations go, when the mentor and the
 * student share more than one program here: APDASH_PROGRAMS, a JSON object
 * from the dashboard's program id to a Freshlog program's id or exact name.
 * Usually not needed — a mentor and a student nearly always share one.
 */
function programMap(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(process.env.APDASH_PROGRAMS || "{}");
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export type ImportOutcome =
  | { status: 200 | 201; body: { id: string; duplicate?: true } }
  | { status: 409 | 422; body: { error: string; field?: string } };

const refuse = (error: string, field?: string): ImportOutcome => ({
  status: 422,
  body: field ? { error, field } : { error },
});

const busy = (): ImportOutcome => ({
  status: 409,
  body: { error: "This consultation is being logged right now. Try again in a few minutes." },
});

const userByEmail = (email: string) =>
  // Stored lowercase: sign-in and every form lowercase before they write.
  prisma.user.findUnique({ where: { email: email.trim().toLowerCase() } });

/**
 * Log one dashboard consultation here, once.
 *
 * In order: a meeting already logged is answered with its session and
 * nothing else (before anything is looked up, so a mapping changed since
 * cannot turn a retry into a refusal); then who the mentor, the student and
 * the program are; then a claim on the meeting's id, which a second arrival
 * cannot also take; then `logSession` as the mentor; then the claim gets the
 * session's id.
 *
 * A claim with no session is either a log in progress (busy, try later) or,
 * once STALE_CLAIM_MS has passed, one that died somewhere after it was made.
 * Both that and a mentor who typed the meeting in by hand as well are met by
 * the same rule: a matching session no other arrival holds is this meeting,
 * and is adopted instead of logged again.
 */
export async function receiveApdashSession(p: ApdashSession, now = new Date()): Promise<ImportOutcome> {
  const key = { source_externalId: { source: APDASH_SOURCE, externalId: p.loggedSessionId } };
  const known = await prisma.importedSession.findUnique({ where: key });
  if (known?.sessionId) return { status: 200, body: { id: known.sessionId, duplicate: true } };
  if (known && now.getTime() - known.updatedAt.getTime() < STALE_CLAIM_MS) return busy();

  const mentor = await userByEmail(p.mentor.email);
  if (!mentor) {
    return refuse(`No Freshlog account uses ${p.mentor.email}, the mentor's email in the dashboard.`, "mentor");
  }
  if (!p.student.email) {
    return refuse(`${p.student.name} has no email in the dashboard, so Freshlog cannot tell who they are.`, "student");
  }
  const studentUser = await userByEmail(p.student.email);
  const profile = studentUser
    ? await prisma.studentProfile.findUnique({
        where: { userId: studentUser.id },
        include: { enrollments: { include: { program: true } } },
      })
    : null;
  if (!profile) {
    return refuse(`No Freshlog student uses ${p.student.email} (${p.student.name}).`, "student");
  }
  const mentorName = mentor.name ?? mentor.email;
  const studentName = studentUser?.name ?? p.student.name;

  const reachable = await reachablePrograms(mentor.id, profile, { onBehalf: true });
  const mapped = programMap()[p.program.id];
  const sameName = (name: string, other: string) => name.trim().toLowerCase() === other.trim().toLowerCase();
  let programId: string | undefined;
  if (mapped) {
    programId = reachable.find((r) => r.id === mapped || sameName(r.name, mapped))?.id;
    if (!programId) {
      return refuse(
        `APDASH_PROGRAMS sends ${p.program.name} to "${mapped}", which is not a program ${mentorName} and ${studentName} share in Freshlog.`,
        "program"
      );
    }
  } else if (reachable.length === 1) {
    programId = reachable[0].id;
  } else {
    const named = reachable.filter((r) => sameName(r.name, p.program.name));
    if (named.length === 1) programId = named[0].id;
    else if (reachable.length === 0) {
      return refuse(`${mentorName} isn't assigned to any Freshlog program ${studentName} is in.`, "program");
    } else {
      return refuse(
        `${studentName} is in more than one of ${mentorName}'s Freshlog programs (${reachable.map((r) => r.name).join(", ")}). Set which one ${p.program.name} logs into with APDASH_PROGRAMS.`,
        "program"
      );
    }
  }

  // A meeting the mentor ALSO typed into Freshlog by hand — the habit this
  // link replaces — is the same meeting, not a second one: the same mentor,
  // student, program, day and length, not voided, and held by no other
  // arrival. It is adopted rather than charged again. The price is that two
  // genuinely separate meetings of the same length on the same day, one typed
  // here and one sent, count once; a mentor sees that in their own hours and
  // can log the second, where a double charge would be on the student.
  const twins = await prisma.session.findMany({
    where: {
      mentorId: mentor.id,
      studentId: profile.id,
      programId,
      minutes: p.minutes,
      date: new Date(`${p.day}T00:00:00.000Z`),
      status: { not: SESSION_STATUS.VOIDED },
    },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  const held = new Set(
    (
      await prisma.importedSession.findMany({
        where: { sessionId: { in: twins.map((t) => t.id) } },
        select: { sessionId: true },
      })
    ).map((row) => row.sessionId)
  );
  const twin = twins.find((t) => !held.has(t.id));

  // The claim. A stale one (a log that died after claiming) is taken over
  // only if nobody touched it since it was read; a twin found above is then
  // either the session that log wrote or one typed by hand, and both are this
  // meeting. Without a twin, the dead log wrote nothing, and it is logged now.
  let claimId: string;
  try {
    if (known) {
      const taken = await prisma.importedSession.updateMany({
        where: { id: known.id, sessionId: null, updatedAt: known.updatedAt },
        data: { sessionId: twin?.id ?? null, updatedAt: now },
      });
      if (taken.count !== 1) return busy();
      claimId = known.id;
    } else {
      claimId = (
        await prisma.importedSession.create({
          data: { source: APDASH_SOURCE, externalId: p.loggedSessionId, sessionId: twin?.id ?? null },
        })
      ).id;
    }
  } catch (error) {
    // A concurrent arrival of the same meeting claimed it first, or adopted
    // the same twin for a meeting of its own; either settles on a retry.
    if ((error as { code?: string }).code !== "P2002") throw error;
    const winner = await prisma.importedSession.findUnique({ where: key });
    return winner?.sessionId ? { status: 200, body: { id: winner.sessionId, duplicate: true } } : busy();
  }
  if (twin) return { status: 200, body: { id: twin.id, duplicate: true } };

  const form = new FormData();
  form.set("studentProfileId", profile.id);
  form.set("programId", programId);
  form.set("minutes", String(p.minutes));
  form.set("date", p.day);
  form.set("attendance", OUTCOME_ATTENDANCE[p.outcome]);
  if (p.note) form.set("note", p.note);

  // A throw leaves the claim in place on purpose: the session may have been
  // written before whatever failed, and the stale-claim path above is what
  // can tell. A refusal is different — `logSession` refuses only before it
  // writes anything — so its claim goes and a later retry starts clean.
  const result = await actAs(mentor.id, () => logSession(null, form));
  if (!result?.ok || !result.receipt) {
    await prisma.importedSession.delete({ where: { id: claimId } });
    return result && !result.ok ? refuse(result.error, result.field) : refuse("Freshlog logged nothing.");
  }
  await prisma.importedSession.update({ where: { id: claimId }, data: { sessionId: result.receipt.id } });
  return { status: 201, body: { id: result.receipt.id } };
}
