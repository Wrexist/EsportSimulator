/**
 * The weekly report's Progress block as display lines (B5). The report stores
 * numbers and ids (lib/week-progress.ts); the words are put together here,
 * at render time, so they follow the language. One line per idea, gold only
 * on what was reached, opened or done.
 */

import type { ManagerXpSource } from "@/engine/save-types"
import { levelUnlocks } from "@/engine/manager-unlocks"
import { unlockLabel } from "@/lib/level-unlock-text"
import { clubGoalTitleRef } from "@/engine/club-goals"
import { intlLocale, ordinalLabel, t, tRef } from "@/lib/i18n"
import type { ReportProgress } from "@/lib/week-progress"
import type { WeekReport } from "@/lib/week-report"
import type { ReportMode } from "./report-model"

export type ProgressTone = "normal" | "gold" | "muted"

export interface ProgressPart {
    text: string
    tone: ProgressTone
}

export interface ProgressLine {
    id: string
    parts: ProgressPart[]
}

/** OVR steps shown before the rest fold into "+N more". */
export const PROGRESS_OVR_SHOWN = 3

/** The sources named after the gain; match and scrim XP is the gain itself (buildWeekProgress leaves them out). */
const SOURCE_ORDER: ManagerXpSource[] = ["promotion", "divisionTitle", "title", "objective", "legacy", "clubChapter", "clubGoal"]

const part = (text: string, tone: ProgressTone = "normal"): ProgressPart => ({ text, tone })

/**
 * Lines for a report's Progress block, in block order. Empty when there is
 * nothing to show: no block, a Draft Cup run, or (in a pro career) only
 * manager lines, which belong to the club's manager there.
 */
export function progressLines(report: Pick<WeekReport, "progress" | "names">, mode: ReportMode = "club"): ProgressLine[] {
    const p: ReportProgress | undefined = report.progress
    if (!p || mode === "cup") return []
    const lines: ProgressLine[] = []
    const managerLines = mode === "club"

    if (managerLines && p.xp) {
        const x = p.xp
        const parts: ProgressPart[] = [part(t("wr.prog.xp", { n: x.gained.toLocaleString(intlLocale()) }))]
        if (x.from != null && x.level > x.from) parts.push(part(t("wr.prog.levelReached", { level: x.level }), "gold"))
        else if (x.toNext != null) parts.push(part(t("wr.prog.levelIn", { level: x.level + 1, n: x.toNext.toLocaleString(intlLocale()) })))
        for (const source of SOURCE_ORDER) {
            const n = x.sources?.[source]
            if (n) parts.push(part(t("wr.prog.source", { source: t(`wr.prog.src.${source}`), n: n.toLocaleString(intlLocale()) }), "muted"))
        }
        lines.push({ id: "xp", parts })
        if (x.from != null && x.level > x.from) {
            const opened: string[] = []
            for (let l = x.from + 1; l <= x.level; l++) for (const u of levelUnlocks(l)) opened.push(unlockLabel(u))
            if (opened.length) lines.push({ id: "opened", parts: [part(t("wr.prog.opened", { list: opened.join(" · ") }), "gold")] })
        }
    }

    const steps = p.ovr ?? []
    for (const s of steps.slice(0, PROGRESS_OVR_SHOWN)) {
        const up = s.to > s.from
        lines.push({ id: `ovr-${s.id}`, parts: [part(t("wr.prog.ovr", { name: report.names[s.id] ?? t("wr.aPlayer"), from: s.from, to: s.to }), up ? "normal" : "muted")] })
    }
    const more = Math.max(0, steps.length - PROGRESS_OVR_SHOWN) + (p.ovrMore ?? 0)
    if (more > 0) lines.push({ id: "ovr-more", parts: [part(t("wr.more", { n: more }), "muted")] })

    if (managerLines) {
        for (const b of p.board ?? []) {
            lines.push({ id: `board-${b.id}`, parts: [part(t(`wr.prog.board.${b.status}`, { objective: t(`wr.prog.obj.${b.id}`) }), b.status === "MET" ? "gold" : "normal")] })
        }
    }

    if (p.league) {
        const l = p.league
        const parts = [part(t("wr.prog.league", { from: ordinalLabel(l.from), to: ordinalLabel(l.to) }))]
        if (l.promotion === "in") parts.push(part(t("wr.prog.promoIn")))
        else if (l.promotion === "out") parts.push(part(t("wr.prog.promoOut"), "muted"))
        lines.push({ id: "league", parts })
    }

    if (managerLines) {
        for (const id of p.goals ?? []) {
            const ref = clubGoalTitleRef(id)
            const title = tRef(ref)
            // A goal the running build no longer knows keeps a plain line, never its key.
            lines.push({ id: `goal-${id}`, parts: [part(title && title !== ref.key ? t("wr.prog.goal", { goal: title }) : t("wr.prog.goalAny"), "gold")] })
        }
    }
    return lines
}

/** Gold lines Home's "Last week" panel shows before the rest fold into "+N more". */
export const HOME_PROGRESS_SHOWN = 2

/**
 * The Progress lines for Home's "Last week" panel: only what was reached,
 * opened or done, at most HOME_PROGRESS_SHOWN, then a muted "+N more" line
 * when some were cut (the full list is in the report).
 */
export function homeProgressLines(report: Pick<WeekReport, "progress" | "names">, mode: ReportMode = "club"): ProgressLine[] {
    const gold = progressLines(report, mode).filter(line => line.parts.some(p => p.tone === "gold"))
    const shown = gold.slice(0, HOME_PROGRESS_SHOWN)
    if (gold.length > shown.length) shown.push({ id: "home-more", parts: [part(t("wr.more", { n: gold.length - shown.length }), "muted")] })
    return shown
}

/** A line as plain text (titles, tests). */
export function progressLineText(line: ProgressLine): string {
    return line.parts.map(p => p.text).join(" · ")
}
