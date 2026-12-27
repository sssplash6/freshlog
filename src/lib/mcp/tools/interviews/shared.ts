import type { SlotTime } from "@/lib/api/v1/types";

/** When an interview is: the day and time on Tashkent's clock, and the instant it starts for anybody elsewhere. */
export const whenOf = (when: SlotTime) => ({
  day: when.day,
  time_tashkent: when.time,
  minutes: when.minutes,
  starts_at: when.startsAt,
});
