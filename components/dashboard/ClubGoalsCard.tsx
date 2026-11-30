"use client"

import { useEffect, useMemo } from "react"
import Link from "next/link"
import { Check } from "lucide-react"
import { useShallow } from "zustand/react/shallow"
import { useGameStore } from "@/store/game-store"
import { cn } from "@/lib/utils"
import { t, tRef } from "@/lib/i18n"
import { restoreFirstSession } from "@/lib/first-session"
import { clubGoalsView } from "@/engine/club-goals"
import type { GameSave } from "@/engine/save-types"
import { syncClubGoals } from "@/store/utils/club-goals-sync"
import { Panel } from "@/src/components/ui/Panel"

/**
 * Club goals (engine/club-goals.ts) in the guide's slot on Home: once the
 * first-session guide is finished or skipped, this card shows the current
 * chapter's goals, each with the screen where it is done and why it matters.
 * Not in a Draft Cup run, a pro career or between clubs (the view is null there).
 */
export function ClubGoalsCard() {
    const s = useGameStore(useShallow(st => ({
        initialized: st.isInitialized, loading: st.isLoading, active: st.activeMatchId, advancing: st.weekProgress,
        guide: st.firstSession,
        playerTeamId: st.playerTeamId, teams: st.teams, players: st.players, staff: st.staff, marketStaff: st.marketStaff,
        completedMatches: st.completedMatches, scheduledMatches: st.scheduledMatches, tournaments: st.tournaments,
        transferHistory: st.transferHistory, scoutedPlayers: st.scoutedPlayers, activeScoutingMission: st.activeScoutingMission,
        league: st.league, recordBook: st.recordBook, managerDetails: st.managerDetails, currentWeek: st.currentWeek,
        clubGoals: st.clubGoals, draftCup: st.draftCup, proCareer: st.proCareer, sandbox: st.sandbox, gameOverReason: st.gameOverReason,
    })))
    const guideActive = restoreFirstSession(s.guide).status === "active"
    const view = useMemo(() => clubGoalsView(s as unknown as GameSave), [s])

    // Goals completed away from the actions that check them (a scouting report done in the week) tick when Home opens;
    // an older career gets its first, quiet check here.
    const ready = s.initialized && !s.loading && !s.active && s.advancing == null
    useEffect(() => {
        if (ready) syncClubGoals(useGameStore.getState, useGameStore.setState)
    }, [ready, s.teams, s.completedMatches, s.transferHistory, s.scoutedPlayers, s.activeScoutingMission, s.staff, s.league, s.currentWeek])

    if (!ready || guideActive || !view) return null

    if (view.allDone) {
        if (!view.showAllDone) return null
        return (
            <section aria-label={t("goals.title")} className="flex min-h-11 items-center gap-2.5 rounded-lg border border-line bg-panel px-4 py-2 text-sm">
                <Check size={14} className="shrink-0 text-ink-3" aria-hidden="true" />
                <span className="font-semibold text-ink-1">{t("goals.title")}</span>
                <span className="min-w-0 truncate text-ink-3">{t("goals.allDone", { total: view.total })}</span>
            </section>
        )
    }

    const nextId = view.next?.id
    return (
        <Panel
            title={t("goals.title")}
            actions={<span className="text-xs tabular-nums text-ink-3">{t("goals.progress", { chapter: view.chapter, chapters: view.chapters, done: view.doneInChapter, total: view.totalInChapter })}</span>}
            bodyClassName="px-4 pb-3 pt-2"
            className="border-line-strong"
        >
            <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{tRef(view.chapterTitleRef)}</p>
            <ol className="space-y-0.5" aria-label={t("goals.list")}>
                {view.goals.map(goal => {
                    const title = tRef(goal.titleRef)
                    const reason = tRef(goal.reasonRef)
                    const isNext = goal.id === nextId
                    const mark = (
                        <span aria-hidden="true" className={cn("flex h-4 w-4 shrink-0 items-center justify-center rounded-full border", goal.done ? "border-line-strong text-ink-3" : isNext ? "border-ink-1" : "border-line-strong")}>
                            {goal.done && <Check size={10} strokeWidth={3} />}
                        </span>
                    )
                    if (goal.done) return (
                        <li key={goal.id} className="flex min-h-7 items-center gap-2.5 px-1 text-sm text-ink-3" title={reason}>
                            {mark}
                            <span className="min-w-0 truncate">{title}</span>
                            <span className="sr-only">{t("goals.done")}</span>
                        </li>
                    )
                    return (
                        <li key={goal.id} aria-current={isNext ? "step" : undefined}>
                            <Link href={goal.href} className="-mx-1 flex items-start gap-2.5 rounded-sm px-2 py-1 hover:bg-raised">
                                <span className="mt-0.5">{mark}</span>
                                <span className="min-w-0 flex-1">
                                    <span className={cn("block truncate text-sm", isNext ? "font-semibold text-ink-1" : "text-ink-2")} title={title}>{title}</span>
                                    <span className="block truncate text-xs text-ink-3" title={reason}>{reason}</span>
                                </span>
                            </Link>
                        </li>
                    )
                })}
            </ol>
        </Panel>
    )
}
