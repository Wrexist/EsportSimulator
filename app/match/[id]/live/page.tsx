"use client"

import { useParams, useRouter } from "next/navigation"
import { useGameStore } from "@/store/game-store"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { ErrorBoundary } from "@/components/ui/error-boundary"
import { MatchCrashCard } from "@/components/match/MatchCrashCard"
import { MatchNotFound } from "@/components/match/MatchNotFound"
import { LoadingState } from "@/components/ui/loading"
import { useLiveMatch } from "@/hooks/useLiveMatch"
import { LiveMatchScoreboard, type ScorebugRound } from "@/components/match/LiveMatchScoreboard"
import { LiveMatchControlBar } from "@/components/match/LiveMatchControlBar"
import { MapRadarPanel } from "@/components/match/MapRadarPanel"
import { DerbyBanner } from "@/components/match/DerbyBanner"
import { TacticalLoadoutEditor } from "@/components/match/TacticalLoadoutEditor"
import { LiveRosterCard, type RosterCardRowProps } from "@/components/match/live/LiveRosterCard"
import { LiveFeedPanel } from "@/components/match/live/LiveFeed"
import { RoundsPanel } from "@/components/match/live/RoundsPanel"
import { DecisionCard } from "@/components/match/live/DecisionCard"
import { RoundEndBanner } from "@/components/match/live/RoundEndBanner"
import type { MomentCalloutData } from "@/components/match/live/MomentCallout"
import { IntermissionCard, type HalfStat, type MapBreakInfo } from "@/components/match/live/IntermissionCard"
import { mapBreakBeat } from "@/lib/map-break-beat"
import { CoachCallBanner, CoachCallBar } from "@/components/match/live/CoachCallBar"
import { holdSiteCheck, roundDecidedAt, roundTIds } from "@/engine/match/coach-calls"
import { motion, AnimatePresence } from "framer-motion"
import { CustomTactics, LivePlayerState, MapId, Team } from "@/types"
import { liveRoundMap } from "@/lib/live-round-script"
import { roundBombTimes } from "@/lib/live-clock"
import { MAP_NAMES } from "@/data/map-pool"
import { AUTO_CONFIRM_MS, FAST_FORWARD_LEAD, inMoment } from "@/lib/live-match-pacing"
import { adrOf, samplePlayer, tallyMatchDamage } from "@/lib/live-match-roster"
import { previewDecision } from "@/lib/live-match-decision"
import type { ManagerStrategy } from "@/engine/match/legacy-series"
import { MatchIntro } from "@/components/match/MatchIntro"
import { REGROUP_MIN_LOSS_STREAK } from "@/engine/match/manager-controls"
import { MatchEndBeat } from "@/components/match/MatchEndBeat"
import { competitionOf } from "@/lib/match-framing"
import { headToHeadOf, introContextLine } from "@/lib/match-intro"
import { FirstVisitTip, SCREEN_TIPS } from "@/components/ui/FirstVisitTip"
import { ProGoalStrip, useProGoal } from "@/components/pro/ProMatchGoal"
import { t, tRef } from "@/lib/i18n"
import { mirrorBeat, mirrorRounds, mirrorScore } from "@/lib/live-display-order"

declare global {
    interface Window { __liveCommits?: number }
}

