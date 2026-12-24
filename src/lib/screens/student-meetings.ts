import { ratingSeenByMentor, withoutMentorNotes } from "@/lib/authz";
import { prisma } from "@/lib/prisma";
import { studentLedger } from "@/lib/queries";
import { meetingLog, toSessionEntries } from "@/lib/session-entries";
import { sessionStatuses, type ViewerContext } from "@/lib/status";
import { interviewsForLog } from "@/lib/student-interviews";
import { programWallClock } from "@/lib/when";

/*
 * The student's Meetings page's data, moved unchanged from
 * src/app/student/meetings/page.tsx so a tool reads what the page shows: the
 * practice interviews still to come, and every session and past interview as
 * one history. The caller gates: `userId` and `profileId` are the reader's own.
 */
export async function studentMeetings(userId: string, profileId: string, now: Date) {
  const viewer: ViewerContext = { audience: "student", userId, now };
  const wallNow = programWallClock(now);
  const [ledger, pastInterviews, interviews] = await Promise.all([
    studentLedger(profileId),
    interviewsForLog(userId, now),
    prisma.peerInterview.findMany({
      where: {
        OR: [{ hostId: userId }, { guestId: userId }],
        completedAt: null,
        slot: { startsAt: { gt: wallNow } },
      },
      select: {
        id: true,
        hostId: true,
        guestId: true,
        template: true,
        slot: { select: { startsAt: true, minutes: true } },
        mentorId: true,
        host: { select: { id: true, name: true, avatarUpdatedAt: true } },
        guest: { select: { id: true, name: true, avatarUpdatedAt: true } },
      },
      orderBy: { slot: { startsAt: "asc" } },
    }),
  ]);

  // The mentor's note is the subject's business to have happened, not to read —
  // stripped before anything renders, as on the home page.
  const held = withoutMentorNotes(ledger.sessions);
  const entries = toSessionEntries(held, { mentorBase: "/mentors" });

  // Answering is the point of the page, so the predicate is the chip's own:
  // where `sessionStatuses` would pin "Waiting for your answer", the form
  // that answers it mounts under the same row. `held` keeps the raw fields —
  // `studentAnswer`, `withinPlan`, `status` — the check reads.
  const needsAnswer = new Set(
    held
      .filter((s) =>
        sessionStatuses(s, viewer).some((x) => x.type === "SESSION_UNCONFIRMED")
      )
      .map((s) => s.id)
  );
  // The meetings whose own mentor will read the rating, because they are an
  // admin of its program. The form says so on those rather than promising
  // every student the opposite.
  const seenByMentor = await ratingSeenByMentor(
    held.filter((s) => needsAnswer.has(s.id))
  );

  // Practice interviews join the log once their time has come: a student reads
  // one history of who they met. They are rows, not sessions — no mentor, no
  // program, and nothing here or anywhere adds their minutes to an hour figure.
  const log = meetingLog(entries, pastInterviews);

  return { interviews, held, entries, needsAnswer, seenByMentor, log };
}
