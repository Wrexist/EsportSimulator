"use client"
import { Trans } from "@/lib/trans"
import { t, tn, tRef } from "@/lib/i18n"

import { useFocusTrap } from "@/lib/accessibility"

import React, { useState, useEffect, useRef } from "react"
import { createPortal } from "react-dom"
import Image from "next/image"
import { useGameStore } from "@/store/game-store"
import { useShallow } from "zustand/react/shallow"
import { useCurrentTeam } from "@/hooks/useCurrentTeam"
import { STAFF_ACCEPT_SHARE, staffAcceptsOffer, staffAskingWage, staffMinAcceptable } from "@/components/staff/staff-asking"
import { Button } from "@/components/ui/button"
import { Slider } from "@/components/ui/slider"
import { CountryFlag } from "@/components/ui/CountryFlag"
import { CheckCircle2, X } from "lucide-react"
import { cn } from "@/lib/utils"

import { formatCurrency } from "@/lib/utils-extended"
import { quoteStaffHire, runwayDisplay, settlementsLeft } from "@/engine/finance-forecast"
import { roleLabel, scoutReportTier, specializationLabel } from "@/components/staff/staff-effects"
interface StaffNegotiationModalProps {
    staffId: string
    isOpen: boolean
    onClose: () => void
    isRenewal?: boolean
}

type NegotiationStage = "OFFER" | "SUCCESS" | "FAILED"

const MAX_STAFF_SALARY = 2_000_000
const MAX_STAFF_SIGNING_BONUS = 10_000_000
const MIN_CONTRACT_WEEKS = 12
const MAX_CONTRACT_WEEKS = 156

