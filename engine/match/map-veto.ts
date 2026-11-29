/**
 * Map veto + map-strength helpers.
 *
 * Extracted from match-simulation.ts (Phase I1). All three functions are
 * pure (no `this`, no shared state) and operate over Player + analyst
 * inputs to produce a deterministic 3-map BO3 selection.
 *
 * SimulationEngineV2 retains thin facade methods so external callers
 * (useLiveMatch.ts, match-simulation-slice.ts) that hit
 * `simulationEngineV2.calculateMapStrengths(...)` /
 * `simulationEngineV2.selectMapForVeto(...)` keep working unchanged.
 */

import { MAP_COMFORT_VETO_WEIGHT, mapComfort } from "./map-comfort"
import { matchRating } from "../match-rating"
import { MapId } from "@/types"
import type { Player, MapVeto, Analyst } from "@/types"
import type { SeededRNG } from "../rng"

import { ACTIVE_MAP_POOL } from "@/data/map-pool"

/**
 * Veto strength per map (0-100 scale): the roster's average match rating
 * (what the engine plays with, engine/match-rating.ts) plus the club's map
 * comfort, the only per-map difference the engine knows. Tactic, which the
 * old table weighted per map, is measured to have no effect on results.
 * Returns a defaulted-to-50 map for empty rosters so downstream veto logic
 * never sees missing entries.
 */
export function calculateMapStrengths(players: Player[], teamId?: string): Map<MapId, number> {
    const strengths = new Map<MapId, number>()
    // Map identity (map-comfort.ts): a club's best maps rank higher in its veto.
    const comfort = (map: MapId) => mapComfort(teamId, map) * MAP_COMFORT_VETO_WEIGHT
    const rating = players.length === 0 ? 50 : players.reduce((sum, p) => sum + matchRating(p), 0) / players.length
    ACTIVE_MAP_POOL.forEach(map => strengths.set(map, rating + comfort(map)))
    return strengths
}

/**
 * legacy-v2 round odds only (old checkpoints and saves): the old 0-100 table
 * where tactical maps (Nuke / Overpass) lean on tactic and aim maps
 * (Sandstone / Mirage) on skill. Kept so a legacy-v2 match plays as it did;
 * the veto uses calculateMapStrengths.
 */
export function legacyMapStrengths(players: Player[], teamId?: string): Map<MapId, number> {
    const strengths = new Map<MapId, number>()
    // Map identity (map-comfort.ts): a club's best maps rank higher in its veto.
    const comfort = (map: MapId) => mapComfort(teamId, map) * MAP_COMFORT_VETO_WEIGHT

    if (players.length === 0) {
        ACTIVE_MAP_POOL.forEach(map => strengths.set(map, 50 + comfort(map)))
        return strengths
    }

    const avgSkill = players.reduce((sum, p) => sum + p.skill, 0) / players.length
    const avgTactic = players.reduce((sum, p) => sum + p.tactic, 0) / players.length

    ACTIVE_MAP_POOL.forEach(map => {
        let strength = avgSkill

        switch (map) {
            case MapId.NUKE:
            case MapId.OVERPASS:
                strength = avgSkill * 0.4 + avgTactic * 0.6
                break
            case MapId.SANDSTONE:
            case MapId.MIRAGE:
                strength = avgSkill * 0.7 + avgTactic * 0.3
                break
            default:
                strength = avgSkill * 0.5 + avgTactic * 0.5
        }

        strengths.set(map, strength + comfort(map))
    })

    return strengths
}

/**
 * Select the best map to BAN (opponent's biggest edge) or PICK (own biggest
 * edge); both tables come from pickStrengths. Higher analyst level reduces the
 * noise added to scoring — at level 5 the analyst always picks the
 * strict best, at level 1 noise can flip the choice.
 */
export function selectMapForVeto(
    rng: SeededRNG,
    availableMaps: MapId[],
    targetStrengths: Map<MapId, number>,
    action: "BAN" | "PICK",
    analystLevel: number,
): MapId {
    // Acknowledge the parameter — BAN and PICK use the same "pick the
    // top-scoring" rule because the caller passes a different
    // strength table (opponent's vs own).
    void action

    const randomFactor = (6 - analystLevel) * 0.1 // 0.5 at L1, 0.1 at L5

    const scored = availableMaps.map(map => ({
        map,
        score: (targetStrengths.get(map) || 50) + rng.range(-randomFactor * 20, randomFactor * 20),
    }))

    scored.sort((a, b) => b.score - a.score)
    return scored[0].map
}

/**
 * What a PICK ranks (AUDIT17 MATCHENGINE-11): the picker's edge on each map,
 * own strength minus the opponent's (+50 keeps the 0-100 scale the analyst
 * noise is sized for). The engine plays the difference of the two clubs' map
 * comfort, so a map the picker likes but the opponent likes more is no pick.
 */
export function pickStrengths(own: Map<MapId, number>, opponent: Map<MapId, number>): Map<MapId, number> {
    const net = new Map<MapId, number>()
    for (const [map, value] of own) net.set(map, 50 + value - (opponent.get(map) ?? 50))
    return net
}

/**
 * Run a 5-step BO3 veto: ban / ban / pick / pick / decider.
 * Each club bans the map the other leads by most (MATCHENGINE-06: the same
 * net edge as picks, so a club never bans its own good map), home picks the
 * map it leads by most, then away does, system random-picks from the remainder.
 *
 * Returns the veto event log + the three maps the match will play.
 */
