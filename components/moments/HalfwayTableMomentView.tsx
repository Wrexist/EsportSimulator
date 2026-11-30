"use client"

import { motion } from "framer-motion"
import type { HalfwayTableMoment } from "@/engine/moments"
import { cn } from "@/lib/utils"
import { ordinalLabel, t, tn } from "@/lib/i18n"
import { divisionName } from "@/lib/display-names"
import { MomentFacts, MomentFrame, MomentOverline, MomentRule, useReveal, type MomentFact } from "./MomentFrame"

/** A place as the hints name it: the ordinal, plus the bare number for languages that decline it ("до 2-го места"). */
const placeParams = (n: number) => ({ place: ordinalLabel(n), n })

/**
 * The gap that matters as a fact. To the zone line: points clear of the first
 * club outside it, or behind its last place. In the relegation places, or
 * with survival as the board's target: the gap to safety (MODES-08). The
 * hint says "behind", so the number carries no minus sign.
 */
function gapFact(m: HalfwayTableMoment): MomentFact {
    if (m.safety) {
        const danger = m.position > m.safety.line
        // Below the line: the last safe place; above it: the first relegation place.
        const place = placeParams(danger ? m.safety.line : m.safety.line + 1)
        const label = t("mo.halfway.safety")
        if (m.safety.gap === 0) return { label, value: t("mo.halfway.level"), hint: t("mo.halfway.levelWith", place) }
        return danger
            ? { label, value: String(m.safety.gap), hint: t("mo.halfway.toSafety", place) }
            : { label, value: `+${m.safety.gap}`, hint: t("mo.halfway.clearOfDrop", place) }
    }
    const inZone = m.position <= m.zoneSize
    // The place the gap is measured to: the first club outside the zone, or the zone's last place.
    const place = placeParams(inZone ? m.zoneSize + 1 : m.zoneSize)
    const label = m.zone === "title" ? t("mo.halfway.titleRace") : t("mo.halfway.promotion")
    if (m.gap === 0 || (inZone && m.rows.length <= m.zoneSize)) return { label, value: t("mo.halfway.level"), hint: t("mo.halfway.levelWith", place) }
    return inZone
        ? { label, value: `+${m.gap}`, hint: t("mo.halfway.clearOf", place) }
        : { label, value: String(m.gap), hint: t("mo.halfway.behind", place) }
}

/** The chair's one line on the table against the board's league target. */
function boardLine(board: NonNullable<HalfwayTableMoment["board"]>, position: number): string {
    const p = { place: ordinalLabel(position), target: ordinalLabel(board.target) }
    switch (board.mood) {
        case "ahead": return t("mo.halfway.board.ahead", p)
        case "onTrack": return t("mo.halfway.board.onTrack", p)
        case "behind": return t("mo.halfway.board.behind", p)
        case "worried": return t("mo.halfway.board.worried", p)
    }
}

/**
 * The league split's halfway round, full-screen: the division table with
 * the zone lines, the club's place, the gap to the promotion places (the
 * title in Division 1; to safety near the bottom), its best player of the
 * half and the board's line.
 * Every number is the table's own (engine/content/halfway-table.ts).
 */
