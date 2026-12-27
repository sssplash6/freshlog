import { cn } from "@/lib/cn";

/**
 * What the two looks on trial draw that today's site does not (lib/look.ts):
 * a filled, coloured symbol for each place in the menu, the filled drawing
 * behind the site's own line icons (`Svg` in icons.tsx), and the academy's
 * shield beside the name.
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

const CROWN = (
  <>
    <path d="M2.3 7.5c-.2-1.1 1-1.9 1.9-1.2l3.6 2.6 2.9-5.3a1.5 1.5 0 0 1 2.6 0l2.9 5.3 3.6-2.6c.9-.7 2.1.1 1.9 1.2l-1.5 8.2H3.8z" />
    <rect x="3.9" y="17.6" width="16.2" height="3.5" rx="1.7" />
  </>
);

/** A white line drawn over a coloured disc. */
const MARK = {
  fill: "none",
  stroke: "#fff",
  strokeWidth: 2.4,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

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
  results: CROWN,
  notifications: (
    <>
      <path d="M12 2.3c3.9 0 6.7 3 6.7 6.9 0 3.2.7 4.7 1.7 6 .8 1.1.1 2.7-1.3 2.7H4.9c-1.4 0-2.1-1.6-1.3-2.7 1-1.3 1.7-2.8 1.7-6 0-3.9 2.8-6.9 6.7-6.9z" />
      <path d="M9.1 19.7h5.8a2.9 2.9 0 0 1-5.8 0z" />
    </>
  ),

  // Not places: the site's other icons, in the same hand.
  crown: CROWN,
  sparkles: (
    <>
      <path d="M9.3 3.1c.4-1 1.8-1 2.2 0l1.3 3.6c.2.6.7 1 1.2 1.2l3.6 1.3c1 .4 1 1.8 0 2.2L14 12.7c-.6.2-1 .7-1.2 1.2l-1.3 3.6c-.4 1-1.8 1-2.2 0L8 13.9c-.2-.6-.7-1-1.2-1.2l-3.6-1.3c-1-.4-1-1.8 0-2.2l3.6-1.3c.6-.2 1-.7 1.2-1.2z" />
      <path d="M17.6 15.1c.3-.7 1.3-.7 1.6 0l.6 1.6c.1.2.3.4.5.5l1.6.6c.7.3.7 1.3 0 1.6l-1.6.6c-.2.1-.4.3-.5.5l-.6 1.6c-.3.7-1.3.7-1.6 0l-.6-1.6c-.1-.2-.3-.4-.5-.5l-1.6-.6c-.7-.3-.7-1.3 0-1.6l1.6-.6c.2-.1.4-.3.5-.5z" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="5.3" />
      <path fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" d="M12 1.9v1.7M12 20.4v1.7M1.9 12h1.7M20.4 12h1.7M4.9 4.9l1.2 1.2M17.9 17.9l1.2 1.2M4.9 19.1l1.2-1.2M17.9 6.1l1.2-1.2" />
    </>
  ),
  moon: (
    <path d="M20.9 14.6c.5-.2 1 .3.8.8A10 10 0 1 1 8.6 2.3c.5-.2 1 .3.8.8a8.6 8.6 0 0 0 11.5 11.5z" />
  ),
  alert: (
    <>
      <circle cx="12" cy="12" r="9.8" />
      <path {...MARK} d="M12 7v5.6" />
      <circle fill="#fff" cx="12" cy="16.7" r="1.45" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9.8" />
      <circle fill="#fff" cx="12" cy="7.4" r="1.45" />
      <path {...MARK} d="M12 11.5v5.4" />
    </>
  ),
  done: (
    <>
      <circle cx="12" cy="12" r="9.8" />
      <path {...MARK} d="m7.7 12.4 2.9 2.9 5.7-6.2" />
    </>
  ),
  signout: (
    <>
      <path opacity=".5" d="M5.5 2.7h6a2.7 2.7 0 0 1 2.7 2.7v13.2a2.7 2.7 0 0 1-2.7 2.7h-6a2.7 2.7 0 0 1-2.7-2.7V5.4a2.7 2.7 0 0 1 2.7-2.7z" />
      <path fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" d="M9.4 12h11.3M16.8 7.9l4.1 4.1-4.1 4.1" />
    </>
  ),
  telegram: (
    <>
      <path d="M20.3 1.9 2.9 8c-1.1.4-1.2 1.9-.1 2.4l6.5 3.1c.5.2.9.6 1.1 1.1l3.1 6.5c.5 1.1 2 1 2.4-.1L22 3.6c.4-1.1-.6-2.1-1.7-1.7z" />
      <path {...MARK} strokeWidth="1.9" d="m10.7 13.3 4.4-4.4" />
    </>
  ),
  folder: (
    <>
      <path opacity=".6" d="M2.2 6.4a2.7 2.7 0 0 1 2.7-2.7h3.5c.8 0 1.5.3 2 .9l1 1.1h7.7a2.7 2.7 0 0 1 2.7 2.7v3H2.2z" />
      <path d="M2.2 10.4c0-.7.6-1.3 1.3-1.3h17c.7 0 1.3.6 1.3 1.3v7.2a2.7 2.7 0 0 1-2.7 2.7H4.9a2.7 2.7 0 0 1-2.7-2.7z" />
    </>
  ),
  inbox: (
    <>
      <path d="M6.4 3.4h11.2c1 0 1.9.6 2.3 1.5l2.1 6.3c.1.3.2.6.2 1v5.7a2.7 2.7 0 0 1-2.7 2.7h-15a2.7 2.7 0 0 1-2.7-2.7v-5.7c0-.4.1-.7.2-1l2.1-6.3c.4-.9 1.3-1.5 2.3-1.5z" />
      <path fill="#fff" d="M6.9 5.8h10.2l1.9 5.9h-3.6c-.5 0-.9.3-1.1.7-.4.9-1.2 1.6-2.3 1.6s-1.9-.7-2.3-1.6c-.2-.4-.6-.7-1.1-.7H5z" />
    </>
  ),
  flag: (
    <path d="M5.5 2.4c.7 0 1.2.5 1.2 1.2v.3c3.6-1.3 6.2 1.3 9.5.5 1.3-.3 2.6-.8 3.3.1.3.4.3.8.1 1.3l-1.6 3.7 1.6 3.7c.3.7 0 1.4-.7 1.7-4.7 1.8-7.8-1.3-12.2.1v5.8a1.2 1.2 0 0 1-2.4 0V3.6c0-.7.5-1.2 1.2-1.2z" />
  ),
  pay: (
    <>
      <path opacity=".6" d="M4.2 6.6 15.8 2.9c1.2-.4 2.4.5 2.4 1.7v2.6H4.4z" />
      <path d="M4.9 6.1h14.2a2.7 2.7 0 0 1 2.7 2.7v9.5a2.7 2.7 0 0 1-2.7 2.7H4.9a2.7 2.7 0 0 1-2.7-2.7V8.8a2.7 2.7 0 0 1 2.7-2.7z" />
      <path fill="#fff" d="M16.3 11.2h5.5v4.6h-5.5a2.3 2.3 0 0 1 0-4.6z" />
    </>
  ),
  camera: (
    <path
      fillRule="evenodd"
      d="M8.9 3.6h6.2c.7 0 1.3.3 1.7.9l1.1 1.6h1.4A2.7 2.7 0 0 1 22 8.8v8.8a2.7 2.7 0 0 1-2.7 2.7H4.7A2.7 2.7 0 0 1 2 17.6V8.8a2.7 2.7 0 0 1 2.7-2.7h1.4l1.1-1.6c.4-.6 1-.9 1.7-.9zM12 8.6a4.4 4.4 0 1 0 0 8.8 4.4 4.4 0 0 0 0-8.8zm0 2.3a2.1 2.1 0 1 1 0 4.2 2.1 2.1 0 0 1 0-4.2z"
    />
  ),
};

export type SymbolName = keyof typeof DRAWN;

/** Which place an address belongs to. `data-place` picks its colour in looks.css. */
export function placeOf(href: string): SymbolName {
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
  place: SymbolName;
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

/**
 * The filled drawing inside one of the site's line icons. Off in the markup
 * itself, not only by `look-on`: a page that came without the looks' sheet
 * would otherwise show both drawings at once.
 */
export function Filled({ symbol }: { symbol: SymbolName }) {
  return (
    <g
      className="look-on"
      display="none"
      data-place={symbol}
      fill="currentColor"
      stroke="none"
      strokeLinecap="butt"
      strokeLinejoin="miter"
    >
      {DRAWN[symbol]}
    </g>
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
