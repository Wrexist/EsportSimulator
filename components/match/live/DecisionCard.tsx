"use client"
import { t } from "@/lib/i18n"

import { useEffect, useState, type CSSProperties } from "react"
import { motion } from "framer-motion"
import { Settings2, Pause, Play, Timer, ChevronDown, ChevronUp } from "lucide-react"
import { cn } from "@/lib/utils"
import { formatCurrency } from "@/lib/utils-extended"
import { Button } from "@/components/ui/button"
import { ArmorGlyph, GrenadeGlyph, KitGlyph, WeaponGlyph, weaponDisplayName } from "@/components/match/WeaponGlyph"
import { strategyLabel, type BuyPreviewOption, type DecisionPreview } from "@/lib/live-match-decision"
import type { ManagerStrategy } from "@/engine/match/legacy-series"
import { REGROUP_ROUND_WIN_PTS, REGROUP_MIN_LOSS_STREAK } from "@/engine/match/manager-controls"
import { useAppReducedMotion } from "@/lib/reduced-motion"

/** `compact`: "$11k" for a narrow card, where a full price would be cut (MATCHDAY-02). */
const money = (n: number, compact = false) => formatCurrency(Math.round(n), "$", compact)

export interface DecisionCardProps {
    preview: DecisionPreview
    names: Readonly<Record<string, string>>
    onPick: (strategy: ManagerStrategy) => void
    onEditLoadout: (strategy: ManagerStrategy) => void
    /** Auto tactics: the card confirms the recommended call after `durationMs`. */
    auto: { on: boolean; hold: boolean; durationMs: number; onToggleHold: () => void; key: string }
    timeout: { remaining: number; active: boolean; disabled: boolean; onCall: () => void }
    /** Overtime header (start of overtime or an overtime side switch). */
    overtimeNote?: string
}

/**
 * What one call buys for one player: weapon glyph, cost, gear. A narrow card
 * (the radar column at 1366 px) keeps the weapon and the cost; the gear is in
 * the tooltip.
 */
function BuyCell({ p, muted }: { p: BuyPreviewOption["players"][number]; muted: boolean }) {
    return (
        <div className={cn("flex h-7 min-w-0 items-center gap-1.5 overflow-hidden px-2 @max-[52rem]:flex-col @max-[52rem]:items-start @max-[52rem]:justify-center @max-[52rem]:gap-0.5 @max-[52rem]:px-1.5", muted && "opacity-50")} title={`${weaponDisplayName(p.weapon)}${p.armor ? ` · ${p.helmet ? t("decision.kevlarHelmet") : t("decision.kevlar")}` : ""}${p.kit ? ` · ${t("decision.kit")}` : ""}${p.utility.length ? ` · ${p.utility.join(", ")}` : ""} · ${t("decision.left", { money: money(p.cash - p.spend) })}`}>
            <WeaponGlyph weapon={p.weapon} className="h-2.5 w-7 shrink-0 text-ink-1 @max-[52rem]:h-2 @max-[52rem]:w-5" />
            <span className={cn("whitespace-nowrap text-xs tabular-nums @max-[52rem]:text-[11px] @max-[52rem]:leading-none", p.spend > 0 ? "text-ink-1" : "text-ink-3")}>{p.spend > 0 ? money(p.spend) : "—"}</span>
            <span className="ml-auto flex shrink-0 items-center gap-0.5 text-ink-3 @max-[52rem]:hidden">
                {p.armor && <ArmorGlyph helmet={p.helmet} className="h-2.5 w-2.5" />}
                {p.kit && <KitGlyph className="h-2.5 w-2.5 text-side-ct" />}
                {p.utility.length > 0 && <span className="text-[11px] tabular-nums text-ink-2">{p.utility.length}<GrenadeGlyph kind={p.utility[0]} className="ml-px inline h-2.5 w-1.5 align-[-1px]" /></span>}
            </span>
        </div>
    )
}

/** Whole seconds left on the auto call, counting down (restarts when `restart` changes). */
function Countdown({ ms, restart }: { ms: number; restart: unknown }) {
    const [left, setLeft] = useState(Math.ceil(ms / 1000))
    useEffect(() => {
        const start = Date.now()
        const tick = () => setLeft(Math.max(0, Math.ceil((ms - (Date.now() - start)) / 1000)))
        tick()
        const id = setInterval(tick, 250)
        return () => clearInterval(id)
    }, [ms, restart])
    return <>{left}</>
}

