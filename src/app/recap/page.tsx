import { Anton, Oswald } from "next/font/google";
import type { Metadata } from "next";

import { RecapStory } from "@/components/recap/recap-story";
import { canActAsMentor, ROLES } from "@/lib/constants";
import { requireUser } from "@/lib/dal";
import { readParam, type SearchParams } from "@/lib/filters";
import { recapFor } from "@/lib/recap-data";
import { homeFor } from "@/lib/profile";

export const metadata: Metadata = { title: "Your 2026" };
export const dynamic = "force-dynamic";

/* The academy site's own headline face. It has no Cyrillic, and half the names
   here are written that way, so Oswald stands in for those letters. The
   stylesheet names both itself: the variable alone puts Arial, which does have
   Cyrillic, between the two. */
const display = Anton({ variable: "--font-recap", weight: "400", subsets: ["latin"], preload: false });
const cyrillic = Oswald({ variable: "--font-recap-cyrillic", weight: "700", subsets: ["cyrillic"], preload: false });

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
    <div className={`${display.variable} ${cyrillic.variable}`}>
      <RecapStory recap={recap} home={homeFor(user, side === "mentor" ? "mentor" : null)} />
    </div>
  );
}
