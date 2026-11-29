/**
 * Bracket scheduling helpers.
 *
 * Three free functions extracted from tournament-manager.ts. All operate
 * on GameSave + a bracket match descriptor; none read TournamentManager
 * instance state. Grouping them here keeps the manager focused on flow
 * control (Swiss progression, double-elim routing) instead of low-level
 * day assignment and match-row pushing.
 */

import type { GameSave, TournamentSaveData, BracketMatchSaveData, MatchSaveData } from "../save-types"
import { debug } from "@/lib/debug-logger"
import { getTournamentById } from "@/data/tournament-calendar"
import { buildInstanceId, getSeasonFromTournamentId, getSeasonFromWeek } from "../circuit-engine"

/** Append a bracket match to the tournament's playoff bracket (init lazily). */
export function addBracketMatch(tournament: TournamentSaveData, match: BracketMatchSaveData): void {
    if (!tournament.playoffBracket) tournament.playoffBracket = []
    if (!tournament.playoffBracket.some(row => row.id === match.id)) tournament.playoffBracket.push(match)
}

/**
 * Assign a day-of-week index (0=Mon … 6=Sun) for a match, preferring weekend
 * dates and avoiding double-booking either team within the same week.
 *
 * Returns the first non-conflicting day, or -1 when the week is full.
 * The scheduling boundary advances a full week instead of double-booking.
 */
export function assignMatchDay(
    save: GameSave,
    teamIds: string[],
    week: number,
    preferredDays: number[] = [5, 6, 4, 3, 2, 1, 0], // Sat, Sun, Fri, Thu, Wed, Tue, Mon
): number {
    const existingDaysUsed = [...save.scheduledMatches, ...save.completedMatches]
        .filter(m => m.week === week &&
            (teamIds.includes(m.homeTeamId) || teamIds.includes(m.awayTeamId)))
        .map(m => m.day)
        .filter((d): d is number => d !== undefined)

    for (const day of preferredDays) {
        if (week === save.currentWeek && save.timeMode === 'HYBRID_DAILY' && day < save.currentDay) continue
        if (Number.isInteger(day) && day >= 0 && day <= 6 && !existingDaysUsed.includes(day)) return day
    }
    return -1
}

/** Days each round of a one-week knockout is drawn for, by round count (COMP-05). */
const KNOCKOUT_ROUND_DAYS: Record<number, number[][]> = {
    1: [[6]],
    2: [[4, 5], [6]],
    3: [[2, 3], [4, 5], [6]], // 8 clubs: quarter-finals Wed/Thu, semi-finals Fri/Sat, final Sun
    4: [[1, 2], [3], [4, 5], [6]], // 12-16 clubs: first round Tue/Wed, quarter-finals Thu
}

/**
 * Day preference (0 = Mon … 6 = Sun) for `round` (1-based) of a one-week
 * knockout of `rounds` rounds (COMP-05): the round's own days first, then the
 * days after them, then the days before. The final and the 3rd place decider
 * are on Sunday, so the whole bracket fits its week; a club with another
 * match on those days moves on to a later day.
 */
export function knockoutRoundDays(rounds: number, round: number): number[] {
    const r = Math.max(1, Math.min(rounds, round))
    const own = KNOCKOUT_ROUND_DAYS[rounds]?.[r - 1] ?? [Math.max(0, 6 - (rounds - r))]
    const days = [...own]
    for (let d = Math.max(...own) + 1; d <= 6; d++) days.push(d)
    for (let d = Math.min(...own) - 1; d >= 0; d--) days.push(d)
    return days
}

/** A round of a one-week knockout that is already late takes the first free day of the week. */
const CATCH_UP_DAYS = [0, 1, 2, 3, 4, 5, 6]

/**
 * Day preference for a round of a one-week knockout drawn since COMP-05, by
 * week: its own days in the event's week; in a later week (a club had no day
 * left, so the round is already late) the first free day, so the rounds
 * after it can still be played that week. Undefined for every other match.
 */
