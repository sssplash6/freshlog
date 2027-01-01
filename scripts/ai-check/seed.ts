// A made-up school for trying every AI connector feature by talking to an AI (scripts/ai-check/README.md).
// LOCAL ONLY: refuses a database whose file name doesn't say it is for this. Nobody here is real.
import { deflateSync, crc32 } from "node:zlib";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient } from "../../src/generated/prisma/client";

const url = process.env.DATABASE_URL ?? "";
if (!/ai-check[^/]*\.db$/.test(url)) throw new Error("DATABASE_URL must name an ai-check*.db file.");
const db = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url }) });

const DAY = 86_400_000;
/** A Tashkent calendar day, as the app stores one. */
const day = (n: number) => new Date(Math.floor((Date.now() + 5 * 3_600_000) / DAY) * DAY + n * DAY);
/** Tashkent's wall clock in the UTC fields, as interviews and classes store it. */
const wall = (n: number, hh: number) => new Date(day(n).getTime() + hh * 3_600_000);
const ago = (n: number) => new Date(Date.now() - n * DAY);

/** A plain PNG of one colour, big enough for a model to see. */
function png(r: number, g: number, b: number) {
  const n = 160;
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(n, 0);
  head.writeUInt32BE(n, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array.from({ length: n }, () => Buffer.from([r, g, b])))]);
  const pixels = deflateSync(Buffer.concat(Array.from({ length: n }, () => row)));
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", pixels), chunk("IEND", Buffer.alloc(0))]));
}

