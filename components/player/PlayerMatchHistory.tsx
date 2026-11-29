"use client"
import { bracketRoundOf, stageName } from "@/lib/display-names"
import { t } from "@/lib/i18n"

import { useMemo, memo } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { formatGameCalendarDate } from "@/lib/game-calendar"
import { weekLabelShort, weekNumberText } from "@/lib/season-week"
import { useGameStore } from "@/store/game-store"
import { useShallow } from "zustand/react/shallow"
import { cn } from "@/lib/utils"
import { matchEventName } from "@/lib/tournament-instances"
import { FULL_TOURNAMENT_CALENDAR } from "@/data/tournament-calendar"
import { isLeagueMatchId } from "@/engine/season/regional-league"

/**
 * SQUAD-76 (audit 28): a stage as the history shows it: no bracket match
 * index ("Quarter-final 1" → the quarter-finals, "Round of 16 Match 1" → the
 * round of 16, SMOKEA-07) and an en dash in a Swiss record.
 */
export function historyStageName(stored: string): string {
    const s = bracketRoundOf(stored)
        .replace(/^(Swiss Round \d+ \(\d+)-(\d+\))$/, "$1–$2")
    return stageName(s)
}

/** SQUAD-76: the event a tournament match belongs to, named as on its result screen (none for league rounds and scrims). */
export function historyEventName(tournaments: ReadonlyArray<{ id: string; name?: string }> | undefined, tournamentId: string | null | undefined, week: number, gameStartDate?: string | null): string | undefined {
    if (!tournamentId || tournamentId === "SCRIM" || isLeagueMatchId(tournamentId)) return undefined
    const baseId = tournamentId.replace(/_s\d+$/, "")
    const def = FULL_TOURNAMENT_CALENDAR.find(d => d.id === tournamentId || d.id === baseId)
    return matchEventName(tournaments?.find(x => x.id === tournamentId)?.name, def?.name, tournamentId, week, gameStartDate)
}

export interface RecordedPerformance {
    matchId: string
    week: number
    /** Day of the week it was played (0 = the week's first day), when stored. */
    day?: number
    opponentId?: string
    opponentName: string
    event: string
    /** SQUAD-76: the tournament it was played in (none for league rounds, which name their league in the stage). */
    eventName?: string
    won: boolean
    ownScore: number
    oppScore: number
    kills: number
    deaths: number
    assists: number
    adr: number
    rating: number
}

/**
 * Matches with a recorded performance line for this player (newest first).
 * Side comes from the match-time lineup when the result stored one; current
 * roster membership is only a fallback for older saves.
 */
export function usePlayerPerformances(playerId: string): RecordedPerformance[] {
    const { completedMatches, teams, tournaments, gameStartDate } = useGameStore(useShallow(state => ({
        completedMatches: state.completedMatches,
        teams: state.teams,
        tournaments: state.tournaments,
        gameStartDate: state.gameStartDate,
    })))
    return useMemo(() => {
        const teamById = new Map(teams.map(t => [t.id, t]))
        const eventNameOf = (tournamentId: string | null | undefined, week: number) => historyEventName(tournaments, tournamentId, week, gameStartDate)
        const rows: (RecordedPerformance & { order: number })[] = []
        for (const [order, match] of completedMatches.entries()) {
            const stats = match.result?.playerStats?.[playerId]
            if (!stats) continue
            const lineups = (match.result as { lineups?: Record<string, string[]> }).lineups
            const onHome = lineups?.[match.homeTeamId]
                ? lineups[match.homeTeamId].includes(playerId)
                : !!teamById.get(match.homeTeamId)?.rosterIds.includes(playerId)
            const ownScore = onHome ? match.result.homeScore : match.result.awayScore
            const oppScore = onHome ? match.result.awayScore : match.result.homeScore
            const opponentId = onHome ? match.awayTeamId : match.homeTeamId
            const event = match.isScrim ? "SCRIM" : match.stage || (match.tournamentId && match.tournamentId !== "SCRIM" ? "TOURNAMENT" : "MATCH")
            rows.push({
                matchId: match.id,
                week: match.week,
                day: match.day,
                order,
                opponentId,
                opponentName: teamById.get(opponentId)?.name ?? t("common.unknown"),
                event,
                eventName: match.isScrim ? undefined : eventNameOf(match.tournamentId, match.week),
                won: ownScore > oppScore,
                ownScore,
                oppScore,
                kills: stats.kills ?? 0,
                deaths: stats.deaths ?? 0,
                assists: stats.assists ?? 0,
                adr: stats.adr ?? 0,
                rating: stats.rating ?? 0,
            })
        }
        // SQUAD-42: newest first by week, then day, then the order they were played.
        return rows
            .sort((a, b) => b.week - a.week || (b.day ?? 6) - (a.day ?? 6) || b.order - a.order)
            .map(({ order: _order, ...row }) => row)
    }, [completedMatches, teams, tournaments, gameStartDate, playerId])
}

