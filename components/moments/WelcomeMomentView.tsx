"use client"

import { motion } from "framer-motion"
import { useShallow } from "zustand/react/shallow"
import type { WelcomeMoment } from "@/engine/moments"
import { calculateTeamTier } from "@/engine/tier-system"
import { useGameStore } from "@/store/game-store"
import { formatGameCalendarDate, gameCalendarDate } from "@/lib/game-calendar"
import { competitionOf } from "@/lib/match-framing"
import { formatCurrency } from "@/lib/utils-extended"
import { t, tRef } from "@/lib/i18n"
import { careerRivalOf, rivalReasonRef } from "@/engine/content/career-rival"
import { divisionName, stageName } from "@/lib/display-names"
import { objectiveView } from "@/components/career/board-view"
import { TeamLogoDisplay } from "@/components/ui/TeamLogoDisplay"
import { TierTag } from "@/src/components/ui/TierTag"
import { MomentFacts, MomentFrame, MomentOverline, MomentRule, useReveal, type MomentFact } from "./MomentFrame"

/**
 * New-career welcome: the board brief. The club, where it stands, the
 * board's objectives for the season (engine/board-expectations.ts), the
 * budget and the first fixture, then the dashboard.
 */
export function WelcomeMomentView({ moment, onDismiss }: { moment: WelcomeMoment; onDismiss: () => void }) {
    const reveal = useReveal()
    const s = useGameStore(useShallow(st => ({
        teams: st.teams,
        managerName: st.managerDetails?.name,
        boardState: st.boardState,
        league: st.league,
        scheduledMatches: st.scheduledMatches,
        tournaments: st.tournaments,
        gameStartDate: st.gameStartDate,
        currentWeek: st.currentWeek,
    })))
    const team = s.teams.find(t => t.id === moment.teamId)
    const objectives = s.boardState?.teamId === moment.teamId ? s.boardState.objectives ?? [] : []
    const division = s.league?.current?.divisions.find(d => d.teamIds.includes(moment.teamId))
    // The club level by world ranking, as on New career and the club page ("Amateur"), not
    // the league tier ("C-Tier"), which reads like a tournament tier (CROSSCUT-08).
    const tierLabel = team?.worldRanking != null ? t(`ng.tier.${calculateTeamTier(team.worldRanking)}`) : undefined
    const first = s.scheduledMatches
        .filter(m => m.homeTeamId === moment.teamId || m.awayTeamId === moment.teamId)
        .sort((a, b) => a.week - b.week || (a.day ?? 6) - (b.day ?? 6))[0]
    const opponent = first ? s.teams.find(t => t.id === (first.homeTeamId === moment.teamId ? first.awayTeamId : first.homeTeamId)) : undefined
    const comp = first ? competitionOf(first, s.tournaments, s.gameStartDate) : null
    const firstDate = first && s.gameStartDate ? formatGameCalendarDate(gameCalendarDate(s.gameStartDate, first.week, first.day ?? 0), { weekday: "short", month: "short", day: "numeric" }) : null

    // First hours: the career rival, in one line under the cards.
    const rivalry = careerRivalOf(team)
    const rival = rivalry?.career ? s.teams.find(x => x.id === rivalry.opponentTeamId) : undefined
    const rivalLine = team && rival && rivalry?.career ? t("mo.rival", { rival: rival.name, why: tRef(rivalReasonRef(rivalry.career, team.name, rival.name)) }) : null

    const facts: MomentFact[] = []
    if (team?.worldRanking) facts.push({ label: t("mo.worldRanking"), value: `#${team.worldRanking}`, hint: tierLabel })
    if (division) facts.push({ label: t("mo.league"), value: t("league.divisionLevel", { level: division.level }), hint: divisionName(division.name) })
    if (team) facts.push({ label: t("mo.budget"), value: formatCurrency(Math.round(team.budget), "$", false) })

    const headlineId = `moment-welcome-${moment.key}`
    // START-26 / CROSSCUT-16: below 800 px of height the brief tightens (smaller
    // crest and headline, less spacing, cards side by side from 768 px) so the
    // objectives and the first fixture sit above the sticky action at 1280x720
    // and 1024x640.
    return (
        <MomentFrame momentKey={moment.key} labelledBy={headlineId} sound="welcome" onDismiss={onDismiss} actionLabel={t("mo.toDashboard")} className="[@media(max-height:800px)]:py-6">
            <div className="flex w-full max-w-5xl flex-col items-center">
                <motion.div {...reveal(0)} className="flex h-28 w-28 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-line bg-raised [@media(max-height:800px)]:h-16 [@media(max-height:800px)]:w-16">
                    <span className="flex shrink-0 [@media(max-height:800px)]:scale-[0.6]"><TeamLogoDisplay team={team} size={88} /></span>
                </motion.div>
                <motion.div {...reveal(0.2)} className="mt-6 [@media(max-height:800px)]:mt-3">
                    <MomentOverline>{t("mo.boardBrief")}{s.managerName ? ` · ${s.managerName}` : ""}</MomentOverline>
                </motion.div>
                <motion.h2 {...reveal(0.3, 22)} id={headlineId} className="mt-3 max-w-5xl font-display text-[length:clamp(40px,min(5.4vw,9vh),92px)] font-extrabold uppercase leading-[0.86] text-ink-1 [@media(max-height:800px)]:mt-2 [@media(max-height:800px)]:text-[length:clamp(32px,min(5.4vw,7vh),72px)]">
                    {team ? t("mo.welcome", { team: team.name }) : t("mo.welcomeClub")}
                </motion.h2>
                <MomentRule className="mt-7 [@media(max-height:800px)]:mt-4" delay={0.4} />
                {facts.length > 0 && (
                    <motion.div {...reveal(0.5)} className="mt-7 w-full max-w-3xl [@media(max-height:800px)]:mt-4">
                        <MomentFacts facts={facts} />
                    </motion.div>
                )}
                <div className="mt-6 grid w-full grid-cols-1 gap-4 text-left md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] [@media(max-height:800px)]:mt-4">
                    <motion.section {...reveal(0.65)} className="rounded-lg border border-line bg-panel px-6 py-5 [@media(max-height:800px)]:py-4" aria-labelledby={`${headlineId}-obj`}>
                        <h3 id={`${headlineId}-obj`} className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{t("mo.boardExpects")}</h3>
                        {objectives.length > 0 ? (
                            <ol className="mt-3 space-y-2.5">
                                {objectives.map((o, i) => (
                                    <li key={o.id} className="flex items-baseline gap-3 text-[15px] leading-snug text-ink-1">
                                        <span className="font-display text-lg font-bold tabular-nums text-gold">{i + 1}</span>
                                        <span>{objectiveView(o).label}</span>
                                    </li>
                                ))}
                            </ol>
                        ) : (
                            <p className="mt-3 text-sm text-ink-2">{t("mo.noObjectives")}</p>
                        )}
                    </motion.section>
                    <motion.section {...reveal(0.75)} className="rounded-lg border border-line bg-panel px-6 py-5 [@media(max-height:800px)]:py-4" aria-labelledby={`${headlineId}-fix`}>
                        <h3 id={`${headlineId}-fix`} className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{t("mo.firstFixture")}</h3>
                        {first && opponent && comp ? (
                            <div className="mt-3 flex items-center gap-4">
                                <TeamLogoDisplay team={opponent} size={48} />
                                <div className="min-w-0">
                                    <p className="truncate font-display text-[26px] font-bold uppercase leading-none text-ink-1">{opponent.name}</p>
                                    <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-sm text-ink-2">
                                        {comp.tier && <TierTag tier={comp.tier} />}
                                        {/* START-44: practice fixtures read as on Home ("Scrim · Practice match"). */}
                                        <span>{first.isScrim ? `${t("common.scrim")} · ${t("home.practiceMatch")}` : `${divisionName(comp.name)}${comp.stage ? ` · ${stageName(comp.stage)}` : ""}`}</span>
                                    </p>
                                    <p className="mt-1 text-xs text-ink-3">{firstDate ? `${firstDate} · ` : ""}{t("mo.weekN", { n: first.week })}{first.format ? ` · ${String(first.format).toUpperCase()}` : ""}</p>
                                </div>
                            </div>
                        ) : (
                            <p className="mt-3 text-sm text-ink-2">{t("mo.noFixture")}</p>
                        )}
                    </motion.section>
                </div>
                {rivalLine && (
                    <motion.p {...reveal(0.85)} className="mt-4 line-clamp-2 w-full text-left text-sm text-ink-2 [@media(max-height:800px)]:mt-3" title={rivalLine} data-testid="welcome-rival">
                        {rivalLine}
                    </motion.p>
                )}
            </div>
        </MomentFrame>
    )
}
