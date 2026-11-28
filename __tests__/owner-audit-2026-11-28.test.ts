/**
 * Owner decisions of the 2026-11-28 audit.
 *  - B8 (MARKET-12): a free agent refuses clubs more than two divisions below
 *    his level, for computer clubs and for the manager; clubs short of five
 *    still sign.
 *  - B10 (NEWPLAYER-21): the Elite Circuit events have no season in their names.
 */
import { produce, enableMapSet } from "immer"
import { freeAgentRefusal, FREE_AGENT_MAX_DIVISIONS_BELOW } from "@/engine/free-agent-level"
import { signFreeAgent } from "@/engine/ai/roster-management"
import { fillAIRosterToFive } from "@/engine/ai/club-budget"
import { evaluatePlayer } from "@/engine/player-evaluation"
import { createTransferContractSlice } from "@/store/slices/transfer-contract-slice"
import type { GameSave, PlayerSaveData, TeamSaveData } from "@/engine/save-types"
import type { StoreState } from "@/store/types"
import { FULL_TOURNAMENT_CALENDAR, getTournamentById } from "@/data/tournament-calendar"
import { instanceName } from "@/lib/tournament-instances"

enableMapSet()

const STATS = ["skill", "rifle", "awp", "pistol", "grenades", "creativity", "clutch", "tactic", "leader", "teamwork", "reaction", "eyesight", "entry", "trading"]

function makePlayer(id: string, level: number, overrides: Partial<PlayerSaveData> = {}): PlayerSaveData {
    return {
        id, nickname: id, firstName: id, lastName: "P", age: 24, nationality: "SE", role: "RIFLER",
        ...Object.fromEntries(STATS.map(s => [s, level])),
        morale: 75, form: 70, fatigue: 0, energy: 100, maxEnergy: 100,
        level: 1, xp: 0, xpToNextLevel: 1000, talentPoints: 0, unlockedTalentIds: [], majorWins: 0, matchesPlayed: 0,
        totalKills: 0, totalDeaths: 0, totalMVPs: 0, potential: Math.min(99, level + 5),
        ...overrides,
    } as unknown as PlayerSaveData
}

function makeTeam(id: string, rosterIds: string[], overrides: Partial<TeamSaveData> = {}): TeamSaveData {
    return {
        id, name: id, shortName: id.slice(0, 4).toUpperCase(), budget: 1_000_000, rosterIds, staffIds: [],
        trophies: [], facilities: [], sponsors: [{ id: "backer", name: "Backer", tier: "STANDARD", weeklyPayout: 60_000, remainingWeeks: 52 }],
        fanbase: 1000, reputation: 50, region: "EU", facilitiesLevel: 1,
        financialState: "STABLE", weeklyNet: 5000, runwayWeeks: 50, worldRanking: 20,
        trainingSlotsUsed: 0, maxTrainingSlots: 10, elo: 1500, leagueTier: "B_TIER", recentForm: [],
        ...overrides,
    } as unknown as TeamSaveData
}

/** Four Europe divisions, one club each, starting fives of 85 / 75 / 65 / 55; club "d4" plays in Division 4. */
function world(star = 90) {
    const levels = [85, 75, 65, 55]
    const players: PlayerSaveData[] = []
    const teams: TeamSaveData[] = levels.map((v, i) => {
        const ids = [0, 1, 2, 3, 4].map(n => `d${i + 1}_p${n}`)
        ids.forEach(id => players.push(makePlayer(id, v)))
        return makeTeam(`d${i + 1}`, ids)
    })
    players.push(makePlayer("star", star, { role: "AWPER" }), makePlayer("journeyman", 56, { role: "AWPER" }))
    const save = {
        saveVersion: 12, saveId: "b8", currentWeek: 5, currentDay: 6, lastRngSeed: 1, playerTeamId: "d4",
        teams, players, contracts: [], staff: [], tournaments: [], scheduledMatches: [], completedMatches: [],
        financeLedger: [], eventsLog: [], newsFeed: [], transferHistory: [], scoutedPlayers: [], academyPlayers: [],
        league: { current: { id: "s1_1", season: 1, split: 1, firstWeek: 2, lastWeek: 24, divisions: teams.map((t, i) => ({
            id: `eu_${i + 1}`, region: "EUROPE", level: i + 1, name: `Europe Division ${i + 1}`, format: "DOUBLE", teamIds: [t.id], fixtures: [], standings: [],
        })) } },
    } as unknown as GameSave
    return save
}

