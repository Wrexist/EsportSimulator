/**
 * Manager Progression System
 * Handles Career Mode unlocks, XP gains, and Manager Level persistence.
 */
import type { GameSave, ManagerDetails, ManagerXpEntry, ManagerXpSource } from "./save-types"
import { PROGRESSION_TUNING } from "@/lib/balance-tuning"
import { eventText } from "@/lib/news-ref"
import { levelUpMessageRef, levelUpTitleRef } from "@/lib/level-unlock-text"
// Call-time use only on both sides (manager-unlocks reads the constants below).
import { levelUpUnlocks, nextUnlockStep } from "./manager-unlocks"
import { managerTrainingSlots } from "./training-manager"

/**
 * Minimal shape needed by progression methods (accepts both GameSave and store
 * state). With the managed club's teams, a level-up also books its training
 * slots at once; Draft Cup and sandbox saves, and an active pro career, earn no manager XP.
 */
type GameLike = Pick<GameSave, "managerDetails" | "eventsLog" | "currentWeek"> & {
    teams?: Array<{ id: string; maxTrainingSlots: number }>
    playerTeamId?: string | null
    draftCup?: unknown
    sandbox?: unknown
    proCareer?: { retiredWeek?: number | null } | null
}

/**
 * Draft Cup / Weekly Challenge runs, sandbox saves and an active pro career
 * (the staff run the club; the player is not its manager) give no manager XP.
 * Once the pro retires, the manager career earns XP again. Every award path
 * (awardManagerXp, the per-match helpers) checks this one rule.
 */
