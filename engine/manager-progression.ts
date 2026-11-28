/**
 * Manager Progression System
 * Handles Career Mode unlocks, XP gains, and Manager Level persistence.
 */
import type { GameSave, ManagerDetails, ManagerXpEntry, ManagerXpSource } from "./save-types"

/** Minimal shape needed by progression methods (accepts both GameSave and store state) */
type GameLike = Pick<GameSave, "managerDetails" | "eventsLog" | "currentWeek">

export const MANAGER_LEVEL_KEY = "cs2_manager_level"
export const CAREER_MODE_ENABLED_KEY = "cs2_career_mode_enabled"

export enum ManagerTier {
    ROOKIE = 3,    // Start here
    CHALLENGER = 2, // Mid tier
    ELITE = 1       // Top tier
}

export const TIER_THRESHOLDS = {
    [ManagerTier.ELITE]: 10,   // Level 10 needed for Tier 1
    [ManagerTier.CHALLENGER]: 5, // Level 5 needed for Tier 2
    [ManagerTier.ROOKIE]: 1    // Level 1 (Default) for Tier 3
}

export const TEAM_REP_TIERS = {
    TIER_1_MIN_REP: 75, // Top global orgs (reputation is 0-100 scale)
    TIER_2_MIN_REP: 40, // Mid-table
    // Below 40 is Tier 3
}

// XP required to reach each level (cumulative thresholds per level)
const XP_PER_LEVEL = [0, 500, 1200, 2000, 3500, 5000, 7500, 10000, 15000, 20000]

/** Difficulty multipliers used across AI, economy, and match systems */
export const DIFFICULTY_MODIFIERS: Record<string, { aiBudget: number, aiAggression: number, matchStrength: number, income: number }> = {
    easy:      { aiBudget: 0.8, aiAggression: 0.7, matchStrength: 0.9, income: 1.2 },
    normal:    { aiBudget: 1.0, aiAggression: 1.0, matchStrength: 1.0, income: 1.0 },
    hard:      { aiBudget: 1.3, aiAggression: 1.3, matchStrength: 1.1, income: 0.85 },
    legendary: { aiBudget: 1.6, aiAggression: 1.5, matchStrength: 1.2, income: 0.7 },
}

/** Highest manager level. */
export const MANAGER_LEVEL_CAP = 20
/** How many XP gains `managerDetails.xpLog` keeps. */
export const MANAGER_XP_LOG_CAP = 40

export class ManagerProgression {
    /**
     * Get cumulative XP required to *reach* a given level from the
     * previous level. Table semantic: getXPForLevel(N) = "XP to advance
     * from level N-1 to level N". So getXPForLevel(2) = 500 means
     * level-1-to-level-2 costs 500 XP.
     *
     * To compute "XP needed to LEVEL UP from current level", callers
     * should pass `currentLevel + 1` (see atomic-week-processor and
     * gainXP below).
     */
    static getXPForLevel(level: number): number {
        if (level <= 0) return 500
        // `??` (not `||`) preserves the table[0]=0 entry — getXPForLevel(1)
        // returns 0 because "reaching level 1 from level 0" costs nothing.
        // The previous `|| 20000` fallback silently returned 20000 for
        // any falsy table entry, including the legitimate 0 at index 0,
        // which made level-1 progression require 40× the intended XP.
        if (level <= 10) return XP_PER_LEVEL[level - 1] ?? 20000
        return 20000 + (level - 10) * 5000 // Linear after 10
    }

    /**
     * Get manager level from game state (or fallback to 1)
     */
    static getManagerLevel(game?: GameLike): number {
        if (game?.managerDetails?.level) return game.managerDetails.level
        return 1
    }

    /**
     * Legacy no-op retained for callers that still invoke this method.
     */
    static setManagerLevel(level: number): void {
        void level
    }

    /**
     * Grant XP to the manager. Handles level-ups and events.
     */
    static gainXP(game: GameLike, amount: number): { leveledUp: boolean, newLevel: number } {
        const md = game?.managerDetails
        if (!md) return { leveledUp: false, newLevel: 1 }

        md.xp = (md.xp || 0) + amount
        // `getXPForLevel(currentLevel + 1)` = cost of the NEXT level-up.
        // Pre-fix this called `getXPForLevel(md.level)` which returned
        // the cost of the level transition already completed (or worse,
        // 0 once the table[0] fallback bug was fixed → infinite while).
        let xpNeeded = this.getXPForLevel((md.level || 1) + 1)

        let leveledUp = false
        while (md.xp >= xpNeeded && (md.level || 1) < 20) {
            md.xp -= xpNeeded
            md.level = (md.level || 1) + 1
            leveledUp = true
            xpNeeded = this.getXPForLevel(md.level + 1)
        }

        if (leveledUp && game.eventsLog) {
            game.eventsLog.unshift({
                id: `mgr_levelup_${game.currentWeek}_${md.level}`,
                week: game.currentWeek,
                type: "MANAGER_LEVEL_UP",
                data: {
                    description: `Manager leveled up to Level ${md.level}!`,
                    importance: "HIGH"
                },
                acknowledged: false
            })
        }

        return { leveledUp, newLevel: md.level || 1 }
    }

