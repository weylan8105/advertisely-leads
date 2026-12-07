import { redirect } from "next/navigation";
import { REFERRAL_PROGRAM_ENABLED } from "@/lib/flags";
import { RewardsView } from "@/components/rewards/RewardsView";

export const dynamic = "force-dynamic";

/** Advertisely Bucks Marketing Campaign : retired. Old links go to the dashboard while the flag is off. */
export default function RewardsPage() {
  if (!REFERRAL_PROGRAM_ENABLED) redirect("/dashboard");
  return <RewardsView />;
}
