"use client";
import { useEffect, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import Link from "next/link";
import {
  Check,
  ChevronRight,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Trash2,
  Plus,
  Minus,
  ShoppingCart,
} from "lucide-react";
import { StripePaymentForm } from "@/components/checkout/StripePaymentForm";
import { CheckoutAuthPanel } from "@/components/checkout/CheckoutAuthPanel";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { useCart } from "@/context/CartContext";
import { findPackage } from "@/data/packages";
import { AVAILABLE_STATES, stateName } from "@/data/states";
import { formatCurrency, cn } from "@/lib/utils";
import { LEADS_PURCHASE_PAUSED, PURCHASE_PAUSED_MESSAGE, REFERRAL_PROGRAM_ENABLED } from "@/lib/flags";
import { priceCart, normalizeCode, REFERRAL_DISCOUNT_RATE } from "@/lib/referralPricing";
import type { LeadPackageId } from "@/types";

// Every state we currently sell leads in (single source of truth: data/states.ts).
// Keeps the checkout selector in sync with marketplace order availability.
const ACTIVE_STATES = AVAILABLE_STATES.map((code) => ({ code }));

const steps = [
  { id: 1, label: "Cart & filters" },
  { id: 2, label: "Payment" },
  { id: 3, label: "Confirmation" },
];

export function CheckoutFlow({
  initialPackageId,
  initialDeliverToUserId,
}: {
  initialPackageId?: LeadPackageId;
  initialDeliverToUserId?: string;
}) {
  const { status } = useSession();
  const { items, hydrated, addItem, setQuantity, removeItem, subtotalCents, count, clear } = useCart();

  const [justAuthed, setJustAuthed] = useState(false);
  const isAuthed = status === "authenticated" || justAuthed;
  const [step, setStep] = useState(1);
  const [selectedStates, setSelectedStates] = useState<string[]>(ACTIVE_STATES.map((s) => s.code));
  // Once the agent touches the state picker, stop auto-applying their licensed set.
  const statesTouched = useRef(false);
  // Live fresh stock per state (the "lead bank"), shown on each state chip.
  const [inv, setInv] = useState<Record<string, number>>({});
  // Team delivery: an owner can send this purchase to a downline agent.
  const [downline, setDownline] = useState<{ userId: string; name: string | null; email: string }[]>([]);
  const [deliverToUserId, setDeliverToUserId] = useState<string>("me");

  // Advertisely Bucks Marketing Campaign (draft): someone's referral code for
  // 10% off fresh leads, and the buyer's own Bucks balance to spend.
  const [codeInput, setCodeInput] = useState("");
  const [appliedCode, setAppliedCode] = useState<{ code: string; ownerFirstName: string | null } | null>(null);
  const [codeErr, setCodeErr] = useState<string | null>(null);
  const [codeBusy, setCodeBusy] = useState(false);
  const [bucks, setBucks] = useState<number | null>(null); // null = can't use Bucks
  const [useBucks, setUseBucks] = useState(false);

  async function applyCode(raw: string) {
    const code = normalizeCode(raw);
    if (!code) return;
    setCodeBusy(true);
    setCodeErr(null);
    try {
      const d = await fetch(`/api/referral/validate?code=${encodeURIComponent(code)}`).then((r) => r.json());
      if (d.valid) {
        setAppliedCode({ code: d.code, ownerFirstName: d.ownerFirstName });
        try { localStorage.setItem("adv_ref_code", d.code); } catch {}
      } else {
        setAppliedCode(null);
        setCodeErr(d.error ?? "That code doesn't work.");
      }
    } catch {
      setCodeErr("Couldn't check that code — try again.");
    } finally {
      setCodeBusy(false);
    }
  }

  // Prefill from a ?ref=CODE link, or the last code this browser used.
  useEffect(() => {
    if (!REFERRAL_PROGRAM_ENABLED || !isAuthed) return;
    let start = new URLSearchParams(window.location.search).get("ref") ?? "";
    if (!start) { try { start = localStorage.getItem("adv_ref_code") ?? ""; } catch {} }
    if (start) { setCodeInput(start); applyCode(start); }
    fetch("/api/referral")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setBucks(d && d.bucksEnabled && d.bucksCents > 0 ? d.bucksCents : null))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthed]);

  const priced = priceCart(
    items.map((i) => ({ packageId: i.packageId, quantity: i.quantity })),
    { codeApplied: REFERRAL_PROGRAM_ENABLED && !!appliedCode, bucksAvailableCents: bucks ?? 0, useBucks: useBucks && bucks !== null },
  );

  useEffect(() => {
    if (!isAuthed) return;
    fetch("/api/team")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d || !d.canManage) return;
        const members = (d.members ?? []).filter((m: any) => !m.isSelf).map((m: any) => ({ userId: m.userId, name: m.name, email: m.email }));
        setDownline(members);
        // Preselect a downline agent when arriving from a "Order leads for this
        // agent" link (?for=<userId>), but only if they're a real team member.
        if (initialDeliverToUserId && members.some((m: { userId: string }) => m.userId === initialDeliverToUserId)) {
          setDeliverToUserId(initialDeliverToUserId);
        }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthed]);

  // Live per-state fresh stock for the picker.
  useEffect(() => {
    fetch("/api/inventory")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d?.byState) setInv(d.byState); })
      .catch(() => {});
  }, []);

  // Seed the cart from a ?pkg= link (legacy "Order leads" buttons) exactly once.
  const seeded = useRef(false);
  useEffect(() => {
    if (!hydrated || seeded.current) return;
    seeded.current = true;
    if (items.length === 0 && initialPackageId) {
      const pkg = findPackage(initialPackageId);
      if (pkg && pkg.available && !pkg.hidden) addItem(pkg.id, pkg.minimumOrder);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated]);

  // Pre-fill the state picker with the agent's licensed states (set at signup or
  // in Settings). Falls back to all available states when none are on file.
  useEffect(() => {
    if (!isAuthed) return;
    fetch("/api/account/profile")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && Array.isArray(d.licensedStates) && d.licensedStates.length > 0 && !statesTouched.current) {
          setSelectedStates(d.licensedStates);
        }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthed]);

  const toggleState = (code: string) => {
    statesTouched.current = true;
    setSelectedStates((prev) => (prev.includes(code) ? prev.filter((s) => s !== code) : [...prev, code]));
  };

  const belowMin = items.some((i) => {
    const p = findPackage(i.packageId);
    return p && i.quantity < p.minimumOrder;
  });

  const paymentItems = items.map((i) => ({ packageId: i.packageId, quantity: i.quantity }));

  // Purchasing paused — block checkout entirely (server also refuses payment).
  if (LEADS_PURCHASE_PAUSED) {
    return (
      <Card className="p-10 text-center max-w-lg mx-auto">
        <ShoppingCart className="h-10 w-10 mx-auto text-slate-300 mb-4" />
        <h2 className="text-xl font-semibold">Out of stock</h2>
        <p className="mt-2 text-sm text-muted-foreground">{PURCHASE_PAUSED_MESSAGE}</p>
        <Link href="/marketplace?tab=advertise" className="inline-block mt-6">
          <Button>See the Advertiser Program</Button>
        </Link>
      </Card>
    );
  }

  // Empty-cart state (unless we're on the confirmation screen post-purchase).
  if (hydrated && items.length === 0 && step !== 3) {
    return (
      <Card className="p-10 text-center max-w-lg mx-auto">
        <ShoppingCart className="h-10 w-10 mx-auto text-slate-300 mb-4" />
        <h2 className="text-xl font-semibold">Your cart is empty</h2>
        <p className="mt-2 text-sm text-muted-foreground">Add lead tiers from the marketplace to get started.</p>
        <Link href="/marketplace" className="inline-block mt-6">
          <Button>Browse the marketplace</Button>
        </Link>
      </Card>
    );
  }

  return (
    <div>
      {/* Stepper */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 mb-8">
        <div className="flex items-center gap-2 overflow-x-auto scrollbar-thin">
          {steps.map((s, i) => {
            const done = step > s.id;
            const active = step === s.id;
            return (
              <div key={s.id} className="flex items-center gap-2 shrink-0">
                <div
                  className={cn(
                    "h-7 w-7 grid place-items-center rounded-full text-xs font-medium",
                    done ? "bg-brand-red text-white" : active ? "bg-slate-200 text-foreground ring-2 ring-brand-red/40" : "bg-slate-100 text-muted-foreground",
                  )}
                >
                  {done ? <Check className="h-3.5 w-3.5" /> : s.id}
                </div>
                <div className={cn("text-xs", active ? "text-foreground font-medium" : "text-muted-foreground")}>
                  {s.label}
                </div>
                {i !== steps.length - 1 && <ChevronRight className="h-3 w-3 text-muted-foreground/50" />}
              </div>
            );
          })}
        </div>
      </div>

      <div className="grid lg:grid-cols-[1fr_360px] gap-6">
        <Card className="p-6">
          {step === 1 && (
            <div className="space-y-6">
              <div>
                <h2 className="text-xl font-semibold">Review your cart</h2>
                <p className="text-sm text-muted-foreground mt-1">
                  Mix any lead types and ages. One order is created per line.
                </p>
              </div>

              {/* Line items */}
              <div className="space-y-2">
                {items.map((item) => {
                  const pkg = findPackage(item.packageId);
                  if (!pkg) return null;
                  const min = pkg.minimumOrder;
                  return (
                    <div key={item.packageId} className="rounded-lg border border-slate-200 p-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-sm font-medium">{pkg.name}</div>
                          <div className="text-xs text-muted-foreground">{formatCurrency(pkg.pricePerLead)} / lead · min {min}</div>
                        </div>
                        <button onClick={() => removeItem(item.packageId)} className="text-muted-foreground hover:text-rose-600" aria-label="Remove">
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                      <div className="mt-3 flex items-center justify-between">
                        <div className="inline-flex items-center rounded-lg border border-slate-200">
                          <button onClick={() => setQuantity(item.packageId, Math.max(min, item.quantity - 25))} className="h-8 w-8 grid place-items-center text-muted-foreground hover:text-foreground" aria-label="Decrease">
                            <Minus className="h-3 w-3" />
                          </button>
                          <input
                            type="number"
                            value={item.quantity}
                            min={min}
                            onChange={(e) => setQuantity(item.packageId, Math.max(min, parseInt(e.target.value) || min))}
                            className="h-8 w-16 text-center text-sm border-x border-slate-200 outline-none"
                          />
                          <button onClick={() => setQuantity(item.packageId, item.quantity + 25)} className="h-8 w-8 grid place-items-center text-muted-foreground hover:text-foreground" aria-label="Increase">
                            <Plus className="h-3 w-3" />
                          </button>
                        </div>
                        <div className="text-sm font-semibold">{formatCurrency(pkg.pricePerLead * item.quantity)}</div>
                      </div>
                      {item.quantity < min && <p className="mt-2 text-[11px] text-rose-600">Minimum {min} leads for this tier.</p>}
                    </div>
                  );
                })}
              </div>

              {/* State filter (cart-wide) */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <div className="text-sm font-medium">
                    State filter <span className="text-muted-foreground font-normal">({selectedStates.length} selected)</span>
                  </div>
                  <div className="flex gap-3 text-xs">
                    <button type="button" className="text-red-600 hover:underline font-medium" onClick={() => { statesTouched.current = true; setSelectedStates(ACTIVE_STATES.map((s) => s.code)); }}>Select all</button>
                    <button type="button" className="text-slate-500 hover:underline" onClick={() => { statesTouched.current = true; setSelectedStates([]); }}>Clear</button>
                  </div>
                </div>
                <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
                  {ACTIVE_STATES.map((s) => {
                    const count = inv[s.code] ?? 0;
                    return (
                    <label key={s.code} title={stateName(s.code)} className={cn("flex items-center gap-2 rounded-lg border px-3 py-2 cursor-pointer text-sm transition-colors select-none", selectedStates.includes(s.code) ? "border-red-500 bg-red-50 text-red-700 font-medium" : "border-slate-200 bg-white text-slate-600 hover:border-slate-300")}>
                      <Checkbox checked={selectedStates.includes(s.code)} onCheckedChange={() => toggleState(s.code)} className="h-3.5 w-3.5 shrink-0" />
                      <span>{s.code}</span>
                      {count > 0 ? (
                        <span className="ml-auto text-[10px] font-semibold text-emerald-600">{count}</span>
                      ) : (
                        <span className="ml-auto text-[9px] text-muted-foreground">fresh</span>
                      )}
                    </label>
                    );
                  })}
                </div>
                <p className="text-[10px] text-muted-foreground">
                  <span className="font-medium text-emerald-700">Green number</span> = leads in stock, ready now.
                  <span className="font-medium"> “fresh”</span> = none in stock yet — delivered fresh in real time as they&apos;re generated.
                </p>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-5">
              <div>
                <h2 className="text-xl font-semibold">Payment</h2>
                <p className="text-sm text-muted-foreground mt-1">Securely processed via Stripe. Card, Apple Pay, Google Pay, and ACH supported.</p>
              </div>
              {isAuthed && downline.length > 0 && (
                <div className="rounded-lg border border-slate-200 p-3">
                  <label className="text-sm font-medium">Deliver these leads to</label>
                  <p className="text-xs text-muted-foreground mb-2">Send this purchase straight to a downline agent on your team.</p>
                  <select
                    value={deliverToUserId}
                    onChange={(e) => setDeliverToUserId(e.target.value)}
                    className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
                  >
                    <option value="me">My own CRM</option>
                    {downline.map((m) => (
                      <option key={m.userId} value={m.userId}>{m.name ?? m.email}</option>
                    ))}
                  </select>
                </div>
              )}
              {isAuthed ? (
                <StripePaymentForm
                  items={paymentItems}
                  filterStates={selectedStates}
                  deliverToUserId={deliverToUserId === "me" ? null : deliverToUserId}
                  referralCode={REFERRAL_PROGRAM_ENABLED ? appliedCode?.code ?? null : null}
                  useBucks={REFERRAL_PROGRAM_ENABLED && useBucks && bucks !== null}
                  onSuccess={() => {
                    clear();
                    setStep(3);
                  }}
                />
              ) : (
                <CheckoutAuthPanel onAuthed={() => setJustAuthed(true)} />
              )}
            </div>
          )}

          {step === 3 && (
            <div className="text-center py-10">
              <div className="mx-auto h-14 w-14 grid place-items-center rounded-full bg-emerald-500/15 text-emerald-600 mb-4">
                <CheckCircle2 className="h-7 w-7" />
              </div>
              <h2 className="text-2xl font-semibold tracking-tight">Order placed</h2>
              <p className="mt-2 text-sm text-muted-foreground max-w-md mx-auto">
                Your leads are in the queue. First leads typically land in your dashboard within 24 hours; the rest deliver on a rolling basis as inventory is generated.
              </p>
              <div className="mt-6 flex justify-center gap-2">
                <Link href="/dashboard"><Button>Go to dashboard</Button></Link>
                <Link href="/orders"><Button variant="outline">View order history</Button></Link>
              </div>
            </div>
          )}

          {step === 1 && (
            <div className="flex justify-end mt-8 pt-6 border-t border-slate-200">
              <Button onClick={() => setStep(2)} disabled={items.length === 0 || belowMin || selectedStates.length === 0}>
                Continue to payment <ArrowRight className="h-4 w-4" />
              </Button>
            </div>
          )}
          {step === 2 && (
            <div className="mt-6 pt-4 border-t border-slate-200">
              <Button variant="ghost" size="sm" onClick={() => setStep(1)}>
                <ArrowLeft className="h-4 w-4" /> Back to cart
              </Button>
            </div>
          )}
        </Card>

        {/* Summary sidebar */}
        <div className="h-fit space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Order summary</CardTitle>
              <CardDescription>{count} leads across {items.length} {items.length === 1 ? "tier" : "tiers"}.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              {items.map((item) => {
                const pkg = findPackage(item.packageId);
                if (!pkg) return null;
                return (
                  <div key={item.packageId} className="flex justify-between gap-2">
                    <span className="text-muted-foreground truncate">{pkg.name} × {item.quantity}</span>
                    <span className="shrink-0">{formatCurrency(pkg.pricePerLead * item.quantity)}</span>
                  </div>
                );
              })}
              {REFERRAL_PROGRAM_ENABLED && priced.discountCents > 0 && (
                <div className="flex justify-between gap-2 text-emerald-700">
                  <span>Code {appliedCode?.code} ({Math.round(REFERRAL_DISCOUNT_RATE * 100)}% off fresh)</span>
                  <span className="shrink-0">−{formatCurrency(priced.discountCents / 100)}</span>
                </div>
              )}
              {REFERRAL_PROGRAM_ENABLED && priced.bucksAppliedCents > 0 && (
                <div className="flex justify-between gap-2 text-emerald-700">
                  <span>Advertisely Bucks</span>
                  <span className="shrink-0">−{formatCurrency(priced.bucksAppliedCents / 100)}</span>
                </div>
              )}
              <div className="border-t border-slate-200 pt-3 flex justify-between text-base">
                <span className="font-medium">Total</span>
                <span className="font-semibold text-gradient">
                  {formatCurrency((REFERRAL_PROGRAM_ENABLED ? priced.chargeCents : subtotalCents) / 100)}
                </span>
              </div>
            </CardContent>
          </Card>
          {REFERRAL_PROGRAM_ENABLED && isAuthed && step !== 3 && (
            <Card className="p-4 space-y-3">
              <div>
                <label className="text-sm font-medium">Referral code</label>
                <p className="text-[11px] text-muted-foreground">Have someone&apos;s code? Get {Math.round(REFERRAL_DISCOUNT_RATE * 100)}% off fresh leads.</p>
              </div>
              {appliedCode ? (
                <div className="flex items-center justify-between rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
                  <span>
                    <span className="font-mono font-semibold">{appliedCode.code}</span>
                    {appliedCode.ownerFirstName && <span className="text-xs"> · from {appliedCode.ownerFirstName}</span>}
                  </span>
                  <button
                    className="text-xs underline"
                    onClick={() => { setAppliedCode(null); setCodeInput(""); try { localStorage.removeItem("adv_ref_code"); } catch {} }}
                  >
                    Remove
                  </button>
                </div>
              ) : (
                <div className="flex gap-2">
                  <input
                    value={codeInput}
                    onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
                    onKeyDown={(e) => { if (e.key === "Enter") applyCode(codeInput); }}
                    placeholder="ENTER CODE"
                    className="h-9 flex-1 rounded-md border border-slate-300 px-3 font-mono text-sm uppercase focus:border-red-500 focus:outline-none"
                  />
                  <Button size="sm" variant="outline" onClick={() => applyCode(codeInput)} disabled={codeBusy || !codeInput.trim()}>
                    Apply
                  </Button>
                </div>
              )}
              {codeErr && <p className="text-[11px] text-rose-600">{codeErr}</p>}
              {bucks !== null && (
                <label className="flex items-center gap-2 border-t border-slate-100 pt-3 text-sm cursor-pointer select-none">
                  <Checkbox checked={useBucks} onCheckedChange={(v) => setUseBucks(!!v)} className="h-4 w-4" />
                  <span>
                    Use my Advertisely Bucks{" "}
                    <span className="font-semibold text-emerald-700">({formatCurrency(bucks / 100)} available)</span>
                  </span>
                </label>
              )}
            </Card>
          )}
          <Card className="p-4">
            <div className="flex items-center gap-2">
              <Badge variant="success">Compliant</Badge>
              <span className="text-xs">TCPA capture on every lead</span>
            </div>
            <p className="mt-2 text-[11px] text-muted-foreground">
              TrustedForm / Jornaya certificate on every record. Eligible replacements (disconnected, duplicate, over-age, out-of-state) are verified on review and capped at 20% of each order.
            </p>
          </Card>
        </div>
      </div>
    </div>
  );
}
