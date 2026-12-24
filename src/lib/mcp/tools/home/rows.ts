import type { ApiSession, CaseloadRow, ProgramRow, StudentGrant, StudentHome, TodoRow } from "@/lib/api/v1/types";
import { siteUrl } from "@/lib/mcp/define";

/** The homes' rows as the tools say them: units in the names, addresses whole, and every field named one by one. */

/** A page of ours, or null. Some links on a home are only an anchor on the same page. */
export const pageUrl = (href: string | null) => (href?.startsWith("/") ? siteUrl(href) : null);

export function toDoItem(row: TodoRow) {
  return {
    type: row.type,
    severity: row.severity,
    label: row.label,
    explanation: row.explanation,
    subject: row.subject && {
      // A call to confirm is about a call. Its row calls it a student, whose name it carries.
      kind: row.type === "MEETING_TO_LOG" ? "google_meet_call" : row.subject.kind,
      id: row.subject.id,
      name: row.subject.name,
    },
    program: row.program && { id: row.program.id, name: row.program.name },
    // How many one row stands for, when it stands for several.
    ...(row.count === null ? {} : { count: row.count }),
    ...(row.sessionId === null ? {} : { session_id: row.sessionId }),
    ...(row.approve === undefined ? {} : { may_approve: row.approve }),
    url: pageUrl(row.href),
  };
}

export function programItem(row: ProgramRow) {
  return {
    program_id: row.program.id,
    name: row.program.name,
    archived: row.archived,
    students: row.students,
    mentors: row.mentors,
    minutes_allotted: row.allotted,
    minutes_used: row.used,
    minutes_expired: row.forfeited,
    minutes_left: row.remaining,
    students_pending_approval: row.pending,
    students_with_time_expiring: row.expiring,
    may_change: row.can.write,
    url: siteUrl(`/programs/${row.program.id}`),
  };
}

export function caseloadItem(row: CaseloadRow) {
  return {
    student_id: row.student.id,
    user_id: row.student.userId,
    name: row.student.name,
    program: { id: row.program.id, name: row.program.name },
    level: row.level,
    minutes_given: row.allocated,
    minutes_left: row.remaining,
    minutes_expired: row.forfeited,
    use_by: row.useBy,
    days_left: row.daysLeft,
    unassigned_minutes_to_claim: row.pool,
    hour_bank_minutes_left: row.bankLeft,
    approved: row.approved,
    needs: row.status?.type ?? null,
    last_session: row.lastSession,
    telegram: row.telegram,
    email: row.email,
  };
}

/** `left` are the mentors who are no longer at Freshman: nobody answers their email, so the Book page does not offer it. */
export function grantItem(grant: StudentGrant, left: ReadonlySet<string>) {
  const gone = grant.mentor !== null && left.has(grant.mentor.id);
  return {
    held_by: grant.mentor ? "mentor" : grant.bank ? "hour_bank" : "nobody_yet",
    mentor: grant.mentor && { id: grant.mentor.id, name: grant.mentor.name },
    program: { id: grant.program.id, name: grant.program.name },
    minutes_given: grant.allocated,
    minutes_left: grant.remaining,
    minutes_expired: grant.forfeited,
    expired: grant.expired,
    use_by: grant.useBy,
    days_left: grant.daysLeft,
    booking_url: grant.bookingUrl,
    mentor_email: gone ? null : grant.mentorEmail,
    ...(gone ? { mentor_has_left: "Ask the program's admin to move this time to another mentor." } : {}),
  };
}

export function taskItem(task: StudentHome["tasks"][number]) {
  return {
    task_id: task.id,
    title: task.title,
    mentor: task.mentor.name,
    program: task.program.name,
    due: task.due,
    days_left: task.daysLeft,
    overdue: task.overdue,
    percent: task.percent,
    ...(task.done ? { completed_at: task.completedAt } : {}),
  };
}

export function planItem(item: StudentHome["plan"][number]) {
  return {
    plan_item_id: item.id,
    purpose: item.purpose,
    progress: item.progress,
    mentor: item.mentor?.name ?? null,
    program: item.program.name,
    minutes_planned: item.minuteLimit,
    minutes_logged: item.loggedMinutes,
    due: item.due ?? item.dueNote,
    overdue: item.overdue,
  };
}

/** A session as its student reads it. The mentor's note is not theirs to see, so there is no field for one. */
export function ownSessionItem(session: ApiSession) {
  return {
    kind: "session",
    session_id: session.id,
    day: session.day,
    minutes: session.minutes,
    attendance: session.attendance,
    time: session.kind,
    state: session.state,
    mentor: session.mentor.name,
    program: session.program.name,
    plan_item: session.task?.purpose ?? null,
    your_answer: session.answer,
    your_answer_note: session.answerNote,
    your_rating: session.answerRating,
    needs_your_answer: session.needsAnswer,
  };
}
