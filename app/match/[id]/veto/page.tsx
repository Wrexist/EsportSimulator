"use client"

import { MAP_COMFORT_STEPS, mapComfort, mapComfortLabel } from "@/engine/match/map-comfort"
import { pickStrengths } from "@/engine/match/map-veto"
import { evaluatePlayer } from "@/engine/player-evaluation"
import { getActivePlayersByRosterOrder } from "@/lib/live-match-builders"
import { RatingChip } from "@/src/components/ui/RatingChip"
import { useState, useRef, useEffect, useMemo } from "react"
import { useRouter, useParams } from "next/navigation"
import { useGameStore } from "@/store/game-store"
import { useShallow } from "zustand/react/shallow"
import { Ban, Check, ArrowLeft } from "lucide-react"
import { MapId } from "@/types/enums" // Fixed import
import { Player } from "@/types"
import { MatchSaveData, TeamSaveData } from "@/engine/save-types"
import { MAP_NAMES, ACTIVE_MAP_POOL } from "@/data/map-pool"
import { simulationEngineV2, SeededRNG } from "@/engine"
import { buildProfile, callQuality } from "@/engine/match/round-sim/profile"
import { tacticalWeight } from "@/engine/match/round-sim"
import { TUNING } from "@/engine/match/round-sim/tuning"
import Image from "next/image"
import { SideEmblem } from "@/components/match/SideEmblem"
import { motion, AnimatePresence } from "framer-motion"
import { useFocusTrap } from "@/lib/accessibility"
import { cn, deterministicSeed } from "@/lib/utils"
import { TeamLogoDisplay } from "@/components/ui/TeamLogoDisplay"
import { FULL_TOURNAMENT_CALENDAR } from "@/data/tournament-calendar"
import { leagueStageLabel } from "@/components/league/league-view"
import { rate, recentMapTally, type SideTally } from "@/engine/map-record"
import { FirstVisitTip, SCREEN_TIPS } from "@/components/ui/FirstVisitTip"
import { formatPercent, t } from "@/lib/i18n"
import { stageName } from "@/lib/display-names"
import { matchEventName } from "@/lib/tournament-instances"
import { LoadingState } from "@/components/ui/loading"
import { fixtureNotDueYet } from "@/lib/playable-match"
import { liveMatchInProgress } from "@/app/match/match-centre"
import { MatchNotFound } from "@/components/match/MatchNotFound"
import { clearVetoProgress, readVetoProgress, restoreVetoProgress, vetoProgressKey, writeVetoProgress } from "@/lib/veto-progress"

// Map Wallpaper Paths
const MAP_WALLPAPERS: Record<string, string> = {
    [MapId.SANDSTONE]: "/maps/sandstone.png",
    [MapId.MIRAGE]: "/maps/mirage.png",
    [MapId.INFERNO]: "/maps/inferno.png",
    [MapId.NUKE]: "/maps/nuke.png",
    [MapId.OVERPASS]: "/maps/overpass.png",
    [MapId.VERTIGO]: "/maps/vertigo.png",
    [MapId.ANCIENT]: "/maps/ancient.png",
    [MapId.ANUBIS]: "/maps/anubis.png",
}

interface VetoTurn {
    team: "home" | "away" | "auto"
    action: "BAN" | "PICK" | "DECIDER" | "SIDE_PICK"
    mapId?: MapId
}

// Pure helper, lifted out of the component so it doesn't allocate a fresh
// closure on every render.
function computeTeamMapStats(
    completedMatches: ReadonlyArray<{ homeTeamId: string; awayTeamId: string; result?: { maps?: Array<{ map: string; finalScore?: { team1: number; team2: number } }> } }> | null | undefined,
    teamId: string,
): Record<string, { wins: number; losses: number }> {
    const stats: Record<string, { wins: number; losses: number }> = {}
    if (!completedMatches) return stats
    for (const match of completedMatches) {
        if (match.homeTeamId !== teamId && match.awayTeamId !== teamId) continue
        if (!match.result?.maps) continue
        const isHome = match.homeTeamId === teamId
        for (const mapResult of match.result.maps) {
            const mapName = mapResult.map
            if (!stats[mapName]) stats[mapName] = { wins: 0, losses: 0 }
            const homeWonMap = (mapResult.finalScore?.team1 ?? 0) > (mapResult.finalScore?.team2 ?? 0)
            if (isHome ? homeWonMap : !homeWonMap) stats[mapName].wins++
            else stats[mapName].losses++
        }
    }
    return stats
}


function TeamSide({ team, rating, active, isUser, align }: { team: TeamSaveData; rating: number; active: boolean; isUser: boolean; align: "left" | "right" }) {
    return (
        <div className={cn("flex min-w-0 flex-1 items-center gap-4", align === "right" && "flex-row-reverse text-right")}>
            <div className={cn("flex h-16 w-16 shrink-0 items-center justify-center rounded-lg border bg-raised transition-colors duration-150", active ? "border-gold" : "border-line")}>
                <TeamLogoDisplay team={team} size={48} />
            </div>
            <div className="min-w-0">
                <h2 className="truncate font-display text-[32px] font-bold uppercase leading-none text-ink-1">{team.name}</h2>
                <p className={cn("mt-1.5 flex items-center gap-2 text-xs text-ink-3", align === "right" && "justify-end")}>
                    <span className="flex items-center gap-1.5">{t("common.teamOvr")} <RatingChip value={rating} size="sm" bare /></span>
                    {isUser && <span className="rounded-sm border border-line-strong px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-2">{t("veto.you")}</span>}
                </p>
            </div>
        </div>
    )
}

