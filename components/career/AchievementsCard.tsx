"use client"

/**
 * Achievements on the Career page (progression A5): how many are unlocked,
 * the three nearest locked ones with their progress where it is a count,
 * and a link to the full list (Settings → Achievements). Hidden ones stay
 * hidden. Nothing shows where achievements are not earned: the demo, a
 * sandbox save, a Draft Cup or Weekly Challenge run, an active pro career.
 */

import { useEffect, useMemo, useState } from "react"
import Link from "next/link"
import { ArrowUpRight } from "lucide-react"
import { useShallow } from "zustand/react/shallow"
import { useGameStore } from "@/store/game-store"
import { Panel } from "@/src/components/ui/Panel"
import { Meter } from "@/src/components/ui/Meter"
import { steamService, type Achievement } from "@/engine/steam-service"
import { officialCareerWins } from "@/engine/processors/post-tick-achievements"
import { isMajorTournament } from "@/engine/official-stats"
import type { GameSave } from "@/engine/save-types"
import { achievementSummary, type AchievementProgress } from "@/lib/achievement-progress"
import { IS_DEMO } from "@/lib/edition"
import { formatCurrency } from "@/lib/utils-extended"
import { intlLocale, t, tn } from "@/lib/i18n"

/** The settings tab the link opens (app/settings/page.tsx reads ?tab=). */
export const ACHIEVEMENTS_HREF = "/settings?tab=achievements"

function progressText(p: AchievementProgress): string {
    if (p.metric === "budget") return t("car.ach.money", { current: formatCurrency(p.current, "$", true), target: formatCurrency(p.target, "$", true) })
    return tn(p.metric === "wins" ? "car.ach.wins" : "car.ach.majors", p.target, { current: p.current.toLocaleString(intlLocale()) })
}

export function AchievementsCard() {
    const s = useGameStore(useShallow(st => ({
        off: !!st.draftCup || !!st.sandbox || (!!st.proCareer && st.proCareer.retiredWeek == null),
        managerDetails: st.managerDetails,
        completedMatches: st.completedMatches,
        playerTeamId: st.playerTeamId,
        team: st.teams.find(team => team.id === st.playerTeamId),
    })))
    const [list, setList] = useState<Achievement[] | null>(null)
    useEffect(() => {
        if (IS_DEMO || s.off) return
        let live = true
        void steamService.initialize().then(() => { if (live) setList(steamService.getAllAchievements()) })
        return () => { live = false }
    }, [s.off])

    const summary = useMemo(() => {
        if (!list) return null
        const wins = officialCareerWins({ managerDetails: s.managerDetails, completedMatches: s.completedMatches, playerTeamId: s.playerTeamId } as Pick<GameSave, "managerDetails" | "completedMatches" | "playerTeamId">)
        const majorWins = (s.team?.trophies ?? []).filter(tr => isMajorTournament(tr.tournamentId)).length
        return achievementSummary(list, { wins, budget: s.team?.budget ?? 0, majorWins })
    }, [list, s.managerDetails, s.completedMatches, s.playerTeamId, s.team])

    if (IS_DEMO || s.off || steamService.isSandboxed || !summary) return null

    return (
        <Panel
            title={t("car.ach.title")}
            actions={
                <span className="flex items-center gap-3 text-xs">
                    <span className="tabular-nums text-ink-3">{t("car.ach.count", { n: summary.unlocked, total: summary.total })}</span>
                    <Link href={ACHIEVEMENTS_HREF} className="inline-flex items-center gap-1 rounded-sm font-semibold text-ink-3 hover:text-ink-1">
                        {t("car.ach.all")} <ArrowUpRight size={12} />
                    </Link>
                </span>
            }
        >
            {summary.nearest.length > 0 ? (
                <ul className="space-y-3">
                    {summary.nearest.map(({ id, progress }) => (
                        <li key={id}>
                            <div className="flex items-baseline justify-between gap-3">
                                <span className="min-w-0 truncate text-sm font-semibold text-ink-1" title={t(`ach.${id}.desc`)}>{t(`ach.${id}.name`)}</span>
                                {progress && <span className="shrink-0 text-xs tabular-nums text-ink-3">{progressText(progress)}</span>}
                            </div>
                            <p className="mt-0.5 truncate text-xs text-ink-3" title={t(`ach.${id}.desc`)}>{t(`ach.${id}.desc`)}</p>
                            {progress && <Meter value={(progress.current / progress.target) * 100} label={t(`ach.${id}.name`)} tone="neutral" showValue={false} trackClassName="mt-1.5 w-full h-1.5" />}
                        </li>
                    ))}
                </ul>
            ) : <p className="text-sm text-ink-3">{summary.unlocked >= summary.total ? t("car.ach.allDone") : t("car.ach.onlySecret")}</p>}
        </Panel>
    )
}
