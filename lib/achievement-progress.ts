/**
 * Achievements on the Career page (progression A5): the count, and the
 * nearest locked achievements with their progress where it is a count.
 *
 * Pure: takes the achievement list (SteamService.getAllAchievements) and
 * the counts the unlock checks read (engine/steam-service.ts
 * checkAchievements: official career wins, club budget, Majors won). The
 * ladder targets below are the ones checkAchievements tests against; a jest
 * test unlocks each one at its target to keep the two in step.
 */

import type { Achievement } from "@/engine/steam-service"

export interface AchievementCounts {
    /** Official career wins (officialCareerWins). */
    wins: number
    /** Club budget now. */
    budget: number
    /** Majors won by the club (isMajorTournament trophies). */
    majorWins: number
}

export type AchievementMetric = keyof AchievementCounts

/** Achievements whose condition is a count, with the number checkAchievements unlocks them at. */
export const ACHIEVEMENT_TARGETS: Readonly<Record<string, { metric: AchievementMetric; target: number }>> = {
    FIRST_WIN: { metric: "wins", target: 1 },
    WIN_10: { metric: "wins", target: 10 },
    WIN_25: { metric: "wins", target: 25 },
    WIN_50: { metric: "wins", target: 50 },
    WIN_100: { metric: "wins", target: 100 },
    WIN_250: { metric: "wins", target: 250 },
    WIN_500: { metric: "wins", target: 500 },
    FIRST_MILLION: { metric: "budget", target: 1_000_000 },
    BUDGET_10M: { metric: "budget", target: 10_000_000 },
    DYNASTY: { metric: "majorWins", target: 3 },
}

export interface AchievementProgress {
    metric: AchievementMetric
    /** Capped at the target. */
    current: number
    target: number
}

export interface NearestAchievement {
    id: string
    progress?: AchievementProgress
}

export interface AchievementSummary {
    unlocked: number
    total: number
    nearest: NearestAchievement[]
}

type AchievementLike = Pick<Achievement, "id" | "hidden" | "unlocked">

/**
 * The count (every achievement, hidden ones too, as Settings counts them)
 * and the `n` nearest locked ones. Hidden locked achievements never show.
 * A count ladder (wins 1/10/25/…) offers only its lowest locked rung.
 * Nearest = largest share of its target done; achievements without a count
 * follow in their list order.
 */
export function achievementSummary(list: readonly AchievementLike[], counts: AchievementCounts, n = 3): AchievementSummary {
    const unlocked = list.filter(a => a.unlocked).length
    const rungTaken = new Set<AchievementMetric>()
    const candidates: Array<NearestAchievement & { share: number; order: number }> = []
    list.forEach((a, order) => {
        if (a.unlocked || a.hidden) return
        const rule = ACHIEVEMENT_TARGETS[a.id]
        if (!rule) { candidates.push({ id: a.id, share: 0, order }); return }
        if (rungTaken.has(rule.metric)) return
        // The list is in definition order, lowest rung first; pick the lowest locked target per ladder.
        const lowest = list.filter(b => !b.unlocked && !b.hidden && ACHIEVEMENT_TARGETS[b.id]?.metric === rule.metric)
            .sort((x, y) => ACHIEVEMENT_TARGETS[x.id].target - ACHIEVEMENT_TARGETS[y.id].target)[0]
        if (lowest.id !== a.id) return
        rungTaken.add(rule.metric)
        const raw = Number.isFinite(counts[rule.metric]) ? Math.max(0, Math.floor(counts[rule.metric])) : 0
        const current = Math.min(raw, rule.target)
        candidates.push({ id: a.id, progress: { metric: rule.metric, current, target: rule.target }, share: current / rule.target, order })
    })
    const nearest = candidates
        .sort((x, y) => y.share - x.share || x.order - y.order)
        .slice(0, Math.max(0, n))
        .map(({ id, progress }) => (progress ? { id, progress } : { id }))
    return { unlocked, total: list.length, nearest }
}
