/**
 * The two kinds of mentor, and what each may do.
 *
 * GENERAL is what every mentor had before 24 December 2026: everybody enrolled
 * in a program they work in is theirs to open and to log hours with. LIMITED
 * reaches only the students they are linked to: time an admin allocated them,
 * a session they held, or a task on their agenda.
 *
 * What each kind allows is the platform admins' to change (Settings > Platform),
 * one row per level in `MentorAccessRule`. A level nobody has changed has no
 * row and is `DEFAULT_RULES`.
 *
 * It narrows the MENTOR half of a person only. A grant is a different right,
 * and an admin who also mentors administers their programs whatever this says.
 *
 * No server imports: the forms read the words, `mentor-rules.ts` the database.
 */
export const MENTOR_ACCESS = { GENERAL: "GENERAL", LIMITED: "LIMITED" } as const;
export type MentorAccess = (typeof MENTOR_ACCESS)[keyof typeof MENTOR_ACCESS];

export function isMentorAccess(value: unknown): value is MentorAccess {
  return value === MENTOR_ACCESS.GENERAL || value === MENTOR_ACCESS.LIMITED;
}

export const ACCESS_LEVELS: readonly { value: MentorAccess; label: string }[] = [
  { value: MENTOR_ACCESS.GENERAL, label: "General access" },
  { value: MENTOR_ACCESS.LIMITED, label: "Limited access" },
];

/** What a level can switch, with the words for on and for off. */
export const ABILITIES = [
  {
    key: "programStudents",
    label: "See every student in their programs",
    on: "Sees every student in the programs they work in, and can log hours with any of them.",
    off: "Sees only students linked to them: time allocated to them, a session together, or an agenda task.",
  },
  {
    key: "applications",
    label: "Open university applications",
    on: "Reads and updates the university applications of the students they see.",
    off: "Does not see university applications.",
  },
  {
    key: "studentTasks",
    label: "Set students tasks",
    on: "Can set tasks for the students they see.",
    off: "Cannot set new tasks for students.",
  },
  {
    key: "exchanges",
    label: "Send students on exchange",
    on: "Can send the students they see to another program on exchange.",
    off: "Cannot send students on exchange.",
  },
] as const;

export type Ability = (typeof ABILITIES)[number]["key"];
export type AccessRules = Record<Ability, boolean>;
export type RulesByLevel = Record<MentorAccess, AccessRules>;

export function isAbility(value: unknown): value is Ability {
  return ABILITIES.some((a) => a.key === value);
}

export const DEFAULT_RULES: RulesByLevel = {
  GENERAL: { programStudents: true, applications: true, studentTasks: true, exchanges: true },
  LIMITED: { programStudents: false, applications: true, studentTasks: true, exchanges: true },
};
