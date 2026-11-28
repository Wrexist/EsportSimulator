"use client"

/**
 * "Up next" on Home (progression update B1): one slim row under the header,
 * three cells (this week, this split, career), each one line with a link and
 * a thin neutral meter where there is a number. What goes in each cell is
 * decided in lib/progress-next.ts (the priority rules are documented there);
 * this file only puts the words together and renders.
 */

import { useMemo } from "react"
import Link from "next/link"
import { useShallow } from "zustand/react/shallow"
import { useGameStore } from "@/store/game-store"
import { Meter } from "@/src/components/ui/Meter"
import { cn } from "@/lib/utils"
import { t } from "@/lib/i18n"
import { guideStep, upNext, type UpNextSource } from "@/lib/progress-next"
import { careerLine, splitLine, weekLine, type UpNextLine } from "./up-next-text"

function Cell({ line }: { line: UpNextLine }) {
    return (
        <Link href={line.href} title={line.title} className="flex min-w-0 items-center gap-3 px-4 py-2 transition-colors hover:bg-raised">
            <span className="shrink-0 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{line.label}</span>
            <span className={cn("min-w-0 flex-1 line-clamp-2 text-sm leading-snug tabular-nums", line.reached ? "font-semibold text-gold" : "text-ink-1")}>{line.text}</span>
            {line.pct !== undefined && <Meter value={line.pct} label={line.label} tone="neutral" showValue={false} className="shrink-0" trackClassName="h-1 w-12" />}
        </Link>
    )
}

export function UpNextStrip() {
    const s = useGameStore(useShallow(st => ({
        initialized: st.isInitialized, loading: st.isLoading,
        currentWeek: st.currentWeek, currentDay: st.currentDay, timeMode: st.timeMode, gameStartDate: st.gameStartDate,
        playerTeamId: st.playerTeamId, teams: st.teams, players: st.players, staff: st.staff,
        scheduledMatches: st.scheduledMatches, completedMatches: st.completedMatches, tournaments: st.tournaments,
        eventsLog: st.eventsLog, league: st.league, boardState: st.boardState, managerDetails: st.managerDetails,
        firstSession: st.firstSession, draftCup: st.draftCup, proCareer: st.proCareer, sandbox: st.sandbox, gameOverReason: st.gameOverReason,
        recordBook: st.recordBook, clubGoals: st.clubGoals, transferHistory: st.transferHistory,
        scoutedPlayers: st.scoutedPlayers, activeScoutingMission: st.activeScoutingMission,
    })))
    const view = useMemo(() => {
        const src = s as unknown as UpNextSource
        // On Home the Club goals card takes the guide's slot once the guide has ended: the strip does not repeat its goal.
        return upNext(src, { clubGoalsShown: guideStep(src) === null })
    }, [s])
    if (!s.initialized || s.loading || !view) return null

    const lines = [weekLine(view.week, s.teams, s.gameStartDate), ...(view.split ? [splitLine(view.split)] : []), ...(view.career ? [careerLine(view.career)] : [])]
    return (
        <nav aria-label={t("upNext.title")} className={cn("grid grid-cols-1 divide-y divide-line overflow-hidden rounded-lg border border-line bg-panel md:divide-y-0 md:divide-x", lines.length === 3 ? "md:grid-cols-3" : lines.length === 2 ? "md:grid-cols-2" : "md:grid-cols-1")}>
            {lines.map(line => <Cell key={line.label} line={line} />)}
        </nav>
    )
}
