/**
 * Owner decision B8 (MARKET-12): a free agent will not join a club more than
 * FREE_AGENT_MAX_DIVISIONS_BELOW divisions below his level. Same rule for
 * computer clubs and for the manager's offers.
 *
 * His level is read in the club's own league region: the best division
 * (lowest number) whose clubs field, on average, a starting five he is at
 * least as good as (each club's first five by OVR, averaged over the
 * division). A player below every division's average is at the bottom
 * division's level, so he refuses nobody.
 *
 * A club short of five players is never refused: the emergency fill and a
 * new club's first five sign as before. Before the league is drawn (no
 * divisions yet) nobody is refused either.
 */

import type { GameSave, PlayerSaveData, TeamSaveData } from "./save-types"
import { evaluatePlayer } from "./player-evaluation"

export const FREE_AGENT_MAX_DIVISIONS_BELOW = 2

type LevelSave = Pick<GameSave, "league" | "teams" | "players" | "currentWeek">

interface LevelTable {
    key: string
    /** Region → divisions best first, with the average starting-five OVR of their clubs. */
    ladders: Map<string, { level: number; strength: number }[]>
    /** Club id → its division's region and level. */
    clubs: Map<string, { region: string; level: number }>
    ovr: Map<string, number>
}

// One table per save object and week: the week tick works on one save, so
// every club's signing check in a week reads the same ladder.
const tables = new WeakMap<object, LevelTable>()

function levelTable(save: LevelSave): LevelTable | null {
    const split = save.league?.current
    if (!split?.divisions?.length) return null
    const key = `${save.currentWeek}|${split.id}`
    const cached = tables.get(save)
    if (cached && cached.key === key) return cached
    const byId = new Map(save.players.map(p => [p.id, p]))
    const ovr = new Map<string, number>()
    const ovrOf = (p: PlayerSaveData) => {
        let v = ovr.get(p.id)
        if (v === undefined) { v = evaluatePlayer(p, undefined, undefined, save.currentWeek).overallRating; ovr.set(p.id, v) }
        return v
    }
    const teamsById = new Map(save.teams.map(t => [t.id, t]))
    const ladders = new Map<string, { level: number; strength: number }[]>()
    const clubs = new Map<string, { region: string; level: number }>()
    for (const d of split.divisions) {
        const strengths: number[] = []
        for (const id of d.teamIds) {
            clubs.set(id, { region: d.region, level: d.level })
            const five = (teamsById.get(id)?.rosterIds ?? []).map(pid => byId.get(pid)).filter((p): p is PlayerSaveData => !!p && !p.isRetired).slice(0, 5)
            if (five.length === 5) strengths.push(five.reduce((s, p) => s + ovrOf(p), 0) / 5)
        }
        if (!strengths.length) continue
        const list = ladders.get(d.region) ?? []
        list.push({ level: d.level, strength: strengths.reduce((a, b) => a + b, 0) / strengths.length })
        ladders.set(d.region, list)
    }
    for (const list of ladders.values()) list.sort((a, b) => a.level - b.level)
    const table: LevelTable = { key, ladders, clubs, ovr }
    tables.set(save, table)
    return table
}

export interface FreeAgentRefusal {
    /** The division he is good enough for, in the club's region. */
    level: number
    /** The club's division. */
    clubLevel: number
}

/**
 * Why `player` (a free agent) will not sign for `team`, or null when he
 * would. See the module comment for the rule.
 */
export function freeAgentRefusal(save: LevelSave, player: PlayerSaveData, team: Pick<TeamSaveData, "id" | "rosterIds">): FreeAgentRefusal | null {
    if (team.rosterIds.length < 5) return null
    const table = levelTable(save)
    const club = table?.clubs.get(team.id)
    const ladder = club ? table!.ladders.get(club.region) : undefined
    if (!table || !club || !ladder?.length) return null
    let ovr = table.ovr.get(player.id)
    if (ovr === undefined) { ovr = evaluatePlayer(player, undefined, undefined, save.currentWeek).overallRating; table.ovr.set(player.id, ovr) }
    const level = (ladder.find(d => ovr! >= d.strength) ?? ladder[ladder.length - 1]).level
    return club.level - level > FREE_AGENT_MAX_DIVISIONS_BELOW ? { level, clubLevel: club.level } : null
}
