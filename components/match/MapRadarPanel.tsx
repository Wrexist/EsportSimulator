"use client"
import { Trans } from "@/lib/trans"
import { t } from "@/lib/i18n"

import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react"
import { MapId } from "@/types"
import type { MatchEvent } from "@/types/match"
import { cn } from "@/lib/utils"
import { Map, ChevronUp, Minus, Plus, Maximize2 } from "lucide-react"
import { motion, AnimatePresence } from "framer-motion"
import type { RadarPlayerDot, RadarBombState, RadarKillLine, RadarSmoke, Point, RadarScriptPlayerInfo, RadarArt } from "@/lib/radar-types"
import type { Floor, RoundMap, RoundScript } from "@/engine/match/round-script-types"
import { useAppReducedMotion } from "@/lib/reduced-motion"
import { createRadarScene, prepareRadarScript, sampleRadarScene, sceneAliveCounts, sceneFromSnapshot, type PreparedRadarScript, type RadarScene } from "@/lib/radar-scene"
import { createRadarClock, clockSetPlayback, clockSetTick } from "@/lib/radar-clock"
import type { LiveTimeSource } from "@/lib/live-clock"
import { FREEZE_LABEL_SECONDS } from "@/lib/live-match-pacing"
import { radarArtFor } from "@/lib/radar-art"
import { reviewRound, reviewScript, reviewableRounds, type RadarReviewSource } from "@/lib/radar-review"
import { clampReviewTime, scrubberClock, scrubberSpan } from "@/lib/radar-scrubber"
import type { RadarSite } from "@/lib/radar-draw"
import { roundMapBounds } from "@/lib/radar-view"
import { RadarCanvas, createRadarFeed, feedLiveTime, type RadarCanvasHandle, type RadarFeed } from "./RadarCanvas"
import { RadarScrubber } from "./RadarScrubber"
import { MomentCallout, type MomentCalloutData } from "./live/MomentCallout"

export type { RadarScriptPlayerInfo } from "@/lib/radar-types"
export type { RadarReviewSource } from "@/lib/radar-review"

interface MapRadarPanelProps {
    currentMapId: MapId
    mapName: string
    /** Snapshot mode: player dots of the current tick. */
    radarDots?: RadarPlayerDot[]
    /** Snapshot one playback tick ahead; dots glide toward it while animating. */
    nextRadarDots?: RadarPlayerDot[]
    /** Wall-clock length of one `currentTime` tick (dots glide between ticks) when no `clock` is given. */
    tickDurationMs?: number
    isAnimating?: boolean
    /**
     * Continuous round clock (the live match): the radar samples it on every
     * animation frame, at any pacing speed. Without it the radar glides
     * between `currentTime` ticks over `tickDurationMs`. Reduced motion steps
     * once per round second (and at `currentTime`) instead of gliding.
     */
    clock?: LiveTimeSource | null
    bombState?: RadarBombState
    currentTime?: number
    killLines?: RadarKillLine[]
    sitePositions?: { a: Point; b: Point }
    smokes?: RadarSmoke[]
    /** Art override (physical replay); otherwise the baked radar art / fallback images. */
    referenceImages?: { primary: string; secondary?: string }
    positionSource?: 'estimated' | 'physical-replay'
    /**
     * Grow the radar to the panel's available height (the parent must give
     * the panel a definite height). Otherwise the radar is as wide as the panel.
     */
    fillHeight?: boolean
    /** The shown round is decided: no clutch banner, phase reads "ROUND OVER". */
    roundOver?: boolean
    /**
     * Round script of the shown round. When set (and `currentTime` ≥ 0) the
     * radar draws the script — players sampled every frame, deaths, shot
     * tracers, grenades and the bomb — instead of the snapshot props above.
     */
    script?: RoundScript | null
    /** Round map of the script: site letters and plant areas come from its bombsites. */
    roundMap?: RoundMap | null
    /** Names (and optional weapon / kit) by player id, for script mode. */
    players?: Readonly<Record<string, RadarScriptPlayerInfo>>
    /**
     * Optional: the recorded rounds of this map and the series context. Gives
     * HP (from the round's KILL damage) and weapons for the live round, and
     * lets the scrubber review earlier rounds of the map. Without it only the
     * live round can be reviewed and HP comes from `roundEvents`.
     */
    review?: RadarReviewSource | null
    /** Optional: the live round's events (HP from KILL damage) when `review` is not given. */
    roundEvents?: readonly MatchEvent[]
    /**
     * Content laid over the bottom of the radar view (e.g. the live buy
     * decision): it sits above the round scrubber and footer and never covers
     * them, and scrolls when taller than the view. Shown in the panel's flow
     * when the radar is collapsed. Pass null when there is nothing to show
     * (the slot then leaves the DOM, fading out).
     */
    overlay?: ReactNode
    /**
     * Lay the overlay over the top of the view instead on a window under
     * 720 px high, so a card taller than what is left of the radar starts
     * inside the first screen (the live decision card, MATCHDAY-09).
     */
    overlayTopWhenShort?: boolean
    /**
     * Multi-kill callout of the live round: shown at the top of the radar in
     * one stack with the clutch tag, so the two never overlap (MATCHDAY-05).
     */
    moment?: MomentCalloutData | null
}

