import {
  apdashJson,
  apdashRefusal,
  parseApdashSession,
  receiveApdashSession,
} from "@/lib/apdash-import";

// Every answer is about this moment's ledger: never cached.
export const dynamic = "force-dynamic";

/**
 * A consultation logged in the Admissions Program dashboard, sent here to be
 * logged once in the mentor's name (lib/apdash-import.ts). Server to server,
 * on APDASH_API_SECRET — not a signed-in route, and not the app's /api/v1.
 */
export async function POST(request: Request) {
  const refused = apdashRefusal(request);
  if (refused) return refused;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apdashJson({ error: "Send a JSON body." }, 400);
  }
  const parsed = parseApdashSession(body);
  if (!parsed.ok) return apdashJson({ error: parsed.error }, 400);

  const outcome = await receiveApdashSession(parsed.value);
  return apdashJson(outcome.body, outcome.status);
}