export function simulateMapVeto(
    rng: SeededRNG,
    homeTeamId: string,
    awayTeamId: string,
    homePlayers: Player[],
    awayPlayers: Player[],
    homeAnalyst?: Analyst,
    awayAnalyst?: Analyst,
    cachedHomeMapStrengths?: Map<MapId, number>,
    cachedAwayMapStrengths?: Map<MapId, number>,
    format: string = 'BO3',
): { veto: MapVeto[]; maps: MapId[] } {
    let availableMaps = [...ACTIVE_MAP_POOL]
    const veto: MapVeto[] = []
    const selectedMaps: MapId[] = []

    const homeVetoSkill = homeAnalyst ? homeAnalyst.level : 1
    const awayVetoSkill = awayAnalyst ? awayAnalyst.level : 1

    const homeMapStrengths = cachedHomeMapStrengths || calculateMapStrengths(homePlayers, homeTeamId)
    const awayMapStrengths = cachedAwayMapStrengths || calculateMapStrengths(awayPlayers, awayTeamId)
    const homePickStrengths = pickStrengths(homeMapStrengths, awayMapStrengths)
    const awayPickStrengths = pickStrengths(awayMapStrengths, homeMapStrengths)

    if (format === 'BO1') {
        while (availableMaps.length > 1) {
            const home = veto.length % 2 === 0
            const map = selectMapForVeto(rng, availableMaps, home ? awayPickStrengths : homePickStrengths, 'BAN', home ? homeVetoSkill : awayVetoSkill)
            veto.push({ teamId: home ? homeTeamId : awayTeamId, action: 'BAN', map, order: veto.length + 1 })
            availableMaps = availableMaps.filter(candidate => candidate !== map)
        }
        veto.push({ teamId: 'SYSTEM', action: 'PICK', map: availableMaps[0], order: veto.length + 1 })
        return { veto, maps: availableMaps }
    }

    // BO5 from a six-map season pool (C6): one ban each would leave no
    // decider, so the bans shrink to pool − 5, alternating from home.
    if (format === 'BO5' && availableMaps.length < 7) {
        const bans = Math.max(0, availableMaps.length - 5)
        for (let i = 0; i < bans; i++) {
            const home = i % 2 === 0
            const map = selectMapForVeto(rng, availableMaps, home ? awayPickStrengths : homePickStrengths, 'BAN', home ? homeVetoSkill : awayVetoSkill)
            veto.push({ teamId: home ? homeTeamId : awayTeamId, action: 'BAN', map, order: veto.length + 1 })
            availableMaps = availableMaps.filter(candidate => candidate !== map)
        }
        for (let i = 0; i < 4; i++) {
            const home = i % 2 === 0
            const map = selectMapForVeto(rng, availableMaps, home ? homePickStrengths : awayPickStrengths, 'PICK', home ? homeVetoSkill : awayVetoSkill)
            veto.push({ teamId: home ? homeTeamId : awayTeamId, action: 'PICK', map, order: veto.length + 1 })
            selectedMaps.push(map)
            availableMaps = availableMaps.filter(candidate => candidate !== map)
        }
        const decider = rng.pick(availableMaps)
        veto.push({ teamId: "SYSTEM", action: "PICK", map: decider, order: veto.length + 1 })
        selectedMaps.push(decider)
        return { veto, maps: selectedMaps }
    }

    // Home bans the map away leads by most — precision driven by HOME's own analyst.
    const homeBan = selectMapForVeto(rng, availableMaps, awayPickStrengths, "BAN", homeVetoSkill)
    veto.push({ teamId: homeTeamId, action: "BAN", map: homeBan, order: 1 })
    availableMaps = availableMaps.filter(m => m !== homeBan)

    // Away bans the map home leads by most — precision driven by AWAY's own analyst.
    const awayBan = selectMapForVeto(rng, availableMaps, homePickStrengths, "BAN", awayVetoSkill)
    veto.push({ teamId: awayTeamId, action: "BAN", map: awayBan, order: 2 })
    availableMaps = availableMaps.filter(m => m !== awayBan)

    // Home picks the remaining map it leads by most.
    const homePick = selectMapForVeto(rng, availableMaps, homePickStrengths, "PICK", homeVetoSkill)
    veto.push({ teamId: homeTeamId, action: "PICK", map: homePick, order: 3 })
    selectedMaps.push(homePick)
    availableMaps = availableMaps.filter(m => m !== homePick)

    // Away picks the remaining map it leads by most.
    const awayPick = selectMapForVeto(rng, availableMaps, awayPickStrengths, "PICK", awayVetoSkill)
    veto.push({ teamId: awayTeamId, action: "PICK", map: awayPick, order: 4 })
    selectedMaps.push(awayPick)
    availableMaps = availableMaps.filter(m => m !== awayPick)

    if (format === 'BO5') {
        for (const home of [true, false]) {
            const map = selectMapForVeto(rng, availableMaps, home ? homePickStrengths : awayPickStrengths, 'PICK', home ? homeVetoSkill : awayVetoSkill)
            veto.push({ teamId: home ? homeTeamId : awayTeamId, action: 'PICK', map, order: veto.length + 1 })
            selectedMaps.push(map)
            availableMaps = availableMaps.filter(candidate => candidate !== map)
        }
    }

    // System decider — random from remaining.
    const decider = rng.pick(availableMaps)
    veto.push({ teamId: "SYSTEM", action: "PICK", map: decider, order: veto.length + 1 })
    selectedMaps.push(decider)

    return { veto, maps: selectedMaps }
}