interface PlayerMatchHistoryProps {
    playerId: string
    limit?: number
}

/** PlayerMatchHistory — dense table of recorded performances, rows open the match report. */
export const PlayerMatchHistory = memo(function PlayerMatchHistory({ playerId, limit = 10 }: PlayerMatchHistoryProps) {
    const getDateForWeek = useGameStore(state => state.getDateForWeek)
    const currentWeek = useGameStore(state => state.currentWeek)
    // SQUAD-42: the day it was played (the week's start plus its day), in the interface language.
    const playedOn = (r: RecordedPerformance) => {
        const date = new Date(getDateForWeek(r.week))
        date.setUTCDate(date.getUTCDate() + (r.day ?? 0))
        return formatGameCalendarDate(date, { month: "short", day: "numeric" })
    }
    const router = useRouter()
    const rows = usePlayerPerformances(playerId)
    const shown = rows.slice(0, limit)

    if (shown.length === 0) {
        return (
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-5">
                <p className="text-sm text-ink-3">{t("history.empty")}</p>
                <Link href="/tournaments" className="text-sm font-semibold text-ink-2 hover:text-gold">{t("history.findEvent")}</Link>
            </div>
        )
    }

    return (
        <div className="overflow-x-auto">
            <table data-slot="table" className="w-full min-w-[720px] border-collapse text-left">
                <thead data-slot="table-header">
                    <tr className="border-b border-line">
                        <th data-slot="table-head" className="pl-4">{t("history.col.week")}</th>
                        <th data-slot="table-head" className="px-3">{t("history.col.opponent")}</th>
                        <th data-slot="table-head" className="px-3">{t("history.col.event")}</th>
                        <th data-slot="table-head" className="px-3 text-center">{t("history.col.result")}</th>
                        <th data-slot="table-head" className="px-3 text-right">K–D–A</th>
                        <th data-slot="table-head" className="px-3 text-right">ADR</th>
                        <th data-slot="table-head" className="pr-4 text-right">{t("career.rating")}</th>
                    </tr>
                </thead>
                <tbody>
                    {shown.map(r => (
                        <tr
                            key={r.matchId}
                            data-slot="table-row"
                            tabIndex={0}
                            onClick={() => router.push(`/match/${r.matchId}/result`)}
                            onKeyDown={e => { if (e.key === "Enter") router.push(`/match/${r.matchId}/result`) }}
                            aria-label={t("history.aria", { week: weekNumberText(r.week, currentWeek), opponent: r.opponentName })}
                            className="h-11 cursor-pointer border-b border-line outline-none focus-visible:bg-hover"
                        >
                            <td className="pl-4 text-sm tabular-nums text-ink-2">
                                {weekLabelShort(r.week, currentWeek)}
                                <span className="ml-2 text-xs text-ink-3">{playedOn(r)}</span>
                            </td>
                            <td className="max-w-[220px] truncate px-3 text-sm font-semibold text-ink-1">{r.opponentName}</td>
                            {(() => {
                                const stage = r.event === "SCRIM" ? t("common.scrim") : r.event === "TOURNAMENT" ? (r.eventName ? "" : t("history.tournament")) : r.event === "MATCH" ? t("common.match") : historyStageName(r.event)
                                const label = [r.eventName, stage].filter(Boolean).join(" · ")
                                return <td className="max-w-[320px] truncate px-3 text-sm text-ink-3" title={label}>{label}</td>
                            })()}
                            <td className="px-3 text-center text-sm tabular-nums">
                                <span className={cn("mr-2 font-semibold", r.won ? "text-positive" : "text-ink-3")}>{r.won ? t("common.win.short") : t("common.loss.short")}</span>
                                <span className="text-ink-2">{r.ownScore}–{r.oppScore}</span>
                            </td>
                            <td className="px-3 text-right text-sm tabular-nums text-ink-2">{r.kills}–{r.deaths}–{r.assists}</td>
                            <td className="px-3 text-right text-sm tabular-nums text-ink-2">{Math.round(r.adr)}</td>
                            <td className={cn("pr-4 text-right text-sm font-semibold tabular-nums", r.rating >= 1.2 ? "text-positive" : "text-ink-1")}>{r.rating.toFixed(2)}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
            {rows.length > shown.length && (
                <p className="border-t border-line px-4 py-2.5 text-xs text-ink-3">{t("history.showingLatest", { shown: shown.length, total: rows.length })}</p>
            )}
        </div>
    )
})

export default PlayerMatchHistory
