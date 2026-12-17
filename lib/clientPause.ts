// ─── Dated lead pauses for a client (owner request) ──────────────────────────
// While a client is inside one of these windows NO new leads are delivered to
// them:
//  - their open orders stop filling (lib/fulfillment.ts fulfillOrder), so a
//    weekly subscription order created during the pause just waits;
//  - they take no turn in the per-state round-robin on fresh intake, so their
//    turns go to the other clients instead of being held for them;
//  - replacements owed to them wait (lib/replacement.ts).
// Nothing is cancelled or refunded and billing is untouched: what they are owed
// stays on their open orders and starts filling again, from the leads that
// arrive after the window ends. Leads already in their pipeline are not touched.
//
// Times are exact instants. Central time is UTC-6 from Nov 1 2026 (standard
// time), so midnight Central = 06:00Z.
//
// TO END A PAUSE EARLY, OR ADD ONE: edit the list below and deploy. A window
// that has passed does nothing and can be deleted.
/** `until` for a pause with no end date: it holds until someone edits the entry. */
export const OPEN_ENDED = "2099-01-01T00:00:00.000Z";

export const CLIENT_PAUSES: { userId: string; name: string; from: string; until: string; why: string }[] = [
  {
    // Owner, Nov 17 2026: "pause luke sheffers leads from the 20th to the 27th".
    // Paused from the start of Nov 20 through the end of Nov 27 (Central);
    // leads resume at 12:00 AM Central on Nov 28.
    userId: "cmu1muk4m0000jp043c27hqht",
    name: "Luke Scheffers",
    from: "2026-11-20T06:00:00.000Z",
    until: "2026-11-28T06:00:00.000Z",
    why: "owner request: no leads Nov 20–27",
  },
  {
    // Owner, Nov 30 2026: "Pause leads getting delivered to Luke until our cost
    // per lead is below $55 on average." He pays $55/lead; our blended cost per
    // lead is well above that, so every lead we send him is a loss. OPEN-ENDED:
    // there is no end date. Lift it by setting `until` to the resume time (or
    // deleting this entry) and deploying, once the owner confirms CPL < $55.
    userId: "cmu1muk4m0000jp043c27hqht",
    name: "Luke Scheffers",
    // LIFTED Dec 1 2026 (owner): finish his 11/16 order (37 of 50) starting
    // today; his 11/23 order became program ad spend (PREPAID_PROGRAM_COVER in
    // lib/advertiserProgram.ts), so nothing more is owed at $55.
    from: "2026-11-30T00:00:00.000Z",
    until: "2026-12-01T20:30:00.000Z",
    why: "owner request: hold until average cost per lead is under $55 (lifted Dec 1)",
  },
  {
    // Owner, Nov 30 2026: "Pause. Angelo's ad spend." His own Meta campaign
    // (Advertisely Advertiser - Angelo Rodriguez) was already paused, so his
    // spend was the shared-pool leads charged to his ad budget ($110–150 each
    // since Nov 24). With this he takes no shared-pool turns and gets no new
    // charges. OPEN-ENDED: lift by setting `until` (or deleting this entry) and
    // deploying, only when the owner says so.
    // LIFTED Dec 1 2026 — owner: "Turn on Angelo's adspend".
    userId: "cmw1767bb0000if089zvs8lye",
    name: "Angelo Rodriguez",
    from: "2026-11-30T00:00:00.000Z",
    until: "2026-12-01T23:20:00.000Z",
    why: "owner request: pause Angelo's ad spend",
  },
  {
    // Owner, Dec 8 2026: "Turn off lukes spend". Same as the Angelo hold above:
    // Luke has no Meta campaign of his own, so his spend is the shared-pool
    // leads charged to his ad budget. With this he takes no shared-pool turns
    // and gets no new charges; his balance ($2,218.56 at the time) just waits.
    // OPEN-ENDED: lift by setting `until` to the resume time and deploying,
    // only when the owner says so.
    // LIFTED Dec 16 2026 (owner: "Luke wants his spend unpaused"), after 30 leads
    // were moved to him from Ryan's New Leads at $54 each ($1,620).
    userId: "cmu1muk4m0000jp043c27hqht",
    name: "Luke Scheffers",
    from: "2026-12-08T17:00:00.000Z",
    until: "2026-12-17T02:01:00.000Z",
    why: "owner request: turn off Luke's ad spend",
  },
];

/** Is this client inside one of their pause windows right now (or at `at`)? */
export function isClientPaused(userId: string | null | undefined, at: Date = new Date()): boolean {
  if (!userId) return false;
  const t = at.getTime();
  return CLIENT_PAUSES.some(
    (p) => p.userId === userId && t >= new Date(p.from).getTime() && t < new Date(p.until).getTime(),
  );
}
