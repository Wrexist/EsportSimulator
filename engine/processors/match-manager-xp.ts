/**
 * Per-match manager XP + win/loss + reputation update.
 *
 * Extracted from atomic-week-processor.ts processMatches (Phase M9).
 * Runs once per simulated match. Only fires when the player team is
 * on at least one side of the match.
 *
 * Effects on save.managerDetails (player team side only):
 *   - Win:  careerWins++,  XP (PROGRESSION_TUNING.WIN_XP × multiplier), reputation += 5
 *   - Loss: careerLosses++, XP (LOSS_XP × multiplier, participation),
 *           reputation -= 1 (floored at 0)
 *   - A scrim gives SCRIM_XP_FACTOR of that XP. The XP goes through
 *     awardManagerXp (logged as "match" / "scrim", levels up at once), the
 *     same routine the live match uses.
 *
 * The XP multiplier comes from any "Demo Review" (xp_gain) analyst
 * talents on the player team. Stacked across multiple analysts,
 * hard-capped at +50% to prevent unbounded acceleration.
 *
 * Draws (homeScore === awayScore) increment nothing — neither win
 * nor loss. The original inline branch had `else if`, so a draw
 * was silently a no-op; we preserve that contract here.
 */

import type { CompletedMatchSaveData, GameSave, MatchSaveData } from "../save-types"
import type { MatchResult } from "@/types"
import { getStaffPassiveBonuses } from "../talent-trees"
import { adjustManagerReputation } from "../manager-timeline"
import { awardManagerXp, managerXpBlocked } from "../manager-progression"
import { isOfficialMatch } from "../personality"
import { PROGRESSION_TUNING } from "@/lib/balance-tuning"

const ANALYST_XP_TALENT_CAP = 50 // max +50% from stacked analyst talents
export const WIN_XP_BASE = PROGRESSION_TUNING.WIN_XP
export const LOSS_XP_BASE = PROGRESSION_TUNING.LOSS_XP
export const WIN_REPUTATION_BONUS = 5
export const LOSS_REPUTATION_PENALTY = 1

/**
 * Compute the analyst-talent XP multiplier for the player team. Sums
 * the "xp_gain" passive bonus across every analyst on the player
 * team and caps at +ANALYST_XP_TALENT_CAP%.
 */
export function getAnalystXpMultiplier(save: Pick<GameSave, "staff">, playerTeamId: string): number {
    const bonus = Math.min(
        ANALYST_XP_TALENT_CAP,
        save.staff
            .filter(s => s.teamId === playerTeamId && s.role === "analyst")
            .reduce((sum, a) => {
                const passives = getStaffPassiveBonuses("analyst", a.unlockedTalentIds || [])
                return sum + (passives["xp_gain"] || 0)
            }, 0),
    )
    return 1 + bonus / 100
}

/**
 * A scrim for manager XP: practice, not an official match (a booked scrim or
 * preseason friendly has tournamentId "SCRIM" and isScrim; a match with no
 * event is a friendly too). Same rule as engine/personality isOfficialMatch.
 */
export function isScrimMatch(match: { tournamentId?: string | null; isScrim?: boolean }): boolean {
    return !isOfficialMatch(match)
}

/**
 * Manager XP one match is worth to the managed club: the win or loss base
 * times the analyst talent bonus, and a scrim SCRIM_XP_FACTOR of that. The
 * week tick, the live match and the result screen all read this, so the
 * number shown is the number given. 0 in Draft Cup and sandbox saves.
 */
export function matchManagerXpAmount(save: Pick<GameSave, "staff"> & { draftCup?: unknown; sandbox?: unknown }, playerTeamId: string, won: boolean, isScrim = false): number {
    if (managerXpBlocked(save)) return 0
    const base = (won ? WIN_XP_BASE : LOSS_XP_BASE) * getAnalystXpMultiplier(save, playerTeamId)
    return Math.round(isScrim ? base * PROGRESSION_TUNING.SCRIM_XP_FACTOR : base)
}

/** What one match's manager XP did, as stored on the completed match (CompletedMatchSaveData.managerXp). */
export type MatchManagerXp = NonNullable<CompletedMatchSaveData["managerXp"]>

/** The record of an award for the completed match, or undefined when it gave nothing. */
export function matchManagerXpRecord(award: { amount: number; fromLevel: number; newLevel: number }): MatchManagerXp | undefined {
    return award.amount > 0 ? { amount: award.amount, fromLevel: award.fromLevel, toLevel: award.newLevel } : undefined
}

/**
 * Apply post-match manager XP, win/loss, and reputation changes
 * when the player team is involved. No-op for AI-vs-AI matches.
 * Returns what the XP did (for the completed match), or undefined.
 */
export function applyMatchManagerXP(
    save: GameSave,
    match: MatchSaveData,
    result: MatchResult,
    playerTeamId: string,
): MatchManagerXp | undefined {
    if (!save.managerDetails) return undefined

    let winnerId: string | null = null
    if (result.homeScore > result.awayScore) winnerId = match.homeTeamId
    else if (result.awayScore > result.homeScore) winnerId = match.awayTeamId
    // Draw: winnerId stays null → no XP / no W / no L (preserves original
    // `else if` contract from the inline code).

    const scrim = isScrimMatch(match)
    const source = scrim ? "scrim" : "match"

    // Only results the week simulates for the manager reach here (a fixture
    // the manager did not play); the reputation log says so (Phase 5.1).
    if (winnerId === playerTeamId) {
        save.managerDetails.careerWins++
        const award = awardManagerXp(save, matchManagerXpAmount(save, playerTeamId, true, scrim), source)
        adjustManagerReputation(save, WIN_REPUTATION_BONUS, "Auto-played win")
        return matchManagerXpRecord(award)
    } else if (match.homeTeamId === playerTeamId || match.awayTeamId === playerTeamId) {
        // Loss OR draw where player participated.
        // (Original code's else-if path actually fires for draws too,
        // because winnerId stays null. That's marginally weird game
        // design but we preserve behavior — flagging here for future
        // attention via a test.)
        save.managerDetails.careerLosses++
        const award = awardManagerXp(save, matchManagerXpAmount(save, playerTeamId, false, scrim), source)
        adjustManagerReputation(save, -LOSS_REPUTATION_PENALTY, "Auto-played loss")
        return matchManagerXpRecord(award)
    }
    return undefined
}
