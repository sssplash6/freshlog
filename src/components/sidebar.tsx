import pkg from "../../package.json";
import { BrandWordmark } from "@/components/brand-wordmark";
import { NavSearch } from "@/components/nav-search";
import { SidebarNav } from "@/components/nav-links";
import { RailToggle } from "@/components/rail-toggle";
import { cn } from "@/lib/cn";
import type { NavItem } from "@/lib/nav";

/**
 * The staff column at ≥ lg: 220px, fixed, labelled.
 *
 * It replaces a horizontal bar that had run out of room by its own admission —
 * "Four things do not fit a 320px row" was a comment in the file it replaces —
 * and that had no entry at all for Programs, Sessions or Notifications. A
 * vertical column is not a style choice: items here are added by a grant, so
 * the number of them is data, and a row that overflows at six is the wrong
 * container for a list whose length nobody controls.
 *
 * 220px against a `max-w-6xl` page, which is the reason the main column widened
 * from 5xl in the same commit: the rail has to come out of the window's margins
 * rather than out of the table beside it.
 */
export function Sidebar({
  items,
  utility,
  switcher,
  search,
  account,
  place,
  toggle = true,
  className,
}: {
  items: NavItem[];
  /**
   * The institute this reader works in, under the wordmark — absent for
   * everybody in the school frame (lib/space.ts).
   */
  place?: React.ReactNode;
  /** Rendered under a rule — Notifications, and later Settings. */
  utility?: NavItem[];
  /** The Admin | Mentor control. Absent for everybody with one lens. */
  switcher?: React.ReactNode;
  /** Omitted for a viewer with no list to search. `mentors` adds the second destination. */
  search?: { mentors: boolean };
  account: React.ReactNode;
  /** False for a student: four entries are not a column to hide. */
  toggle?: boolean;
  className?: string;
}) {
  return (
    // A SHUT RAIL OPENS WHILE THE CURSOR IS ON IT, and shuts again when it
    // leaves. Every `rail-collapsed:` below has a `rail-peek:` twin putting it
    // back, so the peek is the open rail rather than a third state somebody has
    // to maintain. The peek is its own variant so the toggle can hold it off
    // after a click (globals.css).
    //
    // The page does NOT move: the aside is `fixed` and the wrapper's padding
    // follows `data-rail` alone, so the rail slides out over the content with a
    // shadow under it. Widening the page instead would reflow a table under the
    // reader's cursor every time they crossed the left edge of the window.
    <aside className={cn("vt-rail group/rail fixed inset-y-0 left-0 z-30 hidden w-[13.75rem] flex-col border-r border-line bg-surface/80 shadow-rail backdrop-blur-xl backdrop-saturate-150 transition-[width] duration-200 lg:flex rail-collapsed:w-16 rail-peek:w-[13.75rem] rail-peek:shadow-lg", className)}>
      <div className="rail-scroll flex flex-1 flex-col gap-5 overflow-y-auto px-3 py-5 rail-collapsed:px-2 rail-peek:px-3">
        <div className="rail-head flex flex-col gap-3 px-1 rail-collapsed:px-0 rail-peek:px-1">
          {/* The wordmark and the toggle share the top line, and the wordmark
              is what gives way when the rail shuts: the control that reopens
              it has to survive being collapsed, or there is no way back. */}
          <div className="rail-top flex items-center justify-between gap-2 rail-collapsed:justify-center rail-peek:justify-between">
            <BrandWordmark
              version={pkg.version}
              className="rail-collapsed:hidden rail-peek:block"
            />
            {toggle && <RailToggle />}
          </div>
          {place && (
            <div className="rail-place rail-collapsed:hidden rail-peek:block">
              {place}
            </div>
          )}
          <div className="rail-switch rail-collapsed:hidden rail-peek:block">
            {switcher}
          </div>
        </div>
        <div className="rail-search rail-collapsed:hidden rail-peek:block">
          {search && <NavSearch mentors={search.mentors} />}
        </div>
        <SidebarNav items={items} utility={utility} />
      </div>
      <div className="rail-account border-t border-line/60 p-2 rail-collapsed:hidden rail-peek:block">
        {account}
      </div>
    </aside>
  );
}