    /**
     * Determine a team's tier based on reputation
     */
    static getTeamTier(reputation: number): ManagerTier {
        if (reputation >= TEAM_REP_TIERS.TIER_1_MIN_REP) return ManagerTier.ELITE
        if (reputation >= TEAM_REP_TIERS.TIER_2_MIN_REP) return ManagerTier.CHALLENGER
        return ManagerTier.ROOKIE
    }

    /**
     * Check if a team is unlocked for the current manager
     */
    static isTeamUnlocked(reputation: number, currentLevel: number): boolean {
        const teamTier = this.getTeamTier(reputation)
        const requiredLevel = TIER_THRESHOLDS[teamTier]
        return currentLevel >= requiredLevel
    }

    /**
     * Get required level text for display
     */
    static getRequiredLevel(reputation: number): number {
        const teamTier = this.getTeamTier(reputation)
        return TIER_THRESHOLDS[teamTier]
    }
}

/**
 * The one way to give the manager XP outside the per-match helpers: adds the
 * XP (levelling up as needed) and notes the gain with its source in
 * `managerDetails.xpLog`, so the weekly report and the result screen can name
 * where it came from. Amounts of zero or less do nothing.
 */
export function awardManagerXp(game: GameLike, amount: number, source: ManagerXpSource): { leveledUp: boolean, newLevel: number, amount: number } {
    const md = game?.managerDetails
    const gain = Math.max(0, Math.round(amount))
    if (!md || gain === 0) return { leveledUp: false, newLevel: md?.level || 1, amount: 0 }
    noteManagerXp(md, game.currentWeek, source, gain)
    return { ...ManagerProgression.gainXP(game, gain), amount: gain }
}

/** Record a gain in the capped XP log without changing the XP itself. */
export function noteManagerXp(md: ManagerDetails, week: number, source: ManagerXpSource, amount: number): void {
    if (amount <= 0) return
    const log: ManagerXpEntry[] = md.xpLog ?? (md.xpLog = [])
    log.push({ week, source, amount })
    if (log.length > MANAGER_XP_LOG_CAP) log.splice(0, log.length - MANAGER_XP_LOG_CAP)
}

export interface ManagerXpProgress {
    level: number
    /** XP held inside the current level. */
    xp: number
    /** XP the next level costs (0 at the level cap). */
    xpForNext: number
    /** XP still missing for the next level (0 at the level cap). */
    xpToNext: number
    /** 0-100, how far through the current level. */
    pct: number
    atCap: boolean
}

/** Where the manager stands inside the current level; every screen that shows the XP bar reads this. */
export function managerXpProgress(md: Pick<ManagerDetails, "level" | "xp"> | null | undefined): ManagerXpProgress {
    const level = Math.max(1, md?.level || 1)
    const xp = Math.max(0, md?.xp || 0)
    if (level >= MANAGER_LEVEL_CAP) return { level, xp, xpForNext: 0, xpToNext: 0, pct: 100, atCap: true }
    const xpForNext = ManagerProgression.getXPForLevel(level + 1)
    const xpToNext = Math.max(0, xpForNext - xp)
    const pct = xpForNext > 0 ? Math.max(0, Math.min(100, (xp / xpForNext) * 100)) : 100
    return { level, xp, xpForNext, xpToNext, pct, atCap: false }
}

/** All XP earned so far: the cost of every level reached plus the XP inside the current one. */
export function managerTotalXp(md: Pick<ManagerDetails, "level" | "xp"> | null | undefined): number {
    const level = Math.max(1, md?.level || 1)
    let total = Math.max(0, md?.xp || 0)
    for (let l = 2; l <= level; l++) total += ManagerProgression.getXPForLevel(l)
    return total
}

/** Manager XP gained in one week, summed per source (empty when nothing was logged). */
export function managerXpInWeek(md: Pick<ManagerDetails, "xpLog"> | null | undefined, week: number): { total: number, bySource: Partial<Record<ManagerXpSource, number>> } {
    const bySource: Partial<Record<ManagerXpSource, number>> = {}
    let total = 0
    for (const e of md?.xpLog ?? []) {
        if (e.week !== week) continue
        bySource[e.source] = (bySource[e.source] ?? 0) + e.amount
        total += e.amount
    }
    return { total, bySource }
}
