import { crawlResort } from "./crawl-resort";
import { reservationWatch } from "./reservation-watch";
import { scheduledRefresh } from "./scheduled-refresh";

/** Everything served at /api/inngest. A function missing here never runs. */
export const functions = [scheduledRefresh, crawlResort, reservationWatch];

export { crawlResort, reservationWatch, scheduledRefresh };
