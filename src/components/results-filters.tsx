"use client";

import { useRouter } from "next/navigation";

import { Select } from "@/components/select";
import { TabLinks } from "@/components/ui/segmented";

/**
 * The two questions the Results page is asked: whose results, and which kind.
 *
 * Both are in the URL, so a filtered board is a link somebody can send. The
 * program is a select because a platform admin has a dozen of them; the kind
 * is a row of tabs because there are four and each carries its count. The year
 * of attendance is a third, quieter select — "the 2027 intake" is how a season
 * is talked about, and an Early Decision answer belongs to the year the
 * student starts.
 */
export function ResultsFilters({
  programs,
  program,
  kinds,
  years,
  year,
  hrefFor,
}: {
  /** The reader's programs; the select is left out for somebody with one. */
  programs: { id: string; name: string; archived: boolean }[];
  program: string | null;
  /** "All" first, then each kind in view, with how many students have one. */
  kinds: { href: string; label: string; count: number }[];
  years: number[];
  year: number | null;
  /** The page's URL with one filter changed — built on the server, passed as a table. */
  hrefFor: { program: Record<string, string>; year: Record<string, string> };
}) {
  const router = useRouter();

  return (
    <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
      {programs.length > 1 && (
        <div className="w-full space-y-1.5 sm:w-64">
          <span className="block text-xs font-medium text-muted-fg">Program</span>
          <Select
            // Remounted when the URL changes it, so Back shows the right one.
            key={program ?? "all"}
            name="program"
            ariaLabel="Program"
            defaultValue={program ?? "all"}
            onChange={(value) => router.push(hrefFor.program[value] ?? "/results", { scroll: false })}
            options={[
              { value: "all", label: "All programs" },
              ...programs.map((p) => ({
                value: p.id,
                label: p.name,
                group: p.archived ? "Archived" : undefined,
              })),
            ]}
          />
        </div>
      )}
      {years.length > 0 && (
        <div className="w-full space-y-1.5 sm:w-44">
          <span className="block text-xs font-medium text-muted-fg">Year of attendance</span>
          <Select
            key={year ?? "all"}
            name="year"
            ariaLabel="Year of attendance"
            defaultValue={year != null ? String(year) : "all"}
            onChange={(value) => router.push(hrefFor.year[value] ?? "/results", { scroll: false })}
            options={[
              { value: "all", label: "Any year" },
              ...years.map((y) => ({ value: String(y), label: String(y) })),
            ]}
          />
        </div>
      )}
      <TabLinks label="Kind of result" items={kinds} className="sm:ml-auto" />
    </div>
  );
}
