import { describe, expect, it } from "vitest";

import {
  judgeCall,
  localDay,
  overlapMs,
  roundMinutes,
  union,
  type CallStudent,
  type MeetParticipant,
} from "@/lib/meet-drafts";

/** 13 October 2026, 15:00 Tashkent, plus `m` minutes. */
const at = (m: number) => new Date(Date.UTC(2026, 9, 13, 10, m));
const span = (from: number, to: number) => ({ start: at(from), end: at(to) });
const MIN = 60_000;

const MENTOR = "mentor-g";
const STUDENT = "student-g";

const AZIZA: CallStudent = {
  profileId: "s1",
  name: "Aziza Karimova",
  email: "aziza@gmail.com",
  googleId: STUDENT,
};

const person = (user: string | null, sessions: { start: Date; end: Date }[], name: string | null = null): MeetParticipant => ({
  user,
  name,
  sessions,
});
const mentorIn = (from: number, to: number) => person(`users/${MENTOR}`, [span(from, to)], "Malika Mentor");

type JudgeOptions = {
  students?: CallStudent[];
  booked?: boolean;
  invited?: string[];
  mentorGoogleId?: string | null;
  strangers?: string[];
};

function judge(
  people: MeetParticipant[],
  {
    students = [AZIZA],
    booked = true,
    invited = students.map((s) => s.profileId),
    mentorGoogleId = MENTOR,
    strangers = [],
  }: JudgeOptions = {}
) {
  return judgeCall({
    mentorGoogleId,
    mentorName: "Malika Mentor",
    conference: span(0, 60),
    people,
    students,
    strangers: new Set(strangers),
    booking: booked ? { start: at(0), invited } : null,
  });
}

describe("union and overlap", () => {
  it("folds overlapping and touching stretches", () => {
    expect(union([span(30, 40), span(0, 10), span(10, 20), span(35, 50)])).toEqual([
      span(0, 20),
      span(30, 50),
    ]);
  });

  it("counts only the time both were present", () => {
    expect(overlapMs([span(0, 60)], [span(10, 30), span(40, 50)])).toBe(30 * 60_000);
    expect(overlapMs([span(0, 10)], [span(20, 30)])).toBe(0);
  });
});

describe("roundMinutes", () => {
  it("rounds to five and never offers less than five", () => {
    expect(roundMinutes(52 * 60_000)).toBe(50);
    expect(roundMinutes(53 * 60_000)).toBe(55);
    expect(roundMinutes(0)).toBe(5);
  });
});

describe("judgeCall, booked", () => {
  it("knows a student by their Google account, and is sure of them", () => {
    expect(judge([mentorIn(0, 50), person(`users/${STUDENT}`, [span(2, 52)])])).toEqual([
      { profileId: "s1", ms: 48 * MIN, attendance: "ATTENDED", via: "google", certain: true },
    ]);
  });

  it("charges the time together, not the booking, across a dropped connection", () => {
    const [v] = judge([mentorIn(0, 60), person(`users/${STUDENT}`, [span(0, 20), span(25, 35)])]);
    expect(v.ms).toBe(30 * MIN);
    expect(v.attendance).toBe("ATTENDED");
  });

  it("says late once the student joins past the threshold", () => {
    expect(judge([mentorIn(0, 60), person(`users/${STUDENT}`, [span(11, 60)])])[0].attendance).toBe("LATE");
    expect(judge([mentorIn(0, 60), person(`users/${STUDENT}`, [span(10, 60)])])[0].attendance).toBe("ATTENDED");
  });

  it("says absent when an identifiable student never joined, with the mentor's time, and never logs it", () => {
    expect(judge([mentorIn(0, 15)])).toEqual([
      { profileId: "s1", ms: 15 * MIN, attendance: "ABSENT", via: "invite", certain: false },
    ]);
  });

  it("takes the only other person in a booked one-to-one as the student, sure only when the name agrees", () => {
    const noId = { ...AZIZA, googleId: null };
    const [guess] = judge([mentorIn(0, 45), person(null, [span(0, 45)])], { students: [noId] });
    expect(guess).toEqual({ profileId: "s1", ms: 45 * MIN, attendance: "ATTENDED", via: "invite", certain: false });

    const [named] = judge([mentorIn(0, 45), person(null, [span(0, 45)], "Aziza")], { students: [noId] });
    expect(named).toMatchObject({ via: "invite", certain: true });
  });

  it("does not take a stranger for a student whose own account is known", () => {
    expect(judge([mentorIn(0, 45), person(null, [span(0, 45)], "Bobur Aliyev")])).toEqual([
      { profileId: "s1", ms: 45 * MIN, attendance: "ABSENT", via: "invite", certain: false },
    ]);
  });

  it("leaves attendance blank when it cannot tell who was who", () => {
    const [v] = judge(
      [mentorIn(0, 40), person(null, [span(0, 40)]), person("users/someone-else", [span(0, 40)])],
      { students: [{ ...AZIZA, googleId: null }] }
    );
    expect(v).toMatchObject({ profileId: "s1", attendance: null, certain: false });
  });

  it("falls back to the whole call when the mentor's own account is not recorded", () => {
    const [v] = judge(
      [person("users/unknown-mentor-account", [span(0, 60)]), person(`users/${STUDENT}`, [span(0, 35)])],
      { mentorGoogleId: null }
    );
    expect(v.ms).toBe(35 * MIN);
  });

  it("agrees with a booking on a first name, and is then sure", () => {
    const [v] = judge([mentorIn(0, 60), person(null, [span(0, 60)], "aziza")], {
      students: [{ ...AZIZA, googleId: null }],
    });
    expect(v).toMatchObject({ via: "invite", certain: true });
  });

  it("measures each student in a group call separately, and logs none of them by itself", () => {
    const student = (id: string): CallStudent => ({ profileId: id, name: `Student ${id}`, googleId: id });
    const result = judge(
      [mentorIn(0, 60), person("users/aa", [span(0, 60)]), person("users/bb", [span(20, 60)])],
      { students: [student("aa"), student("bb"), student("cc")] }
    );
    expect(result).toEqual([
      { profileId: "aa", ms: 60 * MIN, attendance: "ATTENDED", via: "google", certain: false },
      { profileId: "bb", ms: 40 * MIN, attendance: "LATE", via: "google", certain: false },
      { profileId: "cc", ms: 60 * MIN, attendance: "ABSENT", via: "invite", certain: false },
    ]);
  });
});

