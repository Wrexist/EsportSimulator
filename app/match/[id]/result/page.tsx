"use client"
import { stageName } from "@/lib/display-names"
import { Trans } from "@/lib/trans"
import { formatPercent, intlLocale, ordinalLabel, t, tn, tRef } from "@/lib/i18n"
import { careerRivalInfoBetween, rivalryHeadToHeadRef } from "@/engine/content/career-rival"
import { winTypeText } from "@/lib/live-match-roster"
import { buyShortLabel } from "@/lib/live-match-decision"

import { resultLineup, matchFollowup } from '@/lib/match-followup'
import { buildMatchInsights, buyWinRate } from '@/lib/match-insights'
import { buildMatchReasons, oddsLine } from '@/lib/match-reasons'
import { useEffect, useMemo, useState, useRef } from "react"
import { useParams, useRouter } from "next/navigation"
import { useGameStore } from "@/store/game-store"
import { LoadingState } from "@/components/ui/loading"
import { useShallow } from "zustand/react/shallow"
import { Button } from "@/components/ui/button"
import { Home, Trophy, Swords, Calendar, ArrowRight, ListOrdered } from "lucide-react"
import { leagueStageLabel } from "@/components/league/league-view"
import { CompletedMatchSaveData, PlayerSaveData } from "@/engine"
import { PlayerMatchStats, MapResult, MatchResult } from "@/types"
import { motion } from "framer-motion"
import { formatGameCalendarDate } from "@/lib/game-calendar"
import { CountryFlag } from "@/components/ui/CountryFlag"
import { cn } from "@/lib/utils"
import { formatCurrency } from "@/lib/utils-extended"
import { PlayerPortrait, TeamLogoImage } from "@/components/ui/asset-images"
import { fireConfetti, preloadConfetti } from "@/lib/confetti-lazy"
import { markOutcomeCue, playMatchOutcomeCue } from "@/lib/match-outcome-sound"
import { AdvancementAnimation } from "@/components/tournament/AdvancementAnimation"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { FULL_TOURNAMENT_CALENDAR } from "@/data/tournament-calendar"
import { matchEventName } from "@/lib/tournament-instances"
import { cupEventName } from "@/lib/weekly-text"
import { celebrationPlayed, markCelebrationPlayed } from "@/lib/match-celebration"
import { MAP_NAMES } from "@/data/map-pool"
import { ROUND_ECONOMY_TUNING } from "@/lib/balance-tuning"
import { Panel } from "@/src/components/ui/Panel"
import { RoleTag } from "@/src/components/ui/RoleTag"
import { TierTag } from "@/src/components/ui/TierTag"
import { PlayerLink, TeamLink } from "@/components/ui/EntityLink"
import { EmptyState } from "@/src/components/ui/EmptyState"
import { ProGoalVerdict, useProGoal } from "@/components/pro/ProMatchGoal"
import { staleActiveMatch } from "@/app/match/match-centre"
import { FIRST_WIN_MILESTONE } from "@/engine/milestone-checker"
import { Meter } from "@/src/components/ui/Meter"
import { resultLeagueLine, resultManagerXp } from "@/lib/match-progress"

// Confetti in the v2 palette: trophy gold, white, win green.
const CONFETTI_COLORS = ['#F2B53A', '#F2F4F7', '#3DD68C']


