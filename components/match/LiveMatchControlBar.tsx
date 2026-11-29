import { t } from "@/lib/i18n"
import { memo } from "react"
import { Button } from "@/components/ui/button"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { ArrowLeft, Play, Pause, SkipForward as SkipForwardIcon, FastForward as FastForwardIcon, ChevronRight, ChevronsRight } from "lucide-react"
import { cn } from "@/lib/utils"
import { LIVE_SPEED_PRESETS } from "@/lib/live-match-builders"
import { PACING, PACING_MODES, pacingModeLabel, type PacingMode } from "@/lib/live-match-pacing"
import { LiveGameState } from "@/types"

interface LiveMatchControlBarProps {
    gameState: LiveGameState
    isAutoTactics: boolean
    setIsAutoTactics: (v: boolean) => void
    /** Playback is advancing (mid-round: playing; between rounds: auto call counting down). */
    isPlaying: boolean
    onTogglePlayback: () => void
    isWaitingForStrategy: boolean
    /** No round is being played back (decision, round-end beat, half-time break). */
    betweenRounds: boolean
    speed: number
    setSpeed: (speed: number) => void
    pacingMode: PacingMode
    setPacingMode: (mode: PacingMode) => void
    /** Play only pistols, map points, clutches and other key rounds; finish the rest at once. */
    keyRoundsOnly: boolean
    setKeyRoundsOnly: (on: boolean) => void
    /** Key moments: the quiet stretch is being fast-forwarded right now. */
    fastForward: boolean
    onSimulateRound: () => void
    onSimulateMatch: () => void
    /** Pause and go to the match hub (unset once the match is over). */
    onLeave?: () => void
    /** The match hub or skip match dialog opens: the match holds behind it (MATCHDAY-05, NEWPLAYER-09). */
    onDialogOpen?: () => void
    /** That dialog closed without confirming ("Stay", "Keep watching"): carry on as before. */
    onDialogCancel?: () => void
    /** The final board: "Continue to results" takes the skip buttons' place (the dock is always on screen, MATCHDAY-10). */
    onFinish?: () => void
}

const segment = (active: boolean) => cn(
    "h-7 rounded-[3px] px-2 text-xs font-semibold transition-colors duration-150",
    active ? "bg-hover text-ink-1 shadow-[inset_0_-2px_0_var(--gold)]" : "text-ink-3 hover:text-ink-1",
    "disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:text-ink-3",
)

/**
 * Command dock: one row under the scorebug with every playback control —
 * match hub, auto tactics, pause, speed, pacing mode, skip round / match.
 */
