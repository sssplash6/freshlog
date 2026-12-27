import { openLook } from "@/lib/look";

// The same page for everybody, signed in or not: it only marks the tab.
export const dynamic = "force-static";

export function GET() {
  return openLook("a");
}
