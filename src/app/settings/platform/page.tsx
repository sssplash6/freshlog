import { notFound } from "next/navigation";

import { AiAccessSwitch } from "@/components/forms/ai-access";
import { GrantsEditor, type GrantRow } from "@/components/forms/grants-editor";
import { MentorAccessRules } from "@/components/forms/mentor-access";
import { PersonCell } from "@/components/person-chip";
import { ProgramChip } from "@/components/program-chip";
import { EmptyState } from "@/components/ui/empty-state";
import { FactList } from "@/components/ui/fact-list";
import { PageTitle, Section } from "@/components/ui/section";
import { Table, Td, Tr, type Column } from "@/components/ui/table";
import { ALLOWED_MENTOR_DOMAIN } from "../../../../config/app-config";
import { canActAsMentor, isArchived, ROLES } from "@/lib/constants";
import { requireUser } from "@/lib/dal";
import { emailConfigured } from "@/lib/email/send";
import { formatDate } from "@/lib/format";
import { mcpEnabled } from "@/lib/mcp/config";
import { MENTOR_ACCESS } from "@/lib/mentor-access";
import { accessRules } from "@/lib/mentor-rules";
import { prisma } from "@/lib/prisma";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Platform settings" };

/**
 * Who administers what, and the handful of facts about this deployment.
 *
 * This page is the reason the grants model exists. Admins were a list in
 * `config/app-config.ts`, seeded on every boot — so there was no way to remove
 * one that survived the next deploy, and no way to give somebody a single
 * program at all. The owner asked for per-program admins; this is where they
 * are made.
 *
 * It is the ONLY write surface for a grant (§8.4). The program's own settings
 * page shows the same rows read-only with a link back here, and the seed is
 * down to the one bootstrap account, so there is exactly one answer to "how
 * did this person get access".
 */
/** "Admin" for "ADMIN" — a level as the editor names it. */
function levelName(role: string): string {
  return role.charAt(0) + role.slice(1).toLowerCase();
}

/**
 * The phone's line under a name: what the grid's columns say across a row,
 * as one sentence. Only the programs they hold — the "—" cells were the
 * length of the old layout and said nothing.
 */
function accessSummary(
  row: GrantRow,
  programs: { id: string; name: string }[]
): string {
  if (row.platformAdmin) return "Platform admin · all programs";
  const held = programs
    .filter((p) => row.grants[p.id])
    .map((p) => `${levelName(row.grants[p.id])}, ${p.name}`);
  return held.length > 0 ? held.join(" · ") : "No program access";
}

