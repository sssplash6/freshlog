import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/prisma";
import { admin, grant, mentor, pairing, platformAdmin, program, session, student } from "@/test/db";

/**
 * The Ratings page and the Mentors list. What is pinned: who reads which, that a
 * student's name goes only to that student's admins, and that a mentor reading
 * their own never learns who wrote what.
 */
const actor = vi.hoisted(() => ({ value: null as { id: string } | null }));
vi.mock("@/lib/dal", () => ({
  getCurrentUser: async () =>
    actor.value ? prisma.user.findUnique({ where: { id: actor.value.id } }) : null,
}));

const ratings = await import("@/app/api/v1/ratings/route");
const mentors = await import("@/app/api/v1/mentors/route");
const getRatings = (query = "") => ratings.GET(new Request(`http://test/api/v1/ratings${query}`));
const getMentors = (query = "") => mentors.GET(new Request(`http://test/api/v1/mentors${query}`));

async function scene() {
  const ga = await program("Global Admissions");
  const other = await program("Other Program");
  const low = await mentor("Akmal Low");
  const high = await mentor("Dilnoza High");
  await pairing({ mentorId: low.id, programId: ga.id });
  await pairing({ mentorId: high.id, programId: ga.id });
  const aziz = await student({ programId: ga.id, name: "Aziz Tursunov" });
  const elsewhere = await student({ programId: other.id, name: "Zara Elsewhere" });
  await prisma.mentorFeedback.create({ data: { studentId: aziz.id, mentorId: low.id, rating: 2, comment: "Late." } });
  await prisma.mentorFeedback.create({ data: { studentId: aziz.id, mentorId: high.id, rating: 5, comment: "Great." } });
  await prisma.mentorFeedback.create({ data: { studentId: elsewhere.id, mentorId: high.id, rating: 1, comment: "Zara's words" } });
  return { ga, other, low, high, aziz };
}

beforeEach(() => {
  actor.value = null;
});

describe("GET /api/v1/ratings", () => {
  it("answers 401 with no user, and 404 to a student", async () => {
    expect((await getRatings()).status).toBe(401);
    const s = await student();
    actor.value = { id: s.userId };
    expect((await getRatings()).status).toBe(404);
  });

  it("gives a program admin their program's ratings, worst first, naming their own students", async () => {
    const { ga, low, high } = await scene();
    const a = await admin();
    await grant({ userId: a.id, programId: ga.id });
    actor.value = { id: a.id };
    const body = await (await getRatings()).json();
    expect(body).toMatchObject({ kind: "staff", count: 2 });
    // The ones who need a look first, as the page's cards, then everyone else.
    expect([...body.attention, ...body.mentors].map((m: { mentor: { id: string } }) => m.mentor.id)).toEqual([low.id, high.id]);
    expect(body.attention[0]).toMatchObject({ average: 2, count: 1, low: true, reasons: ["Average under 3.5", "Rated 2 in the last 30 days"] });
    expect(body.ratings.every((r: { student: { name: string } | null }) => r.student?.name === "Aziz Tursunov")).toBe(true);
    // Another program's student's rating is not this reader's to read.
    expect(JSON.stringify(body)).not.toContain("Zara");
  });

  it("gives a leader the ratings but names no student", async () => {
    const { ga } = await scene();
    const l = await admin("Leader");
    await grant({ userId: l.id, programId: ga.id, role: "LEADER" });
    actor.value = { id: l.id };
    const body = await (await getRatings()).json();
    expect(body.count).toBe(2);
    expect(body.ratings.every((r: { student: unknown }) => r.student === null)).toBe(true);
  });

  it("never names the student to the mentor they rated, even one who runs the program", async () => {
    const { ga, low, high } = await scene();
    await grant({ userId: high.id, programId: ga.id });
    actor.value = { id: high.id };
    const body = await (await getRatings()).json();
    expect(body.kind).toBe("staff");
    const about = (m: { id: string }) => body.ratings.filter((r: { mentor: { id: string } }) => r.mentor.id === m.id);
    // /feedback hides the writer from the rated mentor (0e982cf); everybody else's stay named.
    expect(about(high).every((r: { student: unknown }) => r.student === null)).toBe(true);
    expect(about(low).every((r: { student: { name: string } | null }) => r.student?.name === "Aziz Tursunov")).toBe(true);
  });

  it("gives a mentor their own, with nobody named", async () => {
    const { high } = await scene();
    actor.value = { id: high.id };
    const body = await (await getRatings()).json();
    expect(body).toMatchObject({ kind: "own", count: 2, average: 3 });
    expect(JSON.stringify(body)).not.toContain("Aziz");
    expect(JSON.stringify(body)).not.toContain("Zara Elsewhere");
    expect(body.ratings.every((r: { student: unknown; mentor: unknown }) => r.student === null && r.mentor === null)).toBe(true);
  });

  it("filters by mentor", async () => {
    const { low } = await scene();
    actor.value = { id: (await platformAdmin()).id };
    const body = await (await getRatings(`?mentor=${low.id}`)).json();
    expect(body.ratings.map((r: { comment: string }) => r.comment)).toEqual(["Late."]);
    // Their score in their one program, as the website's page shows it when focused.
    expect(body.programScores.map((p: { program: { name: string }; count: number }) => [p.program.name, p.count])).toEqual([["Global Admissions", 1]]);
  });
});

