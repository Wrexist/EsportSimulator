import { t } from "@/lib/i18n"
import { formatCurrency } from "@/lib/utils-extended"
import { weekNumberText, weekOfSeason } from "@/lib/season-week"

export interface CashPoint {
    week: number
    /** Closing balance that week. */
    balance: number
    /** Income minus expenses of that week's settlement (wages, sponsors, upkeep...). */
    net: number
    /** Transfers, bonuses and other one-off items that week (they move the balance, not the net bar). */
    oneOff?: number
    projected: boolean
}

const W = 760
const LINE_H = 150
const BAR_H = 64
const GAP = 22
const PAD_L = 56
const PAD_R = 12
const PAD_T = 10
const H = PAD_T + LINE_H + GAP + BAR_H + 22

const short = (v: number) => formatCurrency(v, "$", true)

/**
 * MARKET-17 (2026-11-28): axis ticks on a round step (1, 2 or 5 × 10^n) inside
 * [lo, hi], about `target` of them; 0 is one of them whenever the range crosses it.
 */
export function niceTicks(lo: number, hi: number, target = 4): number[] {
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) return [Math.round(lo)]
    const raw = (hi - lo) / Math.max(1, target - 1)
    const pow = Math.pow(10, Math.floor(Math.log10(raw)))
    const steps = [1, 2, 5, 10].map(m => m * pow)
    for (let i = steps.length - 1; i >= 0; i--) {
        // The largest round step that still gives at least `target - 1` ticks in range (2 at the least).
        const step = steps[i]
        const first = Math.ceil(lo / step) * step
        const ticks: number[] = []
        for (let v = first; v <= hi + step * 1e-9; v += step) ticks.push(Math.round(v / step) * step)
        if (ticks.length >= Math.max(2, target - 1) || i === 0) return ticks.map(v => (Object.is(v, -0) ? 0 : v))
    }
    return [Math.round(lo)]
}

/**
 * Balance (gold line) over weekly net (neutral bars), history solid and
 * projection dashed/lighter, sharing one week axis. Plain SVG: no chart lib.
 */