export default async function PlatformPage() {
  const me = await requireUser();
  // Not a redirect: somebody who is not a platform admin has no business
  // knowing this address resolves.
  if (!me.platformAdmin) notFound();

  const [programs, people, lastDigest, rules, looks] = await Promise.all([
    prisma.program.findMany({ orderBy: { name: "asc" } }),
    // Everyone who could plausibly be given access: staff, mentors, and
    // anybody already holding a grant. Students are not offered — a grant is
    // about administering the school, and the list is short enough to read.
    prisma.user.findMany({
      where: {
        OR: [
          { role: { not: ROLES.STUDENT } },
          { isMentor: true },
          { staffGrants: { some: {} } },
        ],
      },
      include: { staffGrants: { select: { programId: true, role: true } } },
      orderBy: [{ name: "asc" }, { email: "asc" }],
    }),
    prisma.user.aggregate({ _max: { digestSentAt: true } }),
    accessRules(),
    // Everybody who opened the website in the last 7 days, by the version they
    // opened last (lib/look.ts).
    prisma.user.groupBy({
      by: ["look"],
      where: { lookAt: { gte: new Date(new Date().getTime() - 7 * 86_400_000) } },
      _count: true,
    }),
  ]);
  const active = looks.reduce((n, l) => n + l._count, 0);
  const onNew = looks.find((l) => l.look === "new")?._count ?? 0;

  const rows: GrantRow[] = people.map((p) => ({
    userId: p.id,
    name: p.name,
    email: p.email,
    avatarUpdatedAt: p.avatarUpdatedAt,
    platformAdmin: p.platformAdmin,
    grants: Object.fromEntries(p.staffGrants.map((g) => [g.programId, g.role])),
  }));
  const mentors = people.filter((p) => canActAsMentor(p) && !isArchived(p));
  const team = people.filter((p) => !isArchived(p));
  const limited = mentors.filter((p) => p.mentorAccess !== MENTOR_ACCESS.GENERAL).length;
  // Somebody with nothing is still listed, because giving them something is
  // exactly what this page is for.
  const withAccess = rows.filter(
    (r) => r.platformAdmin || Object.keys(r.grants).length > 0
  );

  // THREE columns, however many programs the school runs: who, what they hold,
  // the pencil. One column per program was seven at five programs, mostly "—",
  // and grew sideways with every program the school opened.
  const columns: Column[] = [
    { label: "Person" },
    { label: "Programs" },
    { label: "", align: "right" as const },
  ];

  return (
    // Full width: a grid with a column per program is a table page, and grows a
    // column with every program the school opens.
    <div className="space-y-4">
      <PageTitle
        title="Platform"
        subtitle="Who administers which program, and how this deployment is set up."
      />

      <Section
        eyebrow={`${withAccess.length} of ${rows.length} people have access. Each admin manages only the programs listed.`}
        title="Program access"
      >
        {rows.length === 0 ? (
          <EmptyState framed={false} title="Nobody to grant yet">
            Register a mentor or a staff account first.
          </EmptyState>
        ) : (
          <Table framed={false} columns={columns}>
            {rows.map((row) => (
              // On a phone a person is ONE row — who, what they hold, the
              // pencil — instead of a card with a stacked line per program,
              // every one of them "—". With a dozen mentors that was a
              // 4,400px scroll to read what fits in a sentence each.
              <Tr
                key={row.userId}
                className="max-sm:flex max-sm:items-center max-sm:gap-2"
              >
                <Td className="max-sm:min-w-0 max-sm:flex-1">
                  <PersonCell
                    person={{
                      id: row.userId,
                      name: row.name,
                      email: row.email,
                      avatarUpdatedAt: row.avatarUpdatedAt,
                    }}
                    secondary={
                      <>
                        <span className="sm:hidden">{accessSummary(row, programs)}</span>
                        <span className="max-sm:hidden">{row.email}</span>
                      </>
                    }
                  >
                    {/* Muted words, not ✓ chips: a role is a fact about the
                        account, and a ticked pill beside a name reads as a
                        state somebody has to check — the same call the
                        mentors roster makes for "Admin". */}
                    {row.platformAdmin && (
                      <span className="shrink-0 text-xs font-normal text-muted-fg">
                        Platform admin
                      </span>
                    )}
                  </PersonCell>
                </Td>
                <Td className="max-sm:hidden">
                  {row.platformAdmin ? (
                    // Not a grant, and shown differently on purpose: the
                    // platform flag covers programs that do not exist yet.
                    <span className="text-muted-fg">All programs, including new ones</span>
                  ) : programs.some((p) => row.grants[p.id]) ? (
                    <span className="flex flex-col gap-y-1">
                      {programs
                        .filter((p) => row.grants[p.id])
                        .map((p) => (
                          <span key={p.id} className="flex min-w-0 items-center gap-2">
                            <ProgramChip program={p} />
                            <span className="shrink-0 text-xs text-muted-fg">
                              {levelName(row.grants[p.id])}
                            </span>
                          </span>
                        ))}
                    </span>
                  ) : (
                    <span className="text-muted-fg">—</span>
                  )}
                </Td>
                <Td align="right" className="max-sm:shrink-0">
                  <GrantsEditor
                    row={row}
                    programs={programs.map((p) => ({ id: p.id, name: p.name }))}
                  />
                </Td>
              </Tr>
            ))}
          </Table>
        )}
      </Section>

      <Section
        eyebrow="Applies to every mentor of that kind. Which kind a mentor is, you set on their own page."
        title="Mentor access"
      >
        <MentorAccessRules
          rules={rules}
          counts={{ GENERAL: mentors.length - limited, LIMITED: limited }}
        />
      </Section>

      {/* Only where the connector is on (MCP_ENABLED): a switch that did nothing would read as broken. */}
      {mcpEnabled() && (
        <Section
          eyebrow={`On for ${team.filter((p) => p.aiAccess).length} of ${team.length}. Off for everybody until you turn it on. Turning it off disconnects their apps at once.`}
          title="Claude and ChatGPT"
        >
          <ul className="divide-y divide-line">
            {team.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-3 px-4 py-2.5 sm:px-5">
                <PersonCell person={p} />
                <AiAccessSwitch userId={p.id} name={p.name ?? p.email} on={p.aiAccess} />
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section eyebrow="Read-only" title="Organisation">
        <div className="px-4 py-2 sm:px-5">
          <FactList
            items={[
              {
                label: "Mentor sign-up domain",
                value: `@${ALLOWED_MENTOR_DOMAIN}`,
              },
              {
                label: "Programs",
                value: `${programs.length} · ${programs.map((p) => p.name).join(", ")}`,
              },
              {
                label: "Email",
                value: emailConfigured()
                  ? "Live — messages are sent"
                  : "Dry run — nothing leaves the server",
              },
              {
                label: "Last weekly summary",
                value: lastDigest._max.digestSentAt
                  ? formatDate(lastDigest._max.digestSentAt)
                  : "Never sent",
              },
              {
                label: "On the new version",
                value: `${onNew} of ${active} people who opened the website in the last 7 days`,
              },
            ]}
          />
        </div>
      </Section>
    </div>
  );
}
