/**
 * Weekly Challenge instants (WEEKLY-02, audit 28). A challenge runs from
 * Monday 00:00 UTC to the next Monday 00:00 UTC (engine/weekly-challenge.ts),
 * the same moments for every player. These helpers turn a challenge's ISO
 * dates into those instants, so the screens can show them in the player's
 * own time zone (a player in Los Angeles gets the next challenge on Sunday
 * afternoon, one in Auckland on Monday afternoon).
 */

import type { WeeklyChallenge } from "@/engine/weekly-challenge"

const DAY_MS = 86_400_000

/** Midnight UTC of an ISO date (YYYY-MM-DD). */
function utcMidnight(iso: string): number {
    const [y, m, d] = iso.split("-").map(Number)
    return Date.UTC(y, m - 1, d)
}

/** The instant the challenge starts: its Monday, 00:00 UTC. */
export function weeklyStartsAt(challenge: Pick<WeeklyChallenge, "starts">): Date {
    return new Date(utcMidnight(challenge.starts))
}

/** The instant the next challenge replaces this one: the Monday after its Sunday, 00:00 UTC. */
export function weeklyChangesAt(challenge: Pick<WeeklyChallenge, "ends">): Date {
    return new Date(utcMidnight(challenge.ends) + DAY_MS)
}