export function managerXpBlocked(game: { draftCup?: unknown; sandbox?: unknown; proCareer?: { retiredWeek?: number | null } | null } | null | undefined): boolean {
    return !!game?.draftCup || !!game?.sandbox || (!!game?.proCareer && game.proCareer.retiredWeek == null)
}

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
     * XP the step that *reaches* `level` costs: getXPForLevel(N) = "XP to
     * advance from level N-1 to level N", so getXPForLevel(2) = 300 means
     * level 1 to level 2 costs 300 XP. Level 1 costs nothing.
     *
     * To compute "XP needed to LEVEL UP from current level", callers
     * should pass `currentLevel + 1` (see gainXP below).
     *
     * The steps come from PROGRESSION_TUNING (2026-11-28): 300, 500, 700,
     * 900, 1,200, 1,500, 1,900, 2,400, 3,000 up to level 10, then each step
     * LEVEL_STEP_GROWTH_AFTER_10 more than the one before.
     */
    static getXPForLevel(level: number): number {
        const steps = PROGRESSION_TUNING.LEVEL_STEP_XP
        if (level <= 0) return steps[0]
        if (level === 1) return 0
        if (level <= steps.length + 1) return steps[level - 2]
        return steps[steps.length - 1] + (level - (steps.length + 1)) * PROGRESSION_TUNING.LEVEL_STEP_GROWTH_AFTER_10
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
     * Grant XP to the manager, then level up. The ONE level-up routine: the
     * live match, the week tick and every other XP source end here, so the
     * level-up message is the same whichever path raised the level. Several
     * levels at once (a big award, or spare XP an older career kept from the
     * slower curve) give ONE message that lists everything they opened.
     * Levels never go down. Prefer awardManagerXp, which also logs the source.
     */
    static gainXP(game: GameLike, amount: number): { leveledUp: boolean, newLevel: number, fromLevel: number } {
        const md = game?.managerDetails
        if (!md) return { leveledUp: false, newLevel: 1, fromLevel: 1 }

        md.xp = (md.xp || 0) + amount
        const fromLevel = md.level || 1
        // `getXPForLevel(currentLevel + 1)` = cost of the NEXT level-up.
        let xpNeeded = this.getXPForLevel(fromLevel + 1)
        while (md.xp >= xpNeeded && (md.level || 1) < MANAGER_LEVEL_CAP) {
            md.xp -= xpNeeded
            md.level = (md.level || 1) + 1
            xpNeeded = this.getXPForLevel(md.level + 1)
        }
        const newLevel = md.level || 1
        const leveledUp = newLevel > fromLevel
        if (leveledUp) onManagerLevelUp(game, fromLevel, newLevel)
        return { leveledUp, newLevel, fromLevel }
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
export function awardManagerXp(game: GameLike, amount: number, source: ManagerXpSource): { leveledUp: boolean, newLevel: number, fromLevel: number, amount: number } {
    const md = game?.managerDetails
    const gain = Math.max(0, Math.round(amount))
    if (!md || gain === 0 || managerXpBlocked(game)) return { leveledUp: false, newLevel: md?.level || 1, fromLevel: md?.level || 1, amount: 0 }
    noteManagerXp(md, game.currentWeek, source, gain)
    return { ...ManagerProgression.gainXP(game, gain), amount: gain }
}

/**
 * XP for winning an event, by its tier (TournamentSaveData.tier): S_TIER,
 * A_TIER, B_TIER and C_TIER map to PROGRESSION_TUNING.TITLE_XP S/A/B/C. A
 * qualifier (QUALIFIER) hands out places, not a title, so it is worth none;
 * so is any other tier.
 */
export function titleXpForTier(tier: string | null | undefined): number {
    const m = /^([SABC])_TIER$/.exec(tier ?? "")
    return m ? PROGRESSION_TUNING.TITLE_XP[m[1] as keyof typeof PROGRESSION_TUNING.TITLE_XP] : 0
}

/** A legacy goal level reached (bronze, silver or gold). */
export function awardLegacyLevelXp(game: GameLike): { leveledUp: boolean, newLevel: number, fromLevel: number, amount: number } {
    return awardManagerXp(game, PROGRESSION_TUNING.LEGACY_LEVEL_XP, "legacy")
}

/**
 * Level up on XP already held, without adding any: the week tick runs it so
 * an older career's spare XP (worth more levels on the faster curve) is turned
 * into levels, with one combined message.
 */
export function settleManagerLevel(game: GameLike): { leveledUp: boolean, newLevel: number, fromLevel: number } {
    // Never in a Draft Cup run or an active pro career (same rule as managerLevelSettleDue):
    // the manager career is paused there, so held XP waits until it resumes.
    if (game.draftCup || (game.proCareer && game.proCareer.retiredWeek == null)) {
        const level = game.managerDetails?.level || 1
        return { leveledUp: false, newLevel: level, fromLevel: level }
    }
    return ManagerProgression.gainXP(game, 0)
}

type LoadSettleSave = GameLike & { proCareer?: { retiredWeek?: number | null } | null }

/**
 * True when a loaded career holds XP for more levels than it has (spare XP an
 * older career kept from the slower curve) or fewer training slots than its
 * level gives. Never in a Draft Cup run or an active pro career.
 */
export function managerLevelSettleDue(save: LoadSettleSave): boolean {
    const md = save.managerDetails
    if (!md || save.draftCup || (save.proCareer && save.proCareer.retiredWeek == null)) return false
    const level = md.level || 1
    if (level < MANAGER_LEVEL_CAP && (md.xp || 0) >= ManagerProgression.getXPForLevel(level + 1)) return true
    const team = save.playerTeamId ? save.teams?.find(t => t.id === save.playerTeamId) : undefined
    return !!team && (team.maxTrainingSlots ?? 10) < managerTrainingSlots(level)
}

/**
 * Once when a career is loaded, what the week tick does at its end: spare XP
 * becomes levels (one combined message) and the club books the training
 * slots the level gives. Does nothing where managerLevelSettleDue is false, so
 * a second load changes nothing.
 */
export function settleManagerLevelOnLoad(save: LoadSettleSave): { leveledUp: boolean, newLevel: number, fromLevel: number } | null {
    if (!managerLevelSettleDue(save)) return null
    const result = settleManagerLevel(save)
    const team = save.playerTeamId ? save.teams?.find(t => t.id === save.playerTeamId) : undefined
    const slots = managerTrainingSlots(save.managerDetails.level)
    if (team && (team.maxTrainingSlots ?? 10) < slots) team.maxTrainingSlots = slots
    return result
}

/** Event id of the level-up message for reaching `level` in `week`. */
export function managerLevelUpEventId(week: number, level: number): string {
    return `mgr_levelup_${week}_${level}`
}

/**
 * What a level-up does besides the level itself: the managed club books the
 * new training slots at once (the week tick re-syncs them every week too, so
 * older saves heal), and one inbox message names what opened and what is next.
 * Its text is saved as translation keys (lib/level-unlock-text.ts); the data
 * keeps the levels and the unlock list for screens that list them.
 */
function onManagerLevelUp(game: GameLike, fromLevel: number, level: number): void {
    const team = game.playerTeamId ? game.teams?.find(t => t.id === game.playerTeamId) : undefined
    const slots = managerTrainingSlots(level)
    if (team && (team.maxTrainingSlots ?? 10) < slots) team.maxTrainingSlots = slots
    if (!game.eventsLog) return
    const id = managerLevelUpEventId(game.currentWeek, level)
    if (game.eventsLog.some(e => e.id === id)) return
    const unlocks = levelUpUnlocks(fromLevel, level)
    const next = nextUnlockStep(level)
    game.eventsLog.unshift({
        id,
        week: game.currentWeek,
        type: "MANAGER_LEVEL_UP",
        data: {
            ...eventText(levelUpTitleRef(level), levelUpMessageRef({ level, fromLevel, unlocks, next })),
            newLevel: level,
            fromLevel,
            unlocks,
            ...(next ? { nextLevel: next.level } : {}),
            importance: "HIGH",
            severity: "success",
        },
        acknowledged: false,
    })
}

/** Entries of an XP log as saved; a damaged log (not a list) or a damaged entry reads as nothing. */
export function managerXpLogEntries(log: unknown): ManagerXpEntry[] {
    return Array.isArray(log) ? log.filter((e): e is ManagerXpEntry => !!e && typeof e === "object" && typeof (e as ManagerXpEntry).week === "number" && typeof (e as ManagerXpEntry).amount === "number") : []
}

/** Record a gain in the capped XP log without changing the XP itself. A damaged log is started again. */
export function noteManagerXp(md: ManagerDetails, week: number, source: ManagerXpSource, amount: number): void {
    if (amount <= 0) return
    const log: ManagerXpEntry[] = Array.isArray(md.xpLog) ? md.xpLog : (md.xpLog = [])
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
