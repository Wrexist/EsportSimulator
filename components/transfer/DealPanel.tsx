"use client"
import { Trans } from "@/lib/trans"
import { intlLocale, t, tn } from "@/lib/i18n"

import Link from "next/link"
import { useMemo } from "react"
import { ArrowUpRight, Star, Swords } from "lucide-react"
import { useShallow } from "zustand/react/shallow"
import { useGameStore } from "@/store/game-store"
import { Button } from "@/components/ui/button"
import { PlayerPortrait, TeamLogoImage } from "@/components/ui/asset-images"
import { CountryFlag } from "@/components/ui/CountryFlag"
import { Panel } from "@/src/components/ui/Panel"
import { RoleTag } from "@/src/components/ui/RoleTag"
import { RatingChip } from "@/src/components/ui/RatingChip"
import { Meter } from "@/src/components/ui/Meter"
import { getVisibleStats, scoutTierFromAccuracy } from "@/engine/scouting-system"
import { employedScout } from "@/engine/recruitment"
import { getSpecializationMultiplier } from "@/engine/staff-specialization"
import { calculateRosterSynergy } from "@/engine/scouting-helpers"
import { cn } from "@/lib/utils"
import { formatCurrency } from "@/lib/utils-extended"
import { useNegotiation } from "./useNegotiation"
import { DealTerms } from "./DealTerms"
import { ScoutedRating } from "./ScoutedRating"
import { StandingBadge } from "./StandingBadge"
import { RIVAL_FEE_MAX_CLUBS, RIVAL_FEE_STEP, type MarketStanding } from "@/engine/transfer-hype"

/** The scouting mission fee (store/slices/scouting-slice.ts SCOUTING_COST_BASIC). */
export const SCOUTING_FEE = 3000
const REPORT_RANKS = ["NONE", "BASIC", "ADVANCED", "EXPERT", "ELITE"] as const
/** Attributes a full report confirms; labels are the attr.* keys of the player page. */
const REPORT_ATTRIBUTES = ["skill", "rifle", "awp", "pistol", "reaction", "clutch", "grenades", "tactic", "creativity", "teamwork", "leader", "consistency"] as const

function Section({ title, aside, children, className }: { title: string; aside?: React.ReactNode; children: React.ReactNode; className?: string }) {
    return (
        <section className={cn("space-y-3 border-t border-line px-4 py-4", className)}>
            <div className="flex items-center justify-between gap-2">
                <h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{title}</h3>
                {aside}
            </div>
            {children}
        </section>
    )
}

/**
 * Docked deal panel: who the player is, what your scouts actually know, and
 * the live offer (fee → wage + length) with honest acceptance odds.
 */