function LiveMatchControlBarComponent({
    gameState,
    isAutoTactics,
    setIsAutoTactics,
    isPlaying,
    onTogglePlayback,
    isWaitingForStrategy,
    betweenRounds,
    speed,
    setSpeed,
    pacingMode,
    setPacingMode,
    keyRoundsOnly,
    setKeyRoundsOnly,
    fastForward,
    onSimulateRound,
    onSimulateMatch,
    onLeave,
    onDialogOpen,
    onDialogCancel,
    onFinish,
}: LiveMatchControlBarProps) {
    const inProgress = gameState.status === "IN_PROGRESS"
    // Paused mid-round is the state the player must notice; between rounds
    // the decision card (or the break card) is the call to action instead.
    const pausedMidRound = inProgress && !isPlaying && !betweenRounds
    // The final board plays nothing more: its playback settings are inert (MATCHDAY-16).
    const finished = gameState.status === "FINISHED"
    const momentSpeed = speed * PACING.MOMENT_SPEED
    return (
        // @container/dock: below 80rem (a 1280 px window) the skip buttons drop their text, which kept the
        // translated dock from wrapping to a second row (I18N-16).
        <div className="@container/dock flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-line bg-panel px-2 py-1.5" role="toolbar" aria-label={t("dock.aria")}>
            {/* Left: leave, status, auto tactics */}
            <div className="flex items-center gap-3">
                {onLeave && (
                    <ConfirmDialog
                        title={t("dock.leaveTitle")}
                        description={t("dock.leaveBody")}
                        confirmText={t("dock.leaveConfirm")}
                        cancelText={t("dock.stay")}
                        onConfirm={onLeave}
                        onCancel={onDialogCancel}
                    >
                        <Button
                            variant="outline"
                            className="h-8 min-h-8 shrink-0 gap-1.5 rounded px-2.5 text-xs font-semibold"
                            title={t("dock.hubTitle")}
                            aria-label={t("dock.hubAria")}
                            // Pause while deciding: the round would otherwise play on (or end) behind the dialog.
                            onClick={onDialogOpen}
                        >
                            <ArrowLeft className="h-4 w-4" aria-hidden="true" /> {t("dock.hub")}
                        </Button>
                    </ConfirmDialog>
                )}
                {pausedMidRound ? (
                    // Paused mid-round: a grey badge, so "LIVE" never shows on a stopped clock (MATCHDAY-16).
                    <span className="inline-flex items-center gap-1.5 rounded-sm border border-line-strong px-1.5 py-1 text-[11px] font-bold uppercase leading-none tracking-[0.06em] text-ink-2" data-dock-status="paused">
                        <Pause size={9} fill="currentColor" strokeWidth={0} aria-hidden="true" />
                        {t("dock.paused")}
                    </span>
                ) : inProgress ? (
                    <span className="inline-flex items-center gap-1.5 rounded-sm bg-negative/15 px-1.5 py-1 text-[11px] font-bold leading-none tracking-[0.06em] text-negative">
                        <span className="h-1.5 w-1.5 rounded-full bg-negative" aria-hidden="true" />
                        {t("dock.live")}
                    </span>
                ) : (
                    <span className="rounded-sm border border-line-strong px-1.5 py-1 text-[11px] font-semibold uppercase leading-none tracking-[0.06em] text-ink-2">
                        {gameState.status === "FINISHED" ? t("dock.final") : gameState.status.replace("_", " ").toLowerCase()}
                    </span>
                )}

                {/* Auto tactics switch */}
                <label className={cn("flex items-center gap-2", finished ? "cursor-not-allowed opacity-50" : "cursor-pointer")}>
                    <span className={cn("text-xs font-semibold", isAutoTactics ? "text-ink-1" : "text-ink-3")}>{t("dock.auto")}</span>
                    <button
                        type="button"
                        disabled={finished}
                        onClick={e => {
                            setIsAutoTactics(!isAutoTactics)
                            // A mouse click leaves no focus here, so Space still pauses (MATCHDAY-06); keyboard focus stays.
                            if (e.detail > 0) e.currentTarget.blur()
                        }}
                        role="switch"
                        aria-checked={isAutoTactics}
                        aria-label={t("dock.autoAria")}
                        className={cn(
                            "relative h-5 w-9 rounded-full border transition-colors duration-150 disabled:cursor-not-allowed",
                            isAutoTactics ? "border-gold bg-gold/25" : "border-line-strong bg-raised enabled:hover:border-ink-3",
                        )}
                    >
                        <span className={cn(
                            "absolute top-0.5 h-3.5 w-3.5 rounded-full transition-[left,background-color] duration-150",
                            isAutoTactics ? "left-[18px] bg-gold" : "left-0.5 bg-ink-3",
                        )} />
                    </button>
                </label>
            </div>

            {/* Centre: transport — play/pause, speed, pacing mode */}
            <div className="mx-auto flex items-center gap-2">
                <Button
                    size="icon"
                    variant="ghost"
                    aria-label={isPlaying ? t("dock.pauseAria") : t("dock.resumeAria")}
                    title={isWaitingForStrategy ? (isPlaying ? t("dock.holdTitle") : t("dock.resumeTitle")) : isPlaying ? t("dock.pauseTitle") : t("dock.resumeTitle")}
                    // Waiting for a buy call without auto tactics: nothing to resume
                    // or hold, the decision card is the next step (MATCHDAY-09). A
                    // half-time or map break has no round to play either: its card
                    // starts the next one.
                    disabled={!inProgress || (betweenRounds && !(isWaitingForStrategy && isAutoTactics))}
                    className={cn(
                        "h-8 w-8 min-h-8 rounded",
                        pausedMidRound ? "bg-gold text-gold-on hover:bg-gold-hover hover:text-gold-on" : "bg-raised text-ink-1 hover:bg-hover",
                    )}
                    onClick={onTogglePlayback}
                >
                    {isPlaying ? (
                        <Pause size={14} fill="currentColor" strokeWidth={0} aria-hidden="true" />
                    ) : (
                        <Play size={14} fill="currentColor" strokeWidth={0} className="translate-x-px" aria-hidden="true" />
                    )}
                </Button>

                {/* Speed presets */}
                <div role="group" aria-label={t("dock.speed")} className="flex items-center rounded border border-line bg-shell p-0.5">
                    {LIVE_SPEED_PRESETS.map(preset => (
                        <button
                            key={preset}
                            type="button"
                            aria-pressed={speed === preset}
                            aria-label={t("dock.speedAria", { preset })}
                            title={pacingMode === "moments" ? t("dock.speedMoments", { preset, speed: preset * PACING.MOMENT_SPEED }) : t("dock.speedReal", { preset })}
                            disabled={finished}
                            onClick={() => setSpeed(preset)}
                            className={cn(segment(speed === preset), "min-w-8 px-1.5 tabular-nums")}
                        >
                            {preset}x
                        </button>
                    ))}
                </div>

                {/* Pacing mode */}
                <div role="radiogroup" aria-label={t("dock.pacing")} className="flex items-center rounded border border-line bg-shell p-0.5">
                    {PACING_MODES.map(mode => (
                        <button
                            key={mode}
                            type="button"
                            role="radio"
                            aria-checked={pacingMode === mode}
                            disabled={finished}
                            onClick={() => setPacingMode(mode)}
                            title={mode === "moments" ? t("dock.momentsTitle") : t("dock.fullTitle")}
                            className={segment(pacingMode === mode)}
                        >
                            {pacingModeLabel(mode)}
                        </button>
                    ))}
                </div>

                {/* Which rounds play on the radar */}
                <button
                    type="button"
                    aria-pressed={keyRoundsOnly}
                    disabled={finished}
                    onClick={() => setKeyRoundsOnly(!keyRoundsOnly)}
                    title={t("dock.keyRoundsTitle")}
                    className={cn(segment(keyRoundsOnly), "rounded border border-line bg-shell")}
                >
                    {t("dock.keyRounds")}
                </button>

                {/* What the clock is doing right now (dropped on a narrow dock so it stays one row, MATCHDAY-11) */}
                <span
                    className={cn(
                        "hidden min-w-[118px] items-center gap-1 text-[11px] font-semibold uppercase tracking-[0.06em] @min-[72rem]/dock:inline-flex",
                        pacingMode === "moments" && fastForward && isPlaying && !betweenRounds ? "text-ink-2" : "text-ink-3",
                    )}
                    aria-live="off"
                    data-pacing-state={pacingMode === "moments" ? (fastForward ? "fast-forward" : "moment") : "full"}
                >
                    {pacingMode === "moments" && isPlaying && !betweenRounds
                        ? fastForward ? <><ChevronsRight size={13} aria-hidden="true" /> {t("dock.fastForward")}</> : <><span className="h-1.5 w-1.5 rounded-full bg-gold" aria-hidden="true" /> {t("dock.keyMoment")}</>
                        : pacingMode === "moments" ? t("dock.momentsSpeed", { speed: momentSpeed }) : t("dock.realSpeed", { speed })}
                </span>
            </div>

            {/* Right: skip round / match; on the final board, the way on to the result */}
            {onFinish ? (
                <Button onClick={onFinish} className="h-8 min-h-8 gap-1 rounded px-3 text-xs font-semibold" data-dock-finish="">
                    {t("live.toResults")} <ChevronRight size={14} aria-hidden="true" />
                </Button>
            ) : (
            <div className="flex items-center gap-1.5">
                <Button
                    size="sm"
                    variant="ghost"
                    className="h-8 min-h-8 gap-1.5 rounded px-2.5 text-xs font-semibold tracking-[0.04em] text-ink-2 hover:text-ink-1"
                    onClick={onSimulateRound}
                    disabled={!inProgress}
                    title={t("dock.skipRoundTitle")}
                    aria-label={t("dock.skipRound")}
                >
                    <SkipForwardIcon size={13} aria-hidden="true" />
                    <span className="hidden @min-[80rem]/dock:inline">{t("dock.skipRound")}</span>
                </Button>

                {/* Finishes the series at once, so confirm first. */}
                <ConfirmDialog
                    title={t("dock.skipMatchTitle")}
                    description={t("dock.skipMatchBody")}
                    confirmText={t("dock.skipMatchConfirm")}
                    cancelText={t("dock.keepWatching")}
                    onConfirm={onSimulateMatch}
                    onCancel={onDialogCancel}
                >
                    <Button
                        size="sm"
                        variant="ghost"
                        disabled={!inProgress}
                        // Rounds would keep playing behind the question (NEWPLAYER-09).
                        onClick={onDialogOpen}
                        className="h-8 min-h-8 gap-1.5 rounded px-2.5 text-xs font-semibold tracking-[0.04em] text-ink-2 hover:text-ink-1"
                        title={t("dock.skipMatchTitle")}
                        aria-label={t("dock.skipMatch")}
                    >
                        <FastForwardIcon size={13} aria-hidden="true" />
                        <span className="hidden @min-[80rem]/dock:inline">{t("dock.skipMatch")}</span>
                    </Button>
                </ConfirmDialog>
            </div>
            )}
        </div>
    )
}

// memo'd so it skips re-renders when its props (all primitives or stable
// callbacks from useLiveMatch) haven't changed between parent paints.
export const LiveMatchControlBar = memo(LiveMatchControlBarComponent)