export function StaffNegotiationModal({ staffId, isOpen, onClose, isRenewal = false }: StaffNegotiationModalProps) {
    const { marketStaff, staff: activeStaff, hireStaff, renewStaffContract, currentWeek, saveId, players, contracts, academyCount } = useGameStore(useShallow(state => ({
        marketStaff: state.marketStaff,
        players: state.players,
        contracts: state.contracts,
        academyCount: state.academyPlayers.length,
        staff: state.staff,
        hireStaff: state.hireStaff,
        renewStaffContract: state.renewStaffContract,
        currentWeek: state.currentWeek,
        saveId: state.saveId,
    })))

    // Find staff member in Market OR Active Staff (for renewals). A hire
    // removes them from the market, so keep the last match around for the
    // confirmation screen (it used to vanish the moment the hire landed).
    const liveMember = isRenewal
        ? activeStaff.find(s => s.id === staffId)
        : marketStaff.find(s => s.id === staffId) ?? activeStaff.find(s => s.id === staffId)
    const lastMember = useRef(liveMember)
    if (liveMember) lastMember.current = liveMember
    const staffMember = liveMember ?? lastMember.current

    const myTeam = useCurrentTeam()
    // SQUAD-07: one figure for "Asking", the prefill and what is accepted.
    const askContext = { isRenewal, saveId, currentWeek, teamId: myTeam?.id }
    const askingWage = staffMember ? staffAskingWage(staffMember, askContext) : 0

    // Local State
    const [stage, setStage] = useState<NegotiationStage>("OFFER")
    const [salaryOffer, setSalaryOffer] = useState<number>(0)
    const [durationOffer, setDurationOffer] = useState<number>(52) // 1 year default
    const [negotiationLog, setNegotiationLog] = useState<string[]>([])

    // Reset when opening or changing staff. Deliberately gated on staffId
    // (not staffMember object) so an unrelated salary update on the same
    // staff member while the modal is open doesn't reset the negotiation
    // state mid-flow.
    useEffect(() => {
        if (isOpen && staffMember) {
            setStage("OFFER")
            setSalaryOffer(askingWage)
            setDurationOffer(52)
            setNegotiationLog([])
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isOpen, staffId, isRenewal])

    const dialogRef = useFocusTrap(isOpen && !!staffMember, onClose)
    if (!isOpen || !staffMember) return null

    const handleOfferSubmit = () => {
        // AI Logic for Staff Negotiation
        // Staff are generally more stable, but won't accept lowballs.

        const sanitizedSalaryOffer = Math.max(0, Math.min(MAX_STAFF_SALARY, Math.floor(salaryOffer)))
        const sanitizedDuration = Math.max(MIN_CONTRACT_WEEKS, Math.min(MAX_CONTRACT_WEEKS, Math.floor(durationOffer)))
        // Rarity, renewal raise, contract length and a seeded ±5% (staff-asking.ts).
        const minAcceptable = staffMinAcceptable(staffMember, { ...askContext, duration: sanitizedDuration })

        // Accept if within 3% of target (avoids absurd $1 rejections)
        if (staffAcceptsOffer(sanitizedSalaryOffer, minAcceptable)) {
            // Execute Transaction
            if (isRenewal) {
                const result = renewStaffContract(staffId, sanitizedSalaryOffer, sanitizedDuration)
                if (!result.success) {
                    setNegotiationLog(prev => [...prev, result.ref ? tRef(result.ref) : result.message])
                    return
                }
                setNegotiationLog(prev => [...prev, t("st.neg.accepted", { name: staffMember.name })])
                setStage("SUCCESS")
            } else {
                // Determine signing bonus (2 weeks salary)
                const signingBonus = Math.min(MAX_STAFF_SIGNING_BONUS, sanitizedSalaryOffer * 2)
                const result = hireStaff(staffId, { salary: sanitizedSalaryOffer, duration: sanitizedDuration, signingBonus })
                if (result.success) {
                    setNegotiationLog(prev => [...prev, t("st.neg.accepted", { name: staffMember.name })])
                    setStage("SUCCESS")
                } else {
                    setNegotiationLog(prev => [...prev, result.ref ? tRef(result.ref) : result.message])
                }
            }

        } else {
            setNegotiationLog(prev => [...prev, t("st.neg.rejected", { name: staffMember.name, amount: formatCurrency(Math.ceil(minAcceptable * STAFF_ACCEPT_SHARE), "$", false) })])
        }
    }

    const signingBonus = Math.min(MAX_STAFF_SIGNING_BONUS, Math.max(0, Math.floor(salaryOffer)) * 2)
    const funds = myTeam?.budget ?? 0
    // MARKET-07 (2026-11-28): why Send offer is off, said next to it.
    const fundsShort = !isRenewal && funds < signingBonus
    // MARKET-08 (2026-11-28): the weekly net and runway after the deal, as the player deal panel shows them.
    const quote = myTeam && salaryOffer > 0
        ? quoteStaffHire(myTeam, players, contracts, activeStaff, currentWeek, staffMember, Math.floor(salaryOffer), Math.max(MIN_CONTRACT_WEEKS, Math.min(MAX_CONTRACT_WEEKS, Math.floor(durationOffer))), isRenewal ? 0 : signingBonus, academyCount)
        : null

    if (typeof window === "undefined") return null

    return createPortal(
        <div className="fixed inset-0 z-modal flex items-center justify-center bg-ink/80 p-4">
            <div
                ref={dialogRef} tabIndex={-1} role="dialog"
                aria-modal="true"
                aria-labelledby="modal-title-staff-negotiation"
                className="flex h-[min(560px,calc(100dvh-2rem))] w-full max-w-3xl overflow-hidden rounded-[10px] border border-line-strong bg-panel"
            >
                {/* Left: who you're negotiating with */}
                <div className="flex w-[260px] shrink-0 flex-col overflow-y-auto border-r border-line bg-raised p-5">
                    <div className="relative mb-4 h-20 w-20 overflow-hidden rounded-lg bg-hover">
                        <Image src={staffMember.portraitPath || "/staff_placeholder.webp"} alt={staffMember.name} fill className="object-cover" />
                    </div>
                    <h2 id="modal-title-staff-negotiation" className="font-display text-2xl font-bold uppercase leading-tight text-ink-1">{staffMember.name}</h2>
                    <div className="mt-1 flex items-center gap-2 text-sm text-ink-2">
                        {staffMember.nationality && <CountryFlag country={staffMember.nationality} size={14} />}
                        <span>{roleLabel(staffMember.role)}</span>
                        {staffMember.rarity && <span className="text-ink-3">· {t(`st.rarity.${staffMember.rarity}`)}</span>}
                    </div>
                    <dl className="mt-5 divide-y divide-line rounded-lg border border-line bg-panel text-sm">
                        <div className="flex justify-between px-3 py-2"><dt className="text-ink-3">{t("st.neg.level")}</dt><dd className="font-semibold text-ink-1">{staffMember.role === "scout" ? t(`recruit.level.${scoutReportTier(staffMember)}`) : staffMember.level}</dd></div>
                        <div className="flex justify-between gap-3 px-3 py-2"><dt className="text-ink-3">{t("st.neg.specialty")}</dt><dd className="truncate font-semibold text-ink-1">{specializationLabel(staffMember.specialization)}</dd></div>
                        {/* SQUAD-44: once signed, the record is the agreed wage (re-running the asking formula on it showed a different "Asking"). */}
                        {stage === "SUCCESS"
                            ? <div className="flex justify-between px-3 py-2"><dt className="text-ink-3">{t("st.neg.wageShort")}</dt><dd className="font-semibold tabular-nums text-ink-1">{t("st.neg.perWeek", { amount: formatCurrency(salaryOffer, "$", false) })}</dd></div>
                            : <div className="flex justify-between px-3 py-2"><dt className="text-ink-3">{isRenewal ? t("st.neg.currentWage") : t("st.neg.asking")}</dt><dd className="font-semibold tabular-nums text-ink-1">{t("st.neg.perWeek", { amount: formatCurrency(isRenewal ? staffMember.salaryPerWeek : askingWage, "$", false) })}</dd></div>}
                    </dl>
                </div>

                {/* Right: the offer */}
                <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                    <div className="flex items-start justify-between border-b border-line px-6 py-4">
                        {/* SQUAD-44: the offer title and its "asking wage" intro only while making the offer; the result has its own heading. */}
                        <div>
                            {stage === "OFFER" && <>
                                {/* SQUAD-09: the same title style as the other dialogs in this area. */}
                                <h3 data-slot="dialog-title" className="text-ink-1">{isRenewal ? t("st.neg.renewal") : t("st.neg.offer")}</h3>
                                <p className="mt-1 text-sm text-ink-3">{isRenewal ? t("st.neg.renewalHint") : t("st.neg.offerHint")}</p>
                            </>}
                        </div>
                        <button onClick={onClose} className="rounded p-1.5 text-ink-3 transition-colors hover:bg-hover hover:text-ink-1" aria-label={t("st.neg.close")}>
                            <X size={18} />
                        </button>
                    </div>

                    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-5">
                        {stage === "OFFER" && (
                            <div className="space-y-6">
                                <label className="block">
                                    <span className="mb-2 block text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{t("st.neg.wage")}</span>
                                    <span className="flex items-center gap-2 rounded border border-line bg-shell px-3 focus-within:border-gold">
                                        <span className="text-xl text-ink-3">$</span>
                                        <input
                                            type="number"
                                            aria-label={t("st.neg.wageAria")} value={salaryOffer}
                                            onChange={(e) => {
                                                const val = Number(e.target.value)
                                                if (!Number.isFinite(val)) {
                                                    setSalaryOffer(0)
                                                    return
                                                }
                                                setSalaryOffer(Math.max(0, Math.min(MAX_STAFF_SALARY, Math.floor(val))))
                                            }}
                                            className="h-12 w-full border-none bg-transparent font-display text-3xl font-bold tabular-nums text-ink-1 focus:outline-hidden"
                                        />
                                    </span>
                                    {!isRenewal && (
                                        <span className="mt-2 block text-xs text-ink-3">
                                            <Trans k="st.neg.signOn" params={{ amount: formatCurrency(signingBonus, "$", false) }} tags={{ b: x => <span className="font-semibold tabular-nums text-ink-1">{x}</span> }} />
                                        </span>
                                    )}
                                </label>

                                <div>
                                    <div className="mb-3 flex items-baseline justify-between">
                                        <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{t("st.neg.length")}</span>
                                        <span className="text-sm text-ink-2"><Trans k="st.neg.lengthValue" params={{ n: durationOffer, end: currentWeek + durationOffer }} tags={{ b: x => <span className="font-display text-xl font-bold tabular-nums text-ink-1">{x}</span> }} /></span>
                                    </div>
                                    <Slider
                                        aria-label={t("st.neg.durationAria")} aria-valuetext={t("st.neg.weeks", { n: durationOffer })} value={[durationOffer]}
                                        onValueChange={(v) => setDurationOffer(Math.max(MIN_CONTRACT_WEEKS, Math.min(MAX_CONTRACT_WEEKS, Math.floor(v[0] || 52))))}
                                        min={MIN_CONTRACT_WEEKS}
                                        max={MAX_CONTRACT_WEEKS}
                                        step={4}
                                    />
                                    <p className="mt-2 text-xs text-ink-3">{t("st.neg.longHint")}</p>
                                </div>

                                {/* C8: every cost of the deal on one card. */}
                                <dl className="divide-y divide-line rounded-lg border border-line text-sm" data-testid="staff-cost-breakdown">
                                    {!isRenewal && <div className="flex justify-between px-3 py-2"><dt className="text-ink-3">{t("st.neg.now")}</dt><dd className="font-semibold tabular-nums text-ink-1">{formatCurrency(signingBonus, "$", false)}</dd></div>}
                                    <div className="flex justify-between px-3 py-2"><dt className="text-ink-3">{t("st.neg.everyWeek")}</dt><dd className="font-semibold tabular-nums text-ink-1">{formatCurrency(salaryOffer, "$", false)}</dd></div>
                                    <div className="flex justify-between px-3 py-2"><dt className="text-ink-3">{t("st.neg.total", { n: durationOffer })}</dt><dd className="font-semibold tabular-nums text-ink-1">{formatCurrency((isRenewal ? 0 : signingBonus) + Math.max(0, Math.floor(salaryOffer)) * settlementsLeft(currentWeek + durationOffer, currentWeek), "$", false)}</dd></div>
                                    {quote && <div className="flex justify-between px-3 py-2"><dt className="text-ink-3">{t("terms.weeklyNet")}</dt><dd className={cn("font-semibold tabular-nums", quote.weeklyNet < 0 ? "text-negative" : "text-positive")}>{formatCurrency(quote.weeklyNet, "$", false)}</dd></div>}
                                    {quote && <div className="flex justify-between px-3 py-2"><dt className="text-ink-3">{t("terms.runway")}</dt><dd className={cn("font-semibold tabular-nums", quote.runwayWeeks < 12 ? "text-caution" : "text-ink-1")}>{runwayDisplay(quote.runwayWeeks, quote.weeklyNet) === "none" ? t("terms.noDeficit") : runwayDisplay(quote.runwayWeeks, quote.weeklyNet) === "long" ? t("terms.runwayLong") : tn("deal.weeks", quote.runwayWeeks)}</dd></div>}
                                </dl>

                                <div className="flex items-center justify-between text-sm">
                                    <span className="text-ink-3">{t("st.neg.budget")}</span>
                                    <span className={cn("font-semibold tabular-nums", myTeam && myTeam.budget < signingBonus ? "text-negative" : "text-ink-1")}>
                                        {formatCurrency(funds, "$", false)}
                                    </span>
                                </div>
                            </div>
                        )}

                        {stage === "SUCCESS" && (
                            <div className="space-y-5 py-4 text-center">
                                <CheckCircle2 size={40} className="mx-auto text-positive" />
                                <div>
                                    <h2 className="font-display text-3xl font-bold uppercase text-ink-1">{isRenewal ? t("st.neg.renewed") : t("st.neg.welcome")}</h2>
                                    <p className="mt-1 text-sm text-ink-3">{t("st.neg.agreed", { name: staffMember.name })}</p>
                                </div>
                                <dl className="mx-auto max-w-xs divide-y divide-line rounded-lg border border-line text-sm">
                                    <div className="flex justify-between px-3 py-2"><dt className="text-ink-3">{t("st.neg.wageShort")}</dt><dd className="font-semibold tabular-nums text-ink-1">{t("st.neg.perWeek", { amount: formatCurrency(salaryOffer, "$", false) })}</dd></div>
                                    <div className="flex justify-between px-3 py-2"><dt className="text-ink-3">{t("st.neg.length")}</dt><dd className="font-semibold tabular-nums text-ink-1">{t("st.neg.weeks", { n: durationOffer })}</dd></div>
                                </dl>
                                <Button onClick={onClose} className="h-11 w-full">{t("st.neg.done")}</Button>
                            </div>
                        )}
                    </div>
                    {/* SQUAD-09: the offer button sits in a footer, never cut off by the scroll area. */}
                    {stage === "OFFER" && (
                        <div className="space-y-3 border-t border-line px-6 py-4">
                            {negotiationLog.length > 0 && (
                                <ul aria-live="polite" className="space-y-1 rounded-lg border border-line bg-raised px-3 py-2.5 text-sm text-ink-2">
                                    {negotiationLog.map((log, i) => <li key={i}>{log}</li>)}
                                </ul>
                            )}
                            {fundsShort && (
                                <p role="status" className="text-sm text-negative">
                                    {t("st.neg.short", { fee: formatCurrency(signingBonus, "$", false), funds: formatCurrency(funds, "$", false), short: formatCurrency(signingBonus - funds, "$", false) })}
                                </p>
                            )}
                            <Button
                                onClick={handleOfferSubmit}
                                disabled={fundsShort}
                                className="h-11 w-full"
                            >
                                {isRenewal ? t("st.neg.offerRenewal") : t("st.neg.send")}
                            </Button>
                        </div>
                    )}
                </div>
            </div>
        </div>,
        document.body
    )
}
