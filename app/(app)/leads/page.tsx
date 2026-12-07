"use client";
import { useState, useEffect, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { useSession } from "next-auth/react";
import Link from "next/link";
import { PlusCircle, Loader2, Users, SlidersHorizontal, FileText } from "lucide-react";
import { ViewToggle, usePipelineView } from "@/components/leads/ViewToggle";
import { PageHeader } from "@/components/layout/PageHeader";
import { LeadTable } from "@/components/leads/LeadTable";
import { PipelineBoard } from "@/components/leads/PipelineBoard";
import { PipelineEditor } from "@/components/leads/PipelineEditor";
import { PIPELINE_STAGES, DEFAULT_PIPELINE_SORT, parsePipelineSort, type PipelineStage, type PipelineSort } from "@/data/pipeline";
import { PipelineIncentiveBanner } from "@/components/leads/PipelineIncentiveBanner";
import { DeliveredLeadsTracker } from "@/components/dashboard/DeliveredLeadsTracker";
import { AdminLeadVolumeCard } from "@/components/leads/AdminLeadVolumeCard";
import { LeadCostReminderModal } from "@/components/leads/LeadCostReminderModal";
import { LEAD_COST_OWNER_EMAILS } from "@/lib/owners";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { Lead } from "@/types";
import { useLiveLeads } from "@/lib/useLiveLeads";
import { formatCurrency } from "@/lib/utils";

interface TeamMember { userId: string; name: string | null; email: string; isSelf?: boolean }

// Wrapped in Suspense because useSearchParams requires it during prerender.
export default function LeadsPage() {
  return (
    <Suspense fallback={null}>
      <LeadsPageInner />
    </Suspense>
  );
}

function LeadsPageInner() {
  const { data: session } = useSession();
  // ?q= is a search from the top bar.
  const initialQuery = useSearchParams().get("q") ?? "";
  const isAdmin = (session?.user as any)?.role === "ADMIN";
  const isOwner = isAdmin && LEAD_COST_OWNER_EMAILS.includes(String((session?.user as any)?.email ?? "").toLowerCase());
  const [view, setView] = usePipelineView("leads");
  // Team owners can switch between their own leads and a read-only view of a
  // downline agent's leads. "me" = my own leads (the default for everyone).
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [viewing, setViewing] = useState<string>("me");
  // The pipeline columns for the board currently shown (the caller's custom
  // set, or a downline agent's when viewing theirs). Starts at the defaults.
  const [stages, setStages] = useState<PipelineStage[]>(PIPELINE_STAGES);
  const [sortMode, setSortMode] = useState<PipelineSort>(DEFAULT_PIPELINE_SORT);
  const [showEditor, setShowEditor] = useState(false);
  // ?open=<leadId> (old /leads/<id> links redirect here) opens that lead's contact card.
  const [openLeadId, setOpenLeadId] = useState<string | null>(null);
  useEffect(() => {
    try { setOpenLeadId(new URLSearchParams(window.location.search).get("open")); } catch { /* ignore */ }
  }, []);
  // Each order that delivers to me (my own + any routed to me), shown separately.
  const [myOrders, setMyOrders] = useState<
    {
      id: string; quantity: number; fulfilledCount: number; routedToMe?: boolean; fromName?: string | null;
      // Set when the order was moved to ad spend: it shows that budget, not a lead count.
      adSpend?: { budgetCents: number; spentCents: number | null } | null;
    }[]
  >([]);

  useEffect(() => {
    fetch("/api/orders")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (Array.isArray(d?.orders)) setMyOrders(d.orders); })
      .catch(() => {});
  }, []);

  // Load the team roster once (owners/admins only get members back).
  useEffect(() => {
    fetch("/api/team")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d) return;
        setCanManage(!!d.canManage);
        setMembers((d.members ?? []).map((m: any) => ({ userId: m.userId, name: m.name, email: m.email, isSelf: m.isSelf })));
      })
      .catch(() => {});
  }, []);

  // Leads for the current view — mine by default, or a downline agent — kept
  // live: new leads drip in and changes show up every 15 seconds.
  const leadsUrl = viewing && viewing !== "me" ? `/api/leads?agent=${encodeURIComponent(viewing)}` : "/api/leads";
  const { leads, setLeads, loading, error } = useLiveLeads(leadsUrl);

  // Load the pipeline stages for whichever board is shown (mine, or a downline
  // agent's when a manager is viewing theirs).
  useEffect(() => {
    let active = true;
    const url =
      viewing && viewing !== "me"
        ? `/api/pipeline/stages?agent=${encodeURIComponent(viewing)}`
        : "/api/pipeline/stages";
    fetch(url)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (active && Array.isArray(d?.stages) && d.stages.length) setStages(d.stages);
        if (active && d?.sort) setSortMode(parsePipelineSort(d.sort));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [viewing]);

  // Downline agents (everyone on the team except me).
  const downline = members.filter((m) => !m.isSelf);
  const viewingAgent = downline.find((m) => m.userId === viewing);


  return (
    <div>
      <LeadCostReminderModal enabled={isOwner} />
      <PageHeader
        title="Lead CRM / Pipeline"
        description="Manage every IUL lead you've purchased — statuses, tasks, notes, dispositions, and consent records all in one place."
        actions={
          <>
            {canManage && downline.length > 0 && (
              <Select value={viewing} onValueChange={setViewing}>
                <SelectTrigger className="w-[190px] h-9">
                  <Users className="h-3.5 w-3.5 mr-1.5 text-muted-foreground" />
                  <SelectValue placeholder="My leads" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="me">My leads</SelectItem>
                  {downline.map((m) => (
                    <SelectItem key={m.userId} value={m.userId}>
                      {m.name ?? m.email}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <ViewToggle view={view} onChange={setView} />
            <a href="/iul-closing-script.html" target="_blank" rel="noopener noreferrer">
              <Button size="sm" variant="outline">
                <FileText className="h-4 w-4" />
                Calling script
              </Button>
            </a>
            <Link href="/marketplace">
              <Button size="sm" variant="outline">
                <PlusCircle className="h-4 w-4" />
                Order more leads
              </Button>
            </Link>
          </>
        }
      />

      <PipelineIncentiveBanner />

      {isAdmin && <DeliveredLeadsTracker />}

      {viewing === "me" && isAdmin ? (
        <AdminLeadVolumeCard />
      ) : viewing === "me" && myOrders.length > 0 ? (
        <Card className="p-4 mb-4">
          <div className="text-[11px] uppercase tracking-wide text-muted-foreground mb-3">Your lead orders</div>
          <div className="space-y-3">
            {myOrders.map((o) => {
              const pct = o.quantity > 0 ? Math.min(100, Math.round((o.fulfilledCount / o.quantity) * 100)) : 0;
              const remaining = Math.max(0, o.quantity - o.fulfilledCount);
              // Moved to ad spend: leads come from that budget, so show it like an advertiser's.
              if (o.adSpend) {
                const { budgetCents, spentCents } = o.adSpend;
                const used = spentCents ?? 0;
                const spendPct = budgetCents > 0 ? Math.min(100, Math.round((used / budgetCents) * 100)) : 0;
                return (
                  <div key={o.id} className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <div className="w-40 shrink-0 text-sm font-medium">Your ad spend</div>
                    <div className="tabular-nums text-sm font-semibold shrink-0">
                      {spentCents === null ? (
                        formatCurrency(budgetCents / 100)
                      ) : (
                        <>
                          {formatCurrency(used / 100)}
                          <span className="text-muted-foreground font-normal"> / {formatCurrency(budgetCents / 100)}</span>
                        </>
                      )}
                    </div>
                    <div className="flex-1 min-w-[140px]">
                      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-sky-500 to-sky-600 transition-all"
                          style={{ width: `${spendPct}%` }}
                        />
                      </div>
                    </div>
                    <div className="text-xs text-muted-foreground w-24 shrink-0 text-right">
                      {spentCents === null ? "buys your leads" : `${formatCurrency(Math.max(0, budgetCents - used) / 100)} left`}
                    </div>
                  </div>
                );
              }
              return (
                <div key={o.id} className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <div className="w-40 shrink-0 text-sm font-medium">
                    {o.routedToMe ? (
                      <>Routed to you{o.fromName ? ` · from ${o.fromName}` : ""}</>
                    ) : (
                      "Your order"
                    )}
                  </div>
                  <div className="tabular-nums text-sm font-semibold w-20 shrink-0">
                    {o.fulfilledCount}
                    <span className="text-muted-foreground font-normal"> / {o.quantity}</span>
                  </div>
                  <div className="flex-1 min-w-[140px]">
                    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-brand-red to-brand-redDark transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                  <div className="text-xs text-muted-foreground w-24 shrink-0 text-right">
                    {remaining} to come
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      ) : null}

      {error && (
        <Card className="p-5 mb-4 border-destructive/40">
          <p className="text-sm text-destructive">Couldn’t load leads: {error}</p>
        </Card>
      )}

      {viewingAgent && (
        <div className="mb-4 flex items-center gap-2 rounded-lg border border-brand-red/20 bg-brand-red/[0.04] px-4 py-2.5 text-sm">
          <Users className="h-4 w-4 text-brand-red" />
          <span>
            Viewing <strong>{viewingAgent.name ?? viewingAgent.email}</strong>&apos;s leads (team overview).
          </span>
          <button onClick={() => setViewing("me")} className="ml-auto text-xs font-medium text-brand-red hover:underline">
            Back to my leads
          </button>
        </div>
      )}

      {loading ? (
        <Card className="p-12 flex items-center justify-center">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          <span className="ml-2 text-sm text-muted-foreground">Loading your leads…</span>
        </Card>
      ) : view === "list" ? (
        <Card className="p-5">
          <LeadTable leads={leads} stages={stages} openLeadId={openLeadId} initialQuery={initialQuery} />
        </Card>
      ) : (
        <Card className="p-5">
          <div className="mb-4 flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold">Pipeline</h3>
              <p className="text-xs text-muted-foreground">
                Drag leads between stages to move them through your sales pipeline. Click any card to
                open the full lead detail.
              </p>
            </div>
            {viewing === "me" && (
              <Button variant="outline" size="sm" onClick={() => setShowEditor(true)} className="shrink-0">
                <SlidersHorizontal className="h-3.5 w-3.5" />
                Customize stages
              </Button>
            )}
          </div>
          <PipelineBoard leads={leads} setLeads={setLeads} stages={stages} openLeadId={openLeadId} sortMode={sortMode} initialQuery={initialQuery} />
        </Card>
      )}

      <p className="mt-6 text-xs text-muted-foreground">
        All leads should include documented consent before agent outreach. Replacement eligibility
        subject to quality review.
      </p>

      {showEditor && (
        <PipelineEditor
          stages={stages}
          onClose={() => setShowEditor(false)}
          onSaved={(next) => setStages(next)}
          sort={sortMode}
          onSortSaved={setSortMode}
        />
      )}
    </div>
  );
}
