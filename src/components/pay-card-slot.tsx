import { cookies } from "next/headers";
import { cache } from "react";

import { PAY_CARD_COOKIE, payCardFor } from "@/lib/pay-card";
import { freshweekPayrollUrl } from "@/lib/payroll-api/freshweek";
import { HoursCard } from "@/shared/hours-live/card";

const payCard = cache(payCardFor);

/**
 * The live hours-pay card's first figures, read on the server. The page wraps
 * this in <Suspense>: FreshWeek is a server away, and the rest of Home must
 * not wait for it. The card streams in when its read is done, then polls
 * /api/pay/live by itself. Renders nothing for anybody without a card.
 */
export async function PayCardSlot({
  user,
  className,
}: {
  user: Parameters<typeof payCardFor>[0];
  className?: string;
}) {
  const live = await payCard(user);
  if (live.state === "none") return null;
  const hidden = (await cookies()).get(PAY_CARD_COOKIE)?.value === "hidden";
  return (
    <HoursCard
      initial={live}
      initialHidden={hidden}
      endpoint="/api/pay/live"
      cookie={PAY_CARD_COOKIE}
      payroll={{ href: freshweekPayrollUrl(), external: true }}
      className={className}
    />
  );
}
