"use client"

import { useEffect, useMemo, useRef } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Check } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { useGameStore } from '@/store/game-store'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { FIRST_SESSION_STEPS, firstSessionGuidance, firstSessionLabel, firstSessionNextStep, restoreFirstSession } from '@/lib/first-session'
import { getBoardSanctionedFee } from '@/engine/board-expectations'
import { EconomyEngine } from '@/engine/economy-engine'
import { t } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { selectPlayableMatchId } from '@/lib/playable-match'

/**
 * First-session objective chain (L22). A small, nonmodal "next step" card driven by career state.
 * Home shows the full five-step checklist; other management pages show only the next step.
 * It disappears once the guide is complete or skipped (replay from Settings); on Home the club
 * goals card (ClubGoalsCard) then takes the same slot.
 */
export function GettingStartedChecklist({ compact = false }: { compact?: boolean }) {
    const pathname = usePathname()
    const state = useGameStore(useShallow(s => ({
        guide: s.firstSession, initialized: s.isInitialized, loading: s.isLoading, teamId: s.playerTeamId,
        teams: s.teams, players: s.players, matches: s.scheduledMatches, completed: s.completedMatches,
        week: s.currentWeek, active: s.activeMatchId, ended: s.gameOverReason,
        review: s.reviewGuideStep, sync: s.syncFirstSession, dismiss: s.completeTutorial,
        academy: s.academyPlayers, events: s.eventsLog, startDate: s.gameStartDate,
        board: s.boardState, contracts: s.contracts, staff: s.staff,
    })))
    const dueMatchId = useGameStore(selectPlayableMatchId)
    const guide = restoreFirstSession(state.guide)
    const team = state.teams.find(t => t.id === state.teamId)
    const rosterKey = team?.rosterIds.join(',') ?? ''
    const lastResultId = state.completed[state.completed.length - 1]?.id

    // Record steps proven by the career itself: a signing, a management choice (the club, the
    // academy or an answered inbox decision changed), a played result, the week advancing.
    const { sync, initialized, loading, active } = state
    useEffect(() => {
        if (initialized && !loading && !active && guide.status === 'active') sync()
    }, [sync, initialized, loading, active, guide.status, rosterKey, lastResultId, state.week, team, state.academy, state.events])

    // Finishing the guide is said once, not just by the card disappearing (START-69, NEWPLAYER-12).
    // SMOKE-A-04: the week that finishes it opens its report; the toast waits until
    // the week has finished and that report is closed instead of appearing under it.
    const reportOpen = useGameStore(s => s.weekReportOpen != null)
    const lastStatus = useRef(guide.status)
    const toastPending = useRef(false)
    useEffect(() => {
        if (lastStatus.current === 'active' && guide.status === 'complete') toastPending.current = true
        lastStatus.current = guide.status
        if (toastPending.current && !reportOpen && !state.loading) {
            toastPending.current = false
            toast.success(t("firstSession.completeToast"))
        }
    }, [guide.status, reportOpen, state.loading])

    // The budget step states the fee cap, the weekly margin and the board's cash target (NEWPLAYER-25).
    const budgetStep = guide.status === 'active' && firstSessionNextStep(guide) === 'budget'
    const { board, contracts, staff, players, academy } = state
    const budgetFacts = useMemo(() => {
        if (!budgetStep || !team) return undefined
        const weeklyNet = EconomyEngine.processWeeklyFinances(team, players, contracts, staff, state.week + 1, academy?.length ?? 0).net
        const cashTarget = board?.objectives?.find(o => o.id === "finance")?.target ?? null
        return { maxFee: getBoardSanctionedFee(board, team.budget).maxFee, weeklyNet, cashTarget }
    }, [budgetStep, team, players, contracts, staff, state.week, academy?.length, board])

    // START-33: the visible words are the accessible name; where it comes back is said after skipping.
    const skip = () => {
        state.dismiss()
        toast.info(t("firstSession.skipLabel"))
    }

    if (!state.initialized || state.loading || state.ended || !team || guide.status !== 'active' || state.active) return null
    const next = firstSessionGuidance(guide, { team, players: state.players, matches: state.matches, completed: state.completed, currentWeek: state.week, activeMatchId: state.active, dueMatchId, gameStartDate: state.startDate, budgetFacts })
    if (!next) return null
    const canReview = next.reviewPath !== '' && pathname === next.reviewPath
    // "/week#weekly-focus" is the page the player is on at "/week" (START-54).
    const onActionPage = next.action.href.split('#')[0] === pathname
    const done = guide.reviewed.length

    // Away from the step's own page the compact guide is one line, so it does not push the page down.
    if (compact && !canReview && !onActionPage) {
        return (
            <section aria-label={t("firstSession.title")} className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-line bg-panel px-4 py-1.5 text-sm">
                <span className="font-semibold text-ink-1">{t("firstSession.title")} <span className="ml-1 text-xs font-normal tabular-nums text-ink-3">{t("firstSession.progress", { done, total: FIRST_SESSION_STEPS.length })}</span></span>
                <span className="min-w-0 truncate text-ink-2">{t("firstSession.next", { step: next.title })}</span>
                <span className="ml-auto flex items-center gap-2">
                    <Button asChild size="sm" variant="outline"><Link href={next.action.href}>{next.action.label}</Link></Button>
                    <button type="button" onClick={skip} className="rounded-sm text-xs font-medium text-ink-3 hover:text-ink-1" title={t("firstSession.skipLabel")}>{t("firstSession.skip")}</button>
                </span>
            </section>
        )
    }

    return (
        <section aria-labelledby="first-session-title" className="rounded-lg border border-line-strong bg-panel">
            <header className="flex min-h-11 items-center justify-between gap-4 border-b border-line px-4 py-2">
                <p id="first-session-title" className="text-sm font-semibold text-ink-1">
                    {t("firstSession.title")} <span className="ml-2 text-xs font-normal tabular-nums text-ink-3">{t("firstSession.progressDone", { done, total: FIRST_SESSION_STEPS.length })}</span>
                </p>
                <button type="button" onClick={skip} className="rounded-sm text-xs font-medium text-ink-3 hover:text-ink-1" title={t("firstSession.skipLabel")}>{t("firstSession.skip")}</button>
            </header>

            <div className="p-4">
                {!compact && (
                    <ol className="mb-3 space-y-1.5" aria-label={t("firstSession.steps")}>
                        {FIRST_SESSION_STEPS.map(step => {
                            const isDone = guide.reviewed.includes(step)
                            const isCurrent = step === next.step
                            return (
                                <li key={step} aria-current={isCurrent ? 'step' : undefined} className={cn('flex items-center gap-2.5 text-sm', isDone ? 'text-ink-3' : isCurrent ? 'font-semibold text-ink-1' : 'text-ink-2')}>
                                    <span aria-hidden="true" className={cn('flex h-4 w-4 shrink-0 items-center justify-center rounded-full border', isDone ? 'border-positive bg-positive text-ink' : isCurrent ? 'border-ink-1' : 'border-line-strong')}>
                                        {isDone && <Check size={10} strokeWidth={3} />}
                                    </span>
                                    <span className={isDone ? 'line-through' : undefined}>{firstSessionLabel(step)}</span>
                                    <span className="sr-only">{isDone ? t('firstSession.stepDone') : isCurrent ? t('firstSession.stepNext') : ''}</span>
                                </li>
                            )
                        })}
                    </ol>
                )}

                <div className={compact ? undefined : 'border-t border-line pt-3'}>
                    <h2 className="text-sm font-semibold text-ink-1">{next.title}</h2>
                    <p className="mt-1 text-sm leading-relaxed text-ink-2">{next.detail}</p>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                        {canReview
                            ? <Button size="sm" variant="outline" onClick={() => state.review(next.step)}>{next.reviewLabel}</Button>
                            : !onActionPage && <Button asChild size="sm" variant="outline"><Link href={next.action.href}>{next.action.label}</Link></Button>}
                        {!compact && next.alternatives.map(link => (
                            <Button key={link.href} asChild size="sm" variant="ghost"><Link href={link.href}>{link.label}</Link></Button>
                        ))}
                    </div>
                    <details className="mt-3 text-xs text-ink-3">
                        <summary className="cursor-pointer rounded-sm hover:text-ink-1">{t("firstSession.why")}</summary>
                        <p className="mt-1 leading-relaxed">{next.help}</p>
                    </details>
                </div>
            </div>
        </section>
    )
}
