/**
 * Global kill switch for lead purchasing.
 *
 * When true, every buy path is blocked server-side (Stripe checkout intent +
 * direct order creation) and the storefront shows a paused notice. This is the
 * single source of truth shared by the API routes and the UI.
 *
 * To resume sales: set this to false and redeploy.
 */
// Dec 1 2026 (owner): Buy leads shows OUT OF STOCK in the marketplace. Leads
// come through the Advertiser Program; its deposits don't go through this switch.
export const LEADS_PURCHASE_PAUSED = true;

export const PURCHASE_PAUSED_MESSAGE =
  "Leads are out of stock right now. For leads at our cost, join the Advertiser Program.";

/**
 * Weekly "Subscribe & Save" lead subscription rollout.
 *
 * While false, the subscription page, nav link, and checkout are ADMIN-ONLY —
 * so the recurring-billing flow can be tested end-to-end (Stripe test mode +
 * confirm the webhook delivers checkout.session.completed / invoice.paid /
 * customer.subscription.*) before any real agent can subscribe and be charged.
 * Flip to true to open subscriptions to all agents.
 */
// Nov 16 2026 (owner): Subscribe & Save is replaced by the Advertiser Program.
// Off again, so nobody new can subscribe; existing subscribers keep theirs and
// can still manage it from the marketplace.
export const LEAD_SUBSCRIPTIONS_PUBLIC = false;

/**
 * TEMPORARY testing hold-back. Any incoming lead whose tags match one of these
 * (case-insensitive substring) is routed 100% to the house (Ryan) instead of
 * being distributed to buyers — so a new lead type's quality can be evaluated
 * before it's sold. Empty this array to turn the hold-back off and let that
 * lead type flow through normal distribution.
 *
 * Active: "American Income Advantage" leads (testing phase, Oct 2026).
 */
export const HOLDBACK_TAGS_TO_HOUSE = ["american income advantage"];

/**
 * Advertisely Bucks (referral rewards) — RETIRED Dec 7, 2026 (owner): it makes
 * no sense now that clients only fund ad spend.
 *
 * While false: no Bucks balance, /rewards page, announcement, referral discount
 * or Bucks payment at checkout. Balances and history stay in the database.
 * User.referralCode is NOT part of this switch: it's also the upline code people
 * join a team with. The fresh-lead list price isn't either (data/packages.ts).
 */
export const REFERRAL_PROGRAM_ENABLED: boolean = false;