describe("B8 (MARKET-12): free agents and the club's division", () => {
    test("the rule: more than two divisions below his level is refused", () => {
        expect(FREE_AGENT_MAX_DIVISIONS_BELOW).toBe(2)
        const save = world()
        const star = save.players.find(p => p.id === "star")!
        expect(evaluatePlayer(star, undefined, undefined, 5).overallRating).toBeGreaterThan(80)
        const team = (id: string) => save.teams.find(t => t.id === id)!
        expect(freeAgentRefusal(save, star, team("d4"))).toEqual({ level: 1, clubLevel: 4 })
        expect(freeAgentRefusal(save, star, team("d3"))).toBeNull()
        // A player of the bottom division's standard refuses nobody.
        expect(freeAgentRefusal(save, save.players.find(p => p.id === "journeyman")!, team("d4"))).toBeNull()
    })

    test("a club short of five, and a world before the league draw, are never refused", () => {
        const save = world()
        const star = save.players.find(p => p.id === "star")!
        const d4 = save.teams.find(t => t.id === "d4")!
        expect(freeAgentRefusal(save, star, { ...d4, rosterIds: d4.rosterIds.slice(0, 4) })).toBeNull()
        expect(freeAgentRefusal({ ...save, league: undefined } as GameSave, star, d4)).toBeNull()
    })

    test("a computer club far below him signs the next free agent instead", () => {
        const save = world()
        const d4 = save.teams.find(t => t.id === "d4")!
        save.playerTeamId = "d1"
        signFreeAgent(d4, save)
        expect(d4.rosterIds).not.toContain("star")
        expect(d4.rosterIds).toContain("journeyman")
        // Two divisions below is still close enough.
        const d3 = save.teams.find(t => t.id === "d3")!
        signFreeAgent(d3, save)
        expect(d3.rosterIds).toContain("star")
    })

    test("emergency signings for a club short of five still take the best free agent", () => {
        const save = world()
        const d4 = save.teams.find(t => t.id === "d4")!
        d4.rosterIds = d4.rosterIds.slice(0, 3)
        save.playerTeamId = "d1"
        expect(fillAIRosterToFive(save, d4)).toBe(2)
        expect(d4.rosterIds).toHaveLength(5)
    })

    test("the manager's signing is refused in the store with the reason", () => {
        let state = world() as unknown as StoreState
        const set = (patch: Partial<StoreState> | ((d: StoreState) => void)) => {
            state = typeof patch === "function" ? produce(state, patch as (s: StoreState) => void) : { ...state, ...patch }
        }
        const slice = createTransferContractSlice(set as never, (() => state) as never)
        const terms = { salaryPerWeek: 2000, startWeek: 5, endWeek: 57, buyout: 0 }
        const res = slice.transferPlayer("star", "FA", "d4", 0, terms)
        expect(res.success).toBe(false)
        expect(res.message).toBe("star wants to play at a higher level: he is good enough for Division 1 and turns down clubs more than two divisions below that. You play in Division 4.")
        expect(state.teams.find(t => t.id === "d4")!.rosterIds).not.toContain("star")
    })
})

describe("B10 (NEWPLAYER-21): Elite Circuit event names without a season", () => {
    test("the four events are numbered by their place in the season, ids unchanged", () => {
        expect(getTournamentById("blast_spring_showdown")?.name).toBe("Elite Circuit Showdown I")
        expect(getTournamentById("blast_fall_showdown")?.name).toBe("Elite Circuit Showdown II")
        expect(getTournamentById("blast_spring")?.name).toBe("Elite Circuit Finals I")
        expect(getTournamentById("blast_fall")?.name).toBe("Elite Circuit Finals II")
        const elite = FULL_TOURNAMENT_CALENDAR.filter(t => t.name.startsWith("Elite Circuit"))
        for (const t of elite) expect(`${t.name} ${t.shortName ?? ""} ${t.description ?? ""}`).not.toMatch(/\b(Spring|Fall|Autumn|Summer|Winter)\b/)
        // Showdown I comes before Showdown II, Finals I before Finals II.
        expect(getTournamentById("blast_spring_showdown")!.startWeek).toBeLessThan(getTournamentById("blast_fall_showdown")!.startWeek)
        expect(getTournamentById("blast_spring")!.startWeek).toBeLessThan(getTournamentById("blast_fall")!.startWeek)
    })

    test("a new instance gets the new name and the year it is played in", () => {
        expect(instanceName(getTournamentById("blast_fall_showdown")!, 2, "2026-12-07T00:00:00.000Z")).toBe("Elite Circuit Showdown II 2028")
    })
})
