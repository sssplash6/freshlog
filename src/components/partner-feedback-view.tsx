import { ExpandableText } from "@/components/expandable-text";
import { Rating } from "@/components/rating";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterBar } from "@/components/ui/filter-bar";
import { PAGE_SIZE, Pagination, parsePage } from "@/components/ui/pagination";
import { Section } from "@/components/ui/section";
import { FILL_CELL, Table, Td, Tr, type Column } from "@/components/ui/table";
import {
  DATE_PRESETS,
  activeFilterCount,
  filterSummary,
  readDateWindow,
  readParam,
  type SearchParams,
} from "@/lib/filters";
import { formatDate } from "@/lib/format";
import {
  partnerFeedbackWhere,
  partnerSummary,
  readPartnerFilters,
} from "@/lib/partner-feedback-queries";
import { prisma } from "@/lib/prisma";

/** The two kinds as the URL spells them — `readPartnerFilters` reads these. */
const KIND_OPTIONS = [
  { value: "MENTOR", label: "Mentor" },
  { value: "SESSION", label: "Session" },
];

/**
 * Exactly this many stars, not "N or fewer" as on `/feedback`: here the
 * question is as often "who gave us fives" as "who is unhappy", and the query
 * is an equality (`partnerFeedbackWhere`).
 */
const RATING_OPTIONS = [1, 2, 3, 4, 5].map((n) => ({
  value: String(n),
  label: n === 1 ? "1 star" : `${n} stars`,
}));

/** "—" when there is nothing to average; one decimal otherwise. */
function avg(value: number | null): string {
  return value === null ? "—" : value.toFixed(1);
}