export function HalfwayTableMomentView({ moment, onDismiss }: { moment: HalfwayTableMoment; onDismiss: () => void }) {
    const reveal = useReveal()
    const headlineId = `moment-halfway-${moment.key}`
    const n = moment.rows.length
    const relegatedFrom = n - moment.relegationSize
    const left = Math.max(0, moment.rounds - moment.round)

    const facts: MomentFact[] = [
        { label: t("mo.halfway.position"), value: ordinalLabel(moment.position), hint: t("mo.halfway.ofN", { n }) },
        gapFact(moment),
    ]

    return (
        <MomentFrame momentKey={moment.key} labelledBy={headlineId} sound="notification" tone="neutral" actionLabel={t("mo.halfway.action")} onDismiss={onDismiss}>
            <motion.div {...reveal(0.05)}>
                <MomentOverline tone="neutral">{t("mo.halfway.when", { season: moment.season, split: moment.split, round: moment.round, rounds: moment.rounds })}</MomentOverline>
            </motion.div>
            <motion.h2 {...reveal(0.15, 22)} id={headlineId} className="mt-3 font-display text-[clamp(48px,6vw,96px)] font-extrabold uppercase leading-[0.86] text-ink-1">
                {t("mo.halfway.title")}
            </motion.h2>
            <motion.p {...reveal(0.3)} className="mt-3 text-lg text-ink-2">{divisionName(moment.divisionName)}</motion.p>
            <MomentRule tone="neutral" className="mt-6 [@media(max-height:760px)]:mt-4" delay={0.35} />

            <div className="mt-6 grid w-full max-w-5xl grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] gap-6 text-left [@media(max-height:760px)]:mt-4">
                <motion.div {...reveal(0.5)} className="min-w-0 overflow-hidden rounded-lg border border-line bg-panel">
                    <table className="w-full border-collapse text-sm" aria-label={divisionName(moment.divisionName)}>
                        <thead>
                            <tr className="border-b border-line text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">
                                <th scope="col" className="w-14 py-2 pl-4 text-left">#</th>
                                <th scope="col" className="py-2 text-left">{t("lgp.col.team")}</th>
                                <th scope="col" className="w-10 py-2 text-center"><abbr title={t("lgp.col.playedLong")} className="no-underline">{t("lgp.col.played")}</abbr></th>
                                <th scope="col" className="w-10 py-2 text-center"><abbr title={t("lgp.col.wonLong")} className="no-underline">{t("lgp.col.won")}</abbr></th>
                                <th scope="col" className="w-10 py-2 text-center"><abbr title={t("lgp.col.lostLong")} className="no-underline">{t("lgp.col.lost")}</abbr></th>
                                <th scope="col" className="w-14 py-2 pr-4 text-right"><abbr title={t("lgp.col.ptsLong")} className="no-underline">{t("lgp.col.pts")}</abbr></th>
                            </tr>
                        </thead>
                        <tbody>
                            {moment.rows.map((r, i) => {
                                const pos = i + 1
                                const mine = pos === moment.position
                                const up = pos <= moment.zoneSize && moment.zone === "promotion"
                                const down = moment.relegationSize > 0 && pos > relegatedFrom
                                // A stronger line under the last zone place and above the first relegation place.
                                const line = pos === moment.zoneSize || pos === relegatedFrom
                                return (
                                    <tr key={r.teamId} className={cn("h-8 border-b border-line last:border-b-0", line && "border-b-line-strong", mine && "bg-hover")}>
                                        <td className="pl-4">
                                            <span className="flex items-center gap-2">
                                                <span aria-hidden="true" className={cn("h-4 w-1 rounded-full", up ? "bg-positive" : down ? "bg-negative" : "bg-transparent")} />
                                                <span className={cn("tabular-nums", mine ? "font-bold text-ink-1" : "text-ink-2")}>{pos}</span>
                                            </span>
                                        </td>
                                        <td className="max-w-0 pl-1 pr-3">
                                            <span className={cn("block truncate", mine ? "font-bold text-ink-1" : "text-ink-1")} title={r.name}>{r.name}</span>
                                        </td>
                                        <td className="text-center tabular-nums text-ink-2">{r.played}</td>
                                        <td className="text-center tabular-nums text-ink-2">{r.wins}</td>
                                        <td className="text-center tabular-nums text-ink-2">{r.losses}</td>
                                        <td className={cn("pr-4 text-right font-semibold tabular-nums", mine ? "text-ink-1" : "text-ink-2")}>{r.points}</td>
                                    </tr>
                                )
                            })}
                        </tbody>
                    </table>
                    <p className="flex flex-wrap gap-x-4 gap-y-1 border-t border-line px-4 py-2 text-xs text-ink-3">
                        <span className="inline-flex items-center gap-1.5">
                            {moment.zone === "promotion" && <span aria-hidden="true" className="h-3 w-1 rounded-full bg-positive" />}
                            {moment.zone === "promotion" ? tn("mo.halfway.legendUp", moment.zoneSize) : t("mo.halfway.legendTitle")}
                        </span>
                        {moment.relegationSize > 0 && (
                            <span className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="h-3 w-1 rounded-full bg-negative" />{tn("mo.halfway.legendDown", moment.relegationSize)}</span>
                        )}
                        <span className="tabular-nums">{tn("mo.halfway.roundsLeft", left)}</span>
                    </p>
                </motion.div>

                <div className="flex min-w-0 flex-col gap-4">
                    <motion.div {...reveal(0.65)}>
                        <MomentFacts facts={facts} />
                    </motion.div>
                    {moment.best && (
                        <motion.div {...reveal(0.8)} className="rounded-lg border border-line bg-panel px-6 py-4">
                            <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{t("mo.halfway.best")}</p>
                            <p className="mt-1.5 truncate font-display text-[28px] font-bold leading-none text-ink-1" title={moment.best.name}>{moment.best.name}</p>
                            <p className="mt-1.5 text-xs tabular-nums text-ink-3">
                                {tn("mo.halfway.bestHint", moment.best.matches, { rating: moment.best.rating.toFixed(2), kills: moment.best.kills, deaths: moment.best.deaths })}
                            </p>
                        </motion.div>
                    )}
                    {moment.board && (
                        <motion.div {...reveal(0.95)} className="rounded-lg border border-line bg-panel px-6 py-4">
                            <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{t("mo.halfway.chair")}</p>
                            <p className="mt-1.5 text-sm leading-relaxed text-ink-1">
                                {boardLine(moment.board, moment.position)}
                            </p>
                        </motion.div>
                    )}
                </div>
            </div>
        </MomentFrame>
    )
}