describe("GET /api/v1/ratings: meeting ratings, as the rebuilt page counts them", () => {
  /** A meeting `aziz` rated `stars`, answered now. */
  const rated = async (studentId: string, mentorId: string, programId: string, stars: number, note: string | null = null) => {
    const s = await session({ studentId, mentorId, programId, minutes: 60 });
    await prisma.session.update({ where: { id: s.id }, data: { studentAnswer: "CONFIRMED", studentRating: stars, studentNote: note, studentAnsweredAt: new Date() } });
    return s;
  };

  it("pools both kinds in one score, lists a mentor rated only in meetings, and shows the meeting feed", async () => {
    const { ga, low, aziz } = await scene();
    const only = await mentor("Umid Meetings");
    await pairing({ mentorId: only.id, programId: ga.id });
    await rated(aziz.id, only.id, ga.id, 1, "Didn't come.");
    await rated(aziz.id, low.id, ga.id, 5);
    const a = await admin();
    await grant({ userId: a.id, programId: ga.id });
    actor.value = { id: a.id };
    const body = await (await getRatings()).json();
    expect(body).toMatchObject({ count: 4, written: 2, meetings: 2, basis: "both kinds pooled" });
    expect(body.stars).toEqual([1, 1, 0, 0, 2]);
    const all = [...body.attention, ...body.mentors];
    expect(all.find((m: { mentor: { id: string } }) => m.mentor.id === only.id)).toMatchObject({ average: 1, count: 1, written: { count: 0 }, meetings: { count: 1, average: 1 }, low: true });
    expect(all.find((m: { mentor: { id: string } }) => m.mentor.id === low.id)).toMatchObject({ average: 3.5, count: 2 });
    expect(body.meetingRatings.map((r: { note: string | null; mentor: { name: string }; program: string }) => [r.mentor.name, r.note, r.program])).toEqual(
      expect.arrayContaining([["Umid Meetings", "Didn't come.", "Global Admissions"]])
    );
    expect(body.filters.mentors.map((m: { name: string }) => m.name)).toEqual(["Akmal Low", "Dilnoza High", "Umid Meetings"]);
  });

  it("narrows to one kind, a star and a program, as the page's chips, bars and selects do", async () => {
    const { ga, low, aziz } = await scene();
    await rated(aziz.id, low.id, ga.id, 4);
    actor.value = { id: (await platformAdmin()).id };
    const meetings = await (await getRatings("?kind=meetings")).json();
    expect(meetings).toMatchObject({ count: 1, ratingKind: "meetings", basis: "meeting ratings", ratings: [] });
    const twos = await (await getRatings("?rating=2")).json();
    expect(twos.star).toBe(2);
    expect(twos.ratings.map((r: { comment: string }) => r.comment)).toEqual(["Late."]);
    expect(twos.filters.summary).not.toBeNull();
    const here = await (await getRatings(`?program=${ga.id}`)).json();
    expect(here.ratings.map((r: { comment: string }) => r.comment).sort()).toEqual(["Great.", "Late."]);
  });

  it("gives a mentor their combined score, and says so when they have no written ratings", async () => {
    const { ga, aziz } = await scene();
    const only = await mentor("Umid Meetings");
    await pairing({ mentorId: only.id, programId: ga.id });
    await rated(aziz.id, only.id, ga.id, 4, "Helpful");
    actor.value = { id: only.id };
    const body = await (await getRatings()).json();
    expect(body).toMatchObject({ kind: "own", average: 4, count: 1, written: { count: 0, average: null }, meetings: { count: 1, average: 4 }, ratings: [] });
    // Their meetings join as a number only: no note, no writer.
    expect(JSON.stringify(body)).not.toContain("Helpful");
  });

  it("gives a mentor the spread of every rating, meetings counted, though only written ones are listed", async () => {
    const { ga, high, aziz } = await scene();
    // High has two written ratings, a 5 and a 1; add three rated meetings.
    await rated(aziz.id, high.id, ga.id, 4, "Clear plan");
    await rated(aziz.id, high.id, ga.id, 4);
    await rated(aziz.id, high.id, ga.id, 5);
    actor.value = { id: high.id };
    const body = await (await getRatings()).json();
    expect(body).toMatchObject({ kind: "own", count: 5, written: { count: 2 }, meetings: { count: 3 } });
    expect(body.stars).toEqual([1, 0, 0, 2, 2]);
    expect(body.writtenStars).toEqual([1, 0, 0, 0, 1]);
    // The bars are counts: the list is still the written ones, and no meeting's note or day.
    expect(body.ratings.map((r: { comment: string }) => r.comment).sort()).toEqual(["Great.", "Zara's words"]);
    expect(JSON.stringify(body)).not.toContain("Clear plan");
    // Narrowed to a star, the bars keep counting everything.
    const fours = await (await getRatings("?rating=4")).json();
    expect(fours).toMatchObject({ star: 4, ratings: [], stars: [1, 0, 0, 2, 2] });
  });

  it("gives a mentor rated only in meetings their spread, not five empty bars", async () => {
    const { ga, aziz } = await scene();
    const only = await mentor("Gulya Meetings");
    await pairing({ mentorId: only.id, programId: ga.id });
    for (const stars of [5, 5, 4, 3]) await rated(aziz.id, only.id, ga.id, stars);
    actor.value = { id: only.id };
    const body = await (await getRatings()).json();
    expect(body).toMatchObject({ kind: "own", count: 4, average: 4.25, stars: [0, 0, 1, 1, 2], writtenStars: [0, 0, 0, 0, 0], ratings: [] });
  });

  it("counts meeting ratings in the filter summary, not only written ones", async () => {
    const { ga, aziz } = await scene();
    const only = await mentor("Umid Meetings");
    await rated(aziz.id, only.id, ga.id, 4);
    actor.value = { id: (await platformAdmin()).id };
    const body = await (await getRatings(`?mentor=${only.id}`)).json();
    expect(body.filters.summary).toBe("1 rating matches these filters");
  });

  // The website lists an admin's own meetings. From 30 October to 20 November
  // 2026 it named no student on them, and an installed app from before then,
  // which would have broken on such a row, got none of them: only an app that
  // asks (nameless=1) does. The rows name the student now; the switch stays.
  it("never lists the reader's own meetings to an app that doesn't ask, though their score counts them", async () => {
    const { ga, high, aziz } = await scene();
    await grant({ userId: high.id, programId: ga.id });
    await rated(aziz.id, high.id, ga.id, 3, "About me");
    actor.value = { id: high.id };
    const body = await (await getRatings()).json();
    expect(body.meetingRatings).toEqual([]);
    expect([...body.attention, ...body.mentors].find((m: { mentor: { id: string } }) => m.mentor.id === high.id).meetings.count).toBe(1);
  });

  it("lists an admin their own meetings, with the student, when the app asks with nameless=1", async () => {
    const { ga, low, high, aziz } = await scene();
    await grant({ userId: high.id, programId: ga.id });
    await rated(aziz.id, high.id, ga.id, 3, "About me");
    await rated(aziz.id, low.id, ga.id, 4, "About Akmal");
    actor.value = { id: high.id };
    const body = await (await getRatings("?nameless=1")).json();
    expect(body.meetingTotal).toBe(2);
    const about = (note: string) => body.meetingRatings.find((r: { note: string }) => r.note === note);
    expect(about("About me")).toMatchObject({ rating: 3, mentor: { id: high.id, name: "Dilnoza High" }, student: { id: aziz.userId, name: "Aziz Tursunov" }, program: "Global Admissions" });
    // Everybody else's are named too, as on the website.
    expect(about("About Akmal").student).toEqual({ id: aziz.userId, name: "Aziz Tursunov" });
    // The app's word is not one of the page's filters.
    expect(body.filters.summary).toBeNull();
  });

  it("lists a leader who mentors none of their own, even when the app asks", async () => {
    const { ga, high, aziz } = await scene();
    await grant({ userId: high.id, programId: ga.id, role: "LEADER" });
    await rated(aziz.id, high.id, ga.id, 3, "About me");
    actor.value = { id: high.id };
    const body = await (await getRatings("?nameless=1")).json();
    expect(body.meetingRatings).toEqual([]);
  });
});

