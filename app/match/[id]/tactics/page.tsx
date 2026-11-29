"use client"

import { getActivePlayersByRosterOrder } from '@/lib/live-match-builders'
import { bestOfLabel, playerWinFactors } from '@/lib/match-win-chance'
import { mapComfortLabel } from '@/engine/match/map-comfort'
import { WIN_ODDS_CHECK } from '@/engine/match/win-odds'
import { fixtureBlockReason, fixtureNotDueYet } from '@/lib/playable-match'
import { useEffect, useRef, useState, useMemo, type ReactNode } from "react"
import { useParams, useRouter } from "next/navigation"
import { useGameStore } from "@/store/game-store"
import { useShallow } from "zustand/react/shallow"
import { Button } from "@/components/ui/button"
import { MatchNotFound } from "@/components/match/MatchNotFound"
import { LoadingState } from "@/components/ui/loading"
import { ArrowLeft, Brain, Check, ChevronRight, Crosshair, Info, Lock, Video, Zap } from "lucide-react"
import Image from "next/image"
import Link from "next/link"
import { PlayerPortrait } from "@/components/ui/asset-images"
import { TeamLogoDisplay } from "@/components/ui/TeamLogoDisplay"
import { CountryFlag } from "@/components/ui/CountryFlag"
import { Panel } from "@/src/components/ui/Panel"
import { RatingChip } from "@/src/components/ui/RatingChip"
import { Meter } from "@/src/components/ui/Meter"
import { RoleTag } from "@/src/components/ui/RoleTag"
import { TierTag } from "@/src/components/ui/TierTag"
import { PressPanel } from "@/components/storylines/PressConference"
import { cn } from "@/lib/utils"
import { formatCurrency } from "@/lib/utils-extended"
import { formatGameCalendarDate } from "@/lib/game-calendar"
import { getStakes } from "@/lib/match-stakes"
import { leagueMatchContext, leagueStageLabel } from "@/components/league/league-view"
import { evaluatePlayer } from "@/engine/player-evaluation"
import { playerEnergyPercent } from "@/lib/player-energy"
import { FULL_TOURNAMENT_CALENDAR, getTournamentById } from "@/data/tournament-calendar"
// Engine Imports for Auto-Veto
import { Player } from "@/types"
import { getMapAssetName, MAP_NAMES } from "@/data/map-pool"
import { MATCH_BALANCE, COST_CONSTANTS } from "@/lib/constants"
import { ROUND_ECONOMY_TUNING } from "@/lib/balance-tuning"
import { ANTI_STRAT_SELF_PENALTY, MAP_POINTS_PER_EDGE, MENTAL_PREP_EDGE, NON_PLAYER_BONUS_CAP, PREP_STRENGTH_PER_POINT, ROUND_SHARE_PER_EDGE, STYLE_SPECIALISATION_EDGE } from "@/engine/match/round-sim/team-edge"
import { TUNING } from "@/engine/match/round-sim/tuning"
import { PlayerLink, TeamLink } from "@/components/ui/EntityLink"
import { PlaybookEditor } from "@/components/tactics/PlaybookEditor"
import { COUNTER_EFFECT, counterSite, sanitizeHabitState, teamHabits } from "@/engine/match/habits"
import { formatDecimal, formatPercent, intlLocale, t, tn, tRef } from "@/lib/i18n"
import { careerRivalInfoBetween, rivalShortRef } from "@/engine/content/career-rival"
import { Trans } from "@/lib/trans"
import { bracketRoundOf, stageName } from "@/lib/display-names"
import { instanceName, instanceSeason, matchEventName } from "@/lib/tournament-instances"
import { cupEventName } from "@/lib/weekly-text"
import { FirstVisitTip, SCREEN_TIPS } from "@/components/ui/FirstVisitTip"
import { autoVetoMaps } from "@/lib/auto-veto"
import { liveMatchInProgress } from "@/app/match/match-centre"
import { benchedUpgrade } from "@/lib/lineup-upgrade"

// Playstyle counter triangle, same as the sim (calculatePlaystyleCounterMod):
// each key beats its value; "default" is neutral against everything.
const PLAYSTYLE_BEATS: Record<string, string> = { aggressive: "structured", structured: "balanced", balanced: "aggressive" }
const playstyleLabel = (style: string) => ["aggressive", "structured", "balanced", "default"].includes(style) ? t(`playstyle.${style}`) : style
const pct = (n: number) => formatPercent(n * 100)

// Real effects, read from the constants the match engine (script-v1,
// engine/match/round-sim) applies. "Team strength" is its non-player edge:
// every factor below is summed per team, the difference between the teams is
// capped at ±10% and shifts every duel (team-edge.ts); measured, +1% ≈ +0.17%
// of rounds won ≈ +0.52 map-win points.
// - VOD review adds 25 tactical prep; prep / 400 → +6.25% for this match.
// - Mental reset: +15 roster morale (store; morale is part of each player's
//   duel condition) and +3% team strength.
// - Playstyle counter +4% / −3% (shared cap with staff) and a sharper / blunter
//   read of the opponent's plan (simulate.ts choosePlan).
// - Anti-strat: the target's duels −6 rating (tuning.ts TARGETED) and your own
//   team strength −2% (tunnel vision).
// - Economy style shifts the automatic buy thresholds by $500 (economy-manager.ts).
const VOD_STRENGTH_PCT = Math.round(25 * PREP_STRENGTH_PER_POINT * 100)
const MENTAL_RESET_STRENGTH_PCT = Math.round(MENTAL_PREP_EDGE * 100)
const MENTAL_RESET_MORALE = 15
const STYLE_SPECIALISATION_PCT = Math.round(STYLE_SPECIALISATION_EDGE * 100)
const ROUNDS_PER_STRENGTH_PCT = ROUND_SHARE_PER_EDGE
const MAP_POINTS_PER_STRENGTH_PCT = MAP_POINTS_PER_EDGE / 100
// A 50/50 duel for the anti-strat target becomes this many percent.
const TARGET_DUEL_PCT = Math.round(100 / (1 + Math.exp(TUNING.TARGETED / TUNING.DUEL_SCALE)))
const ANTI_STRAT_SELF_PCT = Math.round(ANTI_STRAT_SELF_PENALTY * 100)
const FULL_BUY_FROM = ROUND_ECONOMY_TUNING.FULL_MIN_AVG_CASH

const overline = "text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3"

type LineupPlayer = { id: string; nickname: string; nationality?: string; role?: string; morale?: number; energy?: number | null; portraitPath?: string; ovr: number }

function LineupTable({ title, team, players }: { title: string; team: { name: string }; players: LineupPlayer[] }) {
    return (
        <div className="min-w-0">
            <div className="flex items-center justify-between gap-2 px-4 pb-2 pt-3">
                <p className={overline}>{title}</p>
                <p className="truncate text-xs text-ink-3">{team.name}</p>
            </div>
            {/* The two tables sit side by side from 1440 px and stack below it,
                so no column is cut; scrolling is only a fallback (MATCHDAY-07). */}
            <div className="overflow-x-auto">
            <table data-slot="table" className="w-full border-collapse text-left">
                <thead data-slot="table-header">
                    <tr className="border-y border-line">
                        <th data-slot="table-head" className="pl-4">{t("prep.player")}</th>
                        <th data-slot="table-head" className="px-2">{t("common.role")}</th>
                        <th data-slot="table-head" className="px-2 text-center">{t("common.ovr")}</th>
                        <th data-slot="table-head" className="px-2">{t("common.morale")}</th>
                        <th data-slot="table-head" className="pr-4">{t("common.energy")}</th>
                    </tr>
                </thead>
                <tbody>
                    {players.map(p => (
                        <tr key={p.id} data-slot="table-row" className="h-11 border-b border-line last:border-b-0">
                            <td className="py-1.5 pl-4 pr-2">
                                <div className="flex min-w-0 items-center gap-2.5">
                                    <div className="h-8 w-8 shrink-0 overflow-hidden rounded bg-raised">
                                        <PlayerPortrait src={p.portraitPath} seed={p.id} alt={p.nickname} size={32} />
                                    </div>
                                    <CountryFlag country={p.nationality || ""} size={14} />
                                    <p className="min-w-0 truncate text-sm font-semibold text-ink-1">{p.nickname}</p>
                                </div>
                            </td>
                            <td className="px-2"><RoleTag role={p.role} /></td>
                            <td className="px-2 text-center"><RatingChip value={p.ovr} size="sm" /></td>
                            <td className="px-2"><Meter value={p.morale ?? 50} label={t("common.morale")} trackClassName="w-10" /></td>
                            <td className="pr-4"><Meter value={playerEnergyPercent(p)} label={t("common.energy")} trackClassName="w-10" /></td>
                        </tr>
                    ))}
                    {players.length === 0 && (
                        <tr><td colSpan={5} className="px-4 py-4 text-sm text-ink-3">{t("prep.noEligible")}</td></tr>
                    )}
                </tbody>
            </table>
            </div>
        </div>
    )
}