// Below 720 px of window height the card opens folded, so the calls and the
// timeout fit above the fold (MATCHDAY-24); a fold / unfold the manager makes
// is kept for the next rounds of the session.
let foldPreference: boolean | null = null
const startFolded = () => foldPreference ?? (typeof window !== "undefined" && window.innerHeight < 720)

export function DecisionCard({ preview, names, onPick, onEditLoadout, auto, timeout, overtimeNote }: DecisionCardProps) {
    const reduceMotion = useAppReducedMotion()
    const sideCT = preview.side === "CT"
    const recommended = preview.options.find(o => o.id === preview.auto)?.id
    const counting = auto.on && !auto.hold
    // Folded: only the calls (the radar and its round scrubber stay visible).
    const [folded, setFolded] = useState(startFolded)
    const toggleFolded = () => {
        foldPreference = !folded
        setFolded(!folded)
    }
    // A call that buys exactly what another one buys is a note, not a column (fewer, wider choices).
    const calls = preview.options.filter(o => !o.sameAs)
    const same = preview.options.filter(o => o.sameAs)
    const short = calls.filter(o => o.buysLessThan)
    const cols = { "--cols": calls.length } as CSSProperties
    return (
        <motion.section
            initial={reduceMotion ? false : { opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 10 }}
            transition={{ duration: 0.16, ease: "easeOut" }}
            className="tactical-decisions @container relative w-full overflow-hidden rounded-lg border border-line-strong bg-panel shadow-[0_12px_32px_rgba(0,0,0,0.45)]"
            aria-label={t("decision.aria", { n: preview.round })}
        >
            {auto.on && (
                <div className="h-1 w-full bg-hover" aria-hidden="true">
                    {counting && (
                        <motion.div
                            key={auto.key}
                            className="h-full origin-left bg-gold"
                            initial={{ scaleX: 1 }}
                            animate={{ scaleX: 0 }}
                            transition={{ duration: auto.durationMs / 1000, ease: "linear" }}
                        />
                    )}
                </div>
            )}
            <div className="px-3 pb-3 pt-2.5">
                <header className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className={cn("rounded-sm px-1.5 py-0.5 text-[11px] font-bold leading-none tracking-[0.06em]", sideCT ? "bg-side-ct/15 text-side-ct" : "bg-side-t/15 text-side-t")}>{preview.side}</span>
                    <h3 className="font-display text-xl font-bold uppercase leading-none text-ink-1">{t("decision.title", { n: preview.round })}</h3>
                    {overtimeNote && <span className="rounded-sm border border-gold/40 px-1.5 py-0.5 text-[11px] font-semibold uppercase leading-none tracking-[0.06em] text-gold">{overtimeNote}</span>}
                    <span className="ml-auto text-xs text-ink-3">
                        {t("decision.team")} <span className="font-semibold tabular-nums text-ink-1">{money(preview.teamCash)}</span>
                        <span className="mx-1.5">·</span>{t("decision.avg")} <span className="tabular-nums text-ink-2">{money(preview.avgCash)}</span>
                    </span>
                    <button
                        type="button"
                        onClick={toggleFolded}
                        aria-expanded={!folded}
                        className="flex h-7 items-center gap-1 rounded px-1.5 text-xs font-semibold text-ink-3 hover:bg-hover hover:text-ink-1"
                        title={folded ? t("decision.unfoldTitle") : t("decision.foldTitle")}
                    >
                        {folded ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
                        {folded ? t("decision.players") : t("decision.fold")}
                    </button>
                    {recommended && (
                        <button
                            type="button"
                            onClick={() => onEditLoadout(recommended)}
                            className="hidden h-7 items-center gap-1 rounded px-1.5 text-xs font-semibold text-ink-3 hover:bg-hover hover:text-ink-1 @max-[52rem]:flex"
                        >
                            <Settings2 size={13} aria-hidden="true" /> {t("decision.editLoadouts")}
                        </button>
                    )}
                    {folded && (
                        // Folded (a short window): the timeout sits in the header, inside the first screen (MATCHDAY-09).
                        <Button variant="outline" size="sm" onClick={timeout.onCall} disabled={timeout.disabled}
                            title={t("decision.timeoutTitle", { pts: REGROUP_ROUND_WIN_PTS, streak: REGROUP_MIN_LOSS_STREAK })}
                            className="h-7 shrink-0 gap-1.5 px-2 text-xs">
                            <Timer size={13} aria-hidden="true" /> {t("decision.timeout", { n: timeout.remaining })}
                        </Button>
                    )}
                    {auto.on && (
                        <button
                            type="button"
                            onClick={auto.onToggleHold}
                            className="flex h-7 items-center gap-1.5 rounded border border-line-strong bg-raised px-2 text-xs font-semibold text-ink-2 hover:bg-hover hover:text-ink-1"
                            title={auto.hold ? t("decision.releaseTitle") : t("decision.holdTitle")}
                        >
                            {auto.hold ? <Play size={12} aria-hidden="true" /> : <Pause size={12} aria-hidden="true" />}
                            {auto.hold ? t("decision.autoHeld") : t("decision.holdAuto")}
                        </button>
                    )}
                </header>

                <p className="mt-1.5 text-xs leading-snug text-ink-2">
                    <span className="mr-1.5 rounded-sm bg-gold/15 px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-[0.04em] text-gold">{recommended ? t("decision.recommendedCall", { call: strategyLabel(recommended) }) : t("decision.recommended")}</span>
                    {preview.reason}
                </p>

                {/* Calls × players: what each call buys each player, at its real cost. */}
                <div className="mt-2.5 overflow-hidden rounded-md border border-line">
                    <div className="grid grid-cols-[160px_repeat(var(--cols),minmax(0,1fr))] border-b border-line bg-shell @max-[52rem]:grid-cols-[72px_repeat(var(--cols),minmax(0,1fr))]" style={cols}>
                        <div className="flex min-w-0 items-end px-2 pb-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-3"><span className="min-w-0 truncate" title={t("decision.playerCash")}>{t("decision.playerCash")}</span></div>
                        {calls.map(o => {
                            const label = strategyLabel(o.id)
                            const isRec = o.id === recommended
                            return (
                                <div key={o.id} className="relative border-l border-line p-1">
                                    <Button
                                        // The recommended call is the screen's one primary (gold) action; the theme styles buttons by variant.
                                        variant={isRec ? "default" : "secondary"}
                                        onClick={() => onPick(o.id)}
                                        title={isRec ? t("decision.optionTitleRec", { call: label, money: money(o.total) }) : t("decision.optionTitle", { call: label, money: money(o.total) })}
                                        className={cn(
                                            "flex h-[50px] w-full flex-col items-start justify-center gap-0.5 overflow-hidden rounded-[4px] border pl-2 pr-7 text-left @max-[52rem]:pl-1.5 @max-[52rem]:pr-1",
                                            isRec ? "border-gold bg-gold hover:border-gold-hover hover:bg-gold-hover" : "border-line bg-raised hover:border-gold hover:bg-hover",
                                        )}
                                    >
                                        <span className={cn("whitespace-nowrap text-sm font-semibold leading-none @max-[52rem]:whitespace-normal @max-[52rem]:text-xs @max-[52rem]:leading-tight", isRec ? "text-gold-on" : "text-ink-1")}>{label}</span>
                                        {/* SMOKE-B-15: a narrow card wraps a long "No spend" (German "Keine Ausgaben") instead of clipping it, as the call name does. */}
                                        <span className={cn("max-w-full whitespace-nowrap text-xs leading-none tabular-nums @max-[52rem]:whitespace-normal @max-[52rem]:text-[11px] @max-[52rem]:leading-tight", isRec ? "text-gold-on/80" : "text-ink-3")}>
                                            {isRec && counting ? <span className="whitespace-nowrap">{/* SMOKEA-05: a narrow card keeps the countdown on one line ("2 s"); "Hold auto" in the header names it. */}<span className="@max-[52rem]:hidden">{t("decision.autoIn")} </span><Countdown ms={auto.durationMs} restart={auto.key} /> {t("decision.seconds")}</span> : o.total > 0 ? <><span className="@max-[52rem]:hidden">{money(o.total)} {t("decision.total")}</span><span className="hidden max-w-full truncate @max-[52rem]:block">{money(o.total, true)}</span></> : t("decision.noSpend")}
                                        </span>
                                    </Button>
                                    <button
                                        type="button"
                                        aria-label={t("decision.editLoadout", { call: label })}
                                        title={t("decision.editLoadout", { call: label })}
                                        onClick={e => { e.stopPropagation(); onEditLoadout(o.id) }}
                                        className={cn("absolute right-2 top-2 rounded p-1 transition-colors @max-[52rem]:hidden", isRec ? "text-gold-on/80 hover:bg-black/10 hover:text-gold-on" : "text-ink-3 hover:bg-hover hover:text-ink-1")}
                                    >
                                        <Settings2 className="h-3.5 w-3.5" />
                                    </button>
                                </div>
                            )
                        })}
                    </div>
                    {!folded && preview.options[0]?.players.map((p, row) => (
                        <div key={p.id} className="grid grid-cols-[160px_repeat(var(--cols),minmax(0,1fr))] border-b border-line last:border-b-0 @max-[52rem]:grid-cols-[72px_repeat(var(--cols),minmax(0,1fr))]" style={cols}>
                            <div className="flex h-7 min-w-0 items-center gap-1.5 px-2 text-xs @max-[52rem]:flex-col @max-[52rem]:items-start @max-[52rem]:justify-center @max-[52rem]:gap-0.5 @max-[52rem]:leading-none">
                                <span className="min-w-0 truncate font-semibold text-ink-1" title={names[p.id] ?? p.id}>{names[p.id] ?? p.id}</span>
                                <span className="ml-auto shrink-0 tabular-nums text-positive @max-[52rem]:ml-0 @max-[52rem]:text-[11px]">{money(p.cash)}</span>
                            </div>
                            {calls.map(o => (
                                <div key={o.id} className={cn("border-l border-line", o.id === recommended && "bg-gold/[0.08]")}>
                                    <BuyCell p={o.players[row]} muted={false} />
                                </div>
                            ))}
                        </div>
                    ))}
                </div>
                {(same.length > 0 || short.length > 0) && (
                    <p className="mt-1.5 text-xs text-ink-3">
                        {[
                            ...same.map(o => t("decision.sameAs", { a: strategyLabel(o.id), b: strategyLabel(o.sameAs!) })),
                            ...short.map(o => t("decision.buysLess", { a: strategyLabel(o.id), b: strategyLabel(o.buysLessThan!) })),
                        ].join(" · ")}
                    </p>
                )}

                <footer className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2">
                    {!folded && <Button
                        variant="outline"
                        size="sm"
                        onClick={timeout.onCall}
                        disabled={timeout.disabled}
                        title={t("decision.timeoutTitle", { pts: REGROUP_ROUND_WIN_PTS, streak: REGROUP_MIN_LOSS_STREAK })}
                        className="h-8 shrink-0 gap-1.5 px-3 text-xs"
                    >
                        <Timer size={13} aria-hidden="true" /> {t("decision.timeout", { n: timeout.remaining })}
                    </Button>}
                    <p className="min-w-0 flex-1 text-xs leading-snug text-ink-3 @max-[52rem]:hidden">
                        {timeout.active
                            ? <span className="font-semibold text-ink-1">{t("decision.regrouping", { pts: REGROUP_ROUND_WIN_PTS, streak: REGROUP_MIN_LOSS_STREAK })}</span>
                            : t("decision.timeoutHint", { pts: REGROUP_ROUND_WIN_PTS, streak: REGROUP_MIN_LOSS_STREAK })}
                    </p>
                    {(preview.lossBonus !== undefined || preview.winReward !== undefined) && (
                        <p className="shrink-0 text-xs text-ink-3">
                            {preview.winReward !== undefined && <>{t("decision.win")} <span className="tabular-nums text-ink-2">+{money(preview.winReward)}</span></>}
                            {preview.lossBonus !== undefined && <><span className="mx-1.5">·</span>{t("decision.loss")} <span className="tabular-nums text-ink-2">+{money(preview.lossBonus)}</span> {t("decision.each")}</>}
                        </p>
                    )}
                </footer>
            </div>
        </motion.section>
    )
}
