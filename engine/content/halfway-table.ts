/**
 * Halfway-table moment (first-hours beats, 2026-11-29; PROPOSAL item 6).
 *
 * Split 1 runs to week 24, so a new career meets no season beat inside its
 * first two hours. When the managed club's division has played its first
 * half of rounds (round 9 of 18), a full-screen moment shows the table, the
 * club's place, the gap to the promotion places (the title in Division 1;
 * the gap to safety for a club in the relegation places or with survival as
 * its target), its best player of the half and one line from the board.
 *
 * Once per split and division: the moment key `halfway:<divisionId>` and a
 * `once:` id the save compactor keeps. Not in a Draft Cup. A club that joins
 * a division long after its halfway round (a new job) gets none for it.
 *
 * Pure and deterministic: reads the save only, no RNG.
 */

import type { GameSave, LeagueDivision, LeagueSplit } from "../save-types"
import { queueMoment, type HalfwayTableMoment } from "../moments"
import { FIRST_HOURS_BEATS, LEAGUE_TUNING } from "@/lib/balance-tuning"

const T = FIRST_HOURS_BEATS.HALFWAY

/** Dedup id kept in acknowledgedEventIds (the compactor keeps `once:` ids). */
export const halfwayOnceId = (divisionId: string) => `once:halfway:${divisionId}`
export const halfwayMomentKey = (divisionId: string) => `halfway:${divisionId}`

/** The division's round count and its halfway round (ceil(rounds / 2)); 0 when it has no fixtures. */
export function halfwayRound(div: Pick<LeagueDivision, "fixtures">): { round: number; rounds: number } {
    const rounds = div.fixtures.reduce((m, f) => Math.max(m, f.round), 0)
    return { round: Math.ceil(rounds / 2), rounds }
}

/**
 * True once every fixture of the first half has a result and the division
 * is still running (a division of 3 rounds or fewer has no halfway beat).
 */
export function halfwayReached(div: Pick<LeagueDivision, "fixtures" | "completed">): boolean {
    if (div.completed) return false
    const { round, rounds } = halfwayRound(div)
    if (rounds < 4) return false
    const firstHalf = div.fixtures.filter(f => f.round <= round)
    return firstHalf.length > 0 && firstHalf.every(f => !!f.result) && div.fixtures.some(f => !f.result)
}

type HalfwaySave = Pick<GameSave, "currentWeek" | "teams" | "players" | "completedMatches" | "boardState" | "proCareer" | "playerTeamId">

