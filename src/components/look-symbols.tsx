import { cn } from "@/lib/cn";

/**
 * What the two looks on trial draw that today's site does not (lib/look.ts):
 * a filled, coloured symbol for each place in the menu, a person for the
 * account button, and the academy's shield beside the name.
 *
 * Everything here carries `look-on`, which is hidden until a tab opens a look,
 * and nothing here is ever read out: the word beside it already says it.
 */

/** Longest prefix wins, as in `NavIcon`. Anything else is a program. */
const PLACES: [string, keyof typeof DRAWN][] = [
  ["/student/interviews", "interviews"],
  ["/mentor/interviews", "interviews"],
  ["/interviews", "interviews"],
  ["/student/book", "book"],
  ["/student/feedback", "feedback"],
  ["/feedback", "feedback"],
  ["/student/results", "results"],
  ["/results", "results"],
  ["/student", "home"],
  ["/admin", "home"],
  ["/mentor", "home"],
  ["/students", "students"],
  ["/mentors", "mentors"],
  ["/sessions", "sessions"],
  ["/classes", "classes"],
  ["/analytics", "analytics"],
  ["/notifications", "notifications"],
  ["/settings", "settings"],
];

const DRAWN = {
  home: (
    <>
      <path d="M10.5 3.2a2.3 2.3 0 0 1 3 0l7.3 6.2c.5.4.8 1 .8 1.7v7.7a2.7 2.7 0 0 1-2.7 2.7H5.1a2.7 2.7 0 0 1-2.7-2.7v-7.7c0-.7.3-1.3.8-1.7z" />
      <path fill="#fff" d="M9.3 21.5v-5.3c0-.9.7-1.6 1.6-1.6h2.2c.9 0 1.6.7 1.6 1.6v5.3z" />
    </>
  ),
  book: (
    <>
      <path d="M7 2.2c.7 0 1.2.5 1.2 1.2v.4h7.6v-.4a1.2 1.2 0 0 1 2.4 0v.5a4 4 0 0 1 3.4 4v9.6a4 4 0 0 1-4 4H6.4a4 4 0 0 1-4-4V7.9a4 4 0 0 1 3.4-4v-.5c0-.7.5-1.2 1.2-1.2z" />
      <path fill="#fff" d="M4.5 9.5h15v7.7c0 1.2-1 2.2-2.2 2.2H6.7a2.2 2.2 0 0 1-2.2-2.2z" />
      <circle cx="8.3" cy="12.7" r="1.25" />
      <circle cx="12" cy="12.7" r="1.25" />
      <circle cx="15.7" cy="12.7" r="1.25" />
      <circle cx="8.3" cy="16.3" r="1.25" />
      <circle cx="12" cy="16.3" r="1.25" />
    </>
  ),
  interviews: (
    <>
      <g opacity=".55">
      <circle cx="16.3" cy="8.3" r="3.5" />
      <path d="M15 13.3c4.3-.7 8 1.7 8 5.6 0 .9-.7 1.5-1.5 1.5H15z" />
      </g>
      <circle cx="8.8" cy="7.7" r="4" />
      <path d="M1.2 19.3c0-4 3.3-6.4 7.6-6.4s7.6 2.4 7.6 6.4c0 .9-.7 1.6-1.6 1.6h-12c-.9 0-1.6-.7-1.6-1.6z" />
    </>
  ),
  programs: (
    <>
      <path opacity=".5" d="M4.7 15.3 12 19l7.3-3.7 2.1 1.1a.9.9 0 0 1 0 1.6l-9 4.7a.9.9 0 0 1-.8 0l-9-4.7a.9.9 0 0 1 0-1.6z" />
      <path opacity=".75" d="M4.7 10.5 12 14.2l7.3-3.7 2.1 1.1a.9.9 0 0 1 0 1.6l-9 4.7a.9.9 0 0 1-.8 0l-9-4.7a.9.9 0 0 1 0-1.6z" />
      <path d="M11.6 1.5a.9.9 0 0 1 .8 0l9 4.7a.9.9 0 0 1 0 1.6l-9 4.7a.9.9 0 0 1-.8 0l-9-4.7a.9.9 0 0 1 0-1.6z" />
    </>
  ),
  sessions: (
    <>
      <path d="M12 2.9c5.5 0 9.8 3.6 9.8 8.2s-4.3 8.2-9.8 8.2c-1 0-1.9-.1-2.8-.3l-3.9 2.1c-.8.4-1.7-.3-1.5-1.2l.7-3.1c-1.4-1.5-2.3-3.5-2.3-5.7 0-4.6 4.3-8.2 9.8-8.2z" />
      <circle fill="#fff" cx="7.7" cy="11.1" r="1.35" />
      <circle fill="#fff" cx="12" cy="11.1" r="1.35" />
      <circle fill="#fff" cx="16.3" cy="11.1" r="1.35" />
    </>
  ),
  feedback: (
    <>
      <path stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" d="m12 3.1 2.7 5.6 6.2.8-4.5 4.3 1.1 6.1L12 17l-5.5 2.9 1.1-6.1-4.5-4.3 6.2-.8z" />
    </>
  ),
  analytics: (
    <>
      <rect x="2.8" y="12.2" width="4.8" height="9" rx="1.5" />
      <rect x="9.6" y="7.4" width="4.8" height="13.8" rx="1.5" />
      <rect x="16.4" y="2.8" width="4.8" height="18.4" rx="1.5" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="6.2" fill="none" stroke="currentColor" strokeWidth="5" />
      <circle cx="12" cy="12" r="9.7" fill="none" stroke="currentColor" strokeWidth="3" strokeDasharray="4.1 3.518" transform="rotate(-12 12 12)" />
    </>
  ),
  students: (
    <>
      <path d="M12 3.7 22.7 8.6 12 13.5 1.3 8.6z" />
      <path d="m5.7 12.5 6.3 2.9 6.3-2.9v4c0 1.7-2.8 3.2-6.3 3.2s-6.3-1.5-6.3-3.2z" />
      <rect x="20.7" y="8.9" width="1.7" height="7" rx=".85" />
    </>
  ),
  mentors: (
    <>
      <circle cx="12" cy="7.4" r="4.7" />
      <path d="M2.9 20.1c0-4.4 4-7.2 9.1-7.2s9.1 2.8 9.1 7.2c0 .9-.7 1.6-1.6 1.6h-15c-.9 0-1.6-.7-1.6-1.6z" />
    </>
  ),
  classes: (
    <>
      <path d="M7.2 21.4 9.4 16M16.8 21.4 14.6 16" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
      <rect x="1.9" y="2.8" width="20.2" height="14.2" rx="2.8" />
      <path fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" d="M6 7.7h7.2M6 11.9h11.6" />
    </>
  ),
  results: (
    <>
      <path d="M2.3 7.5c-.2-1.1 1-1.9 1.9-1.2l3.6 2.6 2.9-5.3a1.5 1.5 0 0 1 2.6 0l2.9 5.3 3.6-2.6c.9-.7 2.1.1 1.9 1.2l-1.5 8.2H3.8z" />
      <rect x="3.9" y="17.6" width="16.2" height="3.5" rx="1.7" />
    </>
  ),
  notifications: (
    <>
      <path d="M12 2.3c3.9 0 6.7 3 6.7 6.9 0 3.2.7 4.7 1.7 6 .8 1.1.1 2.7-1.3 2.7H4.9c-1.4 0-2.1-1.6-1.3-2.7 1-1.3 1.7-2.8 1.7-6 0-3.9 2.8-6.9 6.7-6.9z" />
      <path d="M9.1 19.7h5.8a2.9 2.9 0 0 1-5.8 0z" />
    </>
  ),
};