async function main() {
  const person = (name: string | null, email: string, role: string, more: object = {}) =>
    db.user.create({ data: { name, email, role, status: "ACTIVE", firstSignInAt: ago(60), createdAt: ago(90), ...more } });

  /* ------------------------------------------------------------ staff */
  const timur = await person("Timur Saidov", "timur@school.example", "ADMIN", { platformAdmin: true });
  const lola = await person("Lola Karimova", "lola@school.example", "ADMIN");
  const sherzod = await person("Sherzod Valiev", "sherzod@school.example", "ADMIN");
  const dilnoza = await person("Dilnoza Ergasheva", "dilnoza@school.example", "ADMIN", { isMentor: true });
  const akmal = await person("Akmal Rakhimov", "akmal@school.example", "MENTOR");
  const nilufar = await person("Nilufar Tosheva", "nilufar@school.example", "MENTOR");
  const sarvar = await person("Sarvar Azimov", "sarvar@school.example", "MENTOR");
  const zarina = await person("Zarina Ismoilova", "zarina@school.example", "MENTOR");
  const madina = await person("Madina Hasanova", "madina@school.example", "MENTOR");
  await person("Jasur Umarov", "jasur.u@school.example", "MENTOR", { status: "UNASSIGNED" });
  const kamola = await person("Kamola Nazarova", "kamola@school.example", "MENTOR", { status: "ARCHIVED", archivedAt: ago(20), archivedById: timur.id });

  /* --------------------------------------------------------- programs */
  const program = (name: string, more: object = {}) => db.program.create({ data: { name, ...more } });
  const global = await program("Global Admissions Program", {
    tracksAdmissions: true, schedulesClasses: true, standardMinutes: 600, standardDays: 90, studentResultCategories: "UNIVERSITY,EXAM,RESEARCH", colorIndex: 1,
  });
  const masters = await program("Master's Program", { tracksPayment: true, colorIndex: 2 });
  const imkon = await program("Imkon", { colorIndex: 3 });
  const research = await program("Research Institute", { colorIndex: 4 });
  const flexible = await program("Flexible Program", { hourBank: true, colorIndex: 5 });
  const classes = await program("School Classes", { classHours: true, colorIndex: 6 });
  const camp = await program("Summer Camp 2025", { status: "ARCHIVED", archivedAt: ago(120) });
  await program("Pilot Program");
  const fall = await db.cohort.create({ data: { name: "Fall 2026", programId: global.id } });
  await db.cohort.create({ data: { name: "Spring 2027", programId: global.id } });
  const emerging = await db.programLevel.create({ data: { programId: research.id, name: "Emerging" } });
  await db.programLevel.create({ data: { programId: research.id, name: "Advanced" } });
  const labA = await db.cohort.create({ data: { name: "Lab A", programId: research.id, levelId: emerging.id } });

  for (const p of [global, masters, imkon, research, flexible, classes, camp])
    await db.programStaff.create({ data: { userId: lola.id, programId: p.id, role: "ADMIN", createdById: timur.id } });
  await db.programStaff.create({ data: { userId: sherzod.id, programId: imkon.id, role: "SALES", createdById: timur.id } });
  await db.programStaff.create({ data: { userId: dilnoza.id, programId: masters.id, role: "ADMIN", createdById: timur.id } });

  const pair = (mentorId: string, programId: string, calendlyUrl: string | null = null, more: object = {}) =>
    db.mentorAssignment.create({ data: { mentorId, programId, calendlyUrl, ...more } });
  await pair(akmal.id, global.id, "https://cal.example/akmal/global");
  await pair(akmal.id, masters.id);
  await pair(nilufar.id, global.id, "https://cal.example/nilufar");
  await pair(sarvar.id, masters.id, "https://cal.example/sarvar");
  await pair(sarvar.id, research.id, null, { levelId: emerging.id });
  await pair(zarina.id, flexible.id, "https://cal.example/zarina");
  await pair(madina.id, imkon.id);
  await pair(madina.id, classes.id);
  await pair(kamola.id, global.id);
  await pair(dilnoza.id, global.id);

  /* --------------------------------------------------------- students */
  type Place = [programId: string, more?: object];
  const student = async (name: string | null, places: Place[], more: { user?: object; telegram?: string | null; email?: string } = {}) => {
    const handle = more.email ?? (name ?? "x").toLowerCase().replace(/[^a-z]+/g, ".").replace(/^\.|\.$/g, "");
    const user = await person(name, `${handle}@student.example`, "STUDENT", more.user);
    const profile = await db.studentProfile.create({
      data: {
        userId: user.id, createdById: lola.id, createdAt: ago(80),
        telegramUsername: more.telegram === undefined ? handle.replace(/\./g, "_") : more.telegram,
        enrollments: { create: places.map(([programId, extra]) => ({ programId, createdById: lola.id, createdAt: ago(80), ...extra })) },
      },
    });
    return { user, id: profile.id };
  };
  const inFall: Place = [global.id, { cohortId: fall.id }];
  const malika = await student("Malika Yusupova", [inFall]);
  const dilshod = await student("Dilshod Rahimov", [inFall]);
  const gulnora = await student("Gulnora Saidova", [[global.id]]);
  const sevara = await student("Sevara Abdullaeva", [inFall]);
  const otabek = await student("Otabek Normatov", [[global.id]], { user: { deletionRequestedAt: ago(2) } });
  const jasur = await student("Jasur Kadirov", [inFall]);
  const kamron = await student("Kamron Nabiev", [[global.id], [imkon.id]]);
  await student("Farrukh Olimov", [[imkon.id]]);
  const aziza = await student("Aziza Hamidova", [[imkon.id]]);
  const shahzoda = await student("Shahzoda Mirzaeva", [[flexible.id]]);
  const rustam = await student("Rustam Yoqubov", [[flexible.id]]);
  const laylo = await student("Laylo Ganieva", [[masters.id]]);
  const bekzod = await student("Bekzod Turaev", [[masters.id]]);
  await student("Ravshan Tursunov", [[masters.id]]);
  const nodira = await student("Nodira Sobirova", [[research.id, { levelId: emerging.id, cohortId: labA.id }]]);
  await student("Umida Qosimova", [[global.id]], { user: { status: "PENDING", firstSignInAt: ago(1) } });
  await student("Sardor Mahmudov", [[global.id]], { user: { status: "PENDING", firstSignInAt: ago(3) } });
  await student("Feruza Ismatova", [[global.id]], { user: { firstSignInAt: null } });
  await student("Ulugbek Sharipov", [[global.id]], { user: { status: "ARCHIVED", archivedAt: ago(30), archivedById: lola.id } });
  for (const name of ["Shoira Nematova", "Doniyor Ergashev", "Zuhra Alieva", "Anvar Kholmatov", "Mohira Usmonova"]) await student(name, [inFall]);
  for (const name of ["Islom Juraev", "Nargiza Salimova"]) await student(name, [[masters.id]]);
  for (const name of ["Sanjar Rustamov", "Dildora Akbarova"]) await student(name, [[imkon.id]]);
  // Registered by staff, first sign-in, profile not finished. (Somebody who signed up alone can't connect an AI app until approved.)
  await student("Bobur", [inFall], { email: "bobur", telegram: null, user: { firstSignInAt: null } });

  /* ------------------------------------------------------------ hours */
  const hours = (studentId: string, programId: string, mentorId: string | null, minutes: number, inDays: number, more: object = {}) =>
    db.hourAllocation.create({ data: { studentId, programId, mentorId, minutes, deadline: day(inDays), createdAt: ago(60), ...more } });
  await hours(malika.id, global.id, akmal.id, 600, 45);
  await hours(malika.id, global.id, nilufar.id, 120, 45);
  await hours(dilshod.id, global.id, nilufar.id, 300, 40);
  await hours(gulnora.id, global.id, nilufar.id, 180, 6);
  await hours(sevara.id, global.id, akmal.id, 240, 60);
  await hours(jasur.id, global.id, akmal.id, 60, 30);
  await hours(otabek.id, global.id, nilufar.id, 120, -5);
  await hours(kamron.id, global.id, akmal.id, 300, 50);
  await hours(shahzoda.id, flexible.id, zarina.id, 240, 50);
  await hours(rustam.id, flexible.id, null, 600, 70, { isBank: true });
  await hours(laylo.id, masters.id, sarvar.id, 600, 60, { amountPaid: 500 });
  await hours(bekzod.id, masters.id, akmal.id, 300, 60, { amountPaid: 250 });
  await hours(nodira.id, research.id, sarvar.id, 300, 60);

  /* ------------------------------------------------------- exchange */
  const visit = await db.programExchange.create({
    data: { studentId: aziza.id, fromProgramId: imkon.id, toProgramId: global.id, minutes: 420, deadline: day(50), sentById: lola.id, note: "Needs help with her essays", createdAt: ago(5) },
  });
  await db.studentEnrollment.create({ data: { studentId: aziza.id, programId: global.id, createdById: lola.id, exchangeId: visit.id } });

  /* ------------------------------------------------- plan and tasks */
  const plan = (studentId: string, programId: string, mentorId: string, purpose: string, minuteLimit: number, position: number, more: object = {}) =>
    db.assignment.create({ data: { studentId, programId, mentorId, purpose, minuteLimit, position, createdById: lola.id, dueOn: day(30), ...more } });
  const statement = await plan(malika.id, global.id, akmal.id, "Personal statement", 300, 0, { progress: "IN_PROGRESS" });
  await plan(malika.id, global.id, akmal.id, "Supplemental essays", 240, 1);
  await plan(dilshod.id, global.id, nilufar.id, "Activities list", 120, 0);
  const task = (studentId: string, programId: string, mentorId: string, title: string, inDays: number, percent: number, note: string | null = null) =>
    db.studentTask.create({ data: { studentId, programId, mentorId, title, note, dueOn: day(inDays), percent } });
  await task(malika.id, global.id, akmal.id, "Rewrite the essay introduction", 5, 25, "Start with the robotics story.");
  await task(malika.id, global.id, akmal.id, "Ask two teachers for recommendations", 9, 0);
  await task(dilshod.id, global.id, nilufar.id, "Draft the activities list", 3, 50);
  const mentorTask = (title: string, inDays: number, who: string[]) =>
    db.mentorTask.create({ data: { programId: global.id, title, dueOn: day(inDays), createdById: lola.id, assignees: { create: who.map((mentorId) => ({ mentorId })) } } });
  await mentorTask("Submit December progress reports", 4, [akmal.id, nilufar.id]);
  await mentorTask("Update your booking link", 10, [akmal.id]);

  /* --------------------------------------------------------- sessions */
  const session = (studentId: string, programId: string, mentorId: string, daysAgo: number, minutes: number, more: object = {}) =>
    db.session.create({ data: { studentId, programId, mentorId, minutes, date: day(-daysAgo), createdAt: ago(daysAgo), ...more } });
  await session(malika.id, global.id, akmal.id, 2, 60, { note: "Went over the Common App essay outline.", assignmentId: statement.id });
  await session(malika.id, global.id, akmal.id, 10, 90, { note: "Brainstormed essay topics.", assignmentId: statement.id, studentAnswer: "CONFIRMED", studentAnsweredAt: ago(9), studentRating: 5 });
  await session(malika.id, global.id, akmal.id, 15, 45, { status: "VOIDED", note: "Logged twice by mistake." });
  await session(malika.id, global.id, nilufar.id, 40, 30, { attended: false });
  await session(dilshod.id, global.id, nilufar.id, 4, 60);
  await session(sevara.id, global.id, akmal.id, 6, 75, { studentAnswer: "CONFIRMED", studentAnsweredAt: ago(5), studentRating: 4 });
  await session(jasur.id, global.id, akmal.id, 8, 90);
  await session(shahzoda.id, flexible.id, zarina.id, 12, 60);
  await session(laylo.id, masters.id, sarvar.id, 7, 120);
  await session(bekzod.id, masters.id, akmal.id, 5, 60);
  await session(nodira.id, research.id, sarvar.id, 9, 45);
  await session(kamron.id, global.id, akmal.id, 20, 60);

  const lesson = (studentId: string, startsAt: Date, topic: string) =>
    db.scheduledClass.create({ data: { studentId, programId: global.id, mentorId: akmal.id, startsAt, minutes: 60, topic } });
  await lesson(malika.id, wall(2, 16), "Supplemental essays");
  await lesson(malika.id, wall(-2, 15), "Essay outline");
  await lesson(sevara.id, wall(3, 11), "SAT reading");

  /* -------------------------------------------- applications, results */
  await db.studentApplication.create({ data: { studentId: malika.id, sat: 1420, ielts: 7.5, school: "Westminster Lyceum", gpa: "4.8 of 5", essayStage: "WRITING", updatedById: akmal.id } });
  const university = (name: string, supplementalWords: number) => db.university.create({ data: { name, nameKey: name.toLowerCase(), supplementalWords, createdById: lola.id } });
  const stanford = await university("Stanford University", 750);
  const purdue = await university("Purdue University", 250);
  const nyu = await university("New York University", 250);
  await university("Cornell University", 650);
  await db.studentUniversity.create({ data: { studentId: malika.id, universityId: stanford.id, isPrimary: true, round: "REA", essayStage: "WRITING" } });
  await db.studentUniversity.create({ data: { studentId: malika.id, universityId: purdue.id } });
  await db.studentUniversity.create({ data: { studentId: sevara.id, universityId: nyu.id, isPrimary: true, round: "ED" } });
  await db.studentApScore.create({ data: { studentId: malika.id, subject: "Calculus BC", score: 5, updatedById: akmal.id } });
  await db.studentApScore.create({ data: { studentId: malika.id, subject: "Biology", score: 3, updatedById: akmal.id } });
  const result = (category: string, title: string, more: object) =>
    db.studentResult.create({ data: { studentId: malika.id, programId: global.id, category, title, titleKey: title.toLowerCase(), ...more } });
  await result("RESEARCH", "Water quality in the Chirchiq river", { outcome: "PUBLISHED", createdById: lola.id });
  await result("EXAM", "IELTS", { score: "7.5", byStudent: true, createdById: malika.user.id });
  await db.resultPhoto.create({ data: { studentId: malika.id, bytes: png(20, 150, 60), mimeType: "image/png", uploadedById: lola.id } });

  /* ------------------------------------------- notes, notifications */
  await db.studentNote.create({ data: { studentId: malika.id, programId: global.id, authorId: lola.id, body: "Second instalment is late. Agreed on 15 January." } });
  const note = (userId: string, category: string, type: string, message: string, daysAgo: number) =>
    db.notification.create({ data: { userId, category, type, message, createdAt: ago(daysAgo) } });
  for (const u of [timur, lola, dilnoza]) await note(u.id, "ACCOUNTS", "STUDENT_SIGNUP", "Umida Qosimova signed up and is waiting for approval.", 1);
  await note(akmal.id, "TASKS", "MENTOR_TASK_SET", "Lola Karimova asked you to submit December progress reports.", 1);
  await note(akmal.id, "SESSIONS", "SESSION_CONFIRMED", "Sevara Abdullaeva confirmed your session.", 5);
  await note(malika.user.id, "SESSIONS", "SESSION_LOGGED", "Akmal Rakhimov logged a 1h session with you.", 2);
  await note(malika.user.id, "TASKS", "TASK_SET", "Akmal Rakhimov set you a task: Rewrite the essay introduction.", 3);
  for (const [userId, rgb] of [[akmal.id, [240, 130, 20]], [malika.user.id, [40, 90, 220]]] as const) {
    await db.avatarImage.create({ data: { userId, bytes: png(rgb[0], rgb[1], rgb[2]), mimeType: "image/png" } });
    await db.user.update({ where: { id: userId }, data: { avatarUpdatedAt: ago(10) } });
  }

  /* --------------------------------------------------------- ratings */
  await db.mentorFeedback.create({ data: { studentId: malika.id, mentorId: nilufar.id, rating: 3, comment: "Often starts late.", createdAt: ago(14) } });
  await db.mentorFeedback.create({ data: { studentId: sevara.id, mentorId: akmal.id, rating: 5, comment: "Explains things really clearly.", createdAt: ago(7) } });

  /* ------------------------------------------------------ interviews */
  const slot = (userId: string, startsAt: Date, minutes: number, more: object = {}) =>
    db.interviewSlot.create({ data: { userId, startsAt, minutes, meetingUrl: "https://meet.example/practice", ...more } });
  await slot(sevara.user.id, wall(4, 15), 45);
  await slot(malika.user.id, wall(6, 18), 30);
  await slot(akmal.id, wall(7, 12), 45, { asMentor: true });
  const interview = async (host: string, startsAt: Date, minutes: number, more: object = {}, asMentor = false) => {
    const s = await slot(host, startsAt, minutes, { asMentor });
    return db.peerInterview.create({ data: { slotId: s.id, hostId: host, guestId: malika.user.id, mentorId: asMentor ? host : null, template: "university-admissions", ...more } });
  };
  await interview(jasur.user.id, wall(3, 17), 45);
  const now = new Date(Date.now() + 5 * 3_600_000);
  // These two sit around "now"; run.mjs moves them to the minute each question is asked.
  await interview(sevara.user.id, new Date(now.getTime() - 10 * 60_000), 60, { id: "interview-on-now" });
  const over = await interview(otabek.user.id, new Date(now.getTime() - 70 * 60_000), 60, { id: "interview-just-over", completedAt: new Date(), guestNotes: "Slow down." });
  for (const fromId of [malika.user.id, otabek.user.id])
    await db.interviewFeedback.create({ data: { interviewId: over.id, fromId, summary: "Good practice.", wentWell: "Clear answers.", toImprove: "Give more examples.", submittedAt: new Date() } });
  const past = await interview(akmal.id, wall(-12, 14), 45, { completedAt: ago(12), template: "scholarship" }, true);
  await db.interviewFeedback.create({ data: { interviewId: past.id, fromId: akmal.id, summary: "Confident.", wentWell: "Structure.", toImprove: "Pace.", submittedAt: ago(12) } });

  /* ------------------------------------------------------------- bugs */
  const bug = (reporterId: string, reporterRole: string, title: string, description: string, more: object = {}) =>
    db.bugReport.create({ data: { reporterId, reporterRole, title, description, ...more } });
  await bug(malika.user.id, "STUDENT", "Booking button does nothing", "I press Book on my home page and nothing opens.", {
    pagePath: "/student", image: { create: { bytes: png(200, 30, 40), mimeType: "image/png" } },
  });
  await bug(akmal.id, "MENTOR", "Session form loses my note", "I typed a long note, changed the student, and the note was gone.", { pagePath: "/sessions/new", status: "IN_PROGRESS" });
  await bug(lola.id, "ADMIN", "Export the roster to Excel", "It would help to download the student list.", { kind: "FEATURE" });
  await bug(sevara.user.id, "STUDENT", "Wrong date on my home page", "It showed yesterday.", { status: "FIXED", resolution: "Your home page shows the right day again.", resolvedAt: ago(6), changelogDate: day(-6).toISOString().slice(0, 10), triagedById: timur.id });

  /* -------------------------------------------------------- pay */
  const rate = (mentorId: string, centsPerHour: number, inDays: number, programId: string | null = null) =>
    db.mentorPayRate.create({ data: { mentorId, centsPerHour, effectiveFrom: day(inDays), programId, createdById: timur.id } });
  await rate(akmal.id, 1800, -200);
  await rate(akmal.id, 2000, -26);
  await rate(akmal.id, 2500, -26, masters.id);
  await rate(sarvar.id, 2200, -100);

  /* ---------------------------------------------------- partner */
  const cana = await db.feedbackPartner.create({ data: { slug: "cana", name: "Cana Academy" } });
  for (const email of ["amir@cana.example", "lena@cana.example", "old.student@cana.example"]) await db.partnerStudent.create({ data: { partnerId: cana.id, email } });
  await db.partnerStaff.create({ data: { partnerId: cana.id, email: "director@cana.example" } });
  await db.partnerMentor.create({ data: { partnerId: cana.id, mentorId: akmal.id } });
  const said = (studentEmail: string, rating: number, comment: string, more: object) => db.partnerFeedback.create({ data: { partnerId: cana.id, studentEmail, rating, comment, kind: "MENTOR", ...more } });
  await said("amir@cana.example", 5, "Akmal made physics fun.", { mentorId: akmal.id });
  await said("lena@cana.example", 2, "The third session was too fast.", { kind: "SESSION", sessionNumber: 3, name: "Lena" });

  /* ------------------------------------------------------------ Google */
  const { sealToken } = await import("../../src/lib/google");
  await db.googleConnection.create({ data: { userId: akmal.id, googleEmail: "akmal@school.example", refreshToken: sealToken("made-up"), scope: "calendar meet" } });
  await db.meetDraft.create({ data: { mentorId: akmal.id, studentId: kamron.id, programId: global.id, eventId: "made-up-call", startsAt: ago(1), date: day(-1), minutes: 50 } });
  console.log("seeded", { students: await db.studentProfile.count(), people: await db.user.count(), programs: await db.program.count(), sessions: await db.session.count() });
}

main().finally(() => db.$disconnect());