export function CashChart({ points, nowWeek, target }: { points: CashPoint[]; nowWeek: number; target?: number | null }) {
    if (points.length < 2) return <p className="py-10 text-center text-sm text-ink-3">{t("fin.chartEmpty")}</p>

    const n = points.length
    const plotW = W - PAD_L - PAD_R
    const step = plotW / n
    const x = (i: number) => PAD_L + step * i + step / 2

    // MARKET-22 (audit 28): the board's season-end cash target is a line on the chart, so it is kept in range.
    const goal = typeof target === "number" && Number.isFinite(target) ? target : null
    const balances = [...points.map(p => p.balance), ...(goal !== null ? [goal] : [])]
    const minB = Math.min(...balances)
    const maxB = Math.max(...balances)
    // Zero stays on the axis when the balance gets near or below it; otherwise
    // the axis frames the actual range so the trend is readable.
    const includeZero = minB <= 0 || minB < maxB * 0.25
    const dataLo = includeZero ? Math.min(0, minB) : minB
    // SMOKE-A-13: an all-negative balance still shows the zero line on top.
    const dataHi = Math.max(dataLo + 1, includeZero ? Math.max(0, maxB) : maxB)
    const pad = (dataHi - dataLo) * 0.1
    const hi = dataHi + pad
    const lo = includeZero && dataLo === 0 ? 0 : dataLo - pad
    const yB = (v: number) => PAD_T + LINE_H - ((v - lo) / (hi - lo)) * LINE_H

    const maxNet = Math.max(1, ...points.map(p => Math.abs(p.net)))
    const barTop = PAD_T + LINE_H + GAP
    const barMid = barTop + BAR_H / 2
    const yN = (v: number) => barMid - (v / maxNet) * (BAR_H / 2)

    const firstProjected = points.findIndex(p => p.projected)
    const historyEnd = firstProjected === -1 ? n : firstProjected
    const pathFrom = (from: number, to: number) => points.slice(from, to)
        .map((p, i) => `${i === 0 ? "M" : "L"}${x(i + from).toFixed(1)},${yB(p.balance).toFixed(1)}`).join(" ")

    // One gridline per distinct label: a flat range would print "$1.4M" three times (SMOKE-A-13).
    // MARKET-17 (2026-11-28): round values within the data's range, top first (not its max, middle and min).
    const ticks = niceTicks(dataLo, dataHi).reverse()
        .filter((v, i, all) => all.findIndex(o => short(o) === short(v)) === i)
    const nowIndex = points.findIndex(p => p.week === nowWeek)
    const labelEvery = n > 16 ? 4 : 2
    // One fixed stride, anchored on "now" so its label never crowds a neighbour.
    const anchor = nowIndex >= 0 ? nowIndex : 0
    const labelled = (i: number) => (((i - anchor) % labelEvery) + labelEvery) % labelEvery === 0

    return (
        <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={t("fin.chartAria")}>
            {ticks.map((t, i) => (
                <g key={i}>
                    <line x1={PAD_L} x2={W - PAD_R} y1={yB(t)} y2={yB(t)} className="stroke-line" />
                    <text x={PAD_L - 8} y={yB(t) + 4} textAnchor="end" fontSize="11" className="fill-ink-3">{short(t)}</text>
                </g>
            ))}
            {dataLo < 0 && <line x1={PAD_L} x2={W - PAD_R} y1={yB(0)} y2={yB(0)} className="stroke-negative" strokeOpacity="0.5" strokeDasharray="3 3" />}

            {goal !== null && (
                <g data-testid="cash-target">
                    <line x1={PAD_L} x2={W - PAD_R} y1={yB(goal)} y2={yB(goal)} className="stroke-ink-2" strokeOpacity="0.7" strokeDasharray="2 4" />
                    <text x={W - PAD_R - 4} y={yB(goal) - 5} textAnchor="end" fontSize="11" className="fill-ink-2">{t("fin.targetLine", { amount: short(goal) })}</text>
                </g>
            )}

            {nowIndex >= 0 && (
                <g>
                    <line x1={x(nowIndex)} x2={x(nowIndex)} y1={PAD_T} y2={barTop + BAR_H} className="stroke-line-strong" />
                    <text x={x(nowIndex) + 5} y={PAD_T + 10} fontSize="11" className="fill-ink-2">{t("fin.now")}</text>
                </g>
            )}

            {historyEnd > 1 && <path d={pathFrom(0, historyEnd)} fill="none" className="stroke-gold" strokeWidth="2" strokeLinejoin="round" />}
            {firstProjected !== -1 && <path d={pathFrom(Math.max(0, firstProjected - 1), n)} fill="none" className="stroke-gold" strokeWidth="2" strokeDasharray="5 4" strokeOpacity="0.8" />}
            {points.map((p, i) => (
                <circle key={i} cx={x(i)} cy={yB(p.balance)} r={i === nowIndex ? 3.5 : 2.2} strokeWidth="1.5" className={p.projected ? "fill-panel stroke-gold" : "fill-gold stroke-gold"}>
                    <title>{t(p.projected ? "fin.tipBalanceProjected" : "fin.tipBalance", { week: weekNumberText(p.week, nowWeek), amount: formatCurrency(p.balance, "$", false) })}</title>
                </circle>
            ))}

            <text x={PAD_L - 8} y={barMid + 4} textAnchor="end" fontSize="11" className="fill-ink-3">{t("fin.net")}</text>
            <line x1={PAD_L} x2={W - PAD_R} y1={barMid} y2={barMid} className="stroke-line-strong" />
            {points.map((p, i) => {
                const top = Math.min(yN(p.net), barMid)
                const h = Math.max(1, Math.abs(yN(p.net) - barMid))
                return (
                    <rect
                        key={i}
                        x={x(i) - step * 0.22}
                        y={top}
                        width={step * 0.44}
                        height={h}
                        rx="1.5"
                        className={p.net < 0 ? "fill-negative" : "fill-ink-2"}
                        fillOpacity={p.projected ? 0.2 : 0.55}
                    >
                        <title>{p.oneOff
                            ? t("fin.tipNetOneOff", { week: weekNumberText(p.week, nowWeek), amount: formatCurrency(p.net, "$", false), other: formatCurrency(p.oneOff, "$", false) })
                            : t(p.projected ? "fin.tipNetProjected" : "fin.tipNet", { week: weekNumberText(p.week, nowWeek), amount: formatCurrency(p.net, "$", false) })}</title>
                    </rect>
                )
            })}

            {points.map((p, i) => labelled(i) && (
                <text key={i} x={x(i)} y={H - 4} textAnchor="middle" fontSize="11" className={i === nowIndex ? "fill-ink-2" : "fill-ink-3"}>{t("fin.axisWeek", { n: weekOfSeason(p.week) })}</text>
            ))}
        </svg>
    )
}
