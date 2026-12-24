import "server-only";

/**
 * Reads the document an AI app describes itself with (OAuth Client ID Metadata
 * Documents): its `client_id` IS the address of that document.
 *
 * The address comes from whoever opened the consent page, so this is a request
 * a stranger can aim. `clientFrom` (clients.ts) lets through only addresses on
 * a short list of hosts, and that list is what keeps this off our own network;
 * the limits below are for the day one of those hosts misbehaves. A redirect is
 * refused rather than followed, since it would leave the list.
 *
 * In a file of its own so a test can stand in for the network.
 */
const TIMEOUT_MS = 5_000;
const MAX_BYTES = 64 * 1024;

export type FetchedDocument = { body: unknown; maxAgeSeconds: number | null };
export type FetchDocument = (url: string) => Promise<FetchedDocument>;

export const fetchClientDocument: FetchDocument = async (url) => {
  const response = await fetch(url, {
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { Accept: "application/json" },
  });
  if (response.status !== 200) throw new Error(`answered ${response.status}`);
  const type = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json" && !/^application\/[a-z0-9.-]+\+json$/.test(type)) {
    throw new Error(`answered ${type || "no content type"}, not JSON`);
  }
  return {
    body: JSON.parse(await textUpTo(response, MAX_BYTES)),
    maxAgeSeconds: maxAge(response.headers.get("cache-control")),
  };
};

/** The body, given up on as soon as it is too long rather than once it has all arrived. */
async function textUpTo(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new Error(`is over ${limit} bytes`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** How long the sender says it keeps, in seconds: 0 for "don't", null for not said. */
function maxAge(header: string | null): number | null {
  if (!header) return null;
  if (/\bno-(store|cache)\b/i.test(header)) return 0;
  const found = /\bmax-age=(\d+)/i.exec(header);
  return found ? Number(found[1]) : null;
}