describe("judgeCall, not booked", () => {
  const unbooked = (people: MeetParticipant[], opts: JudgeOptions = {}) =>
    judge(people, { ...opts, booked: false });

  it("finds a student by their Google account in a call nobody booked, and never calls them late", () => {
    expect(unbooked([mentorIn(0, 60), person(`users/${STUDENT}`, [span(20, 60)])])).toEqual([
      { profileId: "s1", ms: 40 * MIN, attendance: "ATTENDED", via: "google", certain: true },
    ]);
  });

  it("is sure of a whole Freshlog name, Cyrillic or Latin", () => {
    expect(unbooked([mentorIn(0, 60), person(null, [span(0, 60)], "Азиза Каримова")], {
      students: [{ ...AZIZA, googleId: null }],
    })[0]).toMatchObject({ via: "fullname", certain: true });
  });

  it("is sure of the student's email in a guest's name", () => {
    expect(unbooked([mentorIn(0, 60), person(null, [span(0, 60)], "A. K. aziza@gmail.com")], {
      students: [{ ...AZIZA, googleId: null }],
    })[0]).toMatchObject({ via: "email", certain: true });
  });

  it("only guesses from a first name", () => {
    expect(unbooked([mentorIn(0, 60), person(null, [span(0, 60)], "Aziza")], {
      students: [{ ...AZIZA, googleId: null }],
    })[0]).toMatchObject({ via: "name", certain: false });
  });

  it("guesses nobody when two students share the words on the tile", () => {
    const twin: CallStudent = { profileId: "s2", name: "Aziza Karimova", googleId: null };
    expect(
      unbooked([mentorIn(0, 60), person(null, [span(0, 60)], "Aziza Karimova")], {
        students: [{ ...AZIZA, googleId: null }, twin],
      })
    ).toEqual([]);
  });

  it("never reads a known colleague's account by their name", () => {
    expect(
      unbooked([mentorIn(0, 60), person("users/colleague", [span(0, 60)], "Aziza Karimova")], {
        students: [{ ...AZIZA, googleId: null }],
        strangers: ["users/colleague"],
      })
    ).toEqual([]);
  });

  it("takes the mentor's own name on another device as the mentor, not a student", () => {
    const [v] = unbooked(
      [person(null, [span(10, 40)], "Malika Mentor"), person(`users/${STUDENT}`, [span(0, 60)])],
      { mentorGoogleId: null }
    );
    expect(v.ms).toBe(30 * MIN);
  });

  it("says nothing about a call with none of the mentor's students in it", () => {
    expect(unbooked([mentorIn(0, 60), person(null, [span(0, 60)], "Somebody Else")])).toEqual([]);
  });
});

describe("localDay", () => {
  it("keeps the calendar's own date for a late evening meeting", () => {
    expect(localDay("2026-10-13T23:30:00+05:00")?.toISOString()).toBe(
      "2026-10-13T00:00:00.000Z"
    );
    expect(localDay("not a date")).toBeNull();
  });
});
