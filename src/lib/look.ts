/**
 * The new version of the site (look "e") beside the old one, since
 * 27 December 2026.
 *
 * Everybody is offered it once (components/look-offer.tsx) and can switch
 * either way from the account menu (components/look-switch.tsx). The choice is
 * kept in this browser, like Theme and Density. The script in layout.tsx reads
 * it before the first paint and puts it on <html data-look>; the stylesheets in
 * src/app/looks draw it. Nothing about a page's content depends on it, so there
 * is no server half.
 *
 * www.freshlog.net/a and www.freshlog.net/e still open a look for ONE TAB
 * only. That mark wins over the browser's choice, so a switch clears it.
 *
 * When the old version goes, the new one's rules move into the components, and
 * this file, both components, both routes and src/app/looks go.
 */
export function openLook(look: "a" | "e"): Response {
  return new Response(
    `<!DOCTYPE html><html lang="en"><title>freshlog</title><script>try{sessionStorage.setItem("look","${look}")}catch(e){}location.replace("/")</script><noscript><a href="/">freshlog</a></noscript></html>`,
    { headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
}

const OFFER = "look-offer";

/** Has this browser yet to answer the offer? Never while a look is on. */
export function offerDue(): boolean {
  try {
    return !document.documentElement.dataset.look && !localStorage.getItem(OFFER);
  } catch {
    // Blocked site data: an answer could not be kept, so it would ask forever.
    return false;
  }
}

/** Answered, whatever the answer was: this browser is not asked again. */
export function offerAnswered() {
  try {
    localStorage.setItem(OFFER, "seen");
  } catch {}
}

/**
 * Tell the server which version this person has open, for the count in
 * Settings, Platform. Once a day from each browser, and again after a switch.
 */
export async function noteLook(userId: string) {
  const { look } = document.documentElement.dataset;
  if (document.hidden || look === "a") return;
  const body = look === "e" ? "new" : "old";
  const note = `${userId} ${body} ${new Date().toDateString()}`;
  try {
    if (localStorage.getItem("look-noted") === note) return;
    const { status } = await fetch("/api/look", { method: "POST", body });
    // Not `ok`: signed out, the request ends at the sign-in page, which is a 200.
    if (status === 204) localStorage.setItem("look-noted", note);
  } catch {
    // Offline, or blocked site data: a count can miss one.
  }
}

/**
 * Move this browser to the new version or back to the old one. The page loads
 * again because a few things read the look once, when they start.
 */
export function switchLook(to: "new" | "old") {
  offerAnswered();
  try {
    sessionStorage.removeItem("look");
    if (to === "new") localStorage.setItem("look", "e");
    else localStorage.removeItem("look");
    location.reload();
  } catch {
    // Blocked site data: this page still changes, and it is not kept.
    if (to === "new") document.documentElement.dataset.look = "e";
    else delete document.documentElement.dataset.look;
  }
}