/** "1 rating" / "12 ratings". */
function count(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? "" : "s"}`;
}

/**
 * Everything one partner's students have said, and the filters to find any of
 * it — read by a platform admin at /partners/<slug> and by the school's own
 * staff at /f/<slug>/staff. One component, so the two can never drift into
 * two answers to "what did Cana's students say".
 *
 * Gating is the caller's: this renders whatever partner it is handed. So is
 * the page title, handed the standing line ("4.2 average · 18 ratings · 3 in
 * the last 7 days") because only this component has the summary.
 *
 * THE SUMMARY, BOTH TABLES AND THE LIST READ THROUGH ONE `where`. "Session 4,
 * last week" reads its own average, its own mentors and its own rows; a
 * filtered list beside an unfiltered average is two answers to one question.
 *
 * The pickers do not. The mentor picker is every mentor with feedback here or
 * ticked now, and the session picker every session number anybody rated —
 * built from the filtered set, they would collapse to the one already chosen
 * and offer no way back.
 *
 * The student's email and name are shown in full to both readers: they are
 * the partner's own students. A MENTOR's email is shown only to our admins —
 * to the school's staff a mentor with no name yet is "Unnamed mentor", the way
 * the public form never shows a staff address either.
 */
export async function PartnerFeedbackView({
  partner,
  query,
  basePath,
  audience,
  title,
}: {
  partner: { id: string };
  query: SearchParams;
  basePath: string;
  audience: "admin" | "staff";
  title: (standing: string | undefined) => React.ReactNode;
}) {
  const page = parsePage(readParam(query, "page"));
  const now = new Date();
  const filters = readPartnerFilters(query, now);
  const where = partnerFeedbackWhere(partner.id, filters);

  const [summary, rows, mentors, sessions] = await Promise.all([
    partnerSummary(partner.id, filters, now),
    prisma.partnerFeedback.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: {
        id: true,
        kind: true,
        studentEmail: true,
        sessionNumber: true,
        name: true,
        rating: true,
        comment: true,
        createdAt: true,
        mentorId: true,
      },
    }),
    prisma.user.findMany({
      where: {
        OR: [
          { partnerFeedback: { some: { partnerId: partner.id } } },
          { partnerMentorships: { some: { partnerId: partner.id } } },
        ],
      },
      orderBy: { name: "asc" },
      select: { id: true, name: true, email: true },
    }),
    prisma.partnerFeedback.groupBy({
      by: ["sessionNumber"],
      where: { partnerId: partner.id, sessionNumber: { not: null } },
      orderBy: { sessionNumber: "asc" },
    }),
  ]);

  // Trimmed, as on settings, so a blank name is no name rather than an empty
  // label. On the admin's page a nameless mentor is their email, so they stay
  // findable; on the staff page it is never an address.
  const label = (m: { name: string | null; email: string }) =>
    m.name?.trim() || (audience === "admin" ? m.email : "Unnamed mentor");
  const mentorLabel = new Map(mentors.map((m) => [m.id, label(m)]));
  const filtered = activeFilterCount(query) > 0;

  const standing =
    summary.total === 0
      ? undefined
      : [
          `${avg(summary.average)} average`,
          count(summary.total, "rating"),
          `${summary.lastWeek} in the last 7 days`,
        ].join(" · ");

  const mentorColumns: Column[] = [
    { label: "Mentor" },
    { label: "Ratings", align: "right" },
    { label: "Average", align: "right", emphasis: "key" },
  ];
  const sessionColumns: Column[] = [
    { label: "Session" },
    { label: "Ratings", align: "right" },
    { label: "Average", align: "right", emphasis: "key" },
  ];
  // Five columns, not seven. The kind is the first word of About, and the
  // student's name sits over their email: at seven the table was ~950px of
  // content in a 736px frame on a tablet, and the frame clips rather than
  // scrolls, so the comments were cut off unseen.
  const feedbackColumns: Column[] = [
    { label: "Date" },
    { label: "About" },
    { label: "Student" },
    { label: "Rating" },
    { label: "Feedback" },
  ];

  return (
    <>
      {title(standing)}

      <FilterBar
        basePath={basePath}
        params={query}
        q="partnerFeedback"
        selects={[
          { name: "kind", label: "Kind", all: "Both kinds", options: KIND_OPTIONS },
          {
            name: "mentor",
            label: "Mentor",
            all: "All mentors",
            options: mentors.map((m) => ({
              value: m.id,
              label: label(m),
              hint: audience === "admin" && m.name?.trim() ? m.email : undefined,
            })),
          },
          {
            // A picker rather than a typed number: it offers only the
            // sessions somebody rated, so it cannot be set to an empty list.
            name: "session",
            label: "Session",
            all: "All sessions",
            options: sessions.flatMap((s) =>
              s.sessionNumber === null
                ? []
                : [{ value: String(s.sessionNumber), label: `Session ${s.sessionNumber}` }]
            ),
          },
          { name: "rating", label: "Rating", all: "Any rating", options: RATING_OPTIONS },
        ]}
        presets={DATE_PRESETS}
        dateRange={readDateWindow(query, now)}
        summary={
          filtered
            ? filterSummary(summary.total, { one: "rating", many: "ratings" }, query)
            : undefined
        }
      />

      {summary.byMentor.length > 0 && (
        <Section
          title="By mentor"
          count={summary.byMentor.length}
          caption="Lowest average first."
        >
          <Table columns={mentorColumns} framed={false} label="By mentor">
            {summary.byMentor.map((m) => (
              <Tr key={m.mentorId}>
                <Td label="Mentor" className={FILL_CELL}>
                  <span className="font-semibold">
                    {mentorLabel.get(m.mentorId) ?? m.name}
                  </span>
                </Td>
                <Td label="Ratings" align="right" tone="muted">
                  {m.count}
                </Td>
                <Td label="Average" align="right" tone="key">
                  {avg(m.average)}
                </Td>
              </Tr>
            ))}
          </Table>
        </Section>
      )}

      {summary.bySession.length > 0 && (
        <Section title="By session" count={summary.bySession.length}>
          <Table columns={sessionColumns} framed={false} label="By session">
            {summary.bySession.map((s) => (
              <Tr key={s.sessionNumber}>
                <Td label="Session" className={FILL_CELL}>
                  <span className="font-semibold">Session {s.sessionNumber}</span>
                </Td>
                <Td label="Ratings" align="right" tone="muted">
                  {s.count}
                </Td>
                <Td label="Average" align="right" tone="key">
                  {avg(s.average)}
                </Td>
              </Tr>
            ))}
          </Table>
        </Section>
      )}

      <Section title="Feedback" count={summary.total}>
        {rows.length === 0 ? (
          filtered ? (
            <EmptyState framed={false} variant="no-results">
              No feedback matches these filters.
            </EmptyState>
          ) : (
            <EmptyState framed={false} title="No feedback yet">
              {audience === "admin"
                ? "Students leave it from the partner’s link."
                : "Students leave it from your feedback link."}
            </EmptyState>
          )
        ) : (
          <Table columns={feedbackColumns} framed={false} label="Feedback">
            {rows.map((f) => (
              <Tr key={f.id}>
                <Td label="Date" tone="muted" className="whitespace-nowrap">
                  {formatDate(f.createdAt)}
                </Td>
                <Td label="About" className="about-cell">
                  {f.kind === "MENTOR"
                    ? `Mentor · ${(f.mentorId && mentorLabel.get(f.mentorId)) || "—"}`
                    : `Session ${f.sessionNumber}`}
                </Td>
                {/* Name over email; a mentor rating carries no name, so it is
                    the email alone. The email may break: it is the one long
                    unbroken word in the row, and the comment needs the width. */}
                <Td label="Student" className="student-cell sm:max-w-56">
                  {f.name && <span className="block">{f.name}</span>}
                  <span
                    className={
                      f.name
                        ? "block text-xs text-muted-fg wrap-anywhere"
                        : "wrap-anywhere"
                    }
                  >
                    {f.studentEmail}
                  </span>
                </Td>
                <Td label="Rating">
                  <Rating value={f.rating} />
                </Td>
                <Td label="Feedback" className={FILL_CELL}>
                  <ExpandableText text={f.comment} lines={2} className="text-ink" />
                </Td>
              </Tr>
            ))}
          </Table>
        )}
      </Section>

      <Pagination
        basePath={basePath}
        params={query}
        page={page}
        total={summary.total}
        unit="ratings"
        className="px-1"
      />
    </>
  );
}
