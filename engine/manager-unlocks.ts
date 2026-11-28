/**
 * What each manager level opens, in one place.
 *
 * Four systems read the manager level: weekly training slots, scouting reach,
 * which clubs will hire you, and job-offer odds. This module turns the first
 * three into a list a screen can show ("level 5 opens Regional scouting"), so
 * the level-up message, the Career ladder and the Home strip can never
 * disagree with the rules. It holds no numbers of its own: every value comes
 * from the module that enforces it.
 */
import { MANAGER_LEVEL_CAP, TEAM_REP_TIERS, TIER_THRESHOLDS, ManagerTier } from "./manager-progression"
import { SCOUTING_TIER_MANAGER_REQUIREMENTS } from "./academy-constants"
import { managerTrainingSlots } from "./training-manager"

export type LevelUnlock =
    /** One more weekly training slot; `slots` is the new total. */
    | { kind: "trainingSlots"; slots: number }
    /** A scouting reach opens without the academy level it otherwise needs. */
    | { kind: "scouting"; tier: "REGIONAL" | "INTERNATIONAL" }
    /** Clubs with at least this reputation will hire you (new careers and job offers). */
    | { kind: "clubs"; minReputation: number }

export interface LevelStep {
    level: number
    unlocks: LevelUnlock[]
}

/** What reaching exactly this level opens (empty for most levels). */
export function levelUnlocks(level: number): LevelUnlock[] {
    const out: LevelUnlock[] = []
    if (level < 2 || level > MANAGER_LEVEL_CAP) return out
    const slots = managerTrainingSlots(level)
    if (slots > managerTrainingSlots(level - 1)) out.push({ kind: "trainingSlots", slots })
    if (level === SCOUTING_TIER_MANAGER_REQUIREMENTS.REGIONAL) out.push({ kind: "scouting", tier: "REGIONAL" })
    if (level === SCOUTING_TIER_MANAGER_REQUIREMENTS.INTERNATIONAL) out.push({ kind: "scouting", tier: "INTERNATIONAL" })
    if (level === TIER_THRESHOLDS[ManagerTier.CHALLENGER]) out.push({ kind: "clubs", minReputation: TEAM_REP_TIERS.TIER_2_MIN_REP })
    if (level === TIER_THRESHOLDS[ManagerTier.ELITE]) out.push({ kind: "clubs", minReputation: TEAM_REP_TIERS.TIER_1_MIN_REP })
    return out
}

/** The next level above `level` that opens something, or null when nothing is left. */
export function nextUnlockStep(level: number): LevelStep | null {
    for (let l = Math.max(1, level) + 1; l <= MANAGER_LEVEL_CAP; l++) {
        const unlocks = levelUnlocks(l)
        if (unlocks.length > 0) return { level: l, unlocks }
    }
    return null
}

/** Every level from `from` to `to` (inclusive) that opens something, lowest first. */
export function levelLadder(from = 2, to = MANAGER_LEVEL_CAP): LevelStep[] {
    const steps: LevelStep[] = []
    for (let l = Math.max(2, from); l <= Math.min(MANAGER_LEVEL_CAP, to); l++) {
        const unlocks = levelUnlocks(l)
        if (unlocks.length > 0) steps.push({ level: l, unlocks })
    }
    return steps
}
