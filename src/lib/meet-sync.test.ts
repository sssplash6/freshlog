import { randomBytes } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { attentionFor } from "@/lib/attention";
import { sealToken } from "@/lib/google";
import { syncMeetDrafts } from "@/lib/meet-sync";
import { prisma } from "@/lib/prisma";
import { allocation, mentor, pairing, program, student } from "@/test/db";

// A logged session goes through the real `logSession`, as the mentor, with
// nobody signed in: the cron's own request is nobody.
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth", () => ({ auth: async () => null }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

/**
 * The sync against a Google that answers from a table. Every URL it asks for
 * is matched here, so a request to anything else fails the test loudly
 * instead of reaching the network.
 */

const NOW = new Date("2026-10-13T12:00:00.000Z");
const DAY = new Date("2026-10-13T00:00:00.000Z");
// 15:00–16:00 in Tashkent, booked; the call ran 15:01–15:50.
const EVENT = {
  id: "evt-1",
  status: "confirmed",
  start: { dateTime: "2026-10-13T15:00:00+05:00" },
  end: { dateTime: "2026-10-13T16:00:00+05:00" },
  conferenceData: { conferenceId: "abc-defg-hij", conferenceSolution: { key: { type: "hangoutsMeet" } } },
};

type FakePerson = {
  id: string;
  user?: string;
  name?: string;
  /** Joined without a Google account. */
  guest?: boolean;
  sessions: [string, string][];
};
type FakeCall = { name: string; space: string; startTime: string; endTime?: string; people: FakePerson[] };
type World = {
  events: object[];
  calls: FakeCall[];
  codes: Record<string, string>;
  refresh?: "ok" | "revoked";
};

type Fixture = { studentEmail: string; mentorGoogleId: string; studentGoogleId: string };

const MENTOR_IN: [string, string][] = [["2026-10-13T10:01:00Z", "2026-10-13T10:50:00Z"]];
const STUDENT_IN: [string, string][] = [["2026-10-13T10:02:00Z", "2026-10-13T10:50:00Z"]];

/** The booked lesson: the student invited by their Freshlog email, and in the call by their account. */
function lesson(f: Fixture, over: Partial<World> = {}): World {
  return {
    events: [
      {
        ...EVENT,
        attendees: [{ email: "mentor@freshman.academy", self: true }, { email: f.studentEmail }],
      },
    ],
    calls: [
      {
        name: "conferenceRecords/c1",
        space: "spaces/room1",
        startTime: "2026-10-13T10:01:00Z",
        endTime: "2026-10-13T10:50:00Z",
        people: [
          { id: "m", user: `users/${f.mentorGoogleId}`, name: "Malika Mentor", sessions: MENTOR_IN },
          { id: "s", user: `users/${f.studentGoogleId}`, name: "Aziza Student", sessions: STUDENT_IN },
        ],
      },
    ],
    codes: { "spaces/room1": "abc-defg-hij" },
    ...over,
  };
}

/** A call nobody booked, with these people beside the mentor. */
function instant(f: Fixture, people: FakePerson[], endTime = "2026-10-13T10:50:00Z"): World {
  return {
    events: [],
    calls: [
      {
        name: "conferenceRecords/c9",
        space: "spaces/instant",
        startTime: "2026-10-13T10:01:00Z",
        endTime,
        people: [
          { id: "m", user: `users/${f.mentorGoogleId}`, name: "Malika Mentor", sessions: MENTOR_IN },
          ...people,
        ],
      },
    ],
    codes: { "spaces/instant": "xyz-wxyz-xyz" },
  };
}

