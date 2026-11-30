/**
 * The between-maps beat of a live series (first-hours beats, 2026-11-29):
 * the map's MVP and one line from the coach, read from the finished map's
 * recorded rounds. Pure; the live page renders it on the map-end break card
 * (components/match/live/IntermissionCard.tsx). No match-engine change.
 */

import type { TextRef } from "@/lib/i18n"
import { FIRST_HOURS_BEATS } from "@/lib/balance-tuning"

const T = FIRST_HOURS_BEATS.MAP_BREAK

export interface BreakRound {
    winner: "ct" | "t"
    winningTeamId?: string
    ctTeam: string
    tTeam: string
    kills?: Array<{ playerId: string; kills: number }>
    deaths?: Array<{ playerId: string; deaths: number }>
}

export interface BreakMap {
    rounds: BreakRound[]
    mvpPlayerId?: string
}

export interface MapBreakBeat {
    mvp?: { playerId: string; kills: number; deaths: number }
    /** The coach's line; only when the managed club plays the series. */
    line?: TextRef
}

const winnerOf = (r: BreakRound) => r.winningTeamId ?? (r.winner === "ct" ? r.ctTeam : r.tTeam)

/** Kills and deaths per player over the map. */
function tally(map: BreakMap): Map<string, { kills: number; deaths: number }> {
    const out = new Map<string, { kills: number; deaths: number }>()
    const row = (id: string) => out.get(id) ?? (out.set(id, { kills: 0, deaths: 0 }), out.get(id)!)
    for (const r of map.rounds) {
        for (const k of r.kills ?? []) row(k.playerId).kills += k.kills || 0
        for (const d of r.deaths ?? []) row(d.playerId).deaths += d.deaths || 0
    }
    return out
}

/** The map's MVP: the engine's pick when it has one, else the most kills (fewest deaths on a tie). */
export function mapMvp(map: BreakMap): MapBreakBeat["mvp"] {
    const stats = tally(map)
    if (map.mvpPlayerId && stats.has(map.mvpPlayerId)) return { playerId: map.mvpPlayerId, ...stats.get(map.mvpPlayerId)! }
    let best: MapBreakBeat["mvp"]
    for (const [playerId, s] of [...stats.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        if (!best || s.kills > best.kills || (s.kills === best.kills && s.deaths < best.deaths)) best = { playerId, ...s }
    }
    return best
}

/**
 * The coach's one line after a map of a series, from the managed club's side:
 * a decider next, then how the map went (overtime, a comeback, one-sided,
 * close), then what the series score now asks for.
 */
export function coachLine(map: BreakMap, ownId: string, series: { own: number; opp: number; bestOf: number }, nextMap?: string): TextRef {
    let own = 0, opp = 0, worstDeficit = 0
    for (const r of map.rounds) {
        if (winnerOf(r) === ownId) own++
        else opp++
        worstDeficit = Math.max(worstDeficit, opp - own)
    }
    const won = own > opp
    const margin = Math.abs(own - opp)
    const overtime = own + opp > T.REGULATION_ROUNDS
    const need = Math.floor(series.bestOf / 2) + 1
    const map_ = nextMap ? { map: nextMap } : undefined
    if (series.own === need - 1 && series.opp === need - 1) return map_ ? { key: "live.beat.decider", params: map_ } : { key: "live.beat.deciderNoMap" }
    if (won) {
        if (overtime) return { key: "live.beat.wonOvertime" }
        if (worstDeficit >= T.COMEBACK_DEFICIT) return { key: "live.beat.comeback", params: { n: worstDeficit } }
        if (margin >= T.ONE_SIDED_MARGIN) return { key: "live.beat.wonBig" }
        if (series.own === need - 1) return { key: "live.beat.onePoint" }
        if (margin <= T.CLOSE_MARGIN) return { key: "live.beat.wonClose" }
        return { key: "live.beat.won" }
    }
    if (overtime) return { key: "live.beat.lostOvertime" }
    if (series.opp === need - 1) return { key: "live.beat.mustWin" }
    if (margin >= T.ONE_SIDED_MARGIN) return { key: "live.beat.lostBig" }
    if (margin <= T.CLOSE_MARGIN) return { key: "live.beat.lostClose" }
    return { key: "live.beat.lost" }
}

/** The beat for a finished map: its MVP, and the coach's line when `ownId` (the managed club) plays. */
export function mapBreakBeat(map: BreakMap | undefined, ownId: string | null, series: { own: number; opp: number; bestOf: number }, nextMap?: string): MapBreakBeat {
    if (!map || map.rounds.length === 0) return {}
    const mvp = mapMvp(map)
    return { ...(mvp ? { mvp } : {}), ...(ownId ? { line: coachLine(map, ownId, series, nextMap) } : {}) }
}