export default function LiveMatchPage() {
    const params = useParams<{ id: string }>()
    const [endBeatDone, setEndBeatDone] = useState(false)
    const {
        gameState,
        simState,
        homeRoster,
        awayRoster,
        logs,
        matchData,
        isAutoTactics,
        setIsAutoTactics,
        isPlaying,
        togglePlayback,
        setIsPlaying,
        speed,
        setSpeed,
        isWaitingForStrategy,
        startNextRound,
        simulateRoundInstant,
        simulateMatchInstant,
        handleFinish,
        customTactics,
        updateCustomTactic,
        originalHomePlayers,
        originalAwayPlayers,
        currentRoundEvents,
        roundScript,
        roundTime,
        isBombPlanted,
        bombTime,
        timeoutsRemaining,
        timeoutActive,
        callTimeout,
        roundHomeIsCT,
        isPlayerHome,
        ownEconomy,
        ownIsCT,
        pacingMode,
        setPacingMode,
        keyRoundsOnly,
        setKeyRoundsOnly,
        liveClock,
        roundView,
        roundBeat,
        intermission,
        decisionHold,
        setDecisionHold,
        dialogHold,
        setDialogHold,
        shownLossLevels,
        finishedResult,
        introActive,
        endIntro,
        callCoach,
        coachCalls,
        coachRoundKey,
    } = useLiveMatch(params.id, { introKey: `intro:${params.id}` })
    const router = useRouter()
    // Dev builds count the page's commits on window.__liveCommits (perf tooling).
    useEffect(() => {
        if (process.env.NODE_ENV !== "production") window.__liveCommits = (window.__liveCommits ?? 0) + 1
    })
    // A loaded career without this fixture (stale link, already resolved):
    // the hook never initialises, so explain instead of spinning forever.
    const pro = useProGoal()
    const proId = pro?.playerId
    const matchMissing = useGameStore(state => state.teams.length > 0 && !state.scheduledMatches.some(m => m.id === params.id))
    // Already recorded (e.g. a reload on the end screen, MATCHDAY-03): show its result.
    const matchRecorded = useGameStore(state => state.completedMatches.some(m => m.id === params.id))
    const openRecordedResult = matchMissing && matchRecorded && !matchData.current
    useEffect(() => {
        if (openRecordedResult) router.replace(`/match/${params.id}/result`)
    }, [openRecordedResult, router, params.id])

    // Local UI State for Loadout Editor (UI Concern)
    const [isEditingLoadout, setIsEditingLoadout] = useState(false)
    const [editingSide, setEditingSide] = useState<"ct" | "t">("ct")
    const [editingStrategy, setEditingStrategy] = useState<keyof CustomTactics>("FULL")

    // Space = pause / resume mid-round, hold / release the auto call between
    // rounds. Text fields and open dialogs keep their own Space handling.
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key !== " " || e.repeat || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
            const target = e.target as HTMLElement | null
            const tag = target?.tagName
            if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) return
            if (target?.closest('[role="switch"], [role="slider"], [role="combobox"], [role="textbox"]')) return
            if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return
            e.preventDefault()
            // A focused button would also be clicked by Space on keyup.
            if (target && target !== document.body) target.blur()
            togglePlayback()
        }
        window.addEventListener("keydown", onKeyDown)
        return () => window.removeEventListener("keydown", onKeyDown)
    }, [togglePlayback])

    // Radar (hooks before the early return). The round on screen is described
    // by its round script, built once per round by useLiveMatch; the radar
    // samples it on every animation frame at the hook's continuous clock, so
    // the page only hands over the script and the clock (and re-renders only
    // when the feed, roster or scorebug change).
    const currentMapId = matchData.current?.result.maps[gameState.currentMapIndex]?.map || MapId.SANDSTONE
    const roundMap = useMemo(() => liveRoundMap(currentMapId) ?? null, [currentMapId])
    const radarScript = roundScript && roundScript.mapId === currentMapId && gameState.time >= 0 ? roundScript.script : null

    // Names, cash, and the round's weapon / kit (from the post-buy loadout;
    // the roster after a restore) by player id. Rebuilt only when one of those
    // changes, not on every roster update, so the memoized radar panel is not
    // re-rendered by unrelated roster changes.
    const gearOf = (p: LivePlayerState) => roundView?.gear[p.id] ?? { weapon: p.weapon, hasKit: p.hasKit }
    const radarPlayersKey = [...homeRoster, ...awayRoster].map(p => { const g = gearOf(p); return `${p.id}:${p.name}:${p.money}:${g.weapon}:${g.hasKit ? 1 : 0}` }).join("|")
    const radarPlayers = useMemo(
        () => Object.fromEntries([...homeRoster, ...awayRoster].map(p => { const g = gearOf(p); return [p.id, { name: p.name, money: p.money, weapon: g.weapon, hasKit: !!g.hasKit }] })),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [radarPlayersKey]
    )
    // Recorded rounds of the map on screen: HP / weapons for the live round and
    // the radar's own review scrubber for earlier rounds (it never shows the
    // round in flight beyond the playback clock).
    const reviewRounds = matchData.current?.result.maps[gameState.currentMapIndex]?.rounds
    const reviewCtx = matchData.current?.ctx
    const radarReview = useMemo(
        () => (reviewCtx && reviewRounds ? { ctx: reviewCtx, mapIndex: gameState.currentMapIndex, rounds: reviewRounds } : null),
        [reviewCtx, reviewRounds, gameState.currentMapIndex]
    )
    // The round shown on the radar has been decided (its ROUND_END was played
    // back): no live clutch banner over the end-of-round positions.
    const roundEndEvent = currentRoundEvents.current.find(e => e.type === "ROUND_END")
    const roundOver = gameState.status === "FINISHED" || isWaitingForStrategy
        || (roundEndEvent != null && gameState.time >= roundEndEvent.time)
    // The round in flight: the scorebug timer reads the live clock itself.
    const roundLive = !roundOver && gameState.time >= 0
    const { plantAt, bombEndAt } = roundBombTimes(currentRoundEvents.current)
    const scorebugClock = useMemo(
        () => (roundLive ? { source: liveClock, plantAt, bombEndAt } : null),
        [roundLive, liveClock, plantAt, bombEndAt]
    )

    const originalHomeMap = useMemo(() => new Map((originalHomePlayers || []).map(p => [p.id, p])), [originalHomePlayers])
    const originalAwayMap = useMemo(() => new Map((originalAwayPlayers || []).map(p => [p.id, p])), [originalAwayPlayers])
    const names = useMemo(
        () => Object.fromEntries([...(originalHomePlayers || []), ...(originalAwayPlayers || [])].map(p => [p.id, p.nickname || p.name])) as Record<string, string>,
        [originalHomePlayers, originalAwayPlayers]
    )

    // Revealed rounds of the map on screen (the in-flight round is recorded
    // before playback reaches its end, so only the first `revealed`).
    const resultMaps = matchData.current?.result.maps
    const shownMap = resultMaps?.[gameState.currentMapIndex]
    const revealed = gameState.homeScore + gameState.awayScore
    const homeTeamId = matchData.current?.homeTeam.id
    const shownRoundCount = shownMap?.rounds.length ?? 0
    const roundHistory: ScorebugRound[] = useMemo(() => {
        let home = 0, away = 0
        return (shownMap?.rounds ?? []).slice(0, revealed).map(r => {
            const winnerId = r.winningTeamId ?? (r.winner === "ct" ? r.ctTeam : r.tTeam)
            const winner = winnerId === homeTeamId ? "home" as const : "away" as const
            if (winner === "home") home++
            else away++
            return { round: r.roundNumber, winner, side: r.winner, winType: r.winType, homeBuy: r.buys?.home, awayBuy: r.buys?.away, homeScore: home, awayScore: away }
        })
        // The map's rounds array is appended to in place; its length is the change signal.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [shownMap, shownRoundCount, revealed, homeTeamId])
    // NEWPLAYER-07: the manager's club is shown on the left; "home" in what is
    // displayed below means the left-hand (own) side.
    const flip = !isPlayerHome
    const shownHistory = useMemo(() => (flip ? mirrorRounds(roundHistory) : roundHistory), [flip, roundHistory])

    // Damage over the revealed rounds of the match → ADR per player.
    const damageTally = useMemo(
        () => tallyMatchDamage(resultMaps ?? [], gameState.currentMapIndex, revealed),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [resultMaps, gameState.currentMapIndex, revealed, gameState.status]
    )

    // Between rounds: the managed team's buy decision, previewed with the
    // engine's own buy phase (exact per-player costs).
    const choosingStrategy = isWaitingForStrategy && !roundBeat && gameState.status === "IN_PROGRESS"
    const preview = useMemo(
        () => (choosingStrategy && matchData.current && simState ? previewDecision(matchData.current.ctx, simState, customTactics) : null),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [choosingStrategy, simState, customTactics]
    )

    const openLoadoutEditor = useCallback((strategy: ManagerStrategy) => {
        setEditingStrategy(strategy as keyof CustomTactics)
        setEditingSide(ownIsCT ? "ct" : "t")
        setIsEditingLoadout(true)
        setDecisionHold(true)
    }, [ownIsCT, setDecisionHold])
    const toggleHold = useCallback(() => setDecisionHold(h => !h), [setDecisionHold])
    const pickStrategy = useCallback((strategy: ManagerStrategy) => startNextRound(strategy), [startNextRound])

    // The buy decision sits in the radar's overlay slot, above its scrubber
    // (null while a round plays: the slot then is not in the DOM at all).
    // Built here (memoized) so the radar panel's memo holds between renders.
    const overtimeNote = intermission && (intermission.kind === "overtime" || intermission.kind === "overtime-switch")
        ? intermission.kind === "overtime" ? t("live.overtimeStart") : t("live.overtimeSwitch")
        : simState?.isOvertime ? t("live.overtime") : undefined
    // A regroup only helps on a losing streak (regroupEdge): without one the
    // timeout would be spent for nothing, so it waits (the card's hint says why).
    const ownLossStreak = simState ? (isPlayerHome ? simState.homeLossStreak : simState.awayLossStreak) ?? 0 : 0
    const timeoutDisabled = timeoutsRemaining <= 0 || timeoutActive || !isWaitingForStrategy || gameState.status !== "IN_PROGRESS"
        || ownLossStreak < REGROUP_MIN_LOSS_STREAK
    const decisionKey = `${gameState.currentMapIndex}-${preview?.round ?? 0}`
    const decisionOverlay = useMemo(() => (preview
        ? (
            <DecisionCard
                key={`decision-${decisionKey}`}
                preview={preview}
                names={names}
                onPick={pickStrategy}
                onEditLoadout={openLoadoutEditor}
                auto={{ on: isAutoTactics, hold: decisionHold || dialogHold, durationMs: AUTO_CONFIRM_MS, onToggleHold: toggleHold, key: `${decisionKey}-${decisionHold || dialogHold}` }}
                timeout={{ remaining: timeoutsRemaining, active: timeoutActive, disabled: timeoutDisabled, onCall: callTimeout }}
                overtimeNote={overtimeNote}
            />
        )
        : null
    ), [preview, decisionKey, names, pickStrategy, openLoadoutEditor, isAutoTactics, decisionHold, dialogHold, toggleHold, timeoutsRemaining, timeoutActive, timeoutDisabled, callTimeout, overtimeNote])
    const leaveToHub = useCallback(() => router.push(`/match/${params.id}/tactics`), [router, params.id])

    // Match intro (Phase 5.4a): once per match, before the first round of a
    // fresh start (useLiveMatch decides; a resumed match never shows it). Its
    // facts: competition, head-to-head from the recorded meetings, and one
    // true line of context.
    const introReady = introActive && !!matchData.current && !!simState && originalHomePlayers.length > 0
    const introData = useMemo(() => {
        if (!introReady || !matchData.current) return null
        const { homeTeam, awayTeam, match, canonicalMaps } = matchData.current
        const st = useGameStore.getState()
        const competition = competitionOf(match, st.tournaments, st.gameStartDate)
        const h2h = headToHeadOf(st.completedMatches, homeTeam.id, awayTeam.id)
        const context = introContextLine({ home: homeTeam, away: awayTeam, playerTeamId: st.playerTeamId, stage: match.stage, competitionName: competition.name, h2h })
        const shownH2h = st.playerTeamId === awayTeam.id ? headToHeadOf(st.completedMatches, awayTeam.id, homeTeam.id) : h2h
        return { competition, h2h: shownH2h, context, maps: canonicalMaps as string[] }
        // eslint-disable-next-line react-hooks/exhaustive-deps -- built once when the match is ready
    }, [introReady])
    // "Hold for retake" waits until a T is near a site (MATCHENGINE-05): read from the round on the radar.
    const holdCheck = useMemo(() => {
        const ctx = matchData.current?.ctx
        const round = roundScript ? matchData.current?.result.maps[roundScript.mapIndex]?.rounds.find(r => r.roundNumber === roundScript.roundNumber) : undefined
        return ctx && round && roundScript ? holdSiteCheck(round, roundScript.map, roundTIds(ctx, round)) : null
        // A coach call or a new round rebuilds the script; the recorded round changes with it.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [roundScript])
    const endBeat = useCallback(() => setEndBeatDone(true), [])
    // A dock dialog (match hub, skip match) stops everything behind it: the round
    // in flight, the auto call and the pistol / break starts. "Stay" and "Keep
    // watching" carry on as before (MATCHDAY-05, NEWPLAYER-09).
    const resumeAfterDialog = useRef(false)
    const holdForDialog = useCallback(() => {
        resumeAfterDialog.current = isPlaying && !isWaitingForStrategy
        setIsPlaying(false)
        setDialogHold(true)
    }, [isPlaying, isWaitingForStrategy, setIsPlaying, setDialogHold])
    const releaseDialog = useCallback(() => {
        setDialogHold(false)
        if (resumeAfterDialog.current) setIsPlaying(true)
        resumeAfterDialog.current = false
    }, [setDialogHold, setIsPlaying])
    const skipMatch = useCallback(() => {
        resumeAfterDialog.current = false
        setDialogHold(false)
        simulateMatchInstant()
    }, [setDialogHold, simulateMatchInstant])

    if (!matchData.current || !simState) {
        if (matchMissing && !matchRecorded) return <MatchNotFound />
        return <LoadingState message={t("live.loading")} size="lg" fullScreen />
    }

    const { homeTeam, awayTeam } = matchData.current
    const [leftTeam, rightTeam] = flip ? [awayTeam, homeTeam] : [homeTeam, awayTeam]
    const mapName = MAP_NAMES[currentMapId] || currentMapId || t("live.unknownMap")

    // Side colours follow the round being shown.
    const homeIsCT = roundHomeIsCT
    // Loadout editor always describes the managed team.
    const ownRoster = isPlayerHome ? homeRoster : awayRoster
    // R2: the managed team's side in the round on screen, and its call bar.
    const ownCT = isPlayerHome ? homeIsCT : !homeIsCT
    const coachBar = roundLive && gameState.status === "IN_PROGRESS" && !decisionOverlay && roundView != null && roundView.key === coachRoundKey
        ? <CoachCallBar ct={ownCT} calls={coachCalls} clock={liveClock} planted={isBombPlanted} roundEnd={liveClock.end} onCall={callCoach} siteUnderAttack={holdCheck} decidedAt={roundScript ? roundDecidedAt(roundScript.script) : undefined} />
        : null
    const ownOriginal = isPlayerHome ? originalHomeMap : originalAwayMap
    const ownBudget = Math.floor(Object.values(ownEconomy).reduce((s, p) => s + (p?.cash || 0), 0))

    // Live state of the round on screen: HP, deaths (with the killer) and
    // grenades from the round timeline at the playback clock.
    const inFlight = roundLive
    // The final board keeps the deciding round's end state (survivors, HP), as
    // the radar under it does, instead of a fresh "5 alive, 100 HP" (MATCHDAY-14).
    const finalBoard = gameState.status === "FINISHED"
    const timeline = (inFlight || finalBoard) && roundView && roundView.key === `${gameState.currentMapIndex}:${gameState.round}` ? roundView.timeline : null
    const sampleTime = finalBoard ? Number.MAX_SAFE_INTEGER : gameState.time
    const rows = (roster: LivePlayerState[], originals: Map<string, { portraitPath?: string }>, isCT: boolean, economy: Record<string, { utility?: string[] }> | undefined): RosterCardRowProps[] =>
        roster.slice(0, 5).map(p => {
            const s = timeline ? samplePlayer(timeline, p.id, sampleTime) : null
            const dead = p.isDead || !!s?.dead
            // Between rounds: what survivors carry into the next round.
            const nades = s ? s.nades : roundOver ? (economy?.[p.id]?.utility ?? []) : []
            return {
                id: p.id,
                name: p.name,
                portraitPath: originals.get(p.id)?.portraitPath,
                money: p.money,
                weapon: p.weapon || (isCT ? "usp" : "glock"),
                hp: dead ? 0 : s ? s.hp : 100,
                dead,
                killerName: dead && s?.killerId ? names[s.killerId] : undefined,
                killerWeapon: dead ? s?.killerWeapon : undefined,
                hasArmor: !dead && p.hasArmor,
                hasHelmet: !dead && p.hasHelmet,
                hasKit: !dead && isCT && p.hasKit,
                nades: dead ? "" : nades.join(","),
                kills: p.kills || 0,
                assists: p.assists || 0,
                deaths: p.deaths || 0,
                adr: adrOf(damageTally, p.id),
                hpEstimated: !!timeline?.estimatedHp,
                isPro: p.id === proId,
            }
        })
    const homeRows = rows(homeRoster, originalHomeMap, homeIsCT, simState.homeEconomy)
    const awayRows = rows(awayRoster, originalAwayMap, !homeIsCT, simState.awayEconomy)
    // C10: the pro's own line under his team's card.
    const proRow = pro ? (isPlayerHome ? homeRows : awayRows).find(r => r.isPro) : undefined
    const proFooter = pro ? <ProGoalStrip goal={proRow ? pro.goal : null} kills={proRow?.kills ?? 0} deaths={proRow?.deaths ?? 0} /> : undefined
    const teamCash = (list: RosterCardRowProps[]) => list.reduce((s, p) => s + (p.money || 0), 0)
    const aliveCount = (list: RosterCardRowProps[]) => list.filter(p => !p.dead).length

    // Multi-kill callout (3rd / 4th / 5th kill of a player this round).
    const multi = timeline && inFlight ? [...timeline.multiKills].reverse().find(k => k.t <= gameState.time) : undefined
    const homeIds = new Set(homeRoster.map(p => p.id))
    const callout: MomentCalloutData | null = multi && roundView
        ? { id: `${roundView.key}:${multi.playerId}:${multi.count}`, playerName: names[multi.playerId] ?? t("prep.player"), count: multi.count, side: homeIds.has(multi.playerId) === homeIsCT ? "CT" : "T" }
        : null

    const fastForward = pacingMode === "moments" && !!roundView && inFlight && !inMoment(roundView.pacing, gameState.time + FAST_FORWARD_LEAD)
    // Dock play button: mid-round it is playback; between rounds the auto call.
    const dockPlaying = isWaitingForStrategy ? (isAutoTactics && !decisionHold) : isPlaying

    const breakCard = !roundBeat && intermission && (intermission.kind === "halftime" || intermission.kind === "map-end") ? intermission : null
    // Over the map the card is about (the screen stays on a finished map until the next one starts, MATCHDAY-18).
    const breakStats: HalfStat[] = breakCard ? (() => {
        const count = (side: "home" | "away", types: string[]) => shownHistory.filter(r => r.winner === side && types.includes(r.winType ?? "")).length
        const pistols = shownHistory.filter(r => r.round === 1 || (breakCard.kind === "map-end" && r.round === 13))
        return [
            ...(pistols.length ? [{ label: t("live.stat.pistol"), home: pistols.filter(r => r.winner === "home").length, away: pistols.filter(r => r.winner === "away").length }] : []),
            { label: t("live.stat.eliminations"), home: count("home", ["ELIMINATION"]), away: count("away", ["ELIMINATION"]) },
            { label: t("live.stat.bomb"), home: count("home", ["BOMB_EXPLODED", "BOMB_DEFUSE"]), away: count("away", ["BOMB_EXPLODED", "BOMB_DEFUSE"]) },
            { label: t("live.stat.time"), home: count("home", ["TIME"]), away: count("away", ["TIME"]) },
        ]
    })() : []
    // First-hours beats: the map-end card adds the series score, the map MVP and the coach's line (lib/map-break-beat).
    const mapBreak: MapBreakInfo | undefined = breakCard?.kind === "map-end" ? (() => {
        const { homeTeam: h, awayTeam: a, canonicalMaps, result } = matchData.current!
        const playerTeamId = useGameStore.getState().playerTeamId
        const ownId = playerTeamId === h.id || playerTeamId === a.id ? playerTeamId : null
        const own = ownId === a.id ? gameState.awaySeriesScore : gameState.homeSeriesScore
        const opp = ownId === a.id ? gameState.homeSeriesScore : gameState.awaySeriesScore
        const nextMap = breakCard.nextMapId ? MAP_NAMES[breakCard.nextMapId as MapId] ?? breakCard.nextMapId : undefined
        const beat = mapBreakBeat(result.maps[breakCard.mapIndex], ownId, { own, opp, bestOf: canonicalMaps.length }, nextMap)
        return {
            series: flip ? { home: gameState.awaySeriesScore, away: gameState.homeSeriesScore } : { home: gameState.homeSeriesScore, away: gameState.awaySeriesScore },
            ...(beat.mvp ? { mvp: { name: names[beat.mvp.playerId] ?? t("prep.player"), kills: beat.mvp.kills, deaths: beat.mvp.deaths } } : {}),
            ...(beat.line ? { line: tRef(beat.line) } : {}),
        }
    })() : undefined
    const roundsPanel = <RoundsPanel rounds={shownHistory} mapName={mapName} ownKey="home" homeName={leftTeam.name} awayName={rightTeam.name} />
    const feedPanel = <LiveFeedPanel logs={logs} />

    return (
        // A crash in the live UI offers the match escape ("Simulate instead"), CROSSCUT-13.
        <ErrorBoundary section="Live Match" fallback={(error, reset) => <MatchCrashCard error={error} reset={reset} section="Live Match" />}>
        <div className="relative flex h-full min-h-0 select-none flex-col gap-2.5 bg-ink font-sans text-ink-1"
            role="main"
            aria-label={t("live.aria", { home: leftTeam?.name ?? "", away: rightTeam?.name ?? "" })}
        >
            {/* Every screen has an h1; here it is for screen readers only (CROSSCUT-11). */}
            <h1 className="sr-only">{t("prep.versus", { a: leftTeam?.name ?? "", b: rightTeam?.name ?? "" })}</h1>
            {/* Pre-match derby framing — only renders for HEATED/FIERCE rivalries. */}
            <DerbyBanner homeTeam={leftTeam} awayTeam={rightTeam} />

            {/* TeamSaveData (engine save shape) → Team (engine runtime
                shape). Structural overlap is total for the fields the
                scoreboard reads — cast documented in ARCHITECTURE.md
                "Known Type-System Debt". */}
            <LiveMatchScoreboard
                gameState={gameState}
                homeTeam={leftTeam as unknown as Team}
                awayTeam={rightTeam as unknown as Team}
                matchFormat={matchData.current.match.format}
                currentMapId={currentMapId}
                mapName={mapName}
                homeSeriesScore={flip ? gameState.awaySeriesScore : gameState.homeSeriesScore}
                awaySeriesScore={flip ? gameState.homeSeriesScore : gameState.awaySeriesScore}
                homeScore={flip ? gameState.awayScore : gameState.homeScore}
                awayScore={flip ? gameState.homeScore : gameState.awayScore}
                roundTime={roundTime}
                isBombPlanted={isBombPlanted}
                bombTime={bombTime}
                homeIsCT={flip ? !homeIsCT : homeIsCT}
                roundHistory={shownHistory}
                homeLossLevel={flip ? shownLossLevels.away : shownLossLevels.home}
                awayLossLevel={flip ? shownLossLevels.home : shownLossLevels.away}
                clock={scorebugClock}
                ownTeam="home"
                nextRound={isWaitingForStrategy && gameState.status === "IN_PROGRESS" && !roundBeat ? simState.currentRound : null}
                onBreak={!!breakCard}
            />

            <LiveMatchControlBar
                gameState={gameState}
                isAutoTactics={isAutoTactics}
                setIsAutoTactics={setIsAutoTactics}
                isPlaying={dockPlaying}
                onTogglePlayback={togglePlayback}
                isWaitingForStrategy={isWaitingForStrategy}
                betweenRounds={roundOver}
                speed={speed}
                setSpeed={setSpeed}
                pacingMode={pacingMode}
                setPacingMode={setPacingMode}
                keyRoundsOnly={keyRoundsOnly}
                setKeyRoundsOnly={setKeyRoundsOnly}
                fastForward={fastForward}
                onSimulateRound={simulateRoundInstant}
                onSimulateMatch={skipMatch}
                onLeave={gameState.status !== "FINISHED" ? leaveToHub : undefined}
                onDialogOpen={holdForDialog}
                onDialogCancel={releaseDialog}
                onFinish={gameState.status === "FINISHED" && (endBeatDone || !finishedResult) ? handleFinish : undefined}
            />

            {/* Rosters left/right, radar is the hero. */}
            <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(420px,min(1400px,calc(100dvh-196px),calc(100vw-720px)))_minmax(0,1fr)]">
                <div className="flex min-h-0 min-w-0 flex-col gap-3">
                    <LiveRosterCard teamName={leftTeam.name} isCT={flip ? !homeIsCT : homeIsCT} isOwn alive={aliveCount(flip ? awayRows : homeRows)} teamCash={teamCash(flip ? awayRows : homeRows)} players={flip ? awayRows : homeRows} footer={proFooter} seriesTotals={gameState.currentMapIndex > 0} />
                    {roundsPanel}
                </div>

                <div className="live-radar-stage relative min-h-[360px] min-w-0">
                    <MapRadarPanel
                        currentMapId={currentMapId}
                        mapName={mapName}
                        script={radarScript}
                        roundMap={roundMap}
                        players={radarPlayers}
                        review={radarReview}
                        clock={liveClock}
                        isAnimating={isPlaying}
                        currentTime={gameState.time}
                        roundOver={roundOver}
                        moment={callout}
                        // The final board's "Continue to results" is in the dock, always on screen (MATCHDAY-10).
                        overlay={gameState.status === "FINISHED" ? null : decisionOverlay ?? coachBar}
                        overlayTopWhenShort={!!decisionOverlay}
                        fillHeight
                    />
                    <CoachCallBanner call={coachCalls[coachCalls.length - 1] ?? null} ct={ownCT} />
                    {/* The first-visit tip floats over the top of the radar instead of pushing the
                        one-screen layout down (MATCHDAY-10). It steps aside while a decision, round-end
                        or break card is up, so it never covers one. */}
                    {!decisionOverlay && !roundBeat && !breakCard && (
                        <div className="pointer-events-none absolute inset-x-3 top-12 z-30 flex justify-center">
                            <FirstVisitTip tip={SCREEN_TIPS.live} className="pointer-events-auto w-full max-w-[560px] shadow-[0_12px_32px_rgba(0,0,0,0.45)]" />
                        </div>
                    )}
                    <AnimatePresence>
                        {/* The round that ends the match has the end beat instead (its own winner line and match MVP, MATCHDAY-04). */}
                        {roundBeat && gameState.status !== "FINISHED" && <RoundEndBanner key={roundBeat.id} beat={flip ? mirrorBeat(roundBeat) : roundBeat} homeName={leftTeam.name} awayName={rightTeam.name} names={names} />}
                    </AnimatePresence>
                    <AnimatePresence>
                        {breakCard && (
                            <IntermissionCard
                                key={`${breakCard.kind}-${breakCard.mapIndex}`}
                                intermission={flip ? mirrorScore(breakCard) : breakCard}
                                homeName={leftTeam.name}
                                awayName={rightTeam.name}
                                homeIsCT={flip ? !homeIsCT : homeIsCT}
                                mapName={MAP_NAMES[matchData.current.canonicalMaps[breakCard.mapIndex]] ?? mapName}
                                nextMapName={breakCard.nextMapId ? MAP_NAMES[breakCard.nextMapId as MapId] ?? breakCard.nextMapId : undefined}
                                stats={breakStats}
                                mapBreak={mapBreak}
                                onContinue={() => startNextRound("PISTOL")}
                            />
                        )}
                    </AnimatePresence>
                </div>

                <div className="flex min-h-0 min-w-0 flex-col gap-3">
                    <LiveRosterCard teamName={rightTeam.name} isCT={flip ? homeIsCT : !homeIsCT} alive={aliveCount(flip ? homeRows : awayRows)} teamCash={teamCash(flip ? homeRows : awayRows)} players={flip ? homeRows : awayRows} seriesTotals={gameState.currentMapIndex > 0} />
                    {feedPanel}
                </div>
            </div>

            {/* MODALS */}
            <AnimatePresence>
                {isEditingLoadout && (
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 0.15 }}
                        className="fixed inset-0 z-modal flex items-center justify-center bg-ink/85 p-4"
                    >
                        <TacticalLoadoutEditor
                            side={editingSide}
                            strategyId={editingStrategy}
                            config={customTactics[editingStrategy][editingSide]}
                            teamBudget={ownBudget}
                            playerCash={ownRoster.map(p => ownEconomy[p.id]?.cash ?? p.money ?? 0)}
                            playerIds={ownRoster.map(p => p.id)}
                            playerNames={ownRoster.map(p => p.name)}
                            playerImages={ownRoster.map(p => ownOriginal.get(p.id)?.portraitPath || "")}
                            playerRoles={ownRoster.map(p => String(ownOriginal.get(p.id)?.role ?? ""))}
                            onSave={(newConfig) => {
                                updateCustomTactic(editingStrategy, editingSide, newConfig)
                                setIsEditingLoadout(false)
                            }}
                            onClose={() => setIsEditingLoadout(false)}
                        />
                    </motion.div>
                )}
            </AnimatePresence>

            <AnimatePresence>
                {introReady && introData && (
                    <MatchIntro
                        key="intro"
                        matchId={params.id}
                        homeTeam={leftTeam}
                        awayTeam={rightTeam}
                        format={matchData.current.match.format}
                        competition={introData.competition}
                        maps={introData.maps}
                        homePlayers={flip ? originalAwayPlayers : originalHomePlayers}
                        awayPlayers={flip ? originalHomePlayers : originalAwayPlayers}
                        h2h={introData.h2h}
                        context={introData.context}
                        onDone={endIntro}
                    />
                )}
                {gameState.status === "FINISHED" && finishedResult && !endBeatDone && (
                    <MatchEndBeat
                        key="end-beat"
                        result={finishedResult}
                        format={matchData.current.match.format}
                        homeTeam={homeTeam}
                        awayTeam={awayTeam}
                        playerTeamId={isPlayerHome ? homeTeam.id : awayTeam.id}
                        players={[...originalHomePlayers, ...originalAwayPlayers]}
                        onDone={endBeat}
                    />
                )}
            </AnimatePresence>

        </div>
        </ErrorBoundary>
    )
}