function fakeGoogle(world: World) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

    if (url.href === "https://oauth2.googleapis.com/token") {
      return world.refresh === "revoked"
        ? json({ error: "invalid_grant" }, 400)
        : json({ access_token: "access" });
    }
    if (url.pathname === "/calendar/v3/calendars/primary/events") {
      return json({ items: world.events });
    }
    if (url.pathname === "/v2/conferenceRecords") {
      // Every call the mentor hosted, not one link's: nothing from an event's
      // organiser is pasted into this filter.
      expect(url.searchParams.get("filter")).not.toContain("meeting_code");
      return json({
        conferenceRecords: world.calls.map((c) => ({
          name: c.name,
          space: c.space,
          startTime: c.startTime,
          endTime: c.endTime,
        })),
      });
    }
    const space = url.pathname.match(/^\/v2\/(spaces\/[^/]+)$/)?.[1];
    if (space) {
      return world.codes[space] ? json({ name: space, meetingCode: world.codes[space] }) : json({}, 404);
    }
    const listing = url.pathname.match(/^\/v2\/(conferenceRecords\/[^/]+)\/participants$/)?.[1];
    const call = world.calls.find((c) => c.name === listing);
    if (call) {
      return json({
        participants: call.people.map((p) => ({
          name: `${call.name}/participants/${p.id}`,
          ...(p.guest
            ? { anonymousUser: { displayName: p.name } }
            : { signedinUser: { user: p.user, displayName: p.name } }),
        })),
      });
    }
    const one = url.pathname.match(/^\/v2\/(conferenceRecords\/[^/]+)\/participants\/([^/]+)\/participantSessions$/);
    const person = one && world.calls.find((c) => c.name === one[1])?.people.find((p) => p.id === one[2]);
    if (person) {
      return json({
        participantSessions: person.sessions.map(([startTime, endTime]) => ({ startTime, endTime })),
      });
    }
    throw new Error(`unexpected request: ${url.href}`);
  });
}

async function setUp() {
  const p = await program("Global Admissions");
  const m = await mentor("Malika Mentor");
  await pairing({ mentorId: m.id, programId: p.id });
  const s = await student({ programId: p.id, name: "Aziza Student" });
  await allocation({ studentId: s.id, programId: p.id, mentorId: m.id, minutes: 600 });
  const [mentorUser, studentUser] = await Promise.all([
    prisma.user.update({ where: { id: m.id }, data: { googleId: "g-mentor" } }),
    prisma.user.update({ where: { id: s.userId }, data: { googleId: "g-student" } }),
  ]);
  await prisma.googleConnection.create({
    data: {
      userId: m.id,
      googleEmail: mentorUser.email,
      refreshToken: sealToken("refresh"),
      scope: "x",
    },
  });
  return {
    program: p,
    mentor: mentorUser,
    student: s,
    fixture: { studentEmail: studentUser.email, mentorGoogleId: "g-mentor", studentGoogleId: "g-student" },
  };
}

/** A student Freshlog has never seen sign in with Google: known by name only. */
const forgetGoogleId = (userId: string) =>
  prisma.user.update({ where: { id: userId }, data: { googleId: null } });