describe("GET /api/v1/mentors", () => {
  it("answers 404 to someone with no admin grant", async () => {
    actor.value = { id: (await mentor()).id };
    expect((await getMentors()).status).toBe(404);
  });

  it("lists the mentors in the reader's programs, with their figures there", async () => {
    const { ga, other, high } = await scene();
    await pairing({ mentorId: high.id, programId: other.id });
    const lonely = await mentor("Nobody Placed");
    const a = await admin();
    await grant({ userId: a.id, programId: ga.id });
    actor.value = { id: a.id };
    const body = await (await getMentors()).json();
    expect(body.rows.map((r: { mentor: { name: string } }) => r.mentor.name).sort()).toEqual(["Akmal Low", "Dilnoza High"]);
    const dilnoza = body.rows.find((r: { mentor: { id: string } }) => r.mentor.id === high.id);
    expect(dilnoza.programs.map((p: { label: string }) => p.label)).toEqual(["Global Admissions"]);
    expect(dilnoza.rating).toEqual({ average: 5, count: 1 });
    expect(JSON.stringify(body)).not.toContain(lonely.id);
    expect(body).toMatchObject({ total: 2, roster: 2, page: 1, pageSize: 25 });
  });

  it("counts a mentor's meeting ratings with the written ones in the list and the record, as Ratings pools them", async () => {
    const { ga, low, aziz } = await scene();
    for (const stars of [4, 3]) {
      const s = await session({ studentId: aziz.id, mentorId: low.id, programId: ga.id, minutes: 60 });
      await prisma.session.update({ where: { id: s.id }, data: { studentAnswer: "CONFIRMED", studentRating: stars, studentAnsweredAt: new Date() } });
    }
    const a = await admin();
    await grant({ userId: a.id, programId: ga.id });
    actor.value = { id: a.id };
    // One written 2 and two meetings, 4 and 3: 9 over 3.
    const row = (await (await getMentors()).json()).rows.find((r: { mentor: { id: string } }) => r.mentor.id === low.id);
    expect(row.rating).toEqual({ average: 3, count: 3 });
    const pooled = (await (await getRatings(`?mentor=${low.id}`)).json()).attention.concat((await (await getRatings(`?mentor=${low.id}`)).json()).mentors);
    expect(pooled.find((m: { mentor: { id: string } }) => m.mentor.id === low.id)).toMatchObject({ average: 3, count: 3 });
    const { GET } = await import("@/app/api/v1/mentors/[id]/route");
    const record = await (await GET(new Request(`http://test/api/v1/mentors/${low.id}`), { params: Promise.resolve({ id: low.id }) })).json();
    expect(record.ratings).toEqual({ count: 3, average: 3 });
  });
});
