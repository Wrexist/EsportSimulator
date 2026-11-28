/**
 * The words of the "Up next" strip (progression B1), put together at render
 * time from the cells lib/progress-next.ts chooses, so they follow the
 * language. Also names a level's unlocks for the season review's "Next
 * season" page.
 */

import { intlLocale, ordinalLabel, t, tn, tRef } from "@/lib/i18n"
import { formatCurrency } from "@/lib/utils-extended"
import { formatGameCalendarDate, gameCalendarDate } from "@/lib/game-calendar"
import { divisionName } from "@/lib/display-names"
import type { LevelUnlock } from "@/engine/manager-unlocks"
import type { TeamSaveData } from "@/engine/save-types"
import { LEGACY_GOALS } from "@/engine/legacy-goals"
import type { CareerCell, SplitCell, WeekCell } from "@/lib/progress-next"
import { nextDrawLabel, tableSituation } from "@/components/league/league-view"
import { objectiveLabel } from "@/components/career/board-view"

/** One cell as shown: the line, its tooltip, the meter (0–100) and whether it is a reached state. */
export interface UpNextLine {
    label: string
    text: string
    title: string
    href: string
    pct?: number
    reached?: boolean
}

// lead: replace with lib/level-unlock-text.ts
export function unlockName(u: LevelUnlock): string {
    switch (u.kind) {
        case "trainingSlots": return t("wr.prog.unlock.slots", { n: u.slots })
        case "scouting": return u.tier === "REGIONAL" ? t("wr.prog.unlock.scoutRegional") : t("wr.prog.unlock.scoutInternational")
        case "clubs": return t("wr.prog.unlock.clubs", { n: u.minReputation })
    }
}

/** What a legacy goal's next level asks, with the Career page's words (components/career/LegacyGoalsPanel.tsx goalAsk). */
function legacyAsk(goalId: string, n: number): string {
    const goal = LEGACY_GOALS.find(g => g.id === goalId)
    if (!goal) return goalId
    if (goalId === "summit") return n === 1 ? t("lgl.summit.first") : t("lgl.summit.top", { n })
    if (goalId === "homegrown") return t("lgl.homegrown.desc", { n })
    return tn(`lgl.${goalId}.desc`, n)
}

const num = (n: number) => Math.round(n).toLocaleString(intlLocale())

export function weekLine(cell: WeekCell, teams: ReadonlyArray<Pick<TeamSaveData, "id" | "name">>, gameStartDate?: string | null): UpNextLine {
    const label = t("upNext.week")
    switch (cell.kind) {
        case "decisions": {
            const text = tn("upNext.week.decisions", cell.count)
            return { label, text, title: text, href: cell.href }
        }
        case "match": {
            const what = cell.isScrim ? t("common.scrim") : t("common.match")
            const team = teams.find(x => x.id === cell.opponentId)?.name ?? t("common.tbd")
            const params = { what, team }
            const text = cell.when === "now" ? t("upNext.week.matchNow", params)
                : cell.when === "week" ? (gameStartDate && cell.day !== undefined
                    ? t("upNext.week.matchOn", { ...params, day: formatGameCalendarDate(gameCalendarDate(gameStartDate, cell.week, cell.day), { weekday: "short" }) })
                    : t("upNext.week.matchThisWeek", params))
                : tn("upNext.week.matchIn", cell.weeksAway, params)
            return { label, text, title: text, href: cell.href }
        }
        case "training": {
            const text = tn("decisions.training", cell.free)
            return { label, text, title: text, href: cell.href }
        }
        case "noMatch": {
            const text = t("upNext.week.noMatch")
            return { label, text, title: text, href: cell.href }
        }
        case "advance": {
            const text = t("upNext.week.advance")
            return { label, text, title: text, href: cell.href }
        }
    }
}

function objectiveNow(o: Extract<SplitCell, { kind: "board" }>["objective"]): string {
    const cur = o.current
    if (cur === undefined) return "—"
    return o.id === "finance" ? formatCurrency(cur) : o.id === "ranking" ? `#${cur}` : o.id === "trophies" ? `${cur}` : ordinalLabel(cur)
}

export function splitLine(cell: SplitCell): UpNextLine {
    if (cell.kind === "race") {
        // One short line: the table situation (or the rounds to play before the first); the meter shows
        // the split's progress and the tooltip names the division and the rounds left.
        const situation = cell.played > 0 ? tableSituation(cell.rows, cell.teamId, cell.level)?.text : undefined
        const rounds = cell.roundsLeft > 0 ? tn("upNext.split.roundsLeft", cell.roundsLeft) : t("upNext.split.lastRound")
        const text = situation ?? (cell.played === 0 ? tn("upNext.split.toPlay", cell.total) : rounds)
        const title = [divisionName(cell.divisionName), situation, rounds].filter(Boolean).join(" · ")
        return { label: t("upNext.split"), text, title, href: cell.href, pct: cell.pct }
    }
    if (cell.kind === "board") {
        const text = t("upNext.split.board", { objective: objectiveLabel(cell.objective), now: objectiveNow(cell.objective) })
        return { label: t("upNext.split"), text, title: text, href: cell.href }
    }
    const text = nextDrawLabel(cell.split)
    return { label: t("upNext.nextSplit"), text, title: text, href: cell.href }
}

export function careerLine(cell: CareerCell): UpNextLine {
    const label = t("upNext.career")
    if (cell.kind === "level") {
        const xp = num(cell.xpToTarget)
        if (!cell.unlocks.length) {
            const text = t("upNext.career.toLevel", { xp, target: cell.targetLevel })
            return { label, text, title: text, href: cell.href, pct: cell.pct }
        }
        const text = t("upNext.career.toUnlock", { unlock: unlockName(cell.unlocks[0]), target: cell.targetLevel })
        const title = t("upNext.career.opens", { level: cell.level, target: cell.targetLevel, list: cell.unlocks.map(unlockName).join(" · "), xp })
        return { label, text, title, href: cell.href, pct: cell.pct }
    }
    if (cell.kind === "legacy") {
        const ask = legacyAsk(cell.goalId, cell.target)
        const text = cell.goalId === "summit"
            ? t("upNext.career.legacyRank", { ask, rank: cell.value > 0 ? `#${cell.value}` : "—" })
            : t("upNext.career.legacy", { ask, value: cell.value, target: cell.target })
        return { label, text, title: text, href: cell.href, pct: cell.pct }
    }
    if (cell.kind === "clubGoal") {
        const text = t("upNext.career.clubGoal", { goal: tRef(cell.titleRef) })
        return { label, text, title: text, href: cell.href }
    }
    const text = t("upNext.career.top", { level: cell.level })
    return { label, text, title: text, href: cell.href, reached: true }
}