beforeEach(() => {
  vi.stubEnv("GOOGLE_CONNECT_CLIENT_ID", "client");
  vi.stubEnv("GOOGLE_CONNECT_CLIENT_SECRET", "secret");
  vi.stubEnv("GOOGLE_TOKEN_KEY", randomBytes(32).toString("base64"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("syncMeetDrafts", () => {
  it("does nothing until Google is configured", async () => {
    vi.stubEnv("GOOGLE_TOKEN_KEY", "");
    expect(await syncMeetDrafts(NOW)).toEqual({
      configured: false,
      mentors: 0,
      logged: 0,
      drafts: 0,
      failed: 0,
    });
  });

  it("logs a booked call by itself, with the minutes together, and tells the mentor", async () => {
    const { mentor: m, student: s, program: p, fixture } = await setUp();
    vi.stubGlobal("fetch", fakeGoogle(lesson(fixture)));

    expect(await syncMeetDrafts(NOW)).toMatchObject({ configured: true, logged: 1, drafts: 0, failed: 0 });
    const [session] = await prisma.session.findMany();
    expect(session).toMatchObject({
      mentorId: m.id,
      studentId: s.id,
      programId: p.id,
      minutes: 48,
      attended: true,
      late: false,
      status: "ACTIVE",
    });
    expect(session.date).toEqual(DAY);
    expect(await prisma.meetDraft.count()).toBe(0);

    // The student hears it from the mentor, as from any log; the mentor hears
    // that it happened without them.
    const told = await prisma.notification.findMany({ where: { userId: m.id } });
    expect(told.map((n) => n.message)).toEqual([
      expect.stringContaining("from your Google Meet call"),
    ]);
    expect(told[0].href).toBe(`/sessions?edit=${session.id}#session-${session.id}`);
    expect(await prisma.notification.count({ where: { userId: s.userId } })).toBe(1);

    expect((await prisma.googleConnection.findUniqueOrThrow({ where: { userId: m.id } })).lastSyncAt)
      .toEqual(NOW);
  });

  it("writes nothing twice when it runs again", async () => {
    const { fixture } = await setUp();
    vi.stubGlobal("fetch", fakeGoogle(lesson(fixture)));
    await syncMeetDrafts(NOW);
    expect(await syncMeetDrafts(NOW)).toMatchObject({ logged: 0, drafts: 0 });
    expect(await prisma.session.count()).toBe(1);
  });

  it("skips a meeting the mentor already logged by hand that day", async () => {
    const { mentor: m, student: s, program: p, fixture } = await setUp();
    await prisma.session.create({
      data: { studentId: s.id, programId: p.id, mentorId: m.id, minutes: 60, date: DAY },
    });
    vi.stubGlobal("fetch", fakeGoogle(lesson(fixture)));
    expect(await syncMeetDrafts(NOW)).toMatchObject({ logged: 0, drafts: 0 });
  });

  it("never logs again a day somebody voided, but asks; and leaves a rescheduled day alone", async () => {
    const { mentor: m, student: s, program: p, fixture } = await setUp();
    const that = { studentId: s.id, programId: p.id, mentorId: m.id, minutes: 60, date: DAY };
    const voided = await prisma.session.create({ data: { ...that, status: "VOIDED" } });
    vi.stubGlobal("fetch", fakeGoogle(lesson(fixture)));
    expect(await syncMeetDrafts(NOW)).toMatchObject({ logged: 0, drafts: 1 });

    await prisma.meetDraft.deleteMany();
    await prisma.session.update({ where: { id: voided.id }, data: { status: "RESCHEDULED" } });
    expect(await syncMeetDrafts(NOW)).toMatchObject({ logged: 0, drafts: 0 });
  });

  it("says late against the booking, even when the student booked with another email", async () => {
    const { fixture } = await setUp();
    const world = lesson({ ...fixture, studentEmail: "someone.else@example.com" });
    world.calls[0].people[1].sessions = [["2026-10-13T10:15:00Z", "2026-10-13T10:50:00Z"]];
    vi.stubGlobal("fetch", fakeGoogle(world));

    expect(await syncMeetDrafts(NOW)).toMatchObject({ logged: 1 });
    expect(await prisma.session.findFirstOrThrow()).toMatchObject({ minutes: 35, late: true });
  });

  it("logs a call nobody booked when a student's whole name is on their tile", async () => {
    const { student: s, fixture } = await setUp();
    await forgetGoogleId(s.userId);
    vi.stubGlobal(
      "fetch",
      fakeGoogle(instant(fixture, [{ id: "s", guest: true, name: "Aziza Student", sessions: STUDENT_IN }]))
    );

    expect(await syncMeetDrafts(NOW)).toMatchObject({ logged: 1, drafts: 0 });
    expect(await prisma.session.findFirstOrThrow()).toMatchObject({ studentId: s.id, minutes: 48, late: false });
  });

  it("waits until a call nobody booked has been quiet a while, in case it comes back", async () => {
    const { fixture } = await setUp();
    vi.stubGlobal(
      "fetch",
      fakeGoogle(instant(fixture, [{ id: "s", user: `users/${fixture.studentGoogleId}`, sessions: STUDENT_IN }]))
    );

    expect(await syncMeetDrafts(new Date("2026-10-13T10:55:00Z"))).toMatchObject({ logged: 0, drafts: 0 });
    expect(await syncMeetDrafts(new Date("2026-10-13T11:10:00Z"))).toMatchObject({ logged: 1 });
  });

  it("adds up a call that dropped and was reopened on the same link", async () => {
    const { fixture } = await setUp();
    const student = `users/${fixture.studentGoogleId}`;
    const world = instant(fixture, [{ id: "s", user: student, sessions: [["2026-10-13T10:02:00Z", "2026-10-13T10:20:00Z"]] }], "2026-10-13T10:20:00Z");
    world.calls[0].people[0].sessions = [["2026-10-13T10:01:00Z", "2026-10-13T10:20:00Z"]];
    world.calls.push({
      name: "conferenceRecords/c10",
      space: "spaces/instant",
      startTime: "2026-10-13T10:25:00Z",
      endTime: "2026-10-13T10:50:00Z",
      people: [
        { id: "m", user: `users/${fixture.mentorGoogleId}`, sessions: [["2026-10-13T10:25:00Z", "2026-10-13T10:50:00Z"]] },
        { id: "s", user: student, sessions: [["2026-10-13T10:25:00Z", "2026-10-13T10:50:00Z"]] },
      ],
    });
    vi.stubGlobal("fetch", fakeGoogle(world));

    expect(await syncMeetDrafts(NOW)).toMatchObject({ logged: 1 });
    expect((await prisma.session.findFirstOrThrow()).minutes).toBe(18 + 25);
  });

  it("only drafts a call nobody booked when a first name is all it has", async () => {
    const { student: s, program: p, fixture } = await setUp();
    await forgetGoogleId(s.userId);
    vi.stubGlobal(
      "fetch",
      fakeGoogle(instant(fixture, [{ id: "s", guest: true, name: "Aziza", sessions: STUDENT_IN }]))
    );

    expect(await syncMeetDrafts(NOW)).toMatchObject({ logged: 0, drafts: 1 });
    expect(await prisma.meetDraft.findFirstOrThrow()).toMatchObject({
      studentId: s.id,
      programId: p.id,
      eventId: "conferenceRecords/c9",
      minutes: 50,
      attendance: "ATTENDED",
    });
  });

  it("only drafts a booked call where the student and the mentor barely overlapped", async () => {
    const { fixture } = await setUp();
    const world = lesson(fixture);
    world.calls[0].people[1].sessions = [["2026-10-13T10:49:00Z", "2026-10-13T10:58:00Z"]];
    world.calls[0].endTime = "2026-10-13T10:58:00Z";
    vi.stubGlobal("fetch", fakeGoogle(world));
    expect(await syncMeetDrafts(NOW)).toMatchObject({ logged: 0, drafts: 1 });
  });

  it("only drafts a student with two programs to choose between", async () => {
    const { mentor: m, student: s, fixture } = await setUp();
    const other = await program("Master's Program");
    await pairing({ mentorId: m.id, programId: other.id });
    await prisma.studentEnrollment.create({ data: { studentId: s.id, programId: other.id } });
    await allocation({ studentId: s.id, programId: other.id, mentorId: m.id, minutes: 600 });
    vi.stubGlobal("fetch", fakeGoogle(lesson(fixture)));

    expect(await syncMeetDrafts(NOW)).toMatchObject({ logged: 0, drafts: 1 });
    expect((await prisma.meetDraft.findFirstOrThrow()).programId).toBeNull();
  });

  it("ignores a call with none of the mentor's students in it, and a colleague with a student's name", async () => {
    const { student: s, fixture } = await setUp();
    await forgetGoogleId(s.userId);
    await prisma.user.update({
      where: { id: (await mentor("Aziza Student")).id },
      data: { googleId: "g-colleague" },
    });
    vi.stubGlobal(
      "fetch",
      fakeGoogle(instant(fixture, [{ id: "c", user: "users/g-colleague", name: "Aziza Student", sessions: STUDENT_IN }]))
    );
    expect(await syncMeetDrafts(NOW)).toMatchObject({ logged: 0, drafts: 0 });
  });

  it("never asks Meet about a booking whose code is not one", async () => {
    const { fixture } = await setUp();
    const crafted = 'abc-defg-hij" OR space.meeting_code != "x';
    const world = lesson(fixture);
    world.events = [{ ...EVENT, conferenceData: { conferenceId: crafted, conferenceSolution: { key: { type: "hangoutsMeet" } } } }];
    const google = fakeGoogle(world);
    vi.stubGlobal("fetch", google);

    await syncMeetDrafts(NOW);
    expect(google.mock.calls.some(([u]) => decodeURIComponent(String(u)).includes(crafted))).toBe(false);
  });

  it("stops reading a mentor whose grant Google refused, and says so", async () => {
    const { mentor: m, fixture } = await setUp();
    vi.stubGlobal("fetch", fakeGoogle({ ...lesson(fixture), refresh: "revoked" }));
    expect(await syncMeetDrafts(NOW)).toMatchObject({ failed: 1, logged: 0, drafts: 0 });
    const connection = await prisma.googleConnection.findUniqueOrThrow({ where: { userId: m.id } });
    expect(connection.failedAt).toEqual(NOW);

    // And the next run does not try them again.
    expect((await syncMeetDrafts(NOW)).mentors).toBe(0);
  });
});

describe("a draft in the mentor's Sessions to be confirmed", () => {
  /** A call it can only guess about: a guest with the student's first name. */
  async function guessed() {
    const setup = await setUp();
    await forgetGoogleId(setup.student.userId);
    vi.stubGlobal(
      "fetch",
      fakeGoogle(instant(setup.fixture, [{ id: "s", guest: true, name: "Aziza", sessions: STUDENT_IN }]))
    );
    await syncMeetDrafts(NOW);
    return setup;
  }

  it("links to the log form pre-filled, and goes once the session is logged", async () => {
    const { mentor: m, student: s, program: p } = await guessed();

    const before = await attentionFor(m, "mentor");
    const row = before.statuses.find((r) => r.type === "MEETING_TO_LOG");
    expect(row).toBeDefined();
    const href = new URL(row!.href!, "https://x");
    expect(href.pathname).toBe("/sessions/new");
    expect(Object.fromEntries(href.searchParams)).toEqual({
      studentProfileId: s.id,
      programId: p.id,
      minutes: "50",
      date: "2026-10-13",
      attendance: "ATTENDED",
    });
    expect(row!.subject?.name).toBe("Aziza Student");

    await prisma.session.create({
      data: { studentId: s.id, programId: p.id, mentorId: m.id, minutes: 50, date: DAY },
    });
    const after = await attentionFor(m, "mentor");
    expect(after.statuses.some((r) => r.type === "MEETING_TO_LOG")).toBe(false);
  });

  it("is listed apart from Needs you, and still counted by the bell and the app", async () => {
    const { mentor: m } = await guessed();
    await prisma.googleConnection.update({ where: { userId: m.id }, data: { failedAt: NOW } });

    const attention = await attentionFor(m, "mentor");
    expect(attention.toConfirm?.map((r) => r.type)).toEqual(["MEETING_TO_LOG"]);
    expect(attention.toConfirm?.[0].label).toBe("To confirm");
    // Needs you keeps everything else, the broken connection among it.
    expect(attention.rest?.statuses.map((r) => r.type)).toContain("GOOGLE_RECONNECT");
    expect(attention.rest?.statuses.some((r) => r.type === "MEETING_TO_LOG")).toBe(false);
    // The one list the bell counts and the app's To do reads.
    expect(attention.statuses.map((r) => r.type)).toEqual(
      expect.arrayContaining(["MEETING_TO_LOG", "GOOGLE_RECONNECT"])
    );
  });

  it("stays while the day's only session is voided, and goes once one is rescheduled", async () => {
    const { mentor: m, student: s, program: p } = await guessed();
    const asks = async () =>
      (await attentionFor(m, "mentor")).statuses.some((r) => r.type === "MEETING_TO_LOG");

    const logged = await prisma.session.create({
      data: { studentId: s.id, programId: p.id, mentorId: m.id, minutes: 50, date: DAY },
    });
    await prisma.session.update({ where: { id: logged.id }, data: { status: "VOIDED" } });
    expect(await asks()).toBe(true);

    await prisma.session.update({ where: { id: logged.id }, data: { status: "RESCHEDULED" } });
    expect(await asks()).toBe(false);
  });

  it("asks a mentor whose connection failed to reconnect", async () => {
    const { mentor: m } = await setUp();
    await prisma.googleConnection.update({ where: { userId: m.id }, data: { failedAt: NOW } });
    const { statuses } = await attentionFor(m, "mentor");
    expect(statuses.find((r) => r.type === "GOOGLE_RECONNECT")?.href).toBe("/settings#google");
  });
});