export function DealPanel({ playerId, mode, standing }: { playerId: string; mode: "transfers" | "scouting"; standing?: MarketStanding }) {
    const n = useNegotiation(playerId, true)
    const {
        players, staff, scoutedPlayers, currentWeek, activeScoutingMission,
        startScoutingMission, cancelScoutingMission, watchlistedPlayerIds, toggleWatchlistPlayer, contracts,
    } = useGameStore(useShallow(state => ({
        players: state.players,
        staff: state.staff,
        scoutedPlayers: state.scoutedPlayers,
        currentWeek: state.currentWeek,
        activeScoutingMission: state.activeScoutingMission,
        startScoutingMission: state.startScoutingMission,
        cancelScoutingMission: state.cancelScoutingMission,
        watchlistedPlayerIds: state.watchlistedPlayerIds,
        toggleWatchlistPlayer: state.toggleWatchlistPlayer,
        contracts: state.contracts,
    })))

    const player = n.playerSave
    const myTeam = n.myTeam
    const knowledge = useMemo(
        () => player ? getVisibleStats(player, scoutedPlayers, myTeam?.rosterIds || [], currentWeek) : undefined,
        [player, scoutedPlayers, myTeam?.rosterIds, currentWeek],
    )
    const starters = useMemo(() => {
        const byId = new Map(players.map(p => [p.id, p]))
        return (myTeam?.rosterIds || []).slice(0, 5).map(id => byId.get(id)).filter(Boolean) as typeof players
    }, [players, myTeam?.rosterIds])

    if (!player || !knowledge) return null

    const club = n.currentTeam
    const contract = club ? contracts.find(c => c.playerId === player.id && c.teamId === club.id) : undefined
    const weeksLeft = contract ? Math.max(0, contract.endWeek - currentWeek) : null
    const watchlisted = watchlistedPlayerIds.includes(player.id)

    // Scouting: what the hired scout can deliver, and how long it takes (same rules as the store action).
    const scout = employedScout(staff, myTeam, currentWeek)
    const scoutTier = scout ? scoutTierFromAccuracy((scout.stats?.accuracy ?? 50) * getSpecializationMultiplier(scout)) : null
    const scoutWeeks = scout ? Math.max(1, 5 - (scout.level ?? 1) - Math.floor(((scout.stats?.scoutingSpeed ?? 0) * getSpecializationMultiplier(scout)) / 50)) : 0
    const missionHere = activeScoutingMission?.playerId === player.id
    const missionTarget = activeScoutingMission ? players.find(p => p.id === activeScoutingMission.playerId) : undefined
    const reportRank = REPORT_RANKS.indexOf(knowledge.scoutingLevel)
    const canImprove = scoutTier ? REPORT_RANKS.indexOf(scoutTier) > reportRank : false
    const isOwn = myTeam?.rosterIds.includes(player.id) ?? false

    const exact = knowledge.exactStats as Record<string, unknown> | undefined
    const attributes = exact ? REPORT_ATTRIBUTES.filter(key => typeof exact[key] === "number").map(key => ({ label: t(`attr.${key}`), value: exact[key] as number })) : []
    const synergy = knowledge.scoutingLevel === "ELITE" && starters.length > 0 && !isOwn
        ? calculateRosterSynergy(player as never, starters as never)
        : null

    const scoutAction = (() => {
        if (isOwn) return <p className="text-xs text-ink-3">{t("deal.ownPlayer")}</p>
        if (missionHere && activeScoutingMission) {
            const total = Math.max(1, activeScoutingMission.completionWeek - activeScoutingMission.startWeek)
            const done = Math.max(0, Math.min(total, currentWeek - activeScoutingMission.startWeek))
            return (
                <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs">
                        <span className="text-ink-2">{t("deal.scoutingDue", { week: activeScoutingMission.completionWeek })}</span>
                        <button className="text-ink-3 underline-offset-2 hover:text-ink-1 hover:underline" onClick={() => cancelScoutingMission()}>{t("deal.cancelNoRefund")}</button>
                    </div>
                    <Meter value={(done / total) * 100} label={t("deal.scoutingProgress")} tone="neutral" showValue={false} trackClassName="w-full" />
                </div>
            )
        }
        if (!scout) return (
            <p className="text-xs text-ink-3">
                <Trans k="deal.noScout" tags={{ link: s => <Link href="/staff" className="text-ink-2 underline underline-offset-2 hover:text-ink-1">{s}</Link> }} />
            </p>
        )
        if (activeScoutingMission) return <p className="text-xs text-ink-3">{t("deal.scoutBusy", { name: missionTarget?.nickname ?? t("deal.anotherPlayer"), week: activeScoutingMission.completionWeek })}</p>
        if (!canImprove) return <p className="text-xs text-ink-3">{t("deal.cantImprove")}</p>
        // MARKET-19 (2026-11-28): the reason, not a dimmed button.
        if (n.budget < SCOUTING_FEE) return <p role="status" className="text-xs text-ink-3">{t("deal.scoutShort", { fee: formatCurrency(SCOUTING_FEE, "$", false), funds: formatCurrency(n.budget, "$", false) })}</p>
        return (
            <Button variant="outline" size="sm" className="h-9 w-full" onClick={() => startScoutingMission(player.id)}>
                {tn("deal.scoutFor", scoutWeeks, { report: t(`report.for.${scoutTier}`), fee: formatCurrency(SCOUTING_FEE, "$", false) })}
            </Button>
        )
    })()

    return (
        <Panel padded={false} className="overflow-hidden">
            <div className="flex items-start gap-3 px-4 pt-4 pb-3">
                <div className="h-14 w-14 shrink-0 overflow-hidden rounded bg-raised">
                    <PlayerPortrait key={player.id} src={player.portraitPath} seed={player.id} alt={player.nickname} size={56} />
                </div>
                <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                        <p className="truncate font-display text-2xl font-bold uppercase leading-none text-ink-1">{player.nickname}</p>
                        <div className="-mt-1 -mr-1 flex shrink-0 items-center">
                            <button
                                onClick={() => toggleWatchlistPlayer(player.id)}
                                className={cn("rounded p-1.5 transition-colors hover:bg-hover", watchlisted ? "text-gold" : "text-ink-3 hover:text-ink-1")}
                                aria-pressed={watchlisted}
                                aria-label={watchlisted ? t("deal.unwatch") : t("deal.watch")}
                                title={watchlisted ? t("deal.onWatchlist") : t("deal.watch")}
                            >
                                <Star size={16} className={cn(watchlisted && "fill-current")} />
                            </button>
                            <Link href={`/player/${player.id}`} className="rounded p-1.5 text-ink-3 transition-colors hover:bg-hover hover:text-ink-1" aria-label={t("deal.openProfileAria")} title={t("deal.openProfile")}>
                                <ArrowUpRight size={16} />
                            </Link>
                        </div>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-3">
                        <StandingBadge standing={standing} />
                        <CountryFlag country={player.nationality} size={14} />
                        <RoleTag role={player.role} />
                        <span className="tabular-nums">{t("deal.age", { age: player.age })}</span>
                    </div>
                    <div className="mt-1.5 flex items-center gap-1.5 text-xs text-ink-2">
                        {club ? (
                            <>
                                <TeamLogoImage src={(club as { logoPath?: string }).logoPath} alt={club.name} team={club as never} size={16} />
                                <span className="truncate">{club.name}</span>
                                {weeksLeft !== null && <span className="text-ink-3">{t("deal.contractLeft", { left: weeksLeft >= 52 ? t("deal.yearsShort", { n: (weeksLeft / 52).toLocaleString(intlLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }) }) : t("common.weeksShort", { count: weeksLeft }) })}</span>}
                            </>
                        ) : <span className="text-ink-3">{t("market.row.free")}</span>}
                    </div>
                </div>
            </div>

            <Section title={t("deal.whatYouKnow")} aside={<span className="text-xs text-ink-3">{t(`report.${knowledge.scoutingLevel}`)}</span>}>
                <div className="flex items-center gap-4">
                    <ScoutedRating knowledge={knowledge} size="lg" />
                    <p className="text-xs text-ink-3">
                        {knowledge.scoutingLevel === "NONE" ? t("deal.knowNone")
                            : knowledge.scoutingLevel === "ELITE" ? t("deal.knowElite")
                                : t("deal.knowBand")}
                        {/* NEWPLAYER-02 (2026-11-17): what is public about an unscouted player, his official-match record. */}
                        {knowledge.scoutingLevel === "NONE" && (player.mapsPlayed ?? 0) > 0 && ` ${tn("deal.publicRecord", player.mapsPlayed ?? 0, { rating: (player.avgRating ?? 0).toFixed(2) })}`}
                    </p>
                </div>
                {mode === "scouting" && attributes.length > 0 && (
                    <dl className="grid grid-cols-3 gap-x-3 gap-y-1.5">
                        {attributes.map(a => (
                            <div key={a.label} className="flex items-center justify-between gap-1">
                                <dt className="truncate text-xs text-ink-3">{a.label}</dt>
                                <dd><RatingChip value={a.value} size="sm" bare /></dd>
                            </div>
                        ))}
                    </dl>
                )}
                {mode === "scouting" && synergy !== null && (
                    <p className="text-xs text-ink-3"><Trans k="deal.synergy" params={{ n: synergy }} tags={{ b: s => <span className="font-semibold tabular-nums text-ink-1">{s}</span> }} /></p>
                )}
                {scoutAction}
            </Section>

            {!isOwn && <RivalSection n={n} />}

            {!isOwn && (
                <Section title={t("deal.title")} aside={<span className="text-xs text-ink-3">{club ? t("deal.feeThenContract") : t("deal.contractOnly")}</span>}>
                    <DealTerms n={n} standing={standing} />
                </Section>
            )}
        </Panel>
    )
}