export default function MatchResultPage() {
    const { id } = useParams<{ id: string }>()
    const router = useRouter()
    const { completedMatches, teams, players, getDateForWeek, clearActiveMatchState, playerTeamId, tournaments, scheduledMatches, currentWeek, currentDay, timeMode, financeLedger, gameStartDate } = useGameStore(useShallow(state => ({
        completedMatches: state.completedMatches,
        teams: state.teams,
        players: state.players,
        getDateForWeek: state.getDateForWeek,
        clearActiveMatchState: state.clearActiveMatchState,
        playerTeamId: state.playerTeamId,
        tournaments: state.tournaments,
        scheduledMatches: state.scheduledMatches,
        currentWeek: state.currentWeek,
        currentDay: state.currentDay,
        timeMode: state.timeMode,
        financeLedger: state.financeLedger,
        gameStartDate: state.gameStartDate,
    })))
    const [match, setMatch] = useState<CompletedMatchSaveData | null>(null)
    // NEWPLAYER-12: this match was the club's first official win (recorded with the result).
    const firstWin = useGameStore(state => state.eventsLog.some(e => e.id === FIRST_WIN_MILESTONE && (e.data as { matchId?: string } | undefined)?.matchId === id))
    // NEWPLAYER-13 / MATCHDAY-07 / MODES-02 (audit 28): a Draft Cup or Weekly Challenge side has no
    // world ranking and no money; the run score is what counts.
    const inCup = useGameStore(state => !!state.draftCup)
    const weeklyCup = useGameStore(state => !!state.draftCup?.weekly)
    // A2: what the manager XP row and the league row read (lib/match-progress.ts).
    const progressSource = useGameStore(useShallow(state => ({
        managerDetails: state.managerDetails, staff: state.staff, completedMatches: state.completedMatches, currentWeek: state.currentWeek,
        playerTeamId: state.playerTeamId, draftCup: state.draftCup, proCareer: state.proCareer, sandbox: state.sandbox, league: state.league,
    })))
    const [activeTab, setActiveTab] = useState<"overview" | "analysis">("overview")
    const [selectedMapIndex, setSelectedMapIndex] = useState(0)
    const confettiTriggered = useRef(false)
    const [showAdvancement, setShowAdvancement] = useState(false)
    const [advancementData, setAdvancementData] = useState<{
        fromStage: string
        toStage: string
        tournamentName: string
        isChampionship: boolean
    } | null>(null)
    const advancementChecked = useRef(false)

    // Clear only a leftover live-match state (its match is recorded or gone):
    // a match paused on the live screen stays resumable while the manager
    // looks at other results (MATCHDAY-01).
    useEffect(() => {
        if (staleActiveMatch(useGameStore.getState())) clearActiveMatchState()
    }, [clearActiveMatchState, completedMatches])

    const [notFound, setNotFound] = useState(false)
    useEffect(() => {
        const found = completedMatches.find(m => m.id === id)
        if (found) {
            setMatch(found)
            setNotFound(false)
            return
        }
        // Not found yet — could just be store-hydration lag. Give it a grace
        // window, then surface a not-found screen instead of spinning forever
        // (deep-link to a bad id, browser-back to a match pruned from a long
        // save, or a match this save never recorded).
        const t = setTimeout(() => setNotFound(true), 4000)
        return () => clearTimeout(t)
    }, [completedMatches, id])

    // Trigger confetti on player victory
    useEffect(() => {
        if (!match || confettiTriggered.current) return

        const isPlayerHome = match.homeTeamId === playerTeamId
        const isPlayerAway = match.awayTeamId === playerTeamId
        if (!isPlayerHome && !isPlayerAway) return
        const homeWon = match.result.homeScore > match.result.awayScore
        const playerWon = (isPlayerHome && homeWon) || (isPlayerAway && !homeWon)
        // A title won by this match has its own full-screen moment (sound and
        // confetti included); the result screen stays quiet under it.
        const titleMoment = useGameStore.getState().momentQueue.some(m => m.kind === "title" && m.matchId === match.id)

        // Track scheduled work so cleanup can cancel it on unmount and the
        // RAF / timeout don't keep firing canvas-confetti against an
        // unmounted component.
        let cancelled = false
        let initialDelayTimer: ReturnType<typeof setTimeout> | undefined
        let rafId: number | undefined

        // The victory / defeat cue plays once per match: the live screen
        // played it already unless the match was simulated instantly.
        if (titleMoment) markOutcomeCue(match.id)
        else playMatchOutcomeCue(match.id, playerWon)

        // The celebration plays the first time this result opens, not on every visit.
        const careerId = useGameStore.getState().saveId
        if (playerWon && !titleMoment && !celebrationPlayed(careerId, match.id, "confetti")) {
            confettiTriggered.current = true

            // Preload then fire the burst — keeps canvas-confetti out of the
            // critical bundle for non-winning paths.
            preloadConfetti().then(() => {
                if (cancelled) return
                markCelebrationPlayed(careerId, match.id, "confetti")
                const duration = 3000
                const end = Date.now() + duration

                const frame = () => {
                    if (cancelled) return
                    fireConfetti({
                        particleCount: 3,
                        angle: 60,
                        spread: 55,
                        origin: { x: 0, y: 0.7 },
                        colors: CONFETTI_COLORS
                    })
                    fireConfetti({
                        particleCount: 3,
                        angle: 120,
                        spread: 55,
                        origin: { x: 1, y: 0.7 },
                        colors: CONFETTI_COLORS
                    })

                    if (Date.now() < end) {
                        rafId = requestAnimationFrame(frame)
                    }
                }

                fireConfetti({
                    particleCount: 100,
                    spread: 70,
                    origin: { y: 0.6 },
                    colors: CONFETTI_COLORS
                })

                initialDelayTimer = setTimeout(frame, 250)
            })
        }

        return () => {
            cancelled = true
            if (initialDelayTimer) clearTimeout(initialDelayTimer)
            if (rafId) cancelAnimationFrame(rafId)
            confettiTriggered.current = false
        }
    }, [match, playerTeamId, id])

    // Check for tournament advancement animation
    useEffect(() => {
        if (!match || advancementChecked.current) return
        if (!match.tournamentId || match.tournamentId === "SCRIM") return

        const isPlayerHome = match.homeTeamId === playerTeamId
        const isPlayerAway = match.awayTeamId === playerTeamId
        if (!isPlayerHome && !isPlayerAway) return

        const homeWon = match.result.homeScore > match.result.awayScore
        const playerWon = (isPlayerHome && homeWon) || (isPlayerAway && !homeWon)
        if (!playerWon) return
        // Shown once per match: a later visit to this result stays quiet.
        const careerId = useGameStore.getState().saveId
        if (celebrationPlayed(careerId, match.id, "advancement")) return

        // Find the tournament and check for next stage
        const tournament = tournaments?.find(t => t.id === match.tournamentId)
        if (!tournament?.playoffBracket) return

        // Get tournament definition for name
        const baseId = match.tournamentId.replace(/_s\d+$/, '')
        const tournamentDef = FULL_TOURNAMENT_CALENDAR.find(t => t.id === baseId || t.id === match.tournamentId)

        // Find current match in bracket
        const currentBracketMatch = tournament.playoffBracket.find(m => m.id === match.id)
        if (!currentBracketMatch) return

        // Skip if this was the Grand Final (different celebration)
        if (currentBracketMatch.stage?.toLowerCase().includes("grand final")) return

        // Find next match in bracket (where this match feeds into)
        const nextMatch = tournament.playoffBracket.find(m =>
            m.sourceMatchIds?.includes(match.id)
        )

        if (nextMatch && nextMatch.stage) {
            advancementChecked.current = true
            const isChampionship = nextMatch.stage.toLowerCase().includes("grand final") ||
                (nextMatch.stage.toLowerCase().includes("final") &&
                 !nextMatch.stage.toLowerCase().includes("semi") &&
                 !nextMatch.stage.toLowerCase().includes("quarter"))

            // Delay showing the advancement animation to let victory confetti play first
            setTimeout(() => {
                markCelebrationPlayed(careerId, match.id, "advancement")
                setAdvancementData({
                    fromStage: currentBracketMatch.stage ? stageName(currentBracketMatch.stage) : t("result.currentRound"),
                    toStage: nextMatch.stage ? stageName(nextMatch.stage) : t("result.nextRound"),
                    tournamentName: tournament.seriesId === "draft_cup" ? cupEventName(!!useGameStore.getState().draftCup?.weekly)
                        : matchEventName(tournament.name, tournamentDef?.name, match.tournamentId, match.week, useGameStore.getState().gameStartDate) || t("intro.tournament"),
                    isChampionship
                })
                setShowAdvancement(true)
            }, 2000) // Wait 2 seconds after page load
        }
    }, [match, playerTeamId, tournaments])

    // NOTE: All useMemos below MUST run unconditionally — the early-return
    // for `!match` is BELOW them so the hooks are called in the same order
    // every render. Each memo null-guards against the placeholder match.
    const homeTeam = useMemo(
        () => match ? teams.find(t => t.id === match.homeTeamId) : undefined,
        [teams, match],
    )
    const awayTeam = useMemo(
        () => match ? teams.find(t => t.id === match.awayTeamId) : undefined,
        [teams, match],
    )

    // Index once per render of THIS match — not per Tab/map-tab click.
    // players is the full global list (1000+ entries on big saves) and was
    // being rebuilt into a Map on every setSelectedMapIndex / setActiveTab
    // change. Memoized so toggling between Overview/Analysis or clicking a
    // different map tab no longer re-allocates the index.
    const playersById = useMemo(
        () => new Map(players.map(p => [p.id, p])),
        [players],
    )

    // C10: the pro's own verdict for this match.
    const pro = useProGoal()

    const playerStatsList = useMemo(
        () => Object.values(match?.result.playerStats || {}),
        [match?.result.playerStats],
    )

    // Sort player rows by rating, once per data-change instead of per render.
    const homeStats = useMemo(
        () => playerStatsList
            .filter(s => resultLineup(match?.result, homeTeam?.id, homeTeam?.rosterIds).includes(s.playerId))
            .sort((a, b) => b.rating - a.rating),
        [playerStatsList, homeTeam, match?.result],
    )
    const awayStats = useMemo(
        () => playerStatsList
            .filter(s => resultLineup(match?.result, awayTeam?.id, awayTeam?.rosterIds).includes(s.playerId))
            .sort((a, b) => b.rating - a.rating),
        [playerStatsList, awayTeam, match?.result],
    )

    // Loading guard runs AFTER all hooks above so React's hook-order rule
    // holds. Non-hook derived values (homeWon, mvpPlayer, matchDate) live
    // below since they only matter after the match has loaded.
    // A fixture that is still scheduled has simply not been played yet (e.g.
    // the simulation was refused); say so instead of "not found".
    const stillScheduled = !match && scheduledMatches.some(m => m.id === id)
    // A loaded career that never recorded this match answers at once, as match prep,
    // live and veto do; the timer above only covers a store that never loads (CROSSCUT-04).
    const missing = !match && teams.length > 0 && !completedMatches.some(m => m.id === id)
    if (!match) return (
        <div className="flex min-h-[60vh] items-center justify-center">
            {notFound || stillScheduled || missing ? (
                // CROSSCUT-09: the shared not-found card, with both ways out inside it.
                <div role="alert" className="w-full max-w-xl px-6">
                    <EmptyState
                        icon={stillScheduled ? Calendar : Swords}
                        titleAs="h1"
                        title={stillScheduled ? t("result.notPlayed") : t("prep.notFound")}
                        description={stillScheduled ? t("result.notPlayedBody") : t("result.notFoundBody")}
                    >
                        <div className="flex justify-center gap-3">
                            {stillScheduled && (
                                <Button size="sm" onClick={() => router.push(`/match/${id}/tactics`)}>{t("result.backToPrep")}</Button>
                            )}
                            <Button size="sm" variant={stillScheduled ? "outline" : "default"} onClick={() => router.push("/schedule")}>{t("prep.backToSchedule")}</Button>
                        </div>
                    </EmptyState>
                </div>
            ) : (
                <LoadingState message={t("result.loading")} size="lg" />
            )}
        </div>
    )

    const result = match.result
    const homeWon = result.homeScore > result.awayScore
    const matchDate = getDateForWeek(match.week)
    matchDate.setUTCDate(matchDate.getUTCDate() + (match.day ?? 0))
    const getPlayer = (pid: string) => playersById.get(pid)

    const isPlayerHome = match.homeTeamId === playerTeamId
    const isPlayerAway = match.awayTeamId === playerTeamId
    const isPlayerMatch = isPlayerHome || isPlayerAway
    const playerWon = (isPlayerHome && homeWon) || (isPlayerAway && !homeWon)
    const ownTeam = isPlayerAway ? awayTeam : homeTeam
    const otherTeam = isPlayerAway ? homeTeam : awayTeam
    const ownStats = isPlayerAway ? awayStats : homeStats
    const otherStats = isPlayerAway ? homeStats : awayStats
    const winnerTeam = homeWon ? homeTeam : awayTeam
    // NEWPLAYER-07: the manager's club is always on the left / on top, its
    // score first; a neutral match keeps home / away order.
    const flip = isPlayerAway
    const leftTeam = flip ? awayTeam : homeTeam
    const rightTeam = flip ? homeTeam : awayTeam
    const leftWon = flip ? !homeWon : homeWon
    const ordered = <T,>(home: T, away: T): [T, T] => (flip ? [away, home] : [home, away])

    // Next scheduled player match — surface a forward CTA so the loop self-propels
    // instead of dead-ending on the result screen. The match just finished is already
    // removed from scheduledMatches, so the soonest remaining one is genuinely "next".
    const nextPlayerMatch = scheduledMatches
        .filter(m => m.homeTeamId === playerTeamId || m.awayTeamId === playerTeamId)
        .sort((a, b) => (a.week !== b.week ? a.week - b.week : (a.day ?? 6) - (b.day ?? 6)))[0]
    // A match is playable now only when its week has arrived AND — in HYBRID_DAILY
    // mode — its scheduled day has too. Without the day clause this CTA routed the
    // player into a future-day match, bypassing the pacing the dashboard enforces.
    const nextMatchPlayableNow = !!nextPlayerMatch
        && nextPlayerMatch.week <= currentWeek
        && (timeMode === "WEEKLY"
            || nextPlayerMatch.week < currentWeek
            || (nextPlayerMatch.day ?? 6) <= currentDay)

    // Score shown in the headline: rounds for a single map, maps for a series.
    const playedMaps = result.maps.filter(m => m.finalScore.team1 + m.finalScore.team2 > 0)
    const isBO1 = (String(match.format).toUpperCase() === "BO1" || (result.homeScore + result.awayScore === 1 && result.maps.length === 1)) && result.maps.length > 0
    const [hScore, aScore] = ordered(
        isBO1 ? result.maps[0].finalScore.team1 : result.homeScore,
        isBO1 ? result.maps[0].finalScore.team2 : result.awayScore,
    )

    // Competition framing and tournament outcome.
    // A league fixture is named by its stage ("Europe Division 3 · Round 5").
    const leagueStage = leagueStageLabel(match)
    const isTournament = !leagueStage && !!match.tournamentId && match.tournamentId !== "SCRIM"
    const liveTournament = isTournament ? tournaments?.find(t => t.id === match.tournamentId) : undefined
    const tournamentDef = isTournament ? FULL_TOURNAMENT_CALENDAR.find(t => t.id === match.tournamentId!.replace(/_s\d+$/, '') || t.id === match.tournamentId) : undefined
    // A Weekly Challenge run reads as the Weekly Challenge, not the "Draft Cup" the save stores.
    const competitionName = leagueStage ?? (isTournament ? (liveTournament?.seriesId === "draft_cup" ? cupEventName(weeklyCup)
        : matchEventName(liveTournament?.name, tournamentDef?.name, match.tournamentId, match.week, gameStartDate) || t("intro.tournament")) : match.tournamentId === "SCRIM" ? t("result.scrim") : t("intro.friendly"))
    let tournamentLine: string | null = null
    let tournamentTone = "text-positive"
    if (isPlayerMatch && leagueStage) {
        tournamentLine = playerWon ? t("result.leaguePoints") : t("result.noLeaguePoints")
        if (!playerWon) tournamentTone = "text-ink-3"
    }
    if (isPlayerMatch && liveTournament?.playoffBracket) {
        const bracketMatch = liveTournament.playoffBracket.find(m => m.id === match.id)
        if (bracketMatch) {
            const stageLower = bracketMatch.stage?.toLowerCase() || ""
            const isFinal = stageLower.includes("final") && !stageLower.includes("semi") && !stageLower.includes("quarter")
            const next = liveTournament.playoffBracket.find(m => m.sourceMatchIds?.includes(match.id))
            if (playerWon && isFinal) { tournamentLine = t("result.champions"); tournamentTone = "text-gold" }
            else if (playerWon && next) { tournamentLine = next.stage ? t("result.advancedTo", { stage: stageName(next.stage) }) : t("result.advancedNext"); tournamentTone = "text-positive" }
            else if (!playerWon && tournamentDef?.format === "bracket") { tournamentLine = t("result.eliminated"); tournamentTone = "text-negative" }
        }
    }

    // Rewards and changes for the managed team.
    const ownSide = isPlayerAway ? "away" : "home"
    const elo = match.eloChange?.[ownSide]
    const rankDelta = match.rankingChange?.[ownSide]
    const ownLineupIds = resultLineup(result, ownTeam?.id, ownTeam?.rosterIds)
    const xpEarned = ownLineupIds.reduce((s, pid) => s + (result.xpGains?.[pid] || 0), 0)
    const moneyLines = financeLedger.filter(e => e.teamId === playerTeamId && e.id.includes(match.id))
    const moneyNet = moneyLines.reduce((s, e) => s + (e.type === "INCOME" ? e.amount : -e.amount), 0)
    // A2: manager XP and the league place; each row hides where it does not belong.
    const managerXp = resultManagerXp(progressSource, match)
    const leagueLine = resultLeagueLine(progressSource, match)

    // First hours: a match against the career rival is a derby, with the rivalry's head-to-head.
    const derbyH2h = isPlayerMatch && (isTournament || !!leagueStage) && otherTeam && careerRivalInfoBetween(ownTeam, otherTeam) ? rivalryHeadToHeadRef(ownTeam, otherTeam.id) : null
    const derbyLine = derbyH2h && ownTeam ? t(playerWon ? "result.derbyWon" : "result.derbyLost", { club: ownTeam.name, h2h: tRef(derbyH2h) }) : null

    const headline = isPlayerMatch ? (playerWon ? t("endBeat.victory") : t("endBeat.defeat")) : t("live.teamWins", { team: winnerTeam?.name ?? t("live.winner") })
    const headlineTone = isPlayerMatch ? (playerWon ? "text-positive" : "text-negative") : "text-ink-1"
    const best = (stats: PlayerMatchStats[]) => stats.length ? stats.reduce((a, b) => (b.rating > a.rating ? b : a)) : undefined
    const ownMvp = best(isPlayerMatch ? ownStats : homeStats)
    const otherMvp = best(isPlayerMatch ? otherStats : awayStats)

    // Below 1280 px the name is smaller and may take two lines instead of
    // being cut to "TROCK…" (MATCHDAY-09, as on the prep header).
    const crest = (team: typeof homeTeam, align: "left" | "right", won: boolean) => (
        <div className={cn("flex min-w-0 flex-1 items-center gap-3 xl:gap-5", align === "right" && "flex-row-reverse text-right")}>
            <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg border border-line bg-raised xl:h-20 xl:w-20">
                <TeamLogoImage src={team?.logoPath} alt={team?.name || ""} size={60} team={team} />
            </div>
            <div className="min-w-0">
                <p className={cn("line-clamp-2 font-display text-[28px] font-bold uppercase leading-none [overflow-wrap:anywhere] xl:text-[36px]", won ? "text-ink-1" : "text-ink-2")} title={team?.name}><TeamLink id={team?.id}>{team?.name}</TeamLink></p>
                <p className={cn("mt-2 flex items-center gap-2 text-sm text-ink-3", align === "right" && "justify-end")}>
                    {inCup && team?.id === playerTeamId
                        ? t("home.draftedSide")
                        : <>{t("intro.world")} <span className="font-semibold tabular-nums text-ink-2">#{team?.worldRanking || "—"}</span></>}
                    {isPlayerMatch && <span className="text-xs uppercase tracking-[0.06em]">· {team?.id === match.homeTeamId ? t("result.home") : t("result.away")}</span>}
                </p>
            </div>
        </div>
    )

    return (
        <div className="mx-auto max-w-[1600px] space-y-4 pb-16">
            {/* Every screen has an h1; here it is for screen readers only (CROSSCUT-11). */}
            {leftTeam && rightTeam && <h1 className="sr-only">{t("prep.versus", { a: leftTeam.name, b: rightTeam.name })}</h1>}
            {/* Actions */}
            <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-1">
                    <Button variant="ghost" onClick={() => router.push("/")} className="h-9 gap-1.5 px-3 text-sm">
                        <Home size={15} aria-hidden="true" /> {t("result.backToDashboard")}
                    </Button>
                    <Button variant="ghost" onClick={() => router.push("/schedule")} className="h-9 gap-1.5 px-3 text-sm">
                        <Calendar size={15} aria-hidden="true" /> {t("result.schedule")}
                    </Button>
                    {isTournament && (
                        <Button variant="ghost" onClick={() => router.push(`/tournaments/${match.tournamentId}`)} className="h-9 gap-1.5 px-3 text-sm">
                            <Trophy size={15} aria-hidden="true" /> {t("intro.tournament")}
                        </Button>
                    )}
                    {leagueStage && (
                        <Button variant="ghost" onClick={() => router.push("/league")} className="h-9 gap-1.5 px-3 text-sm">
                            <ListOrdered size={15} aria-hidden="true" /> {t("result.leagueTable")}
                        </Button>
                    )}
                </div>
                {/* The top bar's gold CONTINUE / Play match is this view's one
                    primary action; the page offers the same step as a secondary. */}
                {nextPlayerMatch && nextMatchPlayableNow ? (
                    <Button variant="outline" onClick={() => router.push(`/match/${nextPlayerMatch.id}/tactics`)} className="h-10 gap-2 px-5">
                        <Swords size={16} aria-hidden="true" /> {t("result.playNext")}
                    </Button>
                ) : (
                    <Button variant="outline" onClick={() => router.push("/")} className="h-10 gap-2 px-5">
                        {t("result.done")} <ArrowRight size={16} aria-hidden="true" />
                    </Button>
                )}
            </div>

            {/* Beat 1: the result */}
            <section className="overflow-hidden rounded-[10px] border border-line bg-panel" aria-labelledby="result-headline">
                <div className="flex items-center justify-between gap-4 border-b border-line bg-shell px-8 py-2.5 text-xs text-ink-3">
                    <span className="flex items-center gap-2">
                        {/* The Draft Cup's tier is internal, not a C-Tier event (as on the prep screen, MODES-06). */}
                        {isTournament && liveTournament?.seriesId !== "draft_cup" && <TierTag tier={tournamentDef?.tier || liveTournament?.tier} />}
                        {leagueStage && <span className="inline-flex items-center rounded-sm border border-line-strong px-1.5 py-0.5 text-[11px] font-semibold uppercase leading-none tracking-[0.06em] text-ink-2">{t("result.league")}</span>}
                        <span className="font-semibold text-ink-2">{competitionName}</span>
                        {match.stage && !leagueStage && <><span aria-hidden="true">·</span><span>{stageName(match.stage)}</span></>}
                        <span aria-hidden="true">·</span><span>{String(match.format || "BO1").toUpperCase()}</span>
                    </span>
                    <span className="flex items-center gap-1.5"><Calendar size={12} aria-hidden="true" />{formatGameCalendarDate(matchDate, { month: "short", day: "numeric", year: "numeric" })}</span>
                </div>
                <div className="flex items-center gap-5 px-6 py-8 xl:gap-8 xl:px-8">
                    {crest(leftTeam, "left", leftWon)}
                    <div className="flex w-[300px] shrink-0 flex-col items-center text-center xl:w-[420px]">
                        <motion.h1
                            id="result-headline"
                            initial={{ opacity: 0, y: 12 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ duration: 0.35, ease: "easeOut" }}
                            className={cn("font-display text-[64px] font-extrabold uppercase leading-[0.85] xl:text-[88px]", headlineTone)}
                        >
                            {headline}
                        </motion.h1>
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            transition={{ duration: 0.25, delay: 0.3 }}
                            className="mt-4 flex items-center gap-5 font-display font-bold leading-none tabular-nums"
                        >
                            <span className={cn("text-[64px]", hScore >= aScore ? "text-ink-1" : "text-ink-3")}>{hScore}</span>
                            <span className="text-3xl text-ink-3" aria-hidden="true">–</span>
                            <span className={cn("text-[64px]", aScore >= hScore ? "text-ink-1" : "text-ink-3")}>{aScore}</span>
                        </motion.div>
                        <div className="mt-3 flex flex-wrap justify-center gap-2">
                            {playedMaps.map((m, idx) => (
                                <span key={idx} className="inline-flex items-center gap-2 rounded-sm border border-line px-2 py-1 text-xs">
                                    <span className="font-semibold uppercase tracking-[0.06em] text-ink-2">{MAP_NAMES[m.map] ?? m.map}</span>
                                    <span className="tabular-nums text-ink-1">{ordered(m.finalScore.team1, m.finalScore.team2).join("–")}</span>
                                </span>
                            ))}
                        </div>
                        {tournamentLine && <p className={cn("mt-3 text-sm font-semibold", tournamentTone)}>{tournamentLine}</p>}
                        {derbyLine && <p className="mt-1 text-sm text-ink-2" data-testid="result-derby">{derbyLine}</p>}
                        {firstWin && <p className="mt-2 text-sm font-semibold text-gold" data-testid="result-first-win">{t("evn.ms.firstWin")}</p>}
                    </div>
                    {crest(rightTeam, "right", !leftWon)}
                </div>
            </section>

            {pro && isPlayerMatch && (
                <Panel title={t("result.yourMatch")}>
                    <ProGoalVerdict result={pro.last?.matchId === match.id ? pro.last : undefined} rating={result.playerStats?.[pro.playerId]?.rating} />
                </Panel>
            )}

            {/* Beat 2: who did what */}
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
                <Panel title={t("result.scoreboard")} padded={false} className="overflow-hidden" actions={<span className="text-xs text-ink-3">{t("result.sortedByRating")}</span>}>
                    {ordered({ team: homeTeam, stats: homeStats, won: homeWon }, { team: awayTeam, stats: awayStats, won: !homeWon }).map(({ team, stats, won }) => (
                        <PlayerStatsTable key={team?.id ?? String(won)} team={team} won={won} stats={stats} playersById={playersById} result={result} mvpId={result.mvpPlayerId} />
                    ))}
                </Panel>

                <aside className="min-w-0 space-y-4">
                    <Panel title={t("result.standouts")} padded={false}>
                        <div className="divide-y divide-line">
                            {ownMvp && <MvpCard label={isPlayerMatch ? t("result.yourMvp") : t("result.teamMvp", { team: homeTeam?.name ?? "" })} stat={ownMvp} player={getPlayer(ownMvp.playerId)} isMatchMvp={ownMvp.playerId === result.mvpPlayerId} outrated={!!otherMvp && otherMvp.rating > ownMvp.rating} />}
                            {otherMvp && <MvpCard label={isPlayerMatch ? t("result.opponentMvp") : t("result.teamMvp", { team: awayTeam?.name ?? "" })} stat={otherMvp} player={getPlayer(otherMvp.playerId)} isMatchMvp={otherMvp.playerId === result.mvpPlayerId} outrated={!!ownMvp && ownMvp.rating > otherMvp.rating} />}
                        </div>
                    </Panel>

                    {isPlayerMatch && (
                        <Panel title={t("result.rewards")} padded={false}>
                            <dl className="divide-y divide-line text-sm">
                                {/* NEWPLAYER-18: the same words as the rest of the game; a scrim says it counts for nothing. */}
                                {match.tournamentId === "SCRIM" ? (
                                    <div className="px-4 py-2.5 text-ink-3" data-testid="practice-no-ranking">{t("result.practiceNoRanking")}</div>
                                ) : inCup ? (
                                    <div className="px-4 py-2.5 text-ink-3" data-testid="cup-no-ranking">{t("result.cupNoRanking")}</div>
                                ) : (
                                    <>
                                        <div className="flex items-center justify-between px-4 py-2.5">
                                            <dt className="text-ink-3">{t("result.rankingPoints")}</dt>
                                            <dd className={cn("font-semibold tabular-nums", elo == null || elo === 0 ? "text-ink-3" : elo > 0 ? "text-positive" : "text-negative")}>{elo == null ? "—" : `${elo > 0 ? "+" : ""}${elo}`}</dd>
                                        </div>
                                        <div className="flex items-center justify-between px-4 py-2.5">
                                            <dt className="text-ink-3">{t("result.worldRanking")}</dt>
                                            <dd className="flex items-center gap-2 tabular-nums">
                                                <span className="font-semibold text-ink-1">#{ownTeam?.worldRanking || "—"}</span>
                                                {!!rankDelta && <span className={rankDelta > 0 ? "text-positive" : "text-negative"}>{rankDelta > 0 ? "▲" : "▼"}{Math.abs(rankDelta)}</span>}
                                            </dd>
                                        </div>
                                    </>
                                )}
                                {leagueLine && (
                                    <div className="px-4 py-2.5" data-testid="result-league-row">
                                        <div className="flex items-center justify-between gap-3">
                                            <dt className="text-ink-3">{t("result.league")}</dt>
                                            <dd className="font-semibold tabular-nums text-ink-1">{t("result.leaguePlace", { position: ordinalLabel(leagueLine.position), size: leagueLine.size })}</dd>
                                        </div>
                                        {leagueLine.situation && <p className={cn("mt-1 truncate text-xs", leagueLine.situation.tone === "positive" ? "text-positive" : leagueLine.situation.tone === "negative" ? "text-negative" : "text-ink-3")} title={leagueLine.situation.text}>{leagueLine.situation.text}</p>}
                                    </div>
                                )}
                                <div className="flex items-center justify-between px-4 py-2.5">
                                    <dt className="text-ink-3">{t("result.playerXp")}</dt>
                                    <dd className="font-semibold tabular-nums text-ink-1">+{xpEarned.toLocaleString(intlLocale())}</dd>
                                </div>
                                {managerXp && (() => {
                                    const amount = `+${managerXp.amount.toLocaleString(intlLocale())}`
                                    const note = managerXp.kind === "toNext" ? t("result.managerXpToLevel", { n: managerXp.xpToNext.toLocaleString(intlLocale()), level: managerXp.level + 1 })
                                        : managerXp.kind === "reached" ? t("result.managerXpReached", { level: managerXp.level }) : null
                                    return (
                                        <div className="px-4 py-2.5" data-testid="result-manager-xp">
                                            <div className="flex items-center justify-between gap-3">
                                                <dt className="shrink-0 text-ink-3">{t("result.managerXp")}</dt>
                                                <dd className="min-w-0 truncate text-right tabular-nums" title={note ? `${amount} · ${note}` : amount}>
                                                    <span className="font-semibold text-ink-1">{amount}</span>
                                                    {note && <span className={managerXp.kind === "reached" ? "font-semibold text-gold" : "text-ink-3"}> · {note}</span>}
                                                </dd>
                                            </div>
                                            {/* The bar shows only where "to level" is true now (the club's latest match). */}
                                            {managerXp.kind !== "amount" && (
                                                <Meter value={managerXp.pct} tone="neutral" showValue={false} label={t("result.managerXpMeter", { level: managerXp.level + 1 })} className="mt-1.5" trackClassName="h-1 w-full" />
                                            )}
                                        </div>
                                    )
                                })()}
                                {!inCup && <div className="px-4 py-2.5">
                                    <div className="flex items-center justify-between">
                                        <dt className="text-ink-3">{t("result.money")}</dt>
                                        <dd className={cn("font-semibold tabular-nums", moneyNet > 0 ? "text-positive" : moneyNet < 0 ? "text-ink-1" : "text-ink-3")}>
                                            {moneyLines.length ? `${moneyNet > 0 ? "+" : moneyNet < 0 ? "−" : ""}${formatCurrency(Math.abs(moneyNet), "$", false)}` : "—"}
                                        </dd>
                                    </div>
                                    {moneyLines.length > 0 && (
                                        <ul className="mt-1.5 space-y-0.5 text-xs text-ink-3">
                                            {moneyLines.map(e => (
                                                <li key={e.id} className="flex justify-between gap-3">
                                                    <span className="truncate">{e.description.replace(/: [a-z0-9_-]+$/i, "")}</span>
                                                    <span className="tabular-nums">{e.type === "INCOME" ? "+" : "−"}{formatCurrency(e.amount, "$", false)}</span>
                                                </li>
                                            ))}
                                        </ul>
                                    )}
                                    {/* Prize money only exists for a league or an event; a scrim or friendly pays none (MATCHDAY-10). */}
                                    {moneyLines.length === 0 && <p className="mt-1 text-xs text-ink-3">{t("result.noMoney")}{leagueStage ? ` ${t("result.prizeLeague")}` : isTournament ? ` ${t("result.prizeEvent")}` : ""}</p>}
                                </div>}
                            </dl>
                        </Panel>
                    )}
                </aside>
            </div>

            {isPlayerMatch && (() => {
                const insights = buildMatchInsights({
                    result,
                    teamId: playerTeamId!,
                    isHome: isPlayerHome,
                    ownLineup: resultLineup(result, ownTeam?.id, ownTeam?.rosterIds),
                    opponentLineup: resultLineup(result, otherTeam?.id, otherTeam?.rosterIds),
                    nextMatchId: nextPlayerMatch?.id,
                })
                const name = (pid?: string) => (pid && (playersById.get(pid)?.nickname || playersById.get(pid)?.name)) || t("result.formerPlayer")
                const why = buildMatchReasons({
                    result,
                    teamId: playerTeamId!,
                    isHome: isPlayerHome,
                    ownLineup: resultLineup(result, ownTeam?.id, ownTeam?.rosterIds),
                    opponentLineup: resultLineup(result, otherTeam?.id, otherTeam?.rosterIds),
                })
                const standout = (label: string, s?: { playerId: string; rating: number; kills: number; deaths: number }) => s && (
                    <li>{label}: <span className="font-semibold text-ink-1">{name(s.playerId)}</span> <Trans k="result.standoutLine" params={{ rating: s.rating.toFixed(2), kd: `${s.kills}–${s.deaths}` }} tags={{ n: v => <span className="tabular-nums">{v}</span> }} /></li>
                )
                const card = "rounded-lg border border-line bg-panel p-4"
                return (
                    <section aria-labelledby="match-decided-heading" className="space-y-3">
                        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
                            <h2 id="match-decided-heading" className="font-display text-2xl font-bold uppercase text-ink-1">{t("result.decided")}</h2>
                            <p className="text-xs text-ink-3">{t("result.decidedNote")}</p>
                        </div>
                        <p className="text-sm text-ink-2">{insights.headline}</p>
                        {(() => {
                            const odds = oddsLine(match.homeExpected === undefined ? undefined : (isPlayerHome ? match.homeExpected : 1 - match.homeExpected), !!insights.won,
                                match.homeWinChance === undefined ? undefined : (isPlayerHome ? match.homeWinChance : 1 - match.homeWinChance))
                            // MATCHDAY-11: not the prep screen's win chance; say which odds these are.
                            return odds ? <p className="text-sm text-ink-3" data-testid="odds-line">{odds} <span className="text-ink-3">{t("why.odds.note")}</span></p> : null
                        })()}
                        {(why.reasons.length > 0 || why.players.length > 0) && (
                            <div className="grid gap-3 md:grid-cols-2">
                                {why.reasons.length > 0 && (
                                    <div className={card} data-testid="match-reasons">
                                        <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{insights.won ? t("result.whyWon") : t("result.whyLost")}</h3>
                                        <ol className="space-y-2 text-sm text-ink-2">
                                            {why.reasons.map((r, i) => (
                                                <li key={r.key} className="flex gap-2">
                                                    <span className={cn("w-4 shrink-0 font-semibold tabular-nums", insights.won ? "text-positive" : "text-negative")}>{i + 1}</span>
                                                    <span>{r.text}</span>
                                                </li>
                                            ))}
                                        </ol>
                                    </div>
                                )}
                                {why.players.length > 0 && (
                                    <div className={card} data-testid="rating-reasons">
                                        <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{t("result.ratingsExplained")}</h3>
                                        <ul className="space-y-1.5 text-sm text-ink-2">
                                            {why.players.map(p => (
                                                <li key={p.playerId} className="flex gap-2">
                                                    <span className={cn("w-10 shrink-0 font-semibold tabular-nums", p.rating >= 1.1 ? "text-positive" : p.rating < 0.9 ? "text-negative" : "text-ink-1")}>{p.rating.toFixed(2)}</span>
                                                    <span><span className="font-semibold text-ink-1">{name(p.playerId)}</span>: {p.line}</span>
                                                </li>
                                            ))}
                                        </ul>
                                    </div>
                                )}
                            </div>
                        )}
                        {why.counters.length > 0 && (
                            <div className={card} data-testid="counter-reasons">
                                <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{t("result.yourCounters")}</h3>
                                <ul className="space-y-1.5 text-sm text-ink-2">
                                    {why.counters.map(c => (
                                        <li key={`${c.map}-${c.side}`} className="flex gap-2">
                                            <span className={cn("w-24 shrink-0 font-semibold", c.side === "ct" ? "text-side-ct" : "text-side-t")}>{c.side.toUpperCase()}: {c.label}</span>
                                            <span><span className="tabular-nums text-ink-3">{MAP_NAMES[c.map] ?? c.map}</span> · {c.text}</span>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        )}
                        {why.calls && (
                            <div className={card} data-testid="call-reasons">
                                <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{t("result.yourCalls")}</h3>
                                <p className="mb-2 text-sm text-ink-2">{why.calls.text}</p>
                                <ul className="space-y-1.5 text-sm text-ink-2">
                                    {why.calls.calls.map((c, i) => (
                                        <li key={`${c.map}-${c.round}-${i}`} className="flex gap-2">
                                            <span className={cn("w-24 shrink-0 font-semibold", c.flipped === "won" ? "text-positive" : c.flipped === "lost" ? "text-negative" : "text-ink-3")}>
                                                {c.flipped === "won" ? t("result.callWon") : c.flipped === "lost" ? t("result.callLost") : t("result.callNone")}
                                            </span>
                                            <span><span className="tabular-nums text-ink-3">{MAP_NAMES[c.map] ?? c.map} R{c.round}</span> · {c.label}</span>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        )}
                        <div className="grid gap-3 md:grid-cols-3">
                            <div className={card}>
                                <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{t("result.keyRounds")}</h3>
                                <ul className="space-y-1.5 text-sm text-ink-2">
                                    {insights.keyRounds.map(k => (
                                        <li key={`${k.map}-${k.round}-${k.label}`} className="flex gap-2">
                                            <span className={cn("min-w-9 shrink-0 whitespace-nowrap font-semibold", k.won ? "text-positive" : "text-negative")}>{k.won ? t("result.won") : t("result.lost")}</span>
                                            <span><span className="tabular-nums text-ink-3">{MAP_NAMES[k.map] ?? k.map} R{k.round}</span> · {k.label}</span>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                            <div className={card}>
                                <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{t("result.economy")}</h3>
                                <ul className="space-y-1.5 text-sm text-ink-2">
                                    {insights.economy.buys.map(b => (
                                        <li key={b.buy} className="flex justify-between gap-3">
                                            <span>{t("result.buysOf", { buy: buyShortLabel(b.buy) })}</span>
                                            <span className="tabular-nums">{t("result.wonOf", { won: b.won, played: b.played })} <span className="text-ink-3">({formatPercent(buyWinRate(b))})</span></span>
                                        </li>
                                    ))}
                                    <li className="flex justify-between gap-3 border-t border-line pt-1.5">
                                        <span>{t("result.avgSpend")}</span>
                                        <span className="tabular-nums">{formatCurrency(insights.economy.avgSpend, "$", false)}</span>
                                    </li>
                                </ul>
                            </div>
                            <div className={card}>
                                <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{t("result.playersPlan")}</h3>
                                <ul className="space-y-1.5 text-sm text-ink-2">
                                    {standout(t("result.yourBest"), insights.standouts.best)}
                                    {standout(t("result.struggled"), insights.standouts.struggled)}
                                    {standout(t("result.opponentTop"), insights.standouts.opponentBest)}
                                    {insights.tactics.map(line => <li key={line}>{line}</li>)}
                                </ul>
                            </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                            <p className="text-sm text-ink-2">{matchFollowup(isPlayerHome ? homeStats : awayStats)}</p>
                            {!result.lineups && <p className="text-xs text-ink-3">{t("result.olderReport")}</p>}
                            <div className="ml-auto flex flex-wrap gap-2">
                                {insights.actions.map(a => (
                                    <Button key={a.href + a.label} variant="outline" size="sm" title={a.reason} aria-label={`${a.label}: ${a.reason}`} onClick={() => router.push(a.href)} className="h-8 text-xs">{a.label}</Button>
                                ))}
                            </div>
                        </div>
                    </section>
                )
            })()}

            {/* Detail */}
            <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as any)} className="w-full">
                <TabsList>
                    <TabsTrigger value="overview">{t("scoreboard.history")}</TabsTrigger>
                    <TabsTrigger value="analysis">{t("result.analysis")}</TabsTrigger>
                </TabsList>
            </Tabs>

            {activeTab === "overview" && (
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                    {playedMaps.map((mapResult, mapIndex) => {
                        let runHome = 0
                        let runAway = 0
                        const [mHome, mAway] = ordered(mapResult.homeScore ?? mapResult.finalScore.team1, mapResult.awayScore ?? mapResult.finalScore.team2)
                        return (
                            <Panel
                                key={mapIndex}
                                title={<><span className="text-ink-3">{t("intro.mapN", { n: mapIndex + 1 })} ·</span> {MAP_NAMES[mapResult.map] ?? mapResult.map}</>}
                                actions={<span className="font-display text-2xl font-bold tabular-nums text-ink-1">{mHome}<span className="mx-1 text-ink-3">–</span>{mAway}</span>}
                            >
                                <div className="flex flex-wrap items-end gap-[3px]">
                                    {mapResult.rounds.map((round) => {
                                        let homeWonLegacy = false
                                        if (!round.winningTeamId) homeWonLegacy = round.roundNumber <= 12 ? round.winner === "ct" : round.winner === "t"
                                        // Top row = the left club (the manager's), NEWPLAYER-07.
                                        const homeWin = (round.winningTeamId ? round.winningTeamId === match.homeTeamId : homeWonLegacy) !== flip
                                        if (homeWin) runHome++
                                        else runAway++
                                        const sideFill = round.winner === "ct" ? "bg-side-ct" : "bg-side-t"
                                        return (
                                            <div
                                                key={round.roundNumber}
                                                className={cn("flex flex-col items-center gap-[3px]", (round.roundNumber === 13 || (round.roundNumber > 24 && (round.roundNumber - 25) % 6 === 0)) && "ml-2")}
                                                title={`${t("live.roundN", { n: round.roundNumber })}: ${homeWin ? leftTeam?.name : rightTeam?.name} (${round.winner.toUpperCase()}, ${winTypeText(String(round.winType)).toLowerCase()}) · ${runHome}–${runAway}`}
                                            >
                                                <span className={cn("h-3 w-3.5 rounded-[2px]", homeWin ? sideFill : "bg-hover")} />
                                                <span className={cn("h-3 w-3.5 rounded-[2px]", !homeWin ? sideFill : "bg-hover")} />
                                                <span className="text-[11px] tabular-nums leading-none text-ink-3">{round.roundNumber % 3 === 1 ? round.roundNumber : " "}</span>
                                            </div>
                                        )
                                    })}
                                </div>
                                <div className="mt-3 flex justify-between border-t border-line pt-2 text-xs text-ink-3">
                                    <span>{t("result.topRow", { team: leftTeam?.name || t("result.home") })}</span>
                                    <span className="flex items-center gap-3">
                                        <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-[1px] bg-side-ct" />{t("result.ctWin")}</span>
                                        <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-[1px] bg-side-t" />{t("result.tWin")}</span>
                                    </span>
                                    <span>{t("result.bottomRow", { team: rightTeam?.name || t("result.away") })}</span>
                                </div>
                            </Panel>
                        )
                    })}
                </div>
            )}

            {/* ANALYSIS TAB */}
            {activeTab === "analysis" && (
                <div className="space-y-4">
                    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                        {/* Opening Duels */}
                        <Panel title={result.maps.length > 1 ? `${t("result.openingDuels")} · ${t("result.allMaps")}` : t("result.openingDuels")} actions={<span className="text-xs text-ink-3">{t("result.openingDuelsNote")}</span>}>
                            {[leftTeam, rightTeam].map((team, teamIdx) => {
                                if (!team) return null
                                const teamStats = Object.values(result.playerStats || {})
                                    .filter((s: any) => resultLineup(result, team.id, team.rosterIds).includes(s.playerId))
                                    .sort((a: any, b: any) => ((b.firstKills || 0) - (b.firstDeaths || 0)) - ((a.firstKills || 0) - (a.firstDeaths || 0)))
                                return (
                                    <div key={team.id} className={teamIdx > 0 ? "mt-4 border-t border-line pt-4" : ""}>
                                        <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{team.name}</p>
                                        <div className="space-y-1.5">
                                            {teamStats.map((stat: any) => {
                                                const player = playersById.get(stat.playerId)
                                                if (!player) return null
                                                const fk = stat.firstKills || 0
                                                const fd = stat.firstDeaths || 0
                                                const total = fk + fd
                                                const pctWon = total > 0 ? Math.round((fk / total) * 100) : 0
                                                return (
                                                    <div key={stat.playerId} className="grid grid-cols-[120px_minmax(0,1fr)_96px] items-center gap-3 text-sm">
                                                        <PlayerLink id={player.id} className="truncate font-semibold text-ink-1">{player.nickname}</PlayerLink>
                                                        <div className="h-1.5 overflow-hidden rounded-full bg-hover">
                                                            <div className={cn("h-full rounded-full", fk > fd ? "bg-positive" : fk < fd ? "bg-ink-3" : "bg-ink-2")} style={{ width: `${Math.max(pctWon, 4)}%` }} />
                                                        </div>
                                                        <span className="text-right text-xs tabular-nums text-ink-2">{fk} / {fd} <span className="text-ink-3">({formatPercent(pctWon)})</span></span>
                                                    </div>
                                                )
                                            })}
                                        </div>
                                    </div>
                                )
                            })}
                        </Panel>

                        {/* KAST & Clutches */}
                        <Panel title={result.maps.length > 1 ? `${t("result.kast")} · ${t("result.allMaps")}` : t("result.kast")} actions={<span className="text-xs text-ink-3">{t("result.kastNote")}</span>}>
                            {[leftTeam, rightTeam].map((team, teamIdx) => {
                                if (!team) return null
                                const teamStats = Object.values(result.playerStats || {})
                                    .filter((s: any) => resultLineup(result, team.id, team.rosterIds).includes(s.playerId))
                                    .sort((a: any, b: any) => (b.kast || 0) - (a.kast || 0))
                                return (
                                    <div key={team.id} className={teamIdx > 0 ? "mt-4 border-t border-line pt-4" : ""}>
                                        <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{team.name}</p>
                                        <div className="space-y-1.5">
                                            {teamStats.map((stat: any) => {
                                                const player = playersById.get(stat.playerId)
                                                if (!player) return null
                                                const kast = stat.kast || 0
                                                const clutches = stat.clutches || 0
                                                return (
                                                    <div key={stat.playerId} className="grid grid-cols-[120px_minmax(0,1fr)_56px_80px] items-center gap-3 text-sm">
                                                        <PlayerLink id={player.id} className="truncate font-semibold text-ink-1">{player.nickname}</PlayerLink>
                                                        <div className="h-1.5 overflow-hidden rounded-full bg-hover">
                                                            <div className={cn("h-full rounded-full", kast >= 75 ? "bg-positive" : "bg-ink-2")} style={{ width: `${kast}%` }} />
                                                        </div>
                                                        <span className="text-right text-xs tabular-nums text-ink-2">{formatPercent(kast)}</span>
                                                        <span className="text-right text-xs text-ink-3">{clutches > 0 ? tn("result.clutches", clutches) : ""}</span>
                                                    </div>
                                                )
                                            })}
                                        </div>
                                    </div>
                                )
                            })}
                        </Panel>
                    </div>

                    {/* Map Selector (for multi-map matches): it picks the economy chart's map
                        only, so it sits right above it (MATCHDAY-18). */}
                    {result.maps.length > 1 && (
                        <div className="flex gap-2" data-testid="economy-map-selector">
                            {result.maps.map((m: MapResult, i: number) => (
                                <button
                                    key={i}
                                    onClick={() => setSelectedMapIndex(i)}
                                    aria-pressed={selectedMapIndex === i}
                                    className={cn(
                                        "rounded-[4px] border px-3 py-1.5 text-sm font-semibold transition-colors duration-150",
                                        selectedMapIndex === i ? "border-gold bg-gold/[0.06] text-ink-1" : "border-line bg-raised text-ink-3 hover:text-ink-1",
                                    )}
                                >
                                    {MAP_NAMES[m.map] ?? m.map} <span className="tabular-nums">{ordered(m.finalScore?.team1, m.finalScore?.team2).join("–")}</span>
                                </button>
                            ))}
                        </div>
                    )}

                    {/* Economy Per Round */}
                    {(() => {
                        const selectedMap = result.maps[selectedMapIndex]
                        if (!selectedMap?.rounds) return null
                        const rounds = selectedMap.rounds as any[]
                        if (rounds.length === 0) return null

                        const getTeamEconomy = (round: any, teamId: string) => {
                            const econ = round.playerEconomy || []
                            const team = teamId === match.homeTeamId ? homeTeam : awayTeam
                            const teamPlayers = econ.filter((e: any) => resultLineup(result, team?.id, team?.rosterIds).includes(e.playerId))
                            if (teamPlayers.length === 0) return 0
                            return teamPlayers.reduce((sum: number, e: any) => sum + (e.spent || 0) + (e.remaining || 0), 0) / teamPlayers.length
                        }
                        const maxMoney = 16000
                        // MATCHDAY-21: a gap and a rule where money resets (the half, each overtime set),
                        // a full-buy guide line, and each team's name beside its own row.
                        const resetBefore = (n: number) => n === 13 || (n > 24 && (n - 25) % 6 === 0)
                        const fullBuyPct = (ROUND_ECONOMY_TUNING.FULL_MIN_AVG_CASH / maxMoney) * 100
                        const gapCls = (i: number) => resetBefore(i + 1) && "ml-2 border-l border-line-strong pl-[3px]"
                        const bars = (teamId: string, flip: boolean) => (
                            <div className="relative h-20">
                                <div className="pointer-events-none absolute inset-x-0 border-t border-dashed border-line-strong" style={flip ? { top: `${fullBuyPct}%` } : { bottom: `${fullBuyPct}%` }} aria-hidden="true" />
                                <div className={cn("relative flex h-full gap-[3px]", flip ? "items-start" : "items-end")}>
                                    {rounds.map((round: any, i: number) => {
                                        const avgMoney = getTeamEconomy(round, teamId)
                                        const height = Math.max(4, Math.min(100, (avgMoney / maxMoney) * 100))
                                        const won = round.winningTeamId === teamId
                                        return (
                                            <div key={i} className={cn("flex h-full flex-1", flip ? "items-start" : "items-end", gapCls(i))}>
                                                <div
                                                    className={cn("w-full", flip ? "rounded-b-[2px]" : "rounded-t-[2px]", won ? "bg-ink-1" : "bg-ink-3/50")}
                                                    style={{ height: `${height}%` }}
                                                    title={`R${i + 1}: ${t("result.avgMoney", { money: formatCurrency(Math.round(avgMoney), "$", false) })}${won ? ` · ${t("result.wonLower")}` : ""}`}
                                                />
                                            </div>
                                        )
                                    })}
                                </div>
                            </div>
                        )
                        const rowLabel = "truncate text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3"
                        return (
                            <Panel title={`${t("result.roundEconomy")} · ${MAP_NAMES[selectedMap.map] ?? selectedMap.map}`} actions={<span className="text-xs text-ink-3">{t("result.roundEconomyNote")}</span>}>
                                <div className="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] gap-x-3">
                                    <p className={cn(rowLabel, "self-end pb-0.5")} title={leftTeam?.name}>{leftTeam?.name}</p>
                                    {bars(leftTeam?.id ?? match.homeTeamId, false)}
                                    <p className="self-center truncate text-[11px] tabular-nums text-ink-3" title={t("buy.full")}>{t("buy.full")} <span className="text-ink-2">{formatCurrency(ROUND_ECONOMY_TUNING.FULL_MIN_AVG_CASH, "$", false)}</span> <span aria-hidden="true">┄</span></p>
                                    <div className="my-1 flex gap-[3px]">
                                        {rounds.map((_: any, i: number) => (
                                            <span key={i} className={cn("flex-1 text-center text-[11px] tabular-nums text-ink-3", gapCls(i), resetBefore(i + 1) && "font-semibold text-ink-2")} title={resetBefore(i + 1) ? (i + 1 === 13 ? t("live.halftime") : t("live.overtime")) : undefined}>{(i + 1) % 3 === 1 || resetBefore(i + 1) ? i + 1 : ""}</span>
                                        ))}
                                    </div>
                                    <p className={cn(rowLabel, "self-start pt-0.5")} title={rightTeam?.name}>{rightTeam?.name}</p>
                                    {bars(rightTeam?.id ?? match.awayTeamId, true)}
                                </div>
                            </Panel>
                        )
                    })()}
                </div>
            )}

            {/* Tournament Advancement Animation */}
            {advancementData && (
                <AdvancementAnimation
                    show={showAdvancement}
                    fromStage={advancementData.fromStage}
                    toStage={advancementData.toStage}
                    teamName={teams.find(tm => tm.id === playerTeamId)?.name || t("live.yourTeam")}
                    team={teams.find(t => t.id === playerTeamId)}
                    tournamentName={advancementData.tournamentName}
                    isChampionship={advancementData.isChampionship}
                    onComplete={() => setShowAdvancement(false)}
                />
            )}
        </div>
    )
}

function MvpCard({ label, stat, player, isMatchMvp, outrated }: { label: string; stat: PlayerMatchStats; player?: PlayerSaveData; isMatchMvp: boolean; outrated?: boolean }) {
    return (
        <div className="flex items-center gap-4 p-4">
            <div className="h-16 w-16 shrink-0 overflow-hidden rounded-md bg-raised">
                <PlayerPortrait src={player?.portraitPath} seed={player?.id} alt={player?.nickname || "Player"} size={64} />
            </div>
            <div className="min-w-0 flex-1">
                {/* Each label stays on one line; the Match MVP badge moves under the label when the column is narrow (MATCHDAY-14). */}
                <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">
                    <span className="whitespace-nowrap">{label}</span>
                    {/* The match MVP is the winners' best; when the other card rated higher, the badge says so (MATCHDAY-20). */}
                    {isMatchMvp && <span className="inline-flex items-center gap-1 whitespace-nowrap text-gold" title={t("result.mvpTitle")}><Trophy size={11} aria-hidden="true" /> {outrated ? t("result.mvpWinningSide") : t("endBeat.matchMvp")}</span>}
                </p>
                <p className="truncate font-display text-[26px] font-bold leading-tight text-ink-1"><PlayerLink id={player?.id}>{player?.nickname ?? t("result.formerPlayer")}</PlayerLink></p>
                <p className="text-xs tabular-nums text-ink-3">
                    {stat.kills}–{stat.deaths} · {Math.round(stat.adr)} ADR{typeof stat.kast === "number" ? ` · ${formatPercent(stat.kast)} KAST` : ""}
                </p>
            </div>
            <div className="text-right">
                <p className="font-display text-[32px] font-bold leading-none tabular-nums text-ink-1">{stat.rating.toFixed(2)}</p>
                <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{t("endBeat.rating")}</p>
            </div>
        </div>
    )
}

/** Match rating (≈1.00 average): bright above 1.15, quiet below 0.85; red is kept for real problems. */
const matchRatingTone = (r: number) => r >= 1.15 ? "text-positive" : r < 0.85 ? "text-ink-3" : "text-ink-1"

function PlayerStatsTable({ team, won, stats, playersById, result, mvpId }: {
    team: { id: string; name: string; logoPath?: string } | undefined
    won: boolean
    stats: PlayerMatchStats[]
    playersById: Map<string, PlayerSaveData>
    result: MatchResult
    mvpId: string
}) {
    return (
        // Fixed layout with set stat widths, so both teams' columns line up (MATCHDAY-22).
        <table data-slot="table" className="w-full table-fixed border-collapse text-left">
            <colgroup>
                <col />
                {[0, 1, 2, 3, 4, 5, 6].map(i => <col key={i} className="w-14" />)}
                <col className="w-20" />
            </colgroup>
            <thead data-slot="table-header">
                <tr className="border-y border-line first:border-t-0">
                    <th data-slot="table-head" className="pl-4">
                        <span className="flex items-center gap-2 normal-case tracking-normal">
                            <TeamLogoImage src={team?.logoPath} alt="" team={team as any} size={18} />
                            <TeamLink id={team?.id} className="font-display text-base font-bold uppercase text-ink-1">{team?.name}</TeamLink>
                            <span className={cn("text-[11px] font-semibold uppercase tracking-[0.06em]", won ? "text-positive" : "text-ink-3")}>{won ? t("result.teamWon") : t("result.teamLost")}</span>
                        </span>
                    </th>
                    <th data-slot="table-head" className="px-2 text-right">K</th>
                    <th data-slot="table-head" className="px-2 text-right">D</th>
                    <th data-slot="table-head" className="px-2 text-right">A</th>
                    <th data-slot="table-head" className="px-2 text-right">+/−</th>
                    <th data-slot="table-head" className="px-2 text-right">ADR</th>
                    <th data-slot="table-head" className="px-2 text-right">KAST</th>
                    <th data-slot="table-head" className="px-2 text-right">XP</th>
                    <th data-slot="table-head" className="pr-4 text-right">{t("endBeat.rating")}</th>
                </tr>
            </thead>
            <tbody>
                {stats.map((stat) => {
                    const player = playersById.get(stat.playerId)
                    const diff = stat.kills - stat.deaths
                    return (
                        <tr key={stat.playerId} data-slot="table-row" className="h-11 border-b border-line">
                            <td className="py-1.5 pl-4 pr-2">
                                <div className="flex min-w-0 items-center gap-2.5">
                                    <div className="h-8 w-8 shrink-0 overflow-hidden rounded bg-raised">
                                        <PlayerPortrait src={player?.portraitPath} seed={player?.id} alt={player?.nickname || "Player"} size={32} />
                                    </div>
                                    <CountryFlag country={player?.nationality || ""} size={14} />
                                    <PlayerLink id={player?.id} className="truncate text-sm font-semibold text-ink-1">{player?.nickname ?? t("result.formerPlayer")}</PlayerLink>
                                    {stat.playerId === mvpId && <Trophy size={13} className="shrink-0 text-gold" aria-label={t("endBeat.matchMvp")} />}
                                    <RoleTag role={player?.role} className="ml-1" />
                                </div>
                            </td>
                            <td className="px-2 text-right text-sm font-semibold tabular-nums text-ink-1">{stat.kills}</td>
                            <td className="px-2 text-right text-sm tabular-nums text-ink-2">{stat.deaths}</td>
                            <td className="px-2 text-right text-sm tabular-nums text-ink-2">{stat.assists}</td>
                            <td className={cn("px-2 text-right text-sm tabular-nums", diff > 0 ? "text-positive" : diff < 0 ? "text-ink-3" : "text-ink-2")}>{diff > 0 ? "+" : ""}{diff}</td>
                            <td className="px-2 text-right text-sm tabular-nums text-ink-2">{Math.round(stat.adr)}</td>
                            <td className="px-2 text-right text-sm tabular-nums text-ink-2">{typeof stat.kast === "number" ? formatPercent(stat.kast) : "—"}</td>
                            <td className="px-2 text-right text-xs tabular-nums text-ink-3">+{result.xpGains?.[stat.playerId] || 0}</td>
                            <td className={cn("pr-4 text-right font-display text-lg font-bold tabular-nums", matchRatingTone(stat.rating))}>{stat.rating.toFixed(2)}</td>
                        </tr>
                    )
                })}
            </tbody>
        </table>
    )
}
