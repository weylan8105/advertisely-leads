import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { isDatabaseConfigured } from "@/lib/prisma";
import { runLeadGapCheck } from "@/lib/leadGapAlarm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/cron/lead-gap — hourly missing-leads alarm (lib/leadGapAlarm.ts).
 * Called by the Vercel Cron in vercel.json with `Authorization: Bearer <CRON_SECRET>`,
 * or by a signed-in admin. `?dryRun=1` reports the comparison without emailing.
 */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  const bySecret = !!secret && req.headers.get("authorization") === `Bearer ${secret}`;
  if (!bySecret) {
    const session = await getServerSession(authOptions);
    if ((session?.user as any)?.role !== "ADMIN") return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  if (!isDatabaseConfigured) return NextResponse.json({ error: "Database not configured." }, { status: 503 });
  const dryRun = req.nextUrl.searchParams.get("dryRun") === "1";
  const result = await runLeadGapCheck({ dryRun });
  return NextResponse.json({ ok: true, dryRun, ...result, ranAt: new Date().toISOString() });
}
