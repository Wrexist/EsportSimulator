/**
 * Weekly Challenge: a Draft Cup everyone plays from the same start.
 *
 * Each calendar week (ISO week, Monday to Sunday, UTC) has one challenge:
 * the same world, the same seven opponents, the same draft pool and one
 * rule that changes the draft (a tighter budget, only young players, and
 * so on). No new pool: the deal is the deal. The best run score of the
 * week is kept on this device and can be copied to share.
 *
 * Everything here is pure: the date goes in, the challenge comes out.
 */

import { deriveSeed } from "./rng"
import { buildDraftPool, pickCupField, DRAFT_BUDGET, DRAFT_ROLES, type DraftCupDifficulty, type DraftPool, type DraftSourcePlayer, type DraftSourceTeam } from "./draft-cup"

export type WeeklyRuleId = "standard" | "tight" | "elite" | "youth" | "veterans" | "underdogs"

export interface WeeklyRule {
    id: WeeklyRuleId
    difficulty: DraftCupDifficulty
    budget: number
    /** Only players this old or younger are in the pool. */
    maxAge?: number
    /** Only players this old or older are in the pool. */
    minAge?: number
}

/**
 * The rules, in the order the weeks walk through them. Budgets stay close
 * to the normal one: the pool's price bands are built for it, and the rule
 * should change the draft, not make the cup unwinnable.
 */
export const WEEKLY_RULES: readonly WeeklyRule[] = [
    { id: "standard", difficulty: "pro", budget: DRAFT_BUDGET },
    { id: "youth", difficulty: "pro", budget: DRAFT_BUDGET, maxAge: 22 },
    { id: "tight", difficulty: "pro", budget: 85 },
    { id: "veterans", difficulty: "pro", budget: DRAFT_BUDGET, minAge: 26 },
    { id: "elite", difficulty: "elite", budget: DRAFT_BUDGET },
    { id: "underdogs", difficulty: "open", budget: 70 },
]

export interface WeeklyChallenge {
    /** ISO week, e.g. "2026-W50". */
    key: string
    year: number
    week: number
    /** Monday 00:00 UTC of the week, ISO date (YYYY-MM-DD). */
    starts: string
    /** Sunday of the week, ISO date. */
    ends: string
    rule: WeeklyRule
    /** Builds the world (buildDraftCupWorld). */
    worldSeed: number
    /** Picks the seven opponents (pickCupField). */
    fieldSeed: number
    /** Deals the pool (buildDraftPool). */
    poolSeed: number
}

/** ISO 8601 week of a date (UTC): the week with the year's first Thursday is week 1. */
export function isoWeek(date: Date): { year: number; week: number; monday: Date } {
    const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
    const weekday = day.getUTCDay() || 7 // Monday 1 … Sunday 7
    const monday = new Date(day)
    monday.setUTCDate(day.getUTCDate() - (weekday - 1))
    const thursday = new Date(day)
    thursday.setUTCDate(day.getUTCDate() + (4 - weekday))
    const year = thursday.getUTCFullYear()
    const firstThursday = new Date(Date.UTC(year, 0, 4))
    const firstMonday = new Date(firstThursday)
    firstMonday.setUTCDate(firstThursday.getUTCDate() - ((firstThursday.getUTCDay() || 7) - 1))
    const week = 1 + Math.round((monday.getTime() - firstMonday.getTime()) / (7 * 86_400_000))
    return { year, week, monday }
}

const isoDate = (d: Date) => d.toISOString().slice(0, 10)

/** Whole weeks since Monday 5 Jan 2026 (ISO 2026-W02): walks the rule list one step a week. */
function weekIndex(monday: Date): number {
    return Math.round((monday.getTime() - Date.UTC(2026, 0, 5)) / (7 * 86_400_000))
}

/** The challenge of the week `date` falls in. */
export function weeklyChallenge(date: Date = new Date()): WeeklyChallenge {
    const { year, week, monday } = isoWeek(date)
    const key = `${year}-W${String(week).padStart(2, "0")}`
    const sunday = new Date(monday)
    sunday.setUTCDate(monday.getUTCDate() + 6)
    const n = WEEKLY_RULES.length
    const rule = WEEKLY_RULES[((weekIndex(monday) % n) + n) % n]
    return {
        key, year, week,
        starts: isoDate(monday),
        ends: isoDate(sunday),
        rule,
        worldSeed: deriveSeed("weekly", key, "world"),
        fieldSeed: deriveSeed("weekly", key, "field"),
        poolSeed: deriveSeed("weekly", key, "pool"),
    }
}

