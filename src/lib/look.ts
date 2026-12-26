/**
 * Two looks of the site on trial (December 2026): www.freshlog.net/a and
 * www.freshlog.net/e.
 *
 * Opening either marks THIS BROWSER TAB and goes Home. The script in layout.tsx
 * reads the mark before the first paint and puts it on <html data-look>; the
 * stylesheets in src/app/looks draw it. Nothing about a page's content depends
 * on it, so there is no server half.
 *
 * The tab and not the browser, so the two can be open side by side, and any
 * new tab is the site as everybody else sees it.
 *
 * When one is chosen, its rules move into the components, and this file, both
 * routes and src/app/looks go.
 */
export function openLook(look: "a" | "e"): Response {
  return new Response(
    `<!DOCTYPE html><html lang="en"><title>freshlog</title><script>try{sessionStorage.setItem("look","${look}")}catch(e){}location.replace("/")</script><noscript><a href="/">freshlog</a></noscript></html>`,
    { headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
}