/** A selectable plan option: the label and the effect the engine actually applies. */
function OptionCard({ selected, onClick, label, effect, note, disabled, className }: {
    selected: boolean; onClick: () => void; label: string; effect: ReactNode; note?: ReactNode; disabled?: boolean; className?: string
}) {
    return (
        <button
            type="button"
            aria-pressed={selected}
            disabled={disabled}
            onClick={onClick}
            className={cn(
                "flex min-h-16 flex-col items-start justify-start gap-1 rounded-[4px] border px-3 py-2.5 text-left transition-colors duration-150",
                selected ? "border-gold bg-gold/[0.06]" : "border-line bg-raised hover:border-line-strong hover:bg-hover",
                disabled && "cursor-not-allowed opacity-40 hover:border-line hover:bg-raised",
                className,
            )}
        >
            <span className="flex w-full items-center justify-between gap-2">
                <span className={cn("text-sm font-semibold", selected ? "text-ink-1" : "text-ink-2")}>{label}</span>
                {selected && <Check size={14} className="shrink-0 text-gold" aria-hidden="true" />}
            </span>
            <span className="text-xs leading-snug text-ink-3">{effect}</span>
            {note != null && <span className="text-[11px] leading-snug text-ink-3">{note}</span>}
        </button>
    )
}

/** A one-off paid action (VOD review, mental reset). */
function ActionCard({ icon, title, cost, effect, done, doneLabel, disabled, onClick, ariaLabel }: {
    icon: ReactNode; title: string; cost: number; effect: ReactNode; done: boolean; doneLabel: string; disabled?: boolean; onClick: () => void; ariaLabel: string
}) {
    return (
        <div className={cn("flex items-center gap-3 rounded-[4px] border p-3", done ? "border-positive/30 bg-positive/[0.04]" : "border-line bg-raised")}>
            <div className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded bg-hover", done ? "text-positive" : "text-ink-2")}>{icon}</div>
            <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-ink-1">{title}</p>
                <p className="mt-0.5 text-xs leading-snug text-ink-3">{effect}</p>
            </div>
            {done ? (
                <span className="flex shrink-0 items-center gap-1 text-xs font-semibold text-positive"><Check size={14} aria-hidden="true" /> {doneLabel}</span>
            ) : (
                <Button variant="outline" size="sm" className="h-8 shrink-0 px-3 text-xs tabular-nums" disabled={disabled} onClick={onClick} aria-label={ariaLabel}>
                    {formatCurrency(cost, "$", false)}
                </Button>
            )}
        </div>
    )
}

/** `drafted`: a Draft Cup side, which has no world ranking (MATCHDAY-07, audit 28). */
function TeamBlock({ team, ovr, rank, align, drafted = false }: { team: any; ovr: number; rank?: number; align: "left" | "right"; drafted?: boolean }) {
    return (
        <div className={cn("flex min-w-0 flex-1 items-center gap-3 xl:gap-5", align === "right" && "flex-row-reverse text-right")}>
            <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg border border-line bg-raised xl:h-20 xl:w-20">
                <TeamLogoDisplay team={team} size={60} />
            </div>
            <div className="min-w-0">
                {/* Below 1280 px the name gets a smaller size and may wrap to a second line instead of being cut (CROSSCUT-11). */}
                <h2 className="line-clamp-2 font-display text-[30px] font-bold uppercase leading-none text-ink-1 [overflow-wrap:anywhere] xl:text-[40px]" title={team.name}><TeamLink id={team.id}>{team.name}</TeamLink></h2>
                <div className={cn("mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-3", align === "right" && "justify-end")}>
                    <span className="whitespace-nowrap">{drafted ? t("home.draftedSide") : <Trans k="prep.worldRank" params={{ rank: rank || "—" }} tags={{ b: v => <span className="font-semibold tabular-nums text-ink-2">{v}</span> }} />}</span>
                    <span className="h-3 w-px bg-line-strong" aria-hidden="true" />
                    <span className="flex items-center gap-1.5 whitespace-nowrap">{t("common.teamOvr")} <RatingChip value={ovr} size="sm" bare /></span>
                </div>
            </div>
        </div>
    )
}