type ReviewUi = { active: boolean; round: number | null; playing: boolean }
const NO_REVIEW: ReviewUi = { active: false, round: null, playing: false }

function MapRadarPanelComponent({
    currentMapId, mapName, radarDots, nextRadarDots, tickDurationMs = 1000, isAnimating = false, bombState, currentTime,
    killLines, sitePositions, smokes, referenceImages, positionSource = 'estimated', fillHeight = false, roundOver = false,
    script, roundMap, players, review, roundEvents, clock, overlay, overlayTopWhenShort = false, moment,
}: MapRadarPanelProps) {
    const panelId = useId().replace(/:/g, "")
    const [isExpanded, setIsExpanded] = useState(true)
    const [showNames, setShowNames] = useState(true)
    const [floorMode, setFloorMode] = useState<"auto" | Floor>("auto")
    const [shownFloor, setShownFloor] = useState<Floor>("upper")
    const [zoom, setZoom] = useState(1)
    const [canZoomIn, setCanZoomIn] = useState(true)
    const [reviewUi, setReviewUi] = useState<ReviewUi>(NO_REVIEW)
    const [reviewSecond, setReviewSecond] = useState(0)
    const staticEffects = useAppReducedMotion()
    const canvasRef = useRef<RadarCanvasHandle>(null)

    const art: RadarArt | undefined = useMemo(() => referenceImages
        ? { upper: referenceImages.primary, ...(referenceImages.secondary ? { lower: referenceImages.secondary } : {}) }
        : radarArtFor(currentMapId), [referenceImages, currentMapId])
    const isDualLevel = !!art?.lower

    // Script mode: the live match hands over the round script and the clock.
    const tick = currentTime != null && Number.isFinite(currentTime) ? currentTime : 0
    const activeScript = script && currentTime != null && currentTime >= 0 ? script : null

    // The live round's recorded result (events and grenade hits → HP, loadouts → weapons / kits).
    const liveRecord = activeScript ? reviewRound(review, activeScript.round) : undefined
    const events = liveRecord?.events ?? roundEvents
    const economy = liveRecord?.playerEconomy
    const livePrep: PreparedRadarScript | null = useMemo(
        () => (activeScript ? prepareRadarScript(activeScript, { events, economy, players, round: liveRecord }) : null),
        [activeScript, events, economy, players, liveRecord],
    )

    // Review: the live round, or an earlier round rebuilt on demand.
    const reviewPrep: PreparedRadarScript | null = useMemo(() => {
        if (!reviewUi.active || reviewUi.round === null) return null
        if (activeScript && reviewUi.round === activeScript.round) return livePrep
        if (!review) return null
        const s = reviewScript(review, currentMapId, reviewUi.round)
        if (!s) return null
        const rec = reviewRound(review, reviewUi.round)
        return prepareRadarScript(s, { events: rec?.events, economy: rec?.playerEconomy, players, round: rec })
    }, [reviewUi.active, reviewUi.round, activeScript, livePrep, review, currentMapId, players])
    const reviewingLive = reviewUi.active && !!activeScript && reviewUi.round === activeScript.round
    const earlierRounds = useMemo(
        () => reviewableRounds(review).filter(r => !activeScript || r < activeScript.round),
        [review, activeScript],
    )
    // A round that cannot be rebuilt (or a finished live round without history) ends the review.
    useEffect(() => {
        if (reviewUi.active && !reviewPrep) setReviewUi(NO_REVIEW)
    }, [reviewUi.active, reviewPrep])

    // ─── Feed for the canvas (mutated, never React state per frame) ────────
    const [feedRef] = useState<{ current: RadarFeed }>(() => ({ current: createRadarFeed(createRadarClock(tick, 0)) }))
    const feed = feedRef.current

    useEffect(() => {
        clockSetTick(feed.clock, tick, performance.now())
        feed.version++
    }, [feed, tick])
    // Reduced motion: dots step once per game tick instead of gliding between ticks.
    const animate = isAnimating && !staticEffects
    useEffect(() => {
        clockSetPlayback(feed.clock, animate && !clock, tickDurationMs, performance.now())
    }, [feed, animate, tickDurationMs, clock])
    // The live clock drives the radar directly; reduced motion steps it once
    // per round second (and at the screen's reveal time, the tick above).
    useEffect(() => {
        feed.source = clock ?? null
        feed.stepped = staticEffects
        feed.version++
    }, [feed, clock, staticEffects])
    // Round over: shot tracers, death bursts and grenade pops finish fading
    // instead of freezing on the last frame.
    useEffect(() => {
        feed.settledAt = roundOver ? performance.now() : -1
        feed.version++
    }, [feed, roundOver])
    useEffect(() => {
        feed.prep = livePrep
        feed.snapshot = livePrep ? null : radarDots || killLines || smokes || bombState
            ? { dots: radarDots, nextDots: nextRadarDots, killLines, smokes, bomb: bombState }
            : null
        feed.version++
    }, [feed, livePrep, radarDots, nextRadarDots, killLines, smokes, bombState])
    useEffect(() => {
        const r = feed.review
        r.active = reviewUi.active && !!reviewPrep
        r.prep = reviewPrep
        r.live = reviewingLive
        r.playing = reviewUi.playing
        r.lastMs = performance.now()
        feed.version++
    }, [feed, reviewUi, reviewPrep, reviewingLive])

    // A new map starts on "auto", live, unzoomed.
    useEffect(() => {
        setFloorMode("auto")
        setReviewUi(NO_REVIEW)
        canvasRef.current?.resetView()
    }, [currentMapId])

    // ─── Header / footer state at the shown time (per tick, not per frame) ──
    const shownT = reviewUi.active && reviewPrep ? reviewSecond : tick
    const headerScene: RadarScene | null = useMemo(() => {
        const s = createRadarScene()
        if (reviewUi.active && reviewPrep) return sampleRadarScene(reviewPrep, shownT, s)
        if (livePrep) return sampleRadarScene(livePrep, tick, s)
        if (radarDots || bombState) return sceneFromSnapshot({ t: tick, dots: radarDots, bomb: bombState }, s)
        return null
    }, [reviewUi.active, reviewPrep, shownT, livePrep, tick, radarDots, bombState])
    const alive = headerScene ? sceneAliveCounts(headerScene) : { CT: 0, T: 0 }
    const ctAlive = alive.CT
    const tAlive = alive.T
    // No round loaded yet (map start, a freeze time after the buy): the radar
    // says freeze time like the scorebug, not the end of a round it never
    // showed, and no "0 / 0 at round end" (NEWPLAYER-20).
    const preRound = !reviewUi.active && !activeScript && !headerScene
    const shownOver = reviewUi.active ? !reviewingLive || roundOver : roundOver && !preRound

    // Clutch detection (live rounds only: after the round ends it would
    // label the end-of-round survivors, e.g. "1v4" after a bomb win).
    const clutchText = !shownOver && !reviewUi.active
        ? ctAlive === 1 && tAlive >= 2 ? t("radar.clutch", { n: tAlive }) : tAlive === 1 && ctAlive >= 2 ? t("radar.clutch", { n: ctAlive }) : null
        : null
    const clutchSide = ctAlive === 1 && tAlive >= 2 ? "ct" : "t"

    const roundPhase = (() => {
        const bomb = headerScene?.bomb
        if (bomb && bomb.phase !== "none") {
            const site = bomb.site ? ` ${bomb.site}` : ""
            if (bomb.phase === "defused") return { label: t("radar.defused"), color: "#5AA9FF" }
            if (bomb.phase === "exploded") return { label: t("radar.exploded"), color: "#FF8A3D" }
            if (shownOver && !reviewUi.active) return { label: t("radar.roundOver"), color: "#AEB6C2" }
            if (bomb.phase === "defusing") return { label: `${t("radar.defusing")}${site}`, color: "#5AA9FF" }
            if (bomb.phase === "planted") return { label: `${t("radar.planted")}${site}`, color: "#FF5468" }
        }
        if (preRound && roundOver) return { label: t("radar.freeze"), color: "#5AA9FF" }
        if (shownOver && !reviewUi.active) return { label: t("radar.roundOver"), color: "#AEB6C2" }
        if (positionSource === 'physical-replay') return { label: "REPLAY", color: "#AEB6C2" }
        if (!reviewUi.active && currentTime != null && currentTime < FREEZE_LABEL_SECONDS) return { label: t("radar.freeze"), color: "#5AA9FF" }
        // Live play needs no chip: the control bar and the scrubber already say LIVE.
        return null
    })()

    // Bombsites: the round map's (plant area + letter), else the caller's positions.
    const sites: RadarSite[] = useMemo(() => {
        if (roundMap) {
            return (["A", "B"] as const).map(id => {
                const site = roundMap.sites[id]
                return { id, x: site.center.x, y: site.center.y, floor: site.center.floor, polygon: site.polygon }
            })
        }
        const ok = (p: Point | undefined) => !!p && Number.isFinite(p.x) && Number.isFinite(p.y)
        if (sitePositions && ok(sitePositions.a) && ok(sitePositions.b)) {
            return [{ id: "A", x: sitePositions.a.x, y: sitePositions.a.y }, { id: "B", x: sitePositions.b.x, y: sitePositions.b.y }]
        }
        return []
    }, [roundMap, sitePositions])

    const contentBounds = useMemo(() => roundMapBounds(roundMap), [roundMap])

    // ─── Review actions ────────────────────────────────────────────────────
    const frameListener = useRef<((t: number, liveT: number) => void) | null>(null)
    const registerFrame = useCallback((fn: ((t: number, liveT: number) => void) | null) => { frameListener.current = fn }, [])
    const lastReviewSecond = useRef(-1)
    const onFrame = useCallback((t: number, liveT: number) => {
        frameListener.current?.(t, liveT)
        if (feed.review.active) {
            const sec = Math.floor(t)
            if (sec !== lastReviewSecond.current) { lastReviewSecond.current = sec; setReviewSecond(sec) }
        }
    }, [feed])

    const onScrub = useCallback((t: number) => {
        // Scrubbing the live round does not touch the match clock; it is limited to what has happened.
        const round = reviewUi.active ? reviewUi.round : activeScript?.round ?? null
        const live = !!activeScript && round === activeScript.round
        const prep = live ? livePrep : reviewPrep
        if (!prep || round === null) return
        const liveT = Math.max(0, feedLiveTime(feed))
        // A decided live round is fully known: the whole round can be scrubbed.
        const limited = live && !roundOver
        feed.review.t = clampReviewTime(t, scrubberSpan(prep, limited ? liveT : undefined), limited ? liveT : undefined)
        feed.review.active = true
        feed.review.prep = prep
        feed.review.live = live
        feed.review.playing = false
        feed.version++
        if (!reviewUi.active || reviewUi.playing || reviewUi.round !== round) setReviewUi({ active: true, round, playing: false })
    }, [reviewUi, activeScript, livePrep, reviewPrep, feed, roundOver])
    const onSelectRound = useCallback((round: number | null) => {
        if (round === null) { setReviewUi(NO_REVIEW); return }
        feed.review.t = 0
        lastReviewSecond.current = -1
        setReviewUi({ active: true, round, playing: true })
    }, [feed])
    const onTogglePlay = useCallback(() => {
        if (!reviewUi.active) {
            // Replay the live round from its start; it returns to live when it catches up.
            if (!activeScript) return
            feed.review.t = 0
            lastReviewSecond.current = -1
            setReviewUi({ active: true, round: activeScript.round, playing: true })
            return
        }
        if (!reviewUi.playing && reviewPrep && !reviewingLive && feed.review.t >= reviewPrep.endTime - 0.05) feed.review.t = 0
        setReviewUi(r => ({ ...r, playing: !r.playing }))
    }, [reviewUi, reviewPrep, reviewingLive, activeScript, feed])
    const onBackToLive = useCallback(() => setReviewUi(NO_REVIEW), [])
    const onReviewEnd = useCallback((caughtUp: boolean) => {
        if (caughtUp) setReviewUi(NO_REVIEW)
        else setReviewUi(r => ({ ...r, playing: false }))
    }, [])

    const onFloorChange = useCallback((f: Floor) => setShownFloor(f), [])
    const onZoomChange = useCallback((z: number, canIn: boolean) => { setZoom(z); setCanZoomIn(canIn) }, [])

    if (!art) return null

    const scrubberRound = reviewUi.active ? reviewUi.round : activeScript?.round ?? null
    const scrubberPrep = reviewUi.active ? reviewPrep : livePrep
    const source = activeScript ? "round-script" : radarDots ? "snapshot" : undefined
    // Footer note (MATCHDAY-05): the floor on a two-level map, and "Estimated
    // positions" when there is no round script; nothing for the normal case.
    const floorLabel = isDualLevel ? (shownFloor === "upper" ? t("radar.upperFloor") : t("radar.lowerFloor")) : null
    const sourceLabel = activeScript || positionSource === 'physical-replay' ? null : t("radar.estimated")
    const footerNote = [sourceLabel, floorLabel].filter(Boolean).join(" · ")
    const ariaLabel = `${t("radar.aria", { map: mapName })}${headerScene ? `: ${t("radar.ariaAlive", { ct: ctAlive, t: tAlive })}` : ""}${roundPhase ? `, ${roundPhase.label.toLowerCase()}` : reviewUi.active ? "" : `, ${t("radar.ariaLive")}`}`

    return (
        <div className={cn("map-radar-panel overflow-hidden rounded-lg border border-line bg-panel", fillHeight && "flex h-full min-h-0 flex-col")}>
            {/* One compact header row: title, round phase, then view controls. */}
            <div className="radar-panel-header flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-3 py-1.5">
                <button type="button" onClick={() => setIsExpanded(!isExpanded)} aria-label={t("radar.aria", { map: mapName })} aria-expanded={isExpanded} aria-controls={panelId}
                    className="flex min-h-8 items-center gap-2 text-left text-sm font-semibold text-ink-1">
                    <Map size={16} className="text-ink-3" />
                    <span><Trans k="radar.title" params={{ map: mapName }} tags={{ b: v => <span className="font-normal text-ink-3">{v}</span> }} /></span>
                    <ChevronUp size={14} className={cn("text-ink-3 transition-transform", !isExpanded && "rotate-180")} />
                </button>
                {isExpanded && reviewUi.active && <span className="rounded-sm bg-gold/15 px-1.5 py-0.5 text-[11px] font-bold tracking-[0.06em] text-gold">{t("radar.review")} · R{scrubberRound ?? "–"} {scrubberClock(reviewPrep, shownT)}</span>}
                {isExpanded && roundPhase && <span className="rounded-sm px-1.5 py-0.5 text-[11px] font-bold tracking-[0.06em]" style={{ backgroundColor: `${roundPhase.color}20`, color: roundPhase.color }}>{roundPhase.label}</span>}
                {isExpanded && <div className="ml-auto flex flex-wrap items-center gap-2">
                    {isDualLevel && <div role="group" aria-label={t("radar.floor")} className="flex items-center gap-1">
                        {(["auto", "upper", "lower"] as const).map(level => <button key={level} type="button"
                            onClick={() => setFloorMode(level)}
                            aria-pressed={floorMode === level}
                            className={cn("min-h-7 rounded px-2 text-xs", floorMode === level ? "bg-hover text-ink-1" : "text-ink-3 hover:text-ink-1")}>
                            {t(`radar.level.${level}`)}
                        </button>)}
                    </div>}
                    <button type="button" aria-pressed={showNames} onClick={() => setShowNames(value => !value)} className="min-h-7 rounded px-2 text-xs text-ink-2 hover:bg-hover hover:text-ink-1">{showNames ? t("radar.namesOn") : t("radar.namesOff")}</button>
                    <div role="group" aria-label={t("radar.zoom")} className="flex items-center gap-1 text-xs text-ink-2">
                        <button type="button" aria-label={t("radar.zoomOut")} disabled={zoom <= 1.001} onClick={() => canvasRef.current?.zoomBy(1 / 1.5)} className="rounded p-1.5 hover:bg-hover disabled:opacity-40"><Minus size={14} /></button>
                        <span className="w-9 text-center tabular-nums">{Math.round(zoom * 100)}%</span>
                        <button type="button" aria-label={t("radar.zoomIn")} disabled={!canZoomIn} onClick={() => canvasRef.current?.zoomBy(1.5)} className="rounded p-1.5 hover:bg-hover disabled:opacity-40"><Plus size={14} /></button>
                        <button type="button" aria-label={t("radar.reset")} title={t("radar.resetTitle")} disabled={zoom <= 1.001} onClick={() => canvasRef.current?.resetView()} className="rounded p-1.5 hover:bg-hover disabled:opacity-40"><Maximize2 size={13} /></button>
                    </div>
                </div>}
            </div>

            {!isExpanded && overlay != null && <div className="radar-overlay-slot p-3">{overlay}</div>}
            <AnimatePresence initial={false}>
                {isExpanded && (
                    <motion.div
                        id={panelId}
                        initial={false}
                        animate={{ height: "auto", opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ type: "spring", damping: 25, stiffness: 300 }}
                        className={cn("overflow-hidden", fillHeight && "flex min-h-0 flex-1 flex-col")}
                    >
                        {/* The radar view: the canvas frame plus the overlay slot laid over its bottom. */}
                        <div className={cn("radar-view relative", fillHeight && "flex min-h-0 flex-1 flex-col")}>
                        {/* fillHeight: the frame is the largest square that fits (container query units). */}
                        <div className={cn("flex justify-center px-3 py-2", fillHeight && "min-h-0 flex-1 items-center")} style={fillHeight ? { containerType: "size" } : undefined}>
                            <div className={cn("radar-canvas-frame relative mx-auto aspect-square", !fillHeight && "w-full")}
                                style={fillHeight ? { width: "min(100cqw, 100cqh)", height: "min(100cqw, 100cqh)" } : undefined}
                                data-radar-source={source}>
                                <RadarCanvas
                                    ref={canvasRef}
                                    feed={feedRef}
                                    art={art}
                                    sites={sites}
                                    contentBounds={contentBounds}
                                    dualLevel={isDualLevel}
                                    floorMode={floorMode}
                                    showNames={showNames}
                                    reducedMotion={staticEffects}
                                    ariaLabel={ariaLabel}
                                    onFloorChange={onFloorChange}
                                    onZoomChange={onZoomChange}
                                    onFrame={onFrame}
                                    onReviewEnd={onReviewEnd}
                                />
                                {/* Top of the radar: clutch tag, then the multi-kill callout under it (one stack, never on top of each other). */}
                                <div className="pointer-events-none absolute inset-x-0 top-3 z-20 flex flex-col items-center gap-1.5">
                                    {clutchText && (
                                        <div className={cn("rounded bg-ink/80 px-3 py-1 font-display text-lg font-bold tracking-[0.06em]", clutchSide === "ct" ? "text-side-ct" : "text-side-t")}>
                                            {clutchText}
                                        </div>
                                    )}
                                    <MomentCallout callout={moment ?? null} />
                                </div>
                            </div>
                        </div>
                        {/* Mounted only while there is something to show: an empty
                            scroller over the canvas costs layerization every frame. */}
                        <AnimatePresence>
                            {overlay != null && (
                                <motion.div
                                    key="radar-overlay"
                                    initial={false}
                                    exit={staticEffects ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, y: 10, transition: { duration: 0.16, ease: "easeOut" } }}
                                    className={cn("radar-overlay-slot pointer-events-none absolute inset-x-3 bottom-2 top-2 z-20 flex flex-col justify-end", overlayTopWhenShort && "[@media(max-height:719px)]:justify-start")}
                                >
                                    <div className="pointer-events-auto max-h-full min-h-0 overflow-y-auto overscroll-contain rounded-lg">{overlay}</div>
                                </motion.div>
                            )}
                        </AnimatePresence>
                        </div>
                        {livePrep && (
                            <RadarScrubber
                                prep={scrubberPrep}
                                isLiveRound={(!reviewUi.active || reviewingLive) && !roundOver}
                                liveTick={Math.max(0, tick)}
                                roundNumber={scrubberRound}
                                liveRoundNumber={activeScript?.round ?? null}
                                earlierRounds={earlierRounds}
                                reviewActive={reviewUi.active}
                                playing={reviewUi.playing}
                                registerFrame={registerFrame}
                                onScrub={onScrub}
                                onSelectRound={onSelectRound}
                                onTogglePlay={onTogglePlay}
                                onBackToLive={onBackToLive}
                            />
                        )}
                        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-line px-3 py-2 text-xs text-ink-3">
                            {preRound ? <span /> : (
                                <span className="flex items-center gap-3" title={activeScript ? t("radar.scriptTitle") : undefined}><span className="font-semibold text-side-ct"><span aria-hidden="true">● </span>CT {ctAlive}</span><span className="font-semibold text-side-t"><span aria-hidden="true">◆ </span>T {tAlive}</span><span>{shownOver ? t("radar.atRoundEnd") : t("radar.alive")}</span></span>
                            )}
                            {footerNote && <span title={sourceLabel ? t("radar.estimatedTitle") : undefined}>{footerNote}</span>}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    )
}

// The live page builds `moment` on each render; the same moment (id) is not a change.
export const MapRadarPanel = memo(MapRadarPanelComponent, (prev, next) => {
    for (const key of new Set([...Object.keys(prev), ...Object.keys(next)]) as Set<keyof MapRadarPanelProps>) {
        if (key === "moment" ? prev.moment?.id !== next.moment?.id : !Object.is(prev[key], next[key])) return false
    }
    return true
})