/** Which place an address belongs to. `data-place` picks its colour in looks.css. */
export function placeOf(href: string): keyof typeof DRAWN {
  const path = href.split("?")[0];
  return (
    PLACES.filter(([prefix]) => path === prefix || path.startsWith(`${prefix}/`)).sort(
      (a, b) => b[0].length - a[0].length
    )[0]?.[1] ?? "programs"
  );
}

export function PlaceSymbol({
  place,
  className,
}: {
  place: keyof typeof DRAWN;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={cn("look-on symbol", className)}
    >
      {DRAWN[place]}
    </svg>
  );
}

export function Shield() {
  return (
    <svg
      viewBox="0 0 159.69 175.35"
      fill="currentColor"
      aria-hidden="true"
      className="look-on shield"
    >
      <path d="m159.69,15.79v-3.31l-3.05-1.26-3.06-1.26c-7.24-2.99-28.91-9.95-73.72-9.95S13.36,6.96,6.14,9.95l-3.05,1.26L.03,12.48v54.46c-.11,2.32-.44,17.52,8.53,37.66,4.16,9.35,9.75,18.43,16.62,26.98,2.01,2.5,4.15,4.98,6.35,7.37,11.59,12.55,26.19,23.9,43.41,33.75l2.31,1.32,2.31,1.32,2.38-1.2,2.38-1.2c.95-.48,23.46-12,43.83-33.98,2.18-2.36,4.33-4.85,6.38-7.41,6.84-8.52,12.43-17.59,16.61-26.95,8.89-19.96,8.64-35.36,8.54-37.62V15.79Zm-13.06,86.81c-4,8.97-9.37,17.68-15.95,25.87-1.98,2.47-4.05,4.87-6.15,7.14-19.77,21.34-41.52,32.47-42.44,32.93l-2.38,1.2-2.31-1.32c-16.78-9.6-30.99-20.64-42.23-32.81-2.13-2.31-4.19-4.7-6.13-7.11-6.6-8.22-11.97-16.94-15.96-25.9-8.82-19.82-8.15-34.62-8.1-35.52V15.78l3.05-1.26c6.95-2.88,27.86-9.58,71.83-9.58s64.86,6.7,71.83,9.58l3.06,1.26v51.31c.06,1.27.54,16.08-8.11,35.5Z" />
      <path d="m149.8,67.22V19.09c-6.41-2.65-26.65-9.2-69.94-9.2S16.32,16.44,9.93,19.09v48.29c-.02.12-.56,10.16,4.36,24.71l18.6-10.74v-22.47l13.52-7.82v22.49l19.76-11.4v-22.49l13.55-7.82v132.2s.1.05.15.08c0,0,21.65-10.94,41.04-31.88,2.08-2.25,4.06-4.54,5.92-6.87,6.33-7.88,11.45-16.19,15.29-24.79,1.3-2.91,2.38-5.71,3.28-8.35,4.97-14.62,4.43-24.73,4.42-24.84v-.17Zm-36.78,6.32l-4.28-2.47-3.85-2.22-8.13-4.69v-3.69l16.26-9.39v22.47Z" />
    </svg>
  );
}
