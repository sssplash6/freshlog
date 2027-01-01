/** Whoever joined after this day never saw the old version. */
const SWITCHED = new Date("2027-01-02T00:00:00+05:00");

/**
 * Who is still to be told that the new version is everyone's: once per person,
 * whatever they open freshlog on. `look` is "told" once they have closed the
 * notice (components/new-version-notice.tsx, `/api/look`). From March 2027, when
 * everybody has been in, delete all three and the two columns behind them.
 */
export const noticeDue = (user: { look: string | null; createdAt: Date }) =>
  user.look !== "told" && user.createdAt < SWITCHED;
