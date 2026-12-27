// Loaded into the app with --require: stands in for the outside services some features ask, so nothing leaves this
// machine. Google, FreshWeek (payroll) and the Admissions Program app each get a made-up answer.
const real = globalThis.fetch;
const day = (n) => new Date(Date.now() + 5 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
globalThis.fetch = async function (input, init) {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (url.hostname.endsWith("googleapis.com")) return json({});
  if (url.hostname === "freshweek.example") {
    const s = (id, n, minutes, centsPerHour, student, program, status) =>
      ({ id, date: day(n), minutes, centsPerHour, student, program, noShow: false, extra: false, disputed: false, status });
    return json({ state: "ok", data: {
      generatedAt: new Date().toISOString(), today: day(0), startsOn: "2026-12-01", rates: [{ effectiveFrom: "2026-12-01", centsPerHour: 2000 }],
      sessions: [s("a", -20, 60, 2000, "Kamron Nabiev", "Global Admissions Program", "paid"), s("b", -2, 90, 2000, "Malika Yusupova", "Global Admissions Program", "open")],
      next: { salary: 30, minutes: 90 } } });
  }
  if (url.hostname === "admissions.example") {
    if (url.pathname.endsWith("/people")) return json({ version: 1, people: [] });
    return json({ version: 1, from: url.searchParams.get("from"), to: url.searchParams.get("to"), generatedAt: new Date().toISOString(), programs: [{
      id: "cohort-7", name: "Winter Admissions Cohort 7", status: "active", month: "December", year: 2026, timezone: "Asia/Tashkent", weekCount: 8, studentCount: 24,
      mentors: [{ email: "guest@admissions.example", name: "Guest Lecturer" }],
      entries: [{ id: "e1", date: day(-3), kind: "lecture", mentor: { email: "guest@admissions.example", name: "Guest Lecturer" }, minutes: 95, loggedSessionId: null }] }] });
  }
  if (!["localhost", "127.0.0.1"].includes(url.hostname)) throw new Error("ai-check: no outside calls (" + url.hostname + ")");
  return real.call(this, input, init);
};