export default function VetoPage({ params: _initialParams }: { params: Promise<{ id: string }> }) {
    const params = useParams()
    const id = params.id as string
    const router = useRouter()
    const { scheduledMatches, teams, players, updateScheduledMatch, playerTeamId, completedMatches, mapRecords, mapRotation } = useGameStore(useShallow(state => ({
        scheduledMatches: state.scheduledMatches,
        teams: state.teams,
        players: state.players,
        updateScheduledMatch: state.updateScheduledMatch,
        playerTeamId: state.playerTeamId,
        completedMatches: state.completedMatches,
        mapRecords: state.mapRecords,
        mapRotation: state.mapRotation,
    })))
    const gameStartDate = useGameStore(state => state.gameStartDate)
    // The saved event's name carries the year it is played in ("Winter Open Katova 2027").
    const storedTournamentName = useGameStore(state => {
        const tid = state.scheduledMatches.find(m => m.id === id)?.tournamentId
        return tid ? state.tournaments.find(x => x.id === tid)?.name : undefined
    })

    // State
    const [match, setMatch] = useState<MatchSaveData | undefined>(undefined)
    const [homeTeam, setHomeTeam] = useState<TeamSaveData | null>(null)
    const [awayTeam, setAwayTeam] = useState<TeamSaveData | null>(null)
    const [availableMaps, setAvailableMaps] = useState<MapId[]>([])
    const [vetoHistory, setVetoHistory] = useState<VetoTurn[]>([])
    const [status, setStatus] = useState(() => t("veto.initializing"))
    const [isAiTurn, setIsAiTurn] = useState(false)
    const [vetoSequence, setVetoSequence] = useState<VetoTurn[]>([]) // Dynamic sequence
    const [mapStartingSides, setMapStartingSides] = useState<Record<string, string>>({}) // MapId -> TeamId of CT team
    const [showSideSelection, setShowSideSelection] = useState<MapId | null>(null)
    // Sent on to the prep page (veto done, match live, or not due yet).
    const [leaving, setLeaving] = useState(false)
    // Side choice is required to continue: focus is trapped, Escape does not dismiss.
    const sideDialogRef = useFocusTrap(!!showSideSelection)


    // Compute map win rates for both teams from completed matches.
    // Memoized so the 8-map grid below doesn't re-iterate every completed
    // match 16× per render (8 maps × {home, away}). For long careers
    // completedMatches can reach 1000s of entries, and every veto action
    // (ban, pick, side select) triggers a re-render, so the unmemoized
    // version did ~16k forEach iterations per click.
    const homeMapStats = useMemo(
        () => homeTeam ? computeTeamMapStats(completedMatches, homeTeam.id) : {},
        [completedMatches, homeTeam],
    )
    const awayMapStats = useMemo(
        () => awayTeam ? computeTeamMapStats(completedMatches, awayTeam.id) : {},
        [completedMatches, awayTeam],
    )

    // G2: official CT / T round win rates per map, this season and last.
    const homeSides = useMemo(() => homeTeam ? recentMapTally({ mapRecords }, homeTeam.id) : {}, [mapRecords, homeTeam])
    const awaySides = useMemo(() => awayTeam ? recentMapTally({ mapRecords }, awayTeam.id) : {}, [mapRecords, awayTeam])
    const sideLine = (t: SideTally | undefined) => {
        if (!t || t[0] === 0) return "—"
        const ct = rate(t[5], t[4])
        return `${rate(t[3], t[2]) ?? "—"} / ${ct == null ? "—" : formatPercent(ct)}`
    }

    // Refs for AI processing
    const processingRef = useRef(false)

    // Generate Veto Sequence based on format and the season's pool size
    // (seven maps, or six in a season with a benched map; C6).
    const generateVetoSequence = (format: string, poolSize: number = ACTIVE_MAP_POOL.length): VetoTurn[] => {
        const bans = (n: number, firstHome = true): VetoTurn[] =>
            Array.from({ length: Math.max(0, n) }, (_, i) => ({ team: (i % 2 === 0) === firstHome ? "home" : "away", action: "BAN" }) as VetoTurn)
        if (format === "BO1") {
            // BO1: ban down to one map, decider -> away picks side
            return [...bans(poolSize - 1), { team: "auto", action: "DECIDER" }, { team: "away", action: "SIDE_PICK" }]
        } else if (format === "BO5") {
            // BO5: pool − 5 bans, 4 picks, the last map is the decider
            return [
                ...bans(poolSize - 5),
                { team: "home", action: "PICK" }, { team: "away", action: "SIDE_PICK" },
                { team: "away", action: "PICK" }, { team: "home", action: "SIDE_PICK" },
                { team: "home", action: "PICK" }, { team: "away", action: "SIDE_PICK" },
                { team: "away", action: "PICK" }, { team: "home", action: "SIDE_PICK" },
                { team: "auto", action: "DECIDER" }, { team: "home", action: "SIDE_PICK" }
            ]
        } else {
            // BO3 Standard: 2 bans, 2 picks, ban down to the decider
            return [
                { team: "home", action: "BAN" }, { team: "away", action: "BAN" },
                { team: "home", action: "PICK" }, { team: "away", action: "SIDE_PICK" },
                { team: "away", action: "PICK" }, { team: "home", action: "SIDE_PICK" },
                ...bans(poolSize - 5),
                { team: "auto", action: "DECIDER" }, { team: "away", action: "SIDE_PICK" }
            ]
        }
    }

    useEffect(() => {
        // Hydrate data
        const foundMatch = scheduledMatches.find(m => m.id === id)
        if (!foundMatch) {
            // Check completed?
            setStatus(t("veto.notFound"))
            return
        }

        // On the way in only (not when this page saves its own veto): a veto
        // that is done, a match already being played, or a fixture whose date
        // has not come has no veto to run here; its prep page shows the maps,
        // Resume, or when it unlocks (MATCHDAY-03, CROSSCUT-01).
        if (vetoSequence.length === 0) {
            const s = useGameStore.getState()
            if (foundMatch.vetoComplete || liveMatchInProgress(s, id) || fixtureNotDueYet(s, foundMatch)) {
                setLeaving(true)
                router.replace(`/match/${id}/tactics`)
                return
            }
        }

        const hTeam = teams.find(t => t.id === foundMatch.homeTeamId)
        const aTeam = teams.find(t => t.id === foundMatch.awayTeamId)

        setMatch(foundMatch)
        setHomeTeam(hTeam || null)
        setAwayTeam(aTeam || null)

        // Initialize Maps & Sequence only if not set
        if (availableMaps.length === 0 && vetoSequence.length === 0) {
            const sequence = generateVetoSequence(foundMatch.format || "BO3")
            // FIXES-02: a reload during the veto resumes the turns already made.
            const resumed = restoreVetoProgress(readVetoProgress(), {
                key: vetoProgressKey(foundMatch, ACTIVE_MAP_POOL), sequence, pool: ACTIVE_MAP_POOL, teamIds: [foundMatch.homeTeamId, foundMatch.awayTeamId],
            })
            setAvailableMaps(resumed ? resumed.available as MapId[] : [...ACTIVE_MAP_POOL])
            setVetoSequence(sequence)
            if (resumed) {
                setVetoHistory(resumed.history as VetoTurn[])
                setMapStartingSides(resumed.sides)
            }
            setStatus(t("veto.ready"))
        }

        // Only re-fire when the match identity / hydration source changes —
        // not when intermediate veto state mutates.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [scheduledMatches, teams, id])

    // AI Logic Hook
    useEffect(() => {
        if (!match || !homeTeam || !awayTeam) return

        // Auto-redirect with delay when complete; the veto is saved at once.
        if (vetoSequence.length > 0 && vetoHistory.length >= vetoSequence.length) {
            saveVeto()
            const timer = setTimeout(() => {
                handleCompletion()
            }, 2000)
            return () => clearTimeout(timer)
        }

        if (vetoSequence.length === 0) return

        const turnIndex = vetoHistory.length
        const currentTurn = vetoSequence[turnIndex]

        // Check if DECIDER (Auto)
        if (currentTurn?.action === "DECIDER" && !processingRef.current) {
            // Auto pick last remaining
            const lastMap = availableMaps[0]
            if (lastMap) {
                // Small delay for visual effect
                processingRef.current = true
                setTimeout(() => {
                    commitAction("auto", "DECIDER", lastMap)
                    processingRef.current = false
                }, 1000)
            }
            return
        }

        const activeTeamId = currentTurn.team === "home" ? homeTeam.id : awayTeam.id
        const isUserTeam = activeTeamId === playerTeamId

        if (!isUserTeam && !processingRef.current) {
            // AI TURN
            setIsAiTurn(true)
            setStatus(t("veto.choosing", { team: currentTurn.team === "home" ? homeTeam.name : awayTeam.name }))
            processingRef.current = true

            setTimeout(() => {
                executeAiTurn(currentTurn.team as "home" | "away", currentTurn.action as "BAN" | "PICK" | "SIDE_PICK")
            }, 1000)
        } else if (isUserTeam) {
            setIsAiTurn(false)
            setStatus(t(currentTurn.action === "BAN" ? "veto.yourTurnBan" : currentTurn.action === "PICK" ? "veto.yourTurnPick" : "veto.yourTurnSide"))

            // If it's a side pick or decider pick, we might need a specific UI trigger
            if (currentTurn.action === "SIDE_PICK") {
                const prevAction = vetoHistory[vetoHistory.length - 1]
                if (prevAction?.mapId) {
                    setShowSideSelection(prevAction.mapId)
                }
            }
        }

        // Driven by veto progression — adding all the AI/team deps would
        // force the effect to re-run on every closure-captured value
        // change and break the controlled-progression invariant.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [vetoHistory, match, availableMaps])

    const executeAiTurn = (side: "home" | "away", action: "BAN" | "PICK" | "SIDE_PICK") => {
        if (!homeTeam || !awayTeam || !match) return

        const turnIndex = vetoHistory.length
        const aiTurnRng = new SeededRNG(
            deterministicSeed(
                match.id,
                match.seed,
                side,
                action,
                turnIndex,
                availableMaps.join(","),
                homeTeam.id,
                awayTeam.id
            )
        )

        if (action === "SIDE_PICK") {
            const prevAction = vetoHistory[vetoHistory.length - 1]
            if (prevAction?.mapId) {
                const chosenSide = aiTurnRng.bool(0.5) ? "CT" : "T"
                handleSideSelection(side, prevAction.mapId, chosenSide)
            }
            processingRef.current = false
            return
        }

        const activeTeam = side === "home" ? homeTeam : awayTeam
        const activePlayers = activeTeam.rosterIds.map(id => players.find(p => p.id === id)).filter(Boolean) as unknown as Player[]

        // Use Engine Helper
        const strengths = simulationEngineV2.calculateMapStrengths(activePlayers, activeTeam.id)

        let targetStrengths = strengths
        const opponentPlayers = (side === "home" ? awayTeam : homeTeam).rosterIds.map(id => players.find(p => p.id === id)).filter(Boolean) as unknown as Player[]

        const opponentStrengths = simulationEngineV2.calculateMapStrengths(opponentPlayers, (side === "home" ? awayTeam : homeTeam).id)
        // Ban the map they lead by most (MATCHENGINE-06), pick the map we lead by most (MATCHENGINE-11).
        if (action === "BAN") targetStrengths = pickStrengths(opponentStrengths, strengths)
        else if (action === "PICK") targetStrengths = pickStrengths(strengths, opponentStrengths)

        const selectedMap = simulationEngineV2.selectMapForVeto(
            aiTurnRng,
            availableMaps,
            targetStrengths,
            action as "BAN" | "PICK",
            3 // Default analyst level
        )

        commitAction(side, action, selectedMap)
        processingRef.current = false
    }

    const handleSideSelection = (side: "home" | "away", mapId: MapId, startingSide: "CT" | "T") => {
        const teamId = side === "home" ? homeTeam!.id : awayTeam!.id
        // Key: If starting side is CT, mapStartingSides[mapId] = teamId
        // If starting side is T, we need to know who is CT. CT is the other team.
        const ctTeamId = startingSide === "CT" ? teamId : (side === "home" ? awayTeam!.id : homeTeam!.id)

        setMapStartingSides(prev => ({ ...prev, [mapId]: ctTeamId }))
        setVetoHistory(prev => [...prev, { team: side, action: "SIDE_PICK", mapId }])
        setShowSideSelection(null)
    }

    const handleUserAction = (mapId: MapId) => {
        if (isAiTurn || processingRef.current || showSideSelection) return

        const turnIndex = vetoHistory.length
        if (turnIndex >= vetoSequence.length) return

        const currentTurn = vetoSequence[turnIndex]
        if (currentTurn.team === "auto" || currentTurn.action === "SIDE_PICK") return

        commitAction(currentTurn.team as "home" | "away", currentTurn.action as "BAN" | "PICK", mapId)
    }

    const commitAction = (team: string, action: string, mapId: MapId) => {
        setVetoHistory(prev => [...prev, { team: team as any, action: action as any, mapId }])
        setAvailableMaps(prev => prev.filter(m => m !== mapId))
    }

    // Written once, as soon as the last turn is made (the store saves the
    // career): a reload during the 2 s hold or on the hub keeps the veto.
    const vetoSavedRef = useRef(false)
    const progressKey = match ? vetoProgressKey(match, ACTIVE_MAP_POOL) : null
    const saveVeto = () => {
        if (vetoSavedRef.current) return
        vetoSavedRef.current = true
        if (progressKey) clearVetoProgress(progressKey)
        // Maps = Picks + Decider
        const picks = vetoHistory
            .filter(v => v.action === "PICK" || (v.action as string) === "DECIDER")
            .map(v => v.mapId)
            .filter((m): m is MapId => !!m)
        updateScheduledMatch(id, {
            vetoComplete: true,
            maps: picks as string[],
            mapStartingSides: mapStartingSides
        })
    }

    // FIXES-02: every turn made is kept until the veto is saved on the match.
    useEffect(() => {
        if (!progressKey || vetoHistory.length === 0 || vetoSavedRef.current || vetoHistory.length >= vetoSequence.length) return
        writeVetoProgress({ key: progressKey, history: vetoHistory, sides: mapStartingSides })
    }, [progressKey, vetoHistory, mapStartingSides, vetoSequence.length])

    const handleCompletion = () => {
        saveVeto()
        // Redirect to Hub
        router.push(`/match/${id}/tactics`)
    }

    // NOTE: Hooks below MUST run before the early return — null-guard
    // inside each useMemo body so React sees the same hook order on
    // every render regardless of whether match/teams are loaded.
    const playersById = useMemo(
        () => new Map(players.map(p => [p.id, p])),
        [players],
    )
    const homePlayersList = useMemo(
        () => (homeTeam?.rosterIds || []).map(id => playersById.get(id)).filter(Boolean) as unknown as Player[],
        [homeTeam?.rosterIds, playersById],
    )
    const awayPlayersList = useMemo(
        () => (awayTeam?.rosterIds || []).map(id => playersById.get(id)).filter(Boolean) as unknown as Player[],
        [awayTeam?.rosterIds, playersById],
    )

    if (leaving) return <LoadingState message={t("veto.initializing")} size="lg" />

    if (!match || !homeTeam || !awayTeam) {
        // Same not-found card as match prep, live and result (CROSSCUT-06).
        if (teams.length > 0 && !scheduledMatches.some(m => m.id === id)) return <MatchNotFound />
        if (!match) return <LoadingState message={t("veto.initializing")} size="lg" />
        return <MatchNotFound title={t("veto.unavailable")} body={t("veto.unavailableBody")} />
    }

    const turnIndex = Math.min(vetoHistory.length, vetoSequence.length - 1)
    const currentTurn = vetoSequence[turnIndex] || { team: "home", action: "WAIT" }
    const vetoDone = vetoSequence.length > 0 && vetoHistory.length >= vetoSequence.length

    // Team OVR of the starting five, as on the prep screen (MATCHDAY-16).
    const getTeamRating = (team: TeamSaveData) => {
        const five = getActivePlayersByRosterOrder(team, players, playersById) as unknown as Parameters<typeof evaluatePlayer>[0][]
        return five.length ? Math.round(five.reduce((sum, p) => sum + evaluatePlayer(p).overallRating, 0) / five.length) : 0
    }

    // What a map is actually worth in the match engine (script-v1): the
    // better IGL (tactics 60% + leadership 40%) reads the other team's plan
    // more often, and tactical maps (Nuke, Overpass) weigh that read more than
    // aim maps (Mirage, Sandstone) — round-sim/simulate.ts choosePlan.
    const userIsHome = homeTeam.id === playerTeamId
    const homeCall = callQuality(homePlayersList.slice(0, 5).map(buildProfile))
    const awayCall = callQuality(awayPlayersList.slice(0, 5).map(buildProfile))
    const roundEdge = (mapId: MapId) => {
        const diff = TUNING.READ_IGL * ((homeCall - awayCall) / 50) * tacticalWeight(mapId)
        return Math.max(-20, Math.min(20, (userIsHome ? diff : -diff) * 100))
    }
    // SMOKEA-06: when any card shows the read edge, the others keep its line empty, so every title sits on one line.
    const anyEdgeRow = ACTIVE_MAP_POOL.some(m => Math.abs(roundEdge(m)) >= 0.05)
    // NEWPLAYER-07: the manager's club on the left and first in every "A / B" line.
    const [ownTeam, otherTeam] = userIsHome ? [homeTeam, awayTeam] : [awayTeam, homeTeam]
    const ownSideKey = userIsHome ? "home" : "away"
    const [ownMapStats, otherMapStats] = userIsHome ? [homeMapStats, awayMapStats] : [awayMapStats, homeMapStats]
    const [ownSides, otherSides] = userIsHome ? [homeSides, awaySides] : [awaySides, homeSides]
    const comfortTone = (edge: number) => edge > 0 ? "bg-positive/15 text-positive" : edge < 0 ? "bg-negative/15 text-negative" : "bg-raised text-ink-2"
    const teamName = (side: string) => side === "home" ? homeTeam.name : side === "away" ? awayTeam.name : t("prep.decider")
    const actionLabel = (action: string) => action === "SIDE_PICK" ? t("veto.action.side") : action === "DECIDER" ? t("prep.decider") : action === "BAN" ? t("veto.action.ban") : action === "PICK" ? t("veto.action.pick") : action
    const isUserTurn = !vetoDone && !isAiTurn && currentTurn.team !== "auto" && (currentTurn.team === "home" ? homeTeam.id : awayTeam.id) === playerTeamId

    const tournament = (() => {
        if (!match.tournamentId || leagueStageLabel(match)) return null
        const baseId = match.tournamentId.replace(/_s\d+$/, "")
        return FULL_TOURNAMENT_CALENDAR.find(t => t.id === match.tournamentId || t.id === baseId) || null
    })()

    return (
        <div className="mx-auto max-w-[1600px] space-y-4 pb-12">
            {/* Escape hatch: a required multi-step flow must always have a way
                out, so a stalled veto sequence can never trap the player. */}
            <div className="flex items-center justify-between">
                <button
                    onClick={() => router.push(`/match/${id}/tactics`)}
                    className="inline-flex items-center gap-1.5 text-sm font-semibold text-ink-3 transition-colors hover:text-ink-1"
                >
                    <ArrowLeft size={15} aria-hidden="true" /> {t("home.matchDay")}
                </button>
                <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">
                    {leagueStageLabel(match) ?? (tournament ? `${matchEventName(storedTournamentName, tournament.name, match.tournamentId, match.week, gameStartDate)}${match.stage ? ` · ${stageName(match.stage)}` : ""}` : t("veto.mapVeto"))}
                </p>
            </div>

            <FirstVisitTip tip={SCREEN_TIPS.veto} />

            {/* Header: teams + turn */}
            <section className="rounded-[10px] border border-line bg-panel">
                <div className="flex items-center gap-8 px-8 py-5">
                    <TeamSide team={ownTeam} isUser={ownTeam.id === playerTeamId} rating={getTeamRating(ownTeam)} active={!vetoDone && currentTurn.team === ownSideKey} align="left" />
                    <div className="flex w-[340px] shrink-0 flex-col items-center text-center">
                        <h1 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{t("veto.mapVetoFormat", { format: (match.format || "BO3").toUpperCase() })}</h1>
                        <h3
                            aria-live="polite"
                            className={cn("mt-1.5 font-display text-[28px] font-bold uppercase leading-none", isUserTurn ? "text-gold" : "text-ink-1")}
                        >
                            {vetoDone ? t("veto.complete") : status}
                        </h3>
                        <p className="mt-1.5 text-xs text-ink-3">
                            {vetoDone ? t("veto.heading") : isUserTurn ? (currentTurn.action === "SIDE_PICK" ? t("veto.chooseStartSide") : t(currentTurn.action === "BAN" ? "veto.clickBan" : "veto.clickPick")) : t("veto.step", { n: turnIndex + 1, total: vetoSequence.length })}
                        </p>
                    </div>
                    <TeamSide team={otherTeam} isUser={otherTeam.id === playerTeamId} rating={getTeamRating(otherTeam)} active={!vetoDone && currentTurn.team !== "auto" && currentTurn.team !== ownSideKey} align="right" />
                </div>

                {/* Sequence */}
                <ol className="flex border-t border-line" aria-label={t("veto.order")}>
                    {vetoSequence.map((step, idx) => {
                        const done = idx < vetoHistory.length
                        const current = idx === vetoHistory.length
                        const entry = vetoHistory[idx]
                        return (
                            <li
                                key={idx}
                                aria-current={current ? "step" : undefined}
                                className={cn(
                                    "min-w-0 flex-1 border-r border-line px-3 py-2 last:border-r-0",
                                    current && "bg-raised shadow-[inset_0_-2px_0_var(--gold)]",
                                )}
                            >
                                <p className={cn("text-[11px] font-semibold uppercase tracking-[0.06em]", current ? "text-gold" : done ? "text-ink-3" : "text-ink-3/70")}>
                                    {actionLabel(step.action)}
                                </p>
                                {/* A finished ban or pick keeps who made it beside the map; the decider
                                    step shows its map (or a dash), never "Decider" twice (MATCHDAY-20). */}
                                {(() => {
                                    const mapName = done && entry?.mapId && step.action !== "SIDE_PICK" ? (MAP_NAMES[entry.mapId] ?? entry.mapId) : null
                                    const by = step.team === "home" || step.team === "away" ? teamName(step.team) : null
                                    const text = mapName ? (by ? `${mapName} · ${by}` : mapName) : by ?? "—"
                                    return (
                                        <p className={cn("truncate text-xs", done ? "text-ink-1" : current ? "text-ink-2" : "text-ink-3")} title={text}>
                                            {mapName ?? by ?? "—"}
                                            {mapName && by && <span className="text-ink-3"> · {by}</span>}
                                        </p>
                                    )
                                })()}
                            </li>
                        )
                    })}
                </ol>
            </section>

            {/* Map pool */}
            {mapRotation?.benched?.length ? (
                <p className="text-xs text-ink-3" data-testid="benched-maps">
                    {t(mapRotation.benched.length === 1 ? "veto.benchedOne" : "veto.benchedTwo", { season: mapRotation.season, a: MAP_NAMES[mapRotation.benched[0]] ?? mapRotation.benched[0], b: MAP_NAMES[mapRotation.benched[1]] ?? mapRotation.benched[1] ?? "" })}
                </p>
            ) : null}
            <div className={cn("grid grid-cols-4 gap-3", ACTIVE_MAP_POOL.length === 6 ? "xl:grid-cols-6" : "xl:grid-cols-7")}>
                {[...ACTIVE_MAP_POOL].map((mapId) => {
                    const isAvailable = availableMaps.includes(mapId)
                    const actionLog = vetoHistory.find(v => v.mapId === mapId && v.action !== "SIDE_PICK")
                    const isBanned = actionLog?.action === "BAN"
                    const isPicked = actionLog?.action === "PICK" || actionLog?.action === "DECIDER"
                    const canInteract = isAvailable && !isAiTurn && currentTurn.team !== "auto"
                    const hStats = ownMapStats[mapId] || { wins: 0, losses: 0 }
                    const aStats = otherMapStats[mapId] || { wins: 0, losses: 0 }
                    const hasRecord = hStats.wins + hStats.losses + aStats.wins + aStats.losses > 0
                    const edge = roundEdge(mapId)
                    const ctTeamId = mapStartingSides[mapId]
                    const pickedBy = actionLog?.team === "auto" ? t("prep.decider") : actionLog ? `${actionLabel(actionLog.action)} · ${teamName(actionLog.team)}` : null

                    return (
                        <div
                            key={mapId}
                            className={cn(
                                "group relative flex h-[clamp(240px,calc(100dvh-480px),460px)] flex-col justify-between overflow-hidden rounded-lg border bg-shell transition-colors duration-150",
                                canInteract ? "cursor-pointer border-line hover:border-line-strong" : "border-line",
                                isPicked && "border-2 border-gold",
                            )}
                            role="button"
                            tabIndex={canInteract ? 0 : -1}
                            aria-label={`${MAP_NAMES[mapId] ?? mapId}: ${isBanned ? t("veto.state.banned") : isPicked ? t("veto.state.selected") : canInteract ? t("veto.state.select") : t("veto.state.waiting")}`}
                            aria-disabled={!canInteract}
                            onKeyDown={event => {
                                if (event.target !== event.currentTarget || !canInteract) return
                                if (event.key === "Enter" || event.key === " ") { event.preventDefault(); handleUserAction(mapId) }
                            }}
                            onClick={() => canInteract && handleUserAction(mapId)}
                        >
                            <Image
                                src={MAP_WALLPAPERS[mapId] || "/maps/sandstone.png"}
                                alt=""
                                fill
                                sizes="240px"
                                className={cn(
                                    "object-cover transition-opacity duration-150",
                                    isBanned ? "opacity-15 grayscale" : isPicked ? "opacity-55" : canInteract ? "opacity-35 group-hover:opacity-50" : "opacity-30",
                                )}
                            />
                            <div className="absolute inset-0 bg-linear-to-t/srgb from-ink via-ink/60 to-transparent" aria-hidden="true" />

                            {/* Top: state */}
                            <div className="relative flex items-start justify-between gap-2 p-3">
                                {pickedBy ? (
                                    // min-w-0 / max-w-full let the name end in "…" inside the card (MATCHDAY-04).
                                    <span className={cn(
                                        "inline-flex min-w-0 max-w-full items-center gap-1 rounded-sm px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-[0.06em]",
                                        isBanned ? "bg-ink/80 text-ink-3" : "bg-gold text-gold-on",
                                    )} title={pickedBy}>
                                        {isBanned ? <Ban size={11} className="shrink-0" aria-hidden="true" /> : <Check size={11} className="shrink-0" aria-hidden="true" />}
                                        <span className="truncate">{pickedBy}</span>
                                    </span>
                                ) : <span />}
                            </div>

                            {/* Bottom: name, side, numbers */}
                            <div className="relative space-y-2 p-3">
                                {isPicked && ctTeamId && (
                                    <div className="flex items-center gap-1.5 text-xs font-semibold">
                                        <SideEmblem side={ctTeamId === playerTeamId ? "CT" : "T"} className="h-4 w-4" />
                                        <span className={ctTeamId === playerTeamId ? "text-side-ct" : "text-side-t"}>
                                            {t("prep.youStart", { side: ctTeamId === playerTeamId ? "CT" : "T" })}
                                        </span>
                                    </div>
                                )}
                                <h4 className={cn("font-display text-[30px] font-bold uppercase leading-none", isBanned ? "text-ink-3 line-through decoration-2" : "text-ink-1")}>
                                    {MAP_NAMES[mapId]}
                                </h4>
                                {!isBanned && (
                                    <dl className="space-y-0.5 text-[11px] text-ink-3">
                                        {/* No "+0.0%" row when neither IGL out-reads the other (NEWPLAYER-10). */}
                                        {Math.abs(edge) >= 0.05 ? (
                                            <div className="flex justify-between gap-2" title={t("veto.readEdgeTitle")}>
                                                <dt>{t("veto.readEdge")}</dt>
                                                <dd className="tabular-nums text-ink-2">{edge >= 0 ? "+" : "−"}{formatPercent(Math.abs(edge), 1)}</dd>
                                            </div>
                                        ) : anyEdgeRow && <div className="invisible" aria-hidden="true" data-testid="veto-edge-spacer"><dt>{t("veto.readEdge")}</dt></div>}
                                        {/* Comfort as two chips, yours then theirs (NEWPLAYER-10); they wrap rather than cut a long translation (I18N-16).
                                            One chip per line, so every card's title sits on the same line (NEWPLAYER-23). */}
                                        <div className="flex flex-col gap-0.5" title={t("veto.comfortTitle")}>
                                            <dt>{t("veto.comfort")}</dt>
                                            <dd className="flex flex-col items-start gap-0.5" data-testid="veto-comfort">
                                                {([[ownTeam, "veto.comfortYou"], [otherTeam, "veto.comfortThem"]] as const).map(([team, key]) => {
                                                    const c = mapComfort(team.id, mapId)
                                                    // Coloured for the manager: the opponent's best map is bad news, its worst good news (MATCHDAY-04, NEWPLAYER-05).
                                                    const tone = comfortTone(key === "veto.comfortThem" ? -c : c)
                                                    return <span key={key} className={cn("max-w-full rounded-sm px-1 py-px font-semibold", tone)} title={`${team.name}: ${mapComfortLabel(c)}`}>{t(key, { label: mapComfortLabel(c) })}</span>
                                                })}
                                            </dd>
                                        </div>
                                        <div className="flex justify-between gap-2" title={t("veto.sidesTitle")}>
                                            <dt>CT / T</dt>
                                            <dd className="tabular-nums text-ink-2">
                                                {sideLine(ownSides[mapId])} <span className="text-ink-3">/</span> {sideLine(otherSides[mapId])}
                                                <span className="sr-only"> ({ownTeam.name} / {otherTeam.name})</span>
                                            </dd>
                                        </div>
                                        <div className="flex justify-between gap-2" title={t("veto.recordTitle")}>
                                            <dt>{t("veto.record")}</dt>
                                            <dd className="tabular-nums text-ink-2">
                                                {hasRecord ? <>{hStats.wins}–{hStats.losses} <span className="text-ink-3">/</span> {aStats.wins}–{aStats.losses}</> : "—"}
                                                <span className="sr-only"> ({ownTeam.name} / {otherTeam.name})</span>
                                            </dd>
                                        </div>
                                    </dl>
                                )}
                                {!actionLog && canInteract && (
                                    <p className="text-xs font-semibold text-ink-2 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100">
                                        {currentTurn.action === "BAN" ? t("veto.banThis") : t("veto.pickThis")}
                                    </p>
                                )}
                            </div>
                        </div>
                    )
                })}
            </div>

            <p className="text-xs text-ink-3">
                {t("veto.footnote", { home: ownTeam.name, away: otherTeam.name, pct: Math.round(MAP_COMFORT_STEPS[0] * 100) })}
            </p>

            {/* Side Selection Overlay */}
            <AnimatePresence>
                {showSideSelection && (
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 0.15 }}
                        className="fixed inset-0 top-16 z-modal flex items-center justify-center bg-ink/85 p-6"
                    >
                        <div ref={sideDialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="modal-title-side-selection" className="max-h-full w-full max-w-2xl overflow-y-auto rounded-[10px] border border-line-strong bg-panel p-6 text-center">
                            <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{MAP_NAMES[showSideSelection || ""]}</p>
                            <h2 id="modal-title-side-selection" className="mt-1 font-display text-4xl font-bold uppercase text-ink-1">{t("veto.chooseSide")}</h2>
                            <p className="mt-1 text-sm text-ink-3">{t("veto.firstHalf")}</p>
                            {showSideSelection && (() => {
                                const mine = (userIsHome ? homeSides : awaySides)[showSideSelection]
                                const theirs = (userIsHome ? awaySides : homeSides)[showSideSelection]
                                if (!mine?.[0] && !theirs?.[0]) return null
                                const line = (tally: SideTally | undefined, side: "ct" | "t") => !tally?.[0] ? "—" : side === "ct" ? t("veto.rateOf", { pct: rate(tally[3], tally[2]) ?? "—", n: tally[2] }) : t("veto.rateOf", { pct: rate(tally[5], tally[4]) ?? "—", n: tally[4] })
                                return (
                                    <table className="mx-auto mt-4 text-sm">
                                        <caption className="pb-1 text-xs text-ink-3">{t("veto.ratesCaption")}</caption>
                                        <thead><tr className="text-xs text-ink-3"><th /><th className="px-3 font-semibold text-side-ct">CT</th><th className="px-3 font-semibold text-side-t">T</th></tr></thead>
                                        <tbody className="tabular-nums">
                                            <tr><th className="pr-3 text-left font-semibold text-ink-2">{t("veto.you")}</th><td className="px-3">{line(mine, "ct")}</td><td className="px-3">{line(mine, "t")}</td></tr>
                                            <tr><th className="pr-3 text-left font-semibold text-ink-2">{(userIsHome ? awayTeam : homeTeam).name}</th><td className="px-3">{line(theirs, "ct")}</td><td className="px-3">{line(theirs, "t")}</td></tr>
                                        </tbody>
                                    </table>
                                )
                            })()}

                            <div className="mt-6 grid grid-cols-2 gap-4">
                                <button
                                    type="button"
                                    onClick={() => handleSideSelection(currentTurn.team as "home" | "away", showSideSelection, "CT")}
                                    className="flex flex-col items-center gap-3 rounded-lg border border-line bg-raised p-6 transition-colors duration-150 hover:border-side-ct hover:bg-hover"
                                >
                                    <span className="font-display text-5xl font-bold leading-none text-side-ct">CT</span>
                                    <SideEmblem side="CT" className="h-16 w-16" />
                                    <span>
                                        <span className="block text-base font-semibold text-ink-1">{t("veto.ct")}</span>
                                        <span className="block text-xs text-ink-3">{t("veto.startDefence")}</span>
                                    </span>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => handleSideSelection(currentTurn.team as "home" | "away", showSideSelection, "T")}
                                    className="flex flex-col items-center gap-3 rounded-lg border border-line bg-raised p-6 transition-colors duration-150 hover:border-side-t hover:bg-hover"
                                >
                                    <span className="font-display text-5xl font-bold leading-none text-side-t">T</span>
                                    <SideEmblem side="T" className="h-16 w-16" />
                                    <span>
                                        <span className="block text-base font-semibold text-ink-1">{t("veto.t")}</span>
                                        <span className="block text-xs text-ink-3">{t("veto.startAttack")}</span>
                                    </span>
                                </button>
                            </div>
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    )
}