/** True when a player may be drafted under the rule (age limits). */
export function ruleAllows(rule: WeeklyRule, player: Pick<DraftSourcePlayer, "age">): boolean {
    const age = player.age
    if (rule.maxAge !== undefined && (age === undefined || age > rule.maxAge)) return false
    if (rule.minAge !== undefined && (age === undefined || age < rule.minAge)) return false
    return true
}

/** The challenge a key names ("2026-W50"), or null for a malformed key. */
export function weeklyChallengeForKey(key: string): WeeklyChallenge | null {
    const m = /^(\d{4})-W(\d{2})$/.exec(key)
    if (!m) return null
    const year = Number(m[1]), week = Number(m[2])
    if (week < 1 || week > 53) return null
    // Thursday of the week lies in `year` by definition.
    const jan4 = new Date(Date.UTC(year, 0, 4))
    const thursday = new Date(jan4)
    thursday.setUTCDate(jan4.getUTCDate() - ((jan4.getUTCDay() || 7) - 4) + (week - 1) * 7)
    const challenge = weeklyChallenge(thursday)
    return challenge.key === key ? challenge : null
}

/**
 * The instant the challenge after `from` starts: the next Monday 00:00 UTC
 * (for a challenge, the Monday after its week). One instant worldwide; the
 * screens show it in the player's own time zone.
 */
export function nextWeeklyChangeAt(from: Date | Pick<WeeklyChallenge, "starts"> = new Date()): Date {
    const monday = from instanceof Date ? isoWeek(from).monday : new Date(`${from.starts}T00:00:00Z`)
    return new Date(monday.getTime() + 7 * 86_400_000)
}

/** What a run stores about its week (DraftCupState.weekly). */
export interface WeeklyRunTag {
    key: string
    rule: string
    /** Community data was active when the world was built: not the same start as everyone's. */
    modded?: boolean
}

/**
 * The challenge a run was played in (CODE-04): the dates from its week, and
 * the rule stored with the run, not the one today's rotation would give the
 * key (a later change to the rule list must not rename an old run).
 * `current` is false once that week is over (WEEKLY-09). Null for a malformed key.
 */
export function weeklyChallengeOfRun(weekly: WeeklyRunTag, now: Date = new Date()): (WeeklyChallenge & { current: boolean }) | null {
    const challenge = weeklyChallengeForKey(weekly.key)
    if (!challenge) return null
    const rule = WEEKLY_RULES.find(r => r.id === weekly.rule) ?? challenge.rule
    return { ...challenge, rule, current: challenge.key === weeklyChallenge(now).key }
}

/** The week's deal from its seeds: the seven opponents and the pool (the same for everyone on the same world). */
export function weeklyDeal(
    world: { players: DraftSourcePlayer[]; teams: DraftSourceTeam[] },
    challenge: Pick<WeeklyChallenge, "rule" | "fieldSeed" | "poolSeed">,
): { opponentIds: string[]; pool: DraftPool } {
    const byId = new Map(world.players.map(p => [p.id, p]))
    const opponentIds = pickCupField(world.teams, byId, challenge.rule.difficulty, challenge.fieldSeed)
    return { opponentIds, pool: buildDraftPool(world.players, world.teams, opponentIds, challenge.poolSeed, p => ruleAllows(challenge.rule, p)) }
}

/**
 * True when a stored deal is exactly the week's deal on this world (same
 * opponents, same options at the same prices). A deal edited in storage, or
 * dealt by a build with other game data, is not (CODE-01).
 */
export function weeklyDealMatches(
    world: { players: DraftSourcePlayer[]; teams: DraftSourceTeam[] },
    challenge: Pick<WeeklyChallenge, "rule" | "fieldSeed" | "poolSeed">,
    deal: { opponentIds: readonly string[]; pool: DraftPool },
): boolean {
    const expected = weeklyDeal(world, challenge)
    const sig = (pool: DraftPool) => DRAFT_ROLES.map(role => (pool[role] ?? []).map(o => `${o.playerId}:${o.price}:${o.overall}:${o.role}`).join(",")).join("|")
    return expected.opponentIds.length === deal.opponentIds.length
        && expected.opponentIds.every(id => deal.opponentIds.includes(id))
        && sig(expected.pool) === sig(deal.pool)
}
