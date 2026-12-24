import { Unbounded } from "next/font/google";
import type { Metadata } from "next";

import { RecapStory } from "@/components/recap/recap-story";
import { canActAsMentor, ROLES } from "@/lib/constants";
import { requireUser } from "@/lib/dal";
import { readParam, type SearchParams } from "@/lib/filters";
import { recapFor } from "@/lib/recap-data";
import { homeFor } from "@/lib/profile";

export const metadata: Metadata = { title: "Your 2026" };
export const dynamic = "force-dynamic";

/* The recap's own voice, for its big words and figures only. Cyrillic too:
   half the names it sets are written that way. */
const display = Unbounded({ variable: "--font-recap", subsets: ["latin", "cyrillic"], preload: false });

/**
 * "Your 2026 on freshlog". Outside every layout on purpose: it fills the
 * screen, and the shell's bars around it would make it one more page.
 *
 * It shows the signed-in reader their own year and takes no id, so there is no
 * address that opens somebody else's. `?as=mentor` picks the side for a person
 * who is both, and is ignored for anybody who is not a mentor.
 */
export default async function RecapPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const user = await requireUser();
  const asked = readParam(await searchParams, "as");
  const mentors = canActAsMentor(user);
  const side = mentors && (asked === "mentor" || user.role !== ROLES.STUDENT) ? "mentor" : "student";
  const recap = await recapFor(user, side);
  return (
    <div className={display.variable}>
      <RecapStory recap={recap} home={homeFor(user, side === "mentor" ? "mentor" : null)} />
    </div>
  );
}