/** The club's best player over its league matches of this division so far (current squad only). */
function bestOfHalf(save: HalfwaySave, div: LeagueDivision, teamId: string): HalfwayTableMoment["best"] {
    const team = save.teams.find(t => t.id === teamId)
    if (!team) return undefined
    const roster = new Set(team.rosterIds)
    const fixtureIds = new Set(div.fixtures.filter(f => f.result && (f.home === teamId || f.away === teamId)).map(f => f.id))
    const tally = new Map<string, { sum: number; matches: number; kills: number; deaths: number }>()
    let played = 0
    for (const cm of save.completedMatches) {
        if (!fixtureIds.has(cm.id)) continue
        played++
        for (const [pid, st] of Object.entries(cm.result?.playerStats ?? {})) {
            if (!roster.has(pid) || !st || typeof st.rating !== "number" || !Number.isFinite(st.rating)) continue
            const row = tally.get(pid) ?? { sum: 0, matches: 0, kills: 0, deaths: 0 }
            row.sum += st.rating
            row.matches++
            row.kills += st.kills || 0
            row.deaths += st.deaths || 0
            tally.set(pid, row)
        }
    }
    const min = Math.max(1, Math.ceil(played * T.BEST_PLAYER_MIN_SHARE))
    let best: HalfwayTableMoment["best"]
    for (const [pid, row] of [...tally.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        if (row.matches < min) continue
        const rating = Math.round((row.sum / row.matches) * 100) / 100
        if (best && (rating < best.rating || (rating === best.rating && row.kills <= best.kills))) continue
        const p = save.players.find(x => x.id === pid)
        if (!p) continue
        best = { playerId: pid, name: p.nickname || p.name || pid, rating, matches: row.matches, kills: row.kills, deaths: row.deaths }
    }
    return best
}

/** The board's read of the table against its league objective for this division. */
function boardRead(save: HalfwaySave, div: LeagueDivision, position: number): HalfwayTableMoment["board"] {
    if (save.proCareer && save.proCareer.retiredWeek == null) return undefined
    const board = save.boardState
    if (!board || board.teamId !== save.playerTeamId) return undefined
    const objective = board.objectives?.find(o => o.id === "league" && o.divisionId === div.id)
    if (!objective || !Number.isFinite(objective.target)) return undefined
    const target = objective.target
    const mood = position <= Math.max(1, target - T.BOARD_AHEAD_PLACES) && position < target ? "ahead"
        : position <= target ? "onTrack"
            : position <= target + T.BOARD_BEHIND_PLACES ? "behind" : "worried"
    return { mood, target }
}

/** The moment for the managed club's division as its table reads now (null if the club is not in it). */
export function buildHalfwayMoment(save: HalfwaySave, split: Pick<LeagueSplit, "season" | "split" | "divisions">, div: LeagueDivision, teamId: string): HalfwayTableMoment | null {
    const index = div.standings.findIndex(s => s.teamId === teamId)
    if (index < 0) return null
    const names = new Map(save.teams.map(t => [t.id, t.name]))
    const rows = div.standings.map(s => ({ teamId: s.teamId, name: names.get(s.teamId) ?? s.teamId, played: s.played, wins: s.wins, losses: s.losses, points: s.points }))
    const position = index + 1
    const zone: HalfwayTableMoment["zone"] = div.level > 1 ? "promotion" : "title"
    const zoneSize = Math.min(rows.length, zone === "promotion" ? LEAGUE_TUNING.PROMOTED : 1)
    const mine = rows[index].points
    // In the zone: the lead over the first club outside it; outside: the deficit to its last place.
    const gap = position <= zoneSize
        ? mine - (rows[zoneSize]?.points ?? mine)
        : rows[zoneSize - 1].points - mine
    const { round, rounds } = halfwayRound(div)
    const bottom = Math.max(div.level, ...split.divisions.filter(d => d.region === div.region).map(d => d.level))
    const relegationSize = div.level < bottom ? Math.min(LEAGUE_TUNING.RELEGATED, Math.max(0, rows.length - zoneSize)) : 0
    const best = bestOfHalf(save, div, teamId)
    const board = boardRead(save, div, position)
    // MODES-08: in the relegation places, or with survival as the board's target, the gap that matters is to safety.
    const safeLine = rows.length - relegationSize
    const safety = relegationSize > 0 && safeLine > 0 && (position > safeLine || board?.target === safeLine)
        ? { line: safeLine, gap: position > safeLine ? rows[safeLine - 1].points - mine : mine - (rows[safeLine]?.points ?? mine) }
        : undefined
    return {
        key: halfwayMomentKey(div.id),
        kind: "halfway-table",
        week: save.currentWeek,
        divisionId: div.id,
        divisionName: div.name,
        level: div.level,
        season: split.season,
        split: split.split,
        round,
        rounds,
        rows,
        position,
        zone,
        zoneSize,
        relegationSize,
        gap,
        ...(best ? { best } : {}),
        ...(board ? { board } : {}),
        ...(safety ? { safety } : {}),
    }
}

/**
 * Week tick hook (after the league harvest): queue the halfway moment for
 * the managed club's division the week its first half is complete. Returns
 * true when it was queued.
 */
export function queueHalfwayTableMoment(save: GameSave, teamId: string): boolean {
    if (save.draftCup) return false
    const split = save.league?.current
    if (!split || split.completed) return false
    const div = split.divisions.find(d => d.teamIds.includes(teamId))
    if (!div || !halfwayReached(div)) return false
    const once = halfwayOnceId(div.id)
    if (save.acknowledgedEventIds?.includes(once)) return false
    const { round } = halfwayRound(div)
    const lastWeek = div.fixtures.filter(f => f.round <= round).reduce((m, f) => Math.max(m, f.week), 0)
    if (save.currentWeek - lastWeek > T.MAX_WEEKS_LATE) return false
    const moment = buildHalfwayMoment(save, split, div, teamId)
    if (!moment) return false
    if (!save.acknowledgedEventIds) save.acknowledgedEventIds = []
    save.acknowledgedEventIds.push(once)
    return queueMoment(save, moment)
}