export default function TacticalHQPage() {
    const params = useParams()
    const router = useRouter()
    const {
        getUpcomingMatches,
        teams,
        players,
        playerTeamId,
        currentWeek,
        currentDay,
        timeMode,
        tournaments,
        scheduledMatches,
        completedMatches,
        performVODReview,
        performMentalReset,
        updateScheduledMatch,
        setPlaystyle,
        setEconomyStyle,
        setTargetPlayer,
        setMatchCounter,
        addToast,
        getDateForWeek,
    } = useGameStore(useShallow(state => ({
        getUpcomingMatches: state.getUpcomingMatches,
        teams: state.teams,
        players: state.players,
        playerTeamId: state.playerTeamId,
        currentWeek: state.currentWeek,
        currentDay: state.currentDay,
        timeMode: state.timeMode,
        tournaments: state.tournaments,
        scheduledMatches: state.scheduledMatches,
        completedMatches: state.completedMatches,
        performVODReview: state.performVODReview,
        performMentalReset: state.performMentalReset,
        updateScheduledMatch: state.updateScheduledMatch,
        setPlaystyle: state.setPlaystyle,
        setEconomyStyle: state.setEconomyStyle,
        setTargetPlayer: state.setTargetPlayer,
        setMatchCounter: state.setMatchCounter,
        addToast: state.addToast,
        getDateForWeek: state.getDateForWeek,
    })))
    const league = useGameStore(state => state.league)
    const gameStartDate = useGameStore(state => state.gameStartDate)
    const weeklyCup = useGameStore(state => !!state.draftCup?.weekly)
    // C10: in a pro career the coach picks the lineup, so prep offers no swap.
    const coachPicksLineup = useGameStore(state => !!state.proCareer && state.proCareer.retiredWeek == null)
    // Owner decision B4 (MODES-01): a Draft Cup or Weekly Challenge run has no paid prep.
    const cupRun = useGameStore(state => !!state.draftCup)
    // A live match that was started and left: its prep is locked, so the hub
    // offers only "Resume match" (with where it stands), not a new veto.
    const liveProgress = useGameStore(useShallow(state => {
        if (!liveMatchInProgress(state, params.id as string)) return null
        const active = state.activeMatchState?.matchId === params.id ? state.activeMatchState : null
        const gs = active?.gameState
        const mapId = gs ? active?.playback?.maps?.[gs.currentMapIndex ?? 0] : undefined
        return { mapId: mapId ?? null, homeScore: gs?.homeScore ?? null, awayScore: gs?.awayScore ?? null }
    }))

    const [isSimulatingVeto, setIsSimulatingVeto] = useState(false)
    const [isQuickSimulating, setIsQuickSimulating] = useState(false)

    const matchId = params.id as string
    // Find match in upcoming OR scheduled. Memoized so we don't re-scan three
    // potentially-large arrays on every render of the tactics screen.
    const match = useMemo(() => (
        getUpcomingMatches(20).find((m: any) => m.id === matchId) ||
        scheduledMatches.find((m: any) => m.id === matchId) ||
        completedMatches.find((m: any) => m.id === matchId)
    ), [matchId, getUpcomingMatches, scheduledMatches, completedMatches])

    // O(1) player lookup so opponentPlayers / playerRoster don't scan the full
    // league players array per render.
    const playersById = useMemo(() => new Map(players.map(p => [p.id, p])), [players])
    const teamsById = useMemo(() => new Map(teams.map(t => [t.id, t])), [teams])

    // Derived state
    const myTeam = teamsById.get(playerTeamId as string)
    const opponentId = match?.homeTeamId === playerTeamId ? match?.awayTeamId : match?.homeTeamId
    const opponent = opponentId ? teamsById.get(opponentId) : undefined

    // Persisted State from Match
    const mentalBoosted = match?.mentalPrep || false
    const vodReviewed = match?.vodReviewed || false

    // Opponent Roster for Antistrat — `?? []` defaulting moved INSIDE the
    // useMemo so we don't invalidate the dep array with a fresh empty-array
    // reference on every render.
    const opponentPlayers = useMemo(() => {
        const ids = opponent?.rosterIds ?? []
        return ids.map((pid: string) => playersById.get(pid)).filter(Boolean) as any[]
    }, [opponent?.rosterIds, playersById])

    // Calibrated win chance from the context the match will be played with
    // (engine/match/win-odds.ts). Recomputed when prep changes the teams.
    // The factors behind it feed the header's "Why?" (NEWPLAYER-08).
    const winFactors = useMemo(() => {
        if (!match || !playerTeamId || completedMatches.some(m => m.id === match.id)) return null
        const home = teamsById.get(match.homeTeamId), away = teamsById.get(match.awayTeamId)
        if (!home || !away) return null
        return playerWinFactors({ match, home, away, players, playersById, staff: useGameStore.getState().staff, playerTeamId })
    }, [match, teamsById, players, playersById, playerTeamId, completedMatches])
    const winChance = winFactors?.chance ?? null

    // Every match-prep lever (VOD review, playstyle, economy, anti-strat,
    // mental reset) is available from the first match. Facilities keep their
    // own bonuses (strength, training, recovery) and no longer gate these.

    // Opponent's current playstyle vs ours (the counter triangle).
    const myStyle = myTeam?.playstyle || "default"
    const opponentStyle = opponent?.playstyle || "default"
    const counterPick = Object.keys(PLAYSTYLE_BEATS).find(style => PLAYSTYLE_BEATS[style] === opponentStyle)
    const playstyleMatchup = myStyle === "default" || opponentStyle === "default" || myStyle === opponentStyle
        ? "neutral"
        : PLAYSTYLE_BEATS[myStyle] === opponentStyle ? "advantage"
        : PLAYSTYLE_BEATS[opponentStyle] === myStyle ? "disadvantage" : "neutral"

    // MATCHDAY-23: a fixture later this week (daily mode) or in a later week
    // can't be vetoed, started or quick-simmed yet; say on which day it plays.
    const notDue = !!match && fixtureNotDueYet({ currentWeek, currentDay, timeMode }, match)
    const playsOn = () => {
        if (!match) return ""
        const d = getDateForWeek(match.week)
        d.setUTCDate(d.getUTCDate() + (match.day ?? 0))
        return formatGameCalendarDate(d, { weekday: "long", month: "short", day: "numeric" })
    }
    const refuseNotDue = () => {
        if (!notDue) return false
        addToast({ type: "warning", message: t("prep.unlocksOn", { date: playsOn() }) })
        return true
    }

    const handleQuickSim = async () => {
        if (!match || !myTeam || !opponent) return
        if (refuseNotDue()) return
        setIsQuickSimulating(true)

        // 1. Auto Veto if needed
        if (!match.vetoComplete) {
            await handleAutoVeto()
        }

        // 2. Simulate Match Result (Instant). Open the result only when one was
        // recorded; a refusal (e.g. a side below five players) explains itself
        // with a toast and leaves the user here instead of on "Match Not Found".
        const recorded = await useGameStore.getState().simulateInstantMatch(matchId)

        setIsQuickSimulating(false)
        if (recorded) router.push(`/match/${matchId}/result`)
    }

    const handleAutoVeto = async () => {
        if (!match || !myTeam || !opponent) return
        if (refuseNotDue()) return
        setIsSimulatingVeto(true)
        const homeTeam = match.homeTeamId === myTeam.id ? myTeam : opponent
        const awayTeam = match.homeTeamId === myTeam.id ? opponent : myTeam
        // O(1) lookup via memoized playersById map instead of N players.find()
        const homePlayers = homeTeam?.rosterIds.map(id => playersById.get(id)).filter(Boolean) as unknown as Player[]
        const awayPlayers = awayTeam?.rosterIds.map(id => playersById.get(id)).filter(Boolean) as unknown as Player[]
        const picks = autoVetoMaps(match, homePlayers, awayPlayers)

        // Save to store and refresh
        updateScheduledMatch(matchId, {
            vetoComplete: true,
            maps: picks
        })
        setIsSimulatingVeto(false)
        router.refresh()
    }

    // G6: with the veto delegated, the coach runs it as soon as match prep opens for this week's match.
    const vetoDelegated = useGameStore(state => !!state.delegation?.veto)
    const autoVetoStarted = useRef(false)
    const canAutoVeto = !!match && !!myTeam && !!opponent && vetoDelegated && !match.vetoComplete && match.week === currentWeek
        && !notDue && !completedMatches.some(m => m.id === match.id)
    useEffect(() => {
        if (!canAutoVeto || autoVetoStarted.current) return
        autoVetoStarted.current = true
        void handleAutoVeto()
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [canAutoVeto])

    const handleStartMatch = () => {
        if (!match || !match.maps || !myTeam || !opponent) return
        // HYBRID_DAILY day pacing: a current-week match whose scheduled day hasn't
        // arrived can't be played out of order (mirrors the dashboard's isMatchLive
        // gate and the store-level guards). Refuse with a clear reason and the day.
        if (refuseNotDue()) return
        // Both teams must field 5 players — otherwise the live screen can't
        // initialize (mirrors the quick-sim guard). Advancing the week forfeits
        // an understrength match properly, so refuse here with a clear reason
        // instead of routing to a live screen that would just bounce back.
        const homeTeam = match.homeTeamId === myTeam.id ? myTeam : opponent
        const awayTeam = match.homeTeamId === myTeam.id ? opponent : myTeam
        const homeActive = getActivePlayersByRosterOrder(homeTeam || {}, players, playersById).length
        const awayActive = getActivePlayersByRosterOrder(awayTeam || {}, players, playersById).length
        if (homeActive < 5 || awayActive < 5) {
            const shorthanded = homeActive < 5 ? homeTeam : awayTeam
            addToast({
                type: "warning",
                message: t("prep.cantField", { team: shorthanded?.name || t("prep.aTeam") }),
            })
            return
        }
        const mapString = match.maps.join(",")
        router.push(`/match/${matchId}/live?maps=${mapString}`)
    }

    const handleManualVeto = () => {
        router.push(`/match/${matchId}/veto`)
    }

    const handleVODReview = () => {
        if (matchId && !vodReviewed) {
            performVODReview(matchId)
            // setVodReviewed(true) // Updates via store
        }
    }

    const handleMentalPrep = () => {
        if (!mentalBoosted) {
            if (myTeam && myTeam.budget < 5000) {
                addToast({
                    type: "warning",
                    message: t("prep.mentalFunds", { cost: formatCurrency(5000, "$", false) }),
                })
                return
            }
            performMentalReset(matchId)
            // setMentalBoosted(true) // Updates via store
        }
    }

    if (!match || !myTeam || !opponent) {
        // A loaded career without this fixture (stale link, already resolved,
        // removed by a week tick): explain and offer a way back instead of an
        // endless loading screen.
        if (teams.length > 0 && !match) return <MatchNotFound />
        return (
            <LoadingState message={t("prep.loading")} size="lg" fullScreen />
        )
    }

    const isMatchWeek = match.week === currentWeek
    const isFuture = match.week > currentWeek
    const isPast = match.week < currentWeek
    const isCompleted = completedMatches.some(m => m.id === match.id)
    // Same predicate the TopBar and the store use: a side below five players
    // can't play; advancing the week resolves the fixture by forfeit.
    const blockReason = isMatchWeek && !isCompleted
        ? fixtureBlockReason({ playerTeamId, scheduledMatches, currentWeek, teams, players }, match)
        : null

    // ── Presentation data ────────────────────────────────────────────────
    const toLineup = (team: typeof myTeam): LineupPlayer[] =>
        getActivePlayersByRosterOrder(team, players, playersById).map((p: any) => ({
            id: p.id, nickname: p.nickname, nationality: p.nationality, role: p.role,
            morale: p.morale, energy: p.energy, portraitPath: p.portraitPath,
            ovr: evaluatePlayer(p).overallRating,
        }))
    const myLineup = toLineup(myTeam)
    const theirLineup = toLineup(opponent)
    const avgOvr = (l: LineupPlayer[]) => l.length ? Math.round(l.reduce((s, p) => s + p.ovr, 0) / l.length) : 0
    const threat = theirLineup.reduce<LineupPlayer | null>((best, p) => (!best || p.ovr > best.ovr ? p : best), null)
    const myAvgMorale = myLineup.length ? myLineup.reduce((s, p) => s + (p.morale ?? 50), 0) / myLineup.length : 0
    const myChemistry = Math.round(myTeam.chemistry ?? 0)
    // NEWPLAYER-01: a fit bench player rated above a starter of his role.
    const benched = !isCompleted && !liveProgress ? benchedUpgrade(myTeam.rosterIds, players, currentWeek) : null
    const swapBenched = () => {
        if (!benched) return
        useGameStore.getState().swapRosterPositions(myTeam.id, benched.benchIndex, benched.starterIndex)
        addToast({ message: t("squad.lineupUpdated"), type: "info" })
    }

    // Opponent's last five results, newest first.
    const opponentForm = completedMatches
        .filter(m => m.homeTeamId === opponent.id || m.awayTeamId === opponent.id)
        .sort((a, b) => (b.week - a.week) || ((b.day ?? 0) - (a.day ?? 0)))
        .slice(0, 5)
        .map(m => {
            const isHome = m.homeTeamId === opponent.id
            const homeWon = m.result.homeScore > m.result.awayScore
            const other = teamsById.get(isHome ? m.awayTeamId : m.homeTeamId)
            const single = m.result.maps.length === 1 ? m.result.maps[0]?.finalScore : undefined
            const [us, them] = single ? (isHome ? [single.team1, single.team2] : [single.team2, single.team1])
                : (isHome ? [m.result.homeScore, m.result.awayScore] : [m.result.awayScore, m.result.homeScore])
            return { id: m.id, won: isHome === homeWon, label: t(isHome === homeWon ? "prep.formWon" : "prep.formLost", { us, them, team: other?.name ?? t("common.unknown") }) }
        })
    const formWins = opponentForm.filter(f => f.won).length

    // Competition framing. A league fixture is named by its stage
    // ("Europe Division 3 · Round 5") and its stakes are table points.
    const leagueStage = leagueStageLabel(match)
    const isTournament = !leagueStage && !!match.tournamentId && match.tournamentId !== "SCRIM"
    const liveTournament = isTournament ? tournaments?.find(t => t.id === match.tournamentId) : undefined
    const tournamentDef = isTournament
        ? FULL_TOURNAMENT_CALENDAR.find(t => t.id === match.tournamentId!.replace(/_s\d+$/, '') || t.id === match.tournamentId)
        : undefined
    // A Weekly Challenge run reads as the Weekly Challenge, not the "Draft Cup" the save stores.
    const competitionName = leagueStage ?? (isTournament ? (liveTournament?.seriesId === "draft_cup" ? cupEventName(weeklyCup)
        : matchEventName(liveTournament?.name, tournamentDef?.name, match.tournamentId, match.week, gameStartDate) || t("prep.tournament")) : match.tournamentId === "SCRIM" ? t("common.scrim") : t("prep.friendly"))
    const tableContext = leagueStage ? leagueMatchContext(league, match, myTeam.id) : null
    const competitionDetail = leagueStage
        ? (tableContext ? t("prep.tableContext", { context: tableContext }) : t("common.regionalLeague"))
        : (match.stage ? stageName(match.stage) : (isTournament ? t("prep.tournamentMatch") : t("common.week", { n: match.week })))
    // First hours: a fixture against the career rival is a derby, with its reason.
    const rivalInfo = match.tournamentId && match.tournamentId !== "SCRIM" && !match.isScrim ? careerRivalInfoBetween(myTeam, opponent) : undefined
    const derbyLine = rivalInfo ? t("prep.derby", { why: tRef(rivalShortRef(rivalInfo)) }) : null
    const nextStage = liveTournament?.playoffBracket?.find(m => m.sourceMatchIds?.includes(match.id))?.stage
    const stakes = leagueStage ? getStakes(match.stage || leagueStage, false)
        : isTournament ? getStakes(match.stage || "", (tournamentDef?.format ?? liveTournament?.format) === "bracket", nextStage || undefined) : null
    const matchDate = getDateForWeek(match.week)
    matchDate.setUTCDate(matchDate.getUTCDate() + (match.day ?? 0))
    const dateLabel = formatGameCalendarDate(matchDate, { weekday: "short", month: "short", day: "numeric" })

    const matchupNote = playstyleMatchup === "advantage"
        ? <span className="font-semibold text-positive">{t("prep.youCounter", { pct: pct(MATCH_BALANCE.PLAYSTYLE_COUNTER_BONUS) })}</span>
        : playstyleMatchup === "disadvantage"
            ? <span className="font-semibold text-negative">{t("prep.theyCounter", { pct: pct(MATCH_BALANCE.PLAYSTYLE_COUNTER_PENALTY) })}</span>
            : <span className="text-ink-2">{t("prep.noCounter")}</span>

    const PLAYSTYLE_OPTIONS = [
        { id: "balanced", label: playstyleLabel("balanced"), effect: t("prep.beats", { style: playstyleLabel("aggressive") }) },
        {
            id: "aggressive", label: playstyleLabel("aggressive"), effect: t("prep.beats", { style: playstyleLabel("structured") }),
            note: <Trans k="prep.moraleNote" params={{ pct: STYLE_SPECIALISATION_PCT, value: Math.round(myAvgMorale) }} tags={{ v: v => <span className={myAvgMorale > 80 ? "text-positive" : "text-ink-2"}>{v}</span> }} />,
        },
        {
            id: "structured", label: playstyleLabel("structured"), effect: t("prep.beats", { style: playstyleLabel("balanced") }),
            note: <Trans k="prep.chemistryNote" params={{ pct: STYLE_SPECIALISATION_PCT, value: myChemistry }} tags={{ v: v => <span className={myChemistry > 80 ? "text-positive" : "text-ink-2"}>{v}</span> }} />,
        },
        { id: "default", label: playstyleLabel("default"), effect: t("prep.neutralAll") },
    ]
    const ECONOMY_OPTIONS = [
        { id: "standard", cash: FULL_BUY_FROM },
        { id: "force", cash: FULL_BUY_FROM - 500 },
        { id: "eco", cash: FULL_BUY_FROM + 500 },
    ].map(o => ({
        id: o.id,
        label: t(`economy.${o.id}`),
        effect: <Trans k={`prep.eco.${o.id}`} params={{ cash: formatCurrency(o.cash, "$", false) }} tags={{ v: v => <span className="tabular-nums text-ink-2">{v}</span> }} />,
    }))

    const mapsLocked = match.vetoComplete && (match.maps?.length ?? 0) > 0
    const sides = (match as { mapStartingSides?: Record<string, string> }).mapStartingSides || {}

    // A played match: its final score (rounds and map for one map, maps for a series), CROSSCUT-17.
    const recorded = isCompleted ? completedMatches.find(m => m.id === match.id) : undefined
    const finalLine = recorded ? (() => {
        const home = recorded.homeTeamId === myTeam.id
        const r = recorded.result
        const single = r.maps.length === 1 ? r.maps[0] : undefined
        const [us, them] = single
            ? (home ? [single.finalScore.team1, single.finalScore.team2] : [single.finalScore.team2, single.finalScore.team1])
            : (home ? [r.homeScore, r.awayScore] : [r.awayScore, r.homeScore])
        return [`${us}–${them}`, single ? MAP_NAMES[single.map] ?? single.map : null].filter(Boolean).join(" · ")
    })() : null
    const statusLine = liveProgress
        ? [liveProgress.mapId ? MAP_NAMES[liveProgress.mapId] ?? liveProgress.mapId : null, liveProgress.homeScore != null && liveProgress.awayScore != null
            ? (match.homeTeamId === myTeam.id ? `${liveProgress.homeScore}–${liveProgress.awayScore}` : `${liveProgress.awayScore}–${liveProgress.homeScore}`)
            : null].filter(Boolean).join(" · ")
        : finalLine !== null ? finalLine
        : isSimulatingVeto
        ? t("prep.status.veto")
        : notDue ? t("prep.playsOn", { date: playsOn() })
        : mapsLocked ? t("prep.status.locked") : t("prep.status.vetoFirst")

    // MATCHDAY-25: a played match shows its score and outcome in the header
    // instead of the stakes, own side first (same lines as the result page).
    const played = recorded ? (() => {
        const home = recorded.homeTeamId === myTeam.id
        const r = recorded.result
        const won = home ? r.homeScore > r.awayScore : r.awayScore > r.homeScore
        const own = (a: number, b: number) => (home ? [a, b] : [b, a])
        const single = r.maps.length === 1 ? r.maps[0] : undefined
        const [us, them] = single ? own(single.finalScore.team1, single.finalScore.team2) : own(r.homeScore, r.awayScore)
        const maps = single ? [] : r.maps
            .filter(m => m.finalScore.team1 + m.finalScore.team2 > 0)
            .map(m => `${MAP_NAMES[m.map] ?? m.map} ${own(m.finalScore.team1, m.finalScore.team2).join("–")}`)
        const bracketMatch = liveTournament?.playoffBracket?.find(m => m.id === match.id)
        const next = liveTournament?.playoffBracket?.find(m => m.sourceMatchIds?.includes(match.id))
        const stageLower = bracketMatch?.stage?.toLowerCase() || ""
        const isFinal = stageLower.includes("final") && !stageLower.includes("semi") && !stageLower.includes("quarter")
        const outcome = leagueStage ? (won ? t("result.leaguePoints") : t("result.noLeaguePoints"))
            : bracketMatch && won && isFinal ? t("result.champions")
            : bracketMatch && won && next ? (next.stage ? t("result.advancedTo", { stage: stageName(next.stage) }) : t("result.advancedNext"))
            : bracketMatch && !won && tournamentDef?.format === "bracket" ? t("result.eliminated")
            : won ? t("endBeat.victory") : t("endBeat.defeat")
        return { won, score: `${us} – ${them}`, maps, outcome }
    })() : null

    // NEWPLAYER-08: the factors behind the win chance, from the manager's side.
    const whyLines = winFactors ? (() => {
        const lines: string[] = []
        const gap = Math.abs(winFactors.ratingGap)
        lines.push(gap < 0.05 ? t("prep.why.ratingEven") : t(winFactors.ratingGap > 0 ? "prep.why.ratingUp" : "prep.why.ratingDown", { n: formatDecimal(gap, 1) }))
        const edge = Math.abs(winFactors.edgeGap) * 100
        lines.push(edge < 0.05 ? t("prep.why.edgeEven") : t(winFactors.edgeGap > 0 ? "prep.why.edgeUp" : "prep.why.edgeDown", { pct: formatDecimal(edge, 1) }))
        const top = [...myLineup.map(p => ({ p, team: myTeam })), ...theirLineup.map(p => ({ p, team: opponent }))]
            .reduce<{ p: LineupPlayer; team: typeof myTeam } | null>((best, x) => (!best || x.p.ovr > best.p.ovr ? x : best), null)
        if (top) lines.push(t("prep.why.best", { name: top.p.nickname, ovr: top.p.ovr, team: top.team.name }))
        if (mapsLocked) {
            for (const m of winFactors.maps) {
                lines.push(t("prep.why.map", { map: MAP_NAMES[m.map] ?? m.map, pct: Math.round(m.chance * 100), own: mapComfortLabel(m.ownComfort), their: mapComfortLabel(m.theirComfort) }))
            }
        } else lines.push(t("prep.why.noMaps"))
        return lines
    })() : null

    // NEWPLAYER-14: in a qualifier's bracket, how many wins from here reach the
    // event it qualifies for (places that go through by the rule the engine
    // uses, as on the tournament page).
    const qualPath = (() => {
        if (!isTournament || isCompleted || !tournamentDef?.qualifierFor || !liveTournament?.playoffBracket || !match.stage) return null
        const dest = getTournamentById(tournamentDef.qualifierFor)
        if (!dest) return null
        const k = Math.min(tournamentDef.qualifierSlots || ((tournamentDef.slots || 16) <= 8 ? 2 : 4), Math.max(1, dest.slots || 1))
        // Stages are stored per match ("Round of 16 Match 1"): count the whole round (NEWPLAYER-07).
        const round = bracketRoundOf(match.stage)
        const teamsInStage = 2 * liveTournament.playoffBracket.filter(m => bracketRoundOf(m.stage) === round).length
        const wins = Math.log2(teamsInStage / k)
        if (!Number.isInteger(wins) || wins < 1) return null
        return tn("prep.qualPath", wins, { event: instanceName(dest, instanceSeason(liveTournament), gameStartDate), k })
    })()

    return (
        <div className="mx-auto max-w-[1600px] space-y-4 pb-16">
            {/* Back + status */}
            <div className="flex items-center justify-between">
                <Link href="/schedule" className="inline-flex items-center gap-1.5 text-sm font-semibold text-ink-3 transition-colors hover:text-ink-1">
                    <ArrowLeft size={15} aria-hidden="true" /> {t("prep.schedule")}
                </Link>
                <p className={overline}>
                    {isCompleted ? t("prep.played")
                        // Daily mode: a fixture later this week is not match day yet; name its day (MATCHDAY-02).
                        : isMatchWeek ? (fixtureNotDueYet({ currentWeek, currentDay, timeMode }, match) ? formatGameCalendarDate(matchDate, { weekday: "long" }) : t("home.matchDay"))
                        : isFuture ? t("prep.scheduledWeek", { week: match.week }) : t("prep.expired")}
                </p>
            </div>

            {!isCompleted && <FirstVisitTip tip={coachPicksLineup || cupRun ? SCREEN_TIPS.tacticsPro : SCREEN_TIPS.tactics} />}

            {/* Every screen has an h1; here it is for screen readers only (CROSSCUT-11). */}
            <h1 className="sr-only">{t("prep.versus", { a: myTeam.name, b: opponent.name })}</h1>

            {/* Broadcast header */}
            <section className="overflow-hidden rounded-[10px] border border-line bg-panel" aria-label={t("prep.versus", { a: myTeam.name, b: opponent.name })}>
                <div className="flex items-center gap-5 px-6 py-6 xl:gap-8 xl:px-8">
                    <TeamBlock team={myTeam} ovr={avgOvr(myLineup)} rank={myTeam.worldRanking} align="left" drafted={liveTournament?.seriesId === "draft_cup"} />
                    <div className="flex w-[240px] shrink-0 flex-col items-center text-center xl:w-[300px]">
                        <div className="flex items-center gap-2">
                            {/* MODES-06 (audit 17): the Draft Cup's tier is internal, not a C-Tier event. */}
                            {isTournament && liveTournament?.seriesId !== "draft_cup" && <TierTag tier={tournamentDef?.tier || liveTournament?.tier} />}
                            {leagueStage && <span className="inline-flex shrink-0 items-center rounded-sm border border-line-strong px-1.5 py-0.5 text-[11px] font-semibold uppercase leading-none tracking-[0.06em] text-ink-2">{t("common.league")}</span>}
                            <p className="truncate text-sm font-semibold text-ink-1">{competitionName}</p>
                        </div>
                        <p className="mt-1 text-xs text-ink-3">{competitionDetail}</p>
                        {derbyLine && <p className="mt-1 max-w-full truncate text-xs font-semibold uppercase tracking-[0.06em] text-ink-2" title={derbyLine} data-testid="prep-derby">{derbyLine}</p>}
                        <p className="mt-2 font-display text-[56px] font-bold leading-none tabular-nums text-ink-1">{(match.format || "BO3").toUpperCase()}</p>
                        {played && (
                            <Link href={`/match/${match.id}/result`} className="mt-2 text-center hover:opacity-80" data-testid="prep-played-score">
                                <span className="block font-display text-3xl font-bold leading-none tabular-nums text-ink-1">{played.score}</span>
                                {played.maps.length > 0 && <span className="mt-1 block text-xs tabular-nums text-ink-3">{played.maps.join(", ")}</span>}
                            </Link>
                        )}
                        <p className="mt-2 text-xs text-ink-3">{t("prep.dateWeek", { date: dateLabel, week: match.week })}</p>
                        {winChance !== null && (
                            <p
                                className="mt-2 text-xs text-ink-3"
                                title={t("prep.winChanceTitle", { format: bestOfLabel(match.format), maps: WIN_ODDS_CHECK.maps.toLocaleString(intlLocale()), error: WIN_ODDS_CHECK.meanErrorPts })}
                            >
                                <Trans k="prep.winChance" params={{ pct: Math.round(winChance * 100) }} tags={{ b: v => <span className="font-semibold tabular-nums text-ink-1">{v}</span> }} />
                            </p>
                        )}
                        {whyLines && (
                            <details className="mt-1 w-full text-xs text-ink-3" data-testid="win-why">
                                <summary className="cursor-pointer select-none font-semibold text-ink-2 hover:text-ink-1">{t("prep.why")}</summary>
                                <ul className="mt-1.5 space-y-1 text-left leading-snug">
                                    {whyLines.map(line => <li key={line}>{line}</li>)}
                                </ul>
                            </details>
                        )}
                    </div>
                    <TeamBlock team={opponent} ovr={avgOvr(theirLineup)} rank={opponent.worldRanking} align="right" />
                </div>
                {played ? (
                    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 border-t border-line bg-shell px-8 py-2.5 text-sm" data-testid="prep-played-outcome">
                        <p className={cn("font-semibold", played.won ? "text-positive" : "text-negative")}>{played.outcome}</p>
                        <Link href={`/match/${match.id}/result`} className="inline-flex items-center gap-1 font-semibold text-ink-2 hover:text-ink-1">
                            {t("prep.viewResult")} <ChevronRight size={15} aria-hidden="true" />
                        </Link>
                    </div>
                ) : stakes && (
                    <>
                        <div className="grid grid-cols-2 divide-x divide-line border-t border-line bg-shell text-sm">
                            <p className="px-8 py-2.5 text-ink-2"><span className={cn(overline, "mr-2")}>{t("prep.ifWin")}</span>{stakes.win}</p>
                            <p className="px-8 py-2.5 text-right text-ink-2"><span className={cn(overline, "mr-2")}>{t("prep.ifLose")}</span>{stakes.loss}</p>
                        </div>
                        {qualPath && <p className="border-t border-line bg-shell px-8 py-2 text-xs text-ink-3" data-testid="prep-qual-path">{qualPath}</p>}
                    </>
                )}
            </section>

            <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
                <div className="min-w-0 space-y-4">
                    {/* Lineups */}
                    <Panel padded={false} className="overflow-hidden">
                        <div className="grid grid-cols-1 divide-y divide-line min-[1440px]:grid-cols-2 min-[1440px]:divide-x min-[1440px]:divide-y-0">
                            <LineupTable title={t("prep.yourFive")} team={myTeam} players={myLineup} />
                            <LineupTable title={t("prep.theirFive")} team={opponent} players={theirLineup} />
                        </div>
                        {benched && (
                            <div role="status" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-line px-4 py-2.5">
                                <p className="text-sm text-caution">
                                    <Trans
                                        k="prep.benchedUpgrade"
                                        params={{ bench: playersById.get(benched.benchId)?.nickname ?? "", benchOvr: benched.benchOvr, starter: playersById.get(benched.starterId)?.nickname ?? "", starterOvr: benched.starterOvr }}
                                        tags={{ b: v => <span className="font-semibold">{v}</span> }}
                                    />
                                </p>
                                {!coachPicksLineup && (
                                    <Button variant="outline" size="sm" className="h-8 shrink-0 px-3 text-xs" onClick={swapBenched}>{t("squad.swapIn")}</Button>
                                )}
                            </div>
                        )}
                    </Panel>

                    {/* Game plan */}
                    <Panel title={t("prep.gamePlan")} actions={<span className="text-xs text-ink-3">{t("prep.gamePlanNote")}</span>}>
                        <div className="space-y-5">
                            <div>
                                <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                                    <p className={overline}>{t("prep.playstyle")}</p>
                                    <p className="text-xs text-ink-3">
                                        <Trans k="prep.theyPlay" params={{ team: opponent.name, style: playstyleLabel(opponentStyle) }} tags={{ b: v => <span className="font-semibold text-ink-2">{v}</span> }} />
                                        {counterPick && <Trans k="prep.counterWith" params={{ style: playstyleLabel(counterPick) }} tags={{ b: v => <span className="font-semibold text-ink-2">{v}</span> }} />}
                                        <span className="mx-2 text-ink-3">·</span>{matchupNote}
                                    </p>
                                </div>
                                <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
                                    {PLAYSTYLE_OPTIONS.map(style => (
                                        <OptionCard
                                            key={style.id}
                                            selected={(myTeam.playstyle || "default") === style.id}
                                            onClick={() => setPlaystyle(playerTeamId!, style.id as any)}
                                            label={style.label}
                                            effect={style.effect}
                                            note={style.note}
                                        />
                                    ))}
                                </div>
                                {/* The numbers stay one click away for those who want them (NEWPLAYER-10). */}
                                <details className="mt-1.5 text-[11px] text-ink-3" data-testid="counter-math">
                                    <summary className="inline-flex cursor-pointer select-none items-center gap-1 font-semibold text-ink-2 hover:text-ink-1">
                                        <Info size={12} aria-hidden="true" /> {t("prep.worthIt")}
                                    </summary>
                                    <p className="mt-1">
                                        {t("prep.counterExplain", { bonus: pct(MATCH_BALANCE.PLAYSTYLE_COUNTER_BONUS), penalty: pct(MATCH_BALANCE.PLAYSTYLE_COUNTER_PENALTY), rounds: formatDecimal(ROUNDS_PER_STRENGTH_PCT, 2), points: formatDecimal(MAP_POINTS_PER_STRENGTH_PCT, 2), cap: pct(NON_PLAYER_BONUS_CAP) })}
                                    </p>
                                </details>
                            </div>

                            {/* Economy Style (B12) — read by the sim (getTeamStrategy). */}
                            <div>
                                <div className="mb-2 flex items-baseline justify-between gap-4">
                                    <p className={overline}>{t("prep.economy")}</p>
                                    <p className="text-xs text-ink-3">{t("prep.economyNote")}</p>
                                </div>
                                <div className="grid grid-cols-3 gap-2">
                                    {ECONOMY_OPTIONS.map(style => (
                                        <OptionCard
                                            key={style.id}
                                            selected={(myTeam.economyStyle || "standard") === style.id}
                                            onClick={() => setEconomyStyle(playerTeamId!, style.id as any)}
                                            label={style.label}
                                            effect={style.effect}
                                        />
                                    ))}
                                </div>
                            </div>

                            {/* Antistrat */}
                            <div>
                                <div className="mb-2 flex items-baseline justify-between gap-4">
                                    <p className={overline}>{t("prep.antiStrat")}</p>
                                    <p className="text-xs text-ink-3">{t("prep.antiStratNote", { rating: TUNING.TARGETED, a: TARGET_DUEL_PCT, b: 100 - TARGET_DUEL_PCT, self: ANTI_STRAT_SELF_PCT })}</p>
                                </div>
                                <div className="grid grid-cols-5 gap-2">
                                    {opponentPlayers.slice(0, 5).map((player: any) => {
                                        const targeted = myTeam.targetPlayerId === player.id
                                        return (
                                            <button
                                                key={player.id}
                                                type="button"
                                                aria-pressed={targeted}
                                                onClick={() => setTargetPlayer(playerTeamId!, targeted ? undefined : player.id)}
                                                className={cn(
                                                    "flex min-w-0 items-center gap-2.5 rounded-[4px] border p-2 text-left transition-colors duration-150",
                                                    targeted ? "border-gold bg-gold/[0.06]" : "border-line bg-raised hover:border-line-strong hover:bg-hover",
                                                )}
                                            >
                                                <div className="relative h-9 w-9 shrink-0 overflow-hidden rounded bg-hover">
                                                    <PlayerPortrait src={player.portraitPath} seed={player.id} alt={player.nickname} size={36} />
                                                </div>
                                                <div className="min-w-0 flex-1">
                                                    <p className={cn("truncate text-sm font-semibold", targeted ? "text-ink-1" : "text-ink-2")}>{player.nickname}</p>
                                                    <RoleTag role={player.role} className="mt-0.5 px-1 py-0" />
                                                </div>
                                                {targeted && <Crosshair size={16} className="shrink-0 text-gold" aria-label={t("prep.targeted")} />}
                                            </button>
                                        )
                                    })}
                                </div>
                            </div>
                        </div>
                    </Panel>

                    {/* R3: their habits (shown by the VOD review) and the counters for this match */}
                    {/* MODES-09 (audit 28): a pro can't buy the VOD review this panel needs. */}
                    {!isCompleted && !((coachPicksLineup || cupRun) && !vodReviewed) && (
                        <Panel title={t("prep.antiStratPrep")} actions={<span className="text-xs text-ink-3">{vodReviewed ? t("prep.fromVod") : t("prep.needsVod")}</span>}>
                            {!vodReviewed ? (
                                <p className="text-sm text-ink-3">{t("prep.needsVodBody")}</p>
                            ) : !mapsLocked ? (
                                <p className="text-sm text-ink-3">{t("prep.mapsFirst")}</p>
                            ) : (
                                <div className="space-y-4" data-testid="counter-prep">
                                    <p className="text-xs text-ink-3">{t("prep.habitsChange")}</p>
                                    {[...new Set(match.maps ?? [])].map((map: string) => {
                                        const habits = teamHabits(opponent.id, map, sanitizeHabitState(opponent.habits))
                                        const picked = match.counters?.[map] ?? {}
                                        return (
                                            <div key={map}>
                                                <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                                                    <p className={overline}>{MAP_NAMES[map] ?? map}</p>
                                                    <p className="text-xs text-ink-3">{t("prep.habit.t", { site: habits.t.site })} {t("prep.habit.ct", { site: habits.ct.stack })}</p>
                                                </div>
                                                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                                    <OptionCard
                                                        selected={!!picked.ct}
                                                        onClick={() => setMatchCounter(match.id, map, "ct", !picked.ct)}
                                                        label={t("prep.counter.ct", { site: counterSite("ct", habits) })}
                                                        effect={t("prep.counter.ctEffect", { rounds: COUNTER_EFFECT.ct.rounds, maps: COUNTER_EFFECT.ct.maps })}
                                                        note={t("prep.counter.ctNote")}
                                                    />
                                                    <OptionCard
                                                        selected={!!picked.t}
                                                        onClick={() => setMatchCounter(match.id, map, "t", !picked.t)}
                                                        label={t("prep.counter.t", { site: counterSite("t", habits) })}
                                                        effect={t("prep.counter.tEffect", { rounds: COUNTER_EFFECT.t.rounds, maps: COUNTER_EFFECT.t.maps })}
                                                        note={t("prep.counter.tNote")}
                                                    />
                                                </div>
                                            </div>
                                        )
                                    })}
                                </div>
                            )}
                        </Panel>
                    )}

                    {mapsLocked && !isCompleted && <PlaybookEditor maps={[...new Set(match.maps ?? [])]} />}
                </div>

                {/* One column (below 1280 px): the aside's panels join the grid and the
                    primary action comes first, right under the header (MATCHDAY-03). */}
                <aside className="contents min-w-0 xl:block xl:space-y-4">
                    {/* Primary action */}
                    <Panel className="order-first xl:order-none" title={liveProgress ? t("tm.inProgress") : isCompleted ? t("prep.played") : mapsLocked && !notDue ? t("prep.ready") : t("prep.nextStep")} actions={<span className="text-xs text-ink-3">{statusLine}</span>}>
                        <div className="space-y-3">
                            {mapsLocked && (
                                <ul className="space-y-2">
                                    {(match.maps || []).map((map: string, i: number) => {
                                        const isDecider = (match.maps?.length || 0) > 1 && i === (match.maps?.length || 0) - 1
                                        const ctTeam = sides[map]
                                        const startSide = ctTeam ? (ctTeam === myTeam.id ? "CT" : "T") : null
                                        return (
                                            <li key={map + i} className="relative flex h-14 items-center overflow-hidden rounded-[4px] border border-line">
                                                <Image src={`/maps/${getMapAssetName(map)}.png`} alt="" fill sizes="340px" className="object-cover opacity-30" />
                                                <div className="relative flex w-full items-center justify-between px-3">
                                                    <div>
                                                        <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{isDecider ? t("prep.decider") : t("prep.mapN", { n: i + 1 })}</p>
                                                        <p className="font-display text-xl font-bold uppercase leading-none text-ink-1">{MAP_NAMES[map] ?? map}</p>
                                                    </div>
                                                    {startSide && (
                                                        <span className={cn("text-xs font-semibold", startSide === "CT" ? "text-side-ct" : "text-side-t")}>{t("prep.youStart", { side: startSide })}</span>
                                                    )}
                                                </div>
                                            </li>
                                        )
                                    })}
                                </ul>
                            )}

                            {isCompleted ? (
                                <Button onClick={() => router.push(`/match/${match.id}/result`)} className="h-12 w-full text-base">
                                    {t("prep.viewResult")}
                                </Button>
                            ) : blockReason ? (
                                <div role="alert" className="space-y-3">
                                    <p className="text-sm text-caution">{blockReason}</p>
                                    <div className="grid grid-cols-2 gap-2">
                                        <Button onClick={() => router.push("/transfers")} className="h-10">{t("home.findPlayer")}</Button>
                                        <Button variant="outline" onClick={() => router.push("/schedule")} className="h-10">{t("prep.backToSchedule")}</Button>
                                    </div>
                                </div>
                            ) : liveProgress ? (
                                <Button onClick={() => router.push(`/match/${match.id}/live`)} className="h-12 w-full text-base">
                                    {t("firstSession.resumeMatch")} <ChevronRight size={18} aria-hidden="true" />
                                </Button>
                            ) : isFuture ? (
                                <Button disabled variant="outline" className="h-12 w-full">
                                    <Lock size={16} aria-hidden="true" /> {t("prep.matchInWeek", { week: match.week })}
                                </Button>
                            ) : isPast ? (
                                <Button disabled variant="outline" className="h-12 w-full">{t("prep.matchExpired")}</Button>
                            ) : notDue ? (
                                <Button disabled variant="outline" className="h-12 w-full" data-testid="prep-plays-on">
                                    <Lock size={16} aria-hidden="true" /> {t("prep.playsOn", { date: playsOn() })}
                                </Button>
                            ) : mapsLocked ? (
                                <div className="flex gap-2">
                                    <Button onClick={handleStartMatch} className="h-12 flex-1 text-base">
                                        {t("prep.startMatch")} <ChevronRight size={18} aria-hidden="true" />
                                    </Button>
                                    <Button
                                        onClick={handleQuickSim}
                                        disabled={isQuickSimulating}
                                        variant="outline"
                                        className="h-12 gap-1.5 px-4"
                                        title={t("prep.quickSimTitle")}
                                        aria-label={t("prep.quickSimAria")}
                                    >
                                        <Zap size={16} aria-hidden="true" /> {isQuickSimulating ? t("advance.simulating") : t("prep.quickSim")}
                                    </Button>
                                </div>
                            ) : (
                                <div className="space-y-2">
                                    <Button onClick={handleManualVeto} disabled={isSimulatingVeto} className="h-12 w-full text-base">
                                        {t("prep.startVeto")} <ChevronRight size={18} aria-hidden="true" />
                                    </Button>
                                    <Button onClick={handleAutoVeto} disabled={isSimulatingVeto} variant="outline" className="h-10 w-full">
                                        {isSimulatingVeto ? t("advance.simulating") : t("prep.quickSimVeto")}
                                    </Button>
                                </div>
                            )}
                        </div>
                    </Panel>

                    {/* Phase 5.3: press conference before a big match (optional) */}
                    <PressPanel matchId={match.id} />

                    {/* Opponent intel */}
                    <Panel title={t("prep.intel")} actions={<span className="text-xs text-ink-3">{opponent.name}</span>} padded={false}>
                        <dl className="divide-y divide-line text-sm">
                            <div className="flex items-center justify-between px-4 py-2.5">
                                <dt className="text-ink-3">{t("prep.worldRanking")}</dt>
                                <dd className="font-display text-xl font-bold tabular-nums text-ink-1">#{opponent.worldRanking || "—"}</dd>
                            </div>
                            <div className="flex items-center justify-between gap-3 px-4 py-2.5">
                                <dt className="text-ink-3">{t("prep.form")}</dt>
                                <dd className="flex items-center gap-2">
                                    {opponentForm.length > 0 ? (
                                        <>
                                            <span className="flex gap-1">
                                                {opponentForm.map(f => (
                                                    <span
                                                        key={f.id}
                                                        title={f.label}
                                                        aria-label={f.label}
                                                        className={cn("flex h-6 w-6 items-center justify-center rounded-sm text-[11px] font-bold", f.won ? "bg-positive/15 text-positive" : "bg-negative/15 text-negative")}
                                                    >
                                                        {f.won ? t("common.win.short") : t("common.loss.short")}
                                                    </span>
                                                ))}
                                            </span>
                                            <span className="text-xs tabular-nums text-ink-3">{formWins}–{opponentForm.length - formWins}</span>
                                        </>
                                    ) : <span className="text-ink-3">{t("common.noMatchesYet")}</span>}
                                </dd>
                            </div>
                            <div className="flex items-center justify-between px-4 py-2.5">
                                <dt className="text-ink-3">{t("prep.playstyle")}</dt>
                                <dd className="font-semibold text-ink-1">{playstyleLabel(opponentStyle)}</dd>
                            </div>
                            <div className="flex items-center justify-between px-4 py-2.5">
                                <dt className="text-ink-3">{t("prep.avgOvr")}</dt>
                                <dd><RatingChip value={avgOvr(theirLineup)} size="sm" /></dd>
                            </div>
                            {threat && (
                                <div className="px-4 py-3">
                                    <dt className={cn(overline, "mb-2")}>{t("prep.threat")}</dt>
                                    <dd className="flex items-center gap-3">
                                        <div className="h-11 w-11 shrink-0 overflow-hidden rounded bg-raised">
                                            <PlayerPortrait src={threat.portraitPath} seed={threat.id} alt={threat.nickname} size={44} />
                                        </div>
                                        <div className="min-w-0 flex-1">
                                            <p className="truncate font-semibold text-ink-1"><PlayerLink id={threat.id}>{threat.nickname}</PlayerLink></p>
                                            <div className="mt-0.5 flex items-center gap-2"><RoleTag role={threat.role} /><CountryFlag country={threat.nationality || ""} size={12} /></div>
                                        </div>
                                        <RatingChip value={threat.ovr} />
                                    </dd>
                                </div>
                            )}
                        </dl>
                    </Panel>

                    {/* Preparation: one-off paid sessions for this match */}
                    {/* MODES-09 (audit 28): in a pro career the club's money is the staff's. */}
                    {coachPicksLineup ? (
                        <Panel title={t("prep.preparation")}>
                            <p className="text-sm text-ink-2" data-testid="prep-pro-staff">{t("lv.proStaffRun")}</p>
                        </Panel>
                    ) : cupRun ? (
                        <Panel title={t("prep.preparation")}>
                            <p className="text-sm text-ink-2" data-testid="prep-cup-none">{t("prep.cupNoPrep")}</p>
                        </Panel>
                    ) : (
                    <Panel title={t("prep.preparation")} actions={<span className="text-xs text-ink-3">{t("prep.paidOnce")}</span>}>
                        <div className="space-y-2">
                            <ActionCard
                                icon={<Video size={16} />}
                                title={t("prep.vod")}
                                cost={COST_CONSTANTS.VOD_REVIEW_COST}
                                effect={<Trans k="prep.vodEffect" params={{ pct: VOD_STRENGTH_PCT }} tags={{ v: v => <span className="text-ink-2">{v}</span> }} />}
                                done={vodReviewed}
                                doneLabel={t("prep.done")}
                                disabled={!isMatchWeek}
                                onClick={handleVODReview}
                                ariaLabel={t("prep.vodAria", { cost: formatCurrency(COST_CONSTANTS.VOD_REVIEW_COST, "$", false) })}
                            />
                            <ActionCard
                                icon={<Brain size={16} />}
                                title={t("prep.mental")}
                                cost={COST_CONSTANTS.MENTAL_RESET_COST}
                                effect={<Trans k="prep.mentalEffect" params={{ morale: MENTAL_RESET_MORALE, pct: MENTAL_RESET_STRENGTH_PCT }} tags={{ v: v => <span className="text-ink-2">{v}</span> }} />}
                                done={mentalBoosted}
                                doneLabel={t("prep.done")}
                                onClick={handleMentalPrep}
                                ariaLabel={t("prep.mentalAria", { cost: formatCurrency(COST_CONSTANTS.MENTAL_RESET_COST, "$", false) })}
                            />
                        </div>
                    </Panel>
                    )}
                </aside>
            </div>
        </div>
    )
}