/** Who else is in the race this week, and what that does to the fee. */
function RivalSection({ n }: { n: ReturnType<typeof useNegotiation> }) {
    const rivals = n.rivals
    const shown = rivals.slice(0, 3)
    const pct = Math.round(n.feePremium * 100)
    return (
        <Section
            title={t("deal.race")}
            aside={rivals.length > 0
                ? <span className="inline-flex items-center gap-1 text-xs font-semibold text-gold"><Swords size={12} aria-hidden="true" />{tn("deal.chasing", rivals.length)}</span>
                : <span className="text-xs text-ink-3">{t("deal.noRivals")}</span>}
        >
            {rivals.length === 0 ? (
                <p className="text-xs text-ink-3">{t("deal.noRivalsBody")}</p>
            ) : (
                <>
                    <ul className="flex flex-wrap gap-1.5">
                        {shown.map(r => (
                            <li key={r.id} className="inline-flex items-center gap-1.5 rounded-sm border border-line-strong bg-shell px-1.5 py-1 text-xs text-ink-2">
                                <TeamLogoImage src={r.logoPath} alt={r.name} team={r as never} size={14} />
                                <span className="max-w-[120px] truncate">{r.name}</span>
                            </li>
                        ))}
                        {rivals.length > shown.length && <li className="px-1 py-1 text-xs text-ink-3">{t("deal.more", { n: rivals.length - shown.length })}</li>}
                    </ul>
                    <p className="text-xs text-ink-3">
                        {tn("deal.rivalsIn", rivals.length)}
                        {" "}
                        {n.currentTeam
                            ? t("deal.rivalPremium", { club: n.currentTeam.name, pct, step: Math.round(RIVAL_FEE_STEP * 100), max: Math.round(RIVAL_FEE_STEP * RIVAL_FEE_MAX_CLUBS * 100) })
                            : t("deal.rivalFree")}
                    </p>
                </>
            )}
        </Section>
    )
}
