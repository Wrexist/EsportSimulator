/**
 * Is a club out of an event that is still running (COMP-06)? The event list
 * and the event page both ask, so they say "Eliminated" at the same time.
 */
import type { TournamentSaveData } from "../save-types"

/**
 * Out when the club lost a knockout match (a single-elimination round, a
 * playoff after a Swiss or group stage, a lower-bracket match other than the
 * group's lower final, whose loser still reaches the playoff), or has three
 * losses in its Swiss table (a two-stage Major: the stage it last played).
 * League events have no elimination.
 */
export function clubEliminated(
    tournament: Pick<TournamentSaveData, "format" | "playoffBracket" | "standings" | "swissStage1">,
    teamId: string,
): boolean {
    if (tournament.format === "league") return false
    for (const m of tournament.playoffBracket ?? []) {
        if (!m.isCompleted || m.loserId !== teamId) continue
        // Swiss rounds count as losses in the table, not as knockouts.
        if (m.id.includes("_swiss_r")) continue
        // A double-elimination group: an opening or upper loss drops the club
        // to the lower bracket, and the lower final's loser goes on as 3rd seed.
        if (/_opening|_upper_|_lower_final/.test(m.id)) continue
        return true
    }
    if (tournament.format === "swiss") {
        const row = tournament.standings?.find(s => s.teamId === teamId) ?? tournament.swissStage1?.find(s => s.teamId === teamId)
        return (row?.losses ?? 0) >= 3
    }
    return false
}