function knockoutDaysFor(save: GameSave, match: BracketMatchSaveData): ((week: number) => number[]) | undefined {
    const tournament = save.tournaments.find(t => t.id === match.tournamentId)
    if (!tournament?.knockoutDays) return undefined
    const roundOf = (id: string) => Number(id.match(/_r(\d+)_m\d+$/)?.[1] ?? 0)
    const rounds = Math.max(0, ...(tournament.playoffBracket ?? []).map(m => roundOf(m.id)))
    if (rounds < 1) return undefined
    const round = match.stage === "3rd Place Decider" ? rounds : roundOf(match.id)
    if (round < 1) return undefined
    const own = knockoutRoundDays(rounds, round)
    return week => week > tournament.startWeek ? CATCH_UP_DAYS : own
}

/**
 * Last week a qualifier may play in: the week before the event it feeds
 * starts (that event's field is built on its first week). Undefined for
 * events that feed nothing.
 */
export function qualifierDeadlineWeek(save: GameSave, tournamentId: string): number | undefined {
    const tournament = save.tournaments.find(t => t.id === tournamentId)
    const target = tournament?.tier === "QUALIFIER" ? getTournamentById(tournament.id)?.qualifierFor : undefined
    const targetDef = target ? getTournamentById(target) : undefined
    if (!tournament || !targetDef) return undefined
    const season = tournament.seasonNumber ?? getSeasonFromTournamentId(tournament.id) ?? getSeasonFromWeek(tournament.startWeek)
    const start = save.tournaments.find(t => t.id === buildInstanceId(targetDef.id, season))?.startWeek ?? ((season - 1) * 52 + targetDef.startWeek)
    return start - 1
}

/**
 * Schedule a bracket match into `save.scheduledMatches`. Idempotent: returns
 * silently if the match ID already exists. Skips self-matches with a warn
 * (they typically indicate a bracket-progression bug upstream and would
 * deadlock the bracket otherwise).
 *
 * Auto-flags `isHighPressure` when the stage label contains "Final" or
 * "Semi" so the match-engine can apply pressure modifiers downstream.
 */
export function scheduleBracketMatch(save: GameSave, match: BracketMatchSaveData, preferredDays?: number[]): void {
    const existing = save.scheduledMatches.find((m: MatchSaveData) => m.id === match.id)
    if (existing || save.completedMatches.some(row => row.id === match.id)) return

    if (match.homeTeamId && match.awayTeamId) {
        if (match.homeTeamId === match.awayTeamId) {
            debug.warn(`[Match] SKIPPING - Team playing itself: ${match.id} (${match.homeTeamId} vs ${match.awayTeamId})`)
            return
        }

        const knockout = preferredDays ? undefined : knockoutDaysFor(save, match)
        const daysFor = (w: number) => knockout ? knockout(w) : preferredDays
        let week = Math.max(match.week, save.currentWeek)
        let day = assignMatchDay(save, [match.homeTeamId, match.awayTeamId], week, daysFor(week))
        // A qualifier never spills into the week its event starts (its winners
        // would miss the field, COMP-01): in its last week a club may play a
        // second match on Sunday instead.
        const deadline = qualifierDeadlineWeek(save, match.tournamentId)
        while (day < 0) {
            if (week === deadline) {
                day = 6
                break
            }
            week += 1
            day = assignMatchDay(save, [match.homeTeamId, match.awayTeamId], week, daysFor(week))
        }
        match.week = week
        const tournament = save.tournaments.find(t => t.id === match.tournamentId)
        // endWeek is the week after the last one (start + duration), as when
        // the event was created; a match played later moves it (COMP-14).
        if (tournament) tournament.endWeek = Math.max(tournament.endWeek || week + 1, week + 1)

        const scheduledMatch: MatchSaveData = {
            id: match.id,
            homeTeamId: match.homeTeamId,
            awayTeamId: match.awayTeamId,
            tournamentId: match.tournamentId,
            stage: match.stage,
            week: match.week,
            day,
            format: match.format,
            seed: match.seed,
            isHighPressure: match.stage.includes("Final") || match.stage.includes("Semi"),
        }

        save.scheduledMatches.push(scheduledMatch)
    }
}
