import { describe, expect, it, vi } from "vitest";

import { findTools } from "@/lib/mcp/compact";
import { TOOLS } from "@/lib/mcp/tools";
import { platformAdmin } from "@/test/db";
import { contextOf, wordsOf } from "@/test/mcp";

vi.mock("next/cache", () => ({ revalidatePath() {} }));
vi.mock("@/lib/auth", () => ({ auth: async () => null }));

/** What people ask for, in the words they ask in. The tool that does it has to be among the first three. */
const REQUESTS: readonly (readonly [string, string])[] = [
  ["log a session", "log_session"],
  ["I had a meeting with my student and want to log it", "log_session"],
  ["void a session I logged by mistake", "void_session"],
  ["give a student more hours", "grant_hours"],
  ["move hours from one mentor to another", "transfer_hours"],
  ["extend the deadline of a student's hours", "correct_hours"],
  ["set homework for a student", "set_student_task"],
  ["give everyone in the program homework", "set_program_task"],
  ["which students are overdrawn", "list_students"],
  ["who got into university", "list_results"],
  ["which students were admitted", "list_results"],
  ["make somebody an admin of a program", "grant_program_access"],
  ["approve a new sign up", "approve_student"],
  ["archive a student who left", "set_student_archived"],
  ["change a student's email", "set_student_email"],
  ["show me my pay", "get_my_pay"],
  ["how much do we owe mentors", "list_mentor_pay"],
  ["set a mentor's hourly rate", "set_mentor_rate"],
  ["add a SAT score", "update_student_application"],
  ["record a student's IELTS result", "save_result"],
  ["send a student to another program on exchange", "send_student_on_exchange"],
  ["schedule a class", "schedule_class"],
  ["book a practice interview", "book_interview"],
  ["report a bug", "report_bug"],
  ["confirm that my session happened", "answer_session"],
  ["turn off email notifications", "set_notification_settings"],
  ["find a student by name", "search_people"],
  ["set my booking link", "set_my_booking_link"],
  ["add a note about a student", "add_student_note"],
];

async function find(args: Record<string, unknown>) {
  const tool = findTools(TOOLS);
  const result = await tool.run(await contextOf(await platformAdmin()), tool.input.parse(args));
  return { words: wordsOf(result), ...(result.structuredContent as { tools: { name: string }[]; total: number }) };
}

describe("find_tools", () => {
  it.each(REQUESTS)("answers %j with %s", async (query, name) => {
    expect((await find({ query, limit: 3 })).tools.map((tool) => tool.name)).toContain(name);
  });

  it("lists everything for no question, and for one with nothing in it to go by", async () => {
    expect((await find({})).total).toBe(TOOLS.length);
    expect((await find({ query: "what can you do for me" })).total).toBe(TOOLS.length);
  });

  it("finds a word from its start, and not inside another", async () => {
    const names = (await find({ query: "rate", limit: 25 })).tools.map((tool) => tool.name);
    expect(names).toContain("set_mentor_rate");
    expect((await find({ query: "ession" })).total).toBe(0);
  });

  // "Log a lesson", and "add hours to a student".
  it.each(["записать занятие", "o'quvchiga soat qo'shish"])("asks for English instead of guessing at %j", async (query) => {
    const { tools, total, words } = await find({ query });
    expect([tools, total]).toEqual([[], 0]);
    expect(words).toMatch(/Search in English.*sessions/);
  });
});
