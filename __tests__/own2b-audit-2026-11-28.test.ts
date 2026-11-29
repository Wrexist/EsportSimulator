/**
 * Audit 2026-11-28, fixer own2b: engine-side items.
 */
import { pickStrengths, simulateMapVeto } from "@/engine/match/map-veto"
import { SeededRNG } from "@/engine/rng"
import { simulationEngineV2 } from "@/engine"
import { autoVetoMaps } from "@/lib/auto-veto"
import { MapId } from "@/types"
import type { Player } from "@/types"
import { AIManager, appointEmptySpecialists } from "@/engine/ai-manager"
import { reconcileTeamRoles } from "@/engine/role-reconciler"
import type { GameSave, PlayerSaveData, TeamSaveData, CompletedMatchSaveData, TournamentSaveData, BracketMatchSaveData } from "@/engine/save-types"
import { eventMatchesTrimmed } from "@/engine/tournament-stats"
import { updateStandings } from "@/engine/processors/standings-processor"
import { TournamentManager } from "@/engine/tournament-manager"

// SMOKED-02 tests: the club can always afford the training.
jest.mock("@/engine/ai/club-budget", () => ({ ...jest.requireActual("@/engine/ai/club-budget"), aiCanCommit: () => true, aiClubBudget: () => ({ income: 0, costs: 0, net: 0, margin: 0, reserveDraw: 0, headroom: 1e9 }) }))

// ---------------------------------------------------------------- MATCHENGINE-06

describe("MATCHENGINE-06: a computer BAN removes the opponent's biggest edge, not its raw best map", () => {
    const pool = [MapId.SANDSTONE, MapId.MIRAGE, MapId.INFERNO, MapId.NUKE, MapId.OVERPASS, MapId.VERTIGO, MapId.ANCIENT, MapId.ANUBIS]
    const table = (values: Partial<Record<MapId, number>>) => new Map<MapId, number>(pool.map(m => [m, values[m] ?? 60]))
    const analyst = (level: number) => ({ id: "an", level } as never)
    const players = [] as Player[]
    // Away is strongest on Mirage (85), but home is even stronger there (90):
    // banning Mirage would cost home its own best map. Away's real edge is Ancient.
    const home = table({ [MapId.MIRAGE]: 90, [MapId.VERTIGO]: 75 })
    const away = table({ [MapId.MIRAGE]: 85, [MapId.ANCIENT]: 75 })

    test.each(["BO1", "BO3", "BO5"])("%s: home bans Ancient, never its own Mirage", format => {
        for (let seed = 1; seed <= 20; seed++) {
            const v = simulateMapVeto(new SeededRNG(seed), "home", "away", players, players, analyst(5), analyst(5), home, away, format)
            const homeBans = v.veto.filter(e => e.teamId === "home" && e.action === "BAN").map(e => e.map)
            if (homeBans.length) expect(homeBans[0]).toBe(MapId.ANCIENT)
            expect(homeBans).not.toContain(MapId.MIRAGE)
        }
    })

    test("BO3: away bans the map home leads by most (Vertigo +15, not Mirage +5)", () => {
        // Home's edges: Mirage +5, Vertigo +15. Away bans Vertigo.
        for (let seed = 1; seed <= 20; seed++) {
            const v = simulateMapVeto(new SeededRNG(seed), "home", "away", players, players, analyst(5), analyst(5), home, away, "BO3")
            expect(v.veto.slice(0, 2).map(e => e.map)).toEqual([MapId.ANCIENT, MapId.VERTIGO])
        }
    })

    test("the quick-sim veto (lib/auto-veto) ranks bans by the opponent's edge too", () => {
        const spy = jest.spyOn(simulationEngineV2, "selectMapForVeto")
        try {
            const mk = (id: string) => ({ id, nickname: id, role: "RIFLER", skill: 70, rifle: 70, awp: 60, pistol: 60, reaction: 70, tactic: 60, form: 70, morale: 70, energy: 100 } as unknown as Player)
            const hp = [0, 1, 2, 3, 4].map(i => mk(`h${i}`)), ap = [0, 1, 2, 3, 4].map(i => mk(`a${i}`))
            autoVetoMaps({ id: "m1", week: 3, format: "BO3", homeTeamId: "team_one", awayTeamId: "team_two" }, hp, ap)
            const homeOwn = simulationEngineV2.calculateMapStrengths(hp, "team_one")
            const awayOwn = simulationEngineV2.calculateMapStrengths(ap, "team_two")
            const bans = spy.mock.calls.filter(c => c[3] === "BAN")
            expect(bans.length).toBeGreaterThanOrEqual(2)
            // First ban is home's: the table is away's edge over home.
            expect([...(bans[0][2] as Map<MapId, number>)]).toEqual([...pickStrengths(awayOwn, homeOwn)])
            expect([...(bans[1][2] as Map<MapId, number>)]).toEqual([...pickStrengths(homeOwn, awayOwn)])
        } finally {
            spy.mockRestore()
        }
    })
})

// ---------------------------------------------------------------- SMOKEA-09 (E1)

describe("SMOKEA-09: the randomised world bands rosters on the ratings it deals", () => {
    jest.setTimeout(180_000)
    test("a dealt five is within the band of the club's own five, both as the picker shows them", async () => {
        const nodePath = jest.requireActual("node:path") as typeof import("node:path")
        const { SnapshotLoader } = jest.requireActual("@/data/snapshot-loader") as typeof import("@/data/snapshot-loader")
        const { randomizeWorld, RANDOM_WORLD_TUNING } = jest.requireActual("@/engine/random-world") as typeof import("@/engine/random-world")
        const { teamOvr } = jest.requireActual("@/lib/team-ovr") as typeof import("@/lib/team-ovr")
        const { deriveSeed } = jest.requireActual("@/engine/rng") as typeof import("@/engine/rng")
        const loader = new SnapshotLoader(nodePath.join(process.cwd(), "public/data/snapshot"))
        await loader.loadSnapshot()
        const first = loader.getSnapshot()!.teams[0]
        let worst = 0
        for (let seed = 1; seed <= 12; seed++) {
            const base = loader.createCareerFromSnapshot("", first.id, 1, seed)!
            const world = structuredClone(base)
            randomizeWorld(world, deriveSeed(seed, "random-world"))
            // Rosters move whole: the club whose roster a club got is the one that held it.
            const holder = new Map(base.teams.filter(t => t.rosterIds.length).map(t => [t.rosterIds.join(","), t]))
            for (const t of world.teams) {
                const from = holder.get(t.rosterIds.join(","))
                const own = base.teams.find(b => b.id === t.id)!
                if (!from || from.id === t.id || own.rosterIds.length < 5) continue
                const dealt = teamOvr(t, world.players)!, mine = teamOvr({ rosterIds: own.rosterIds }, world.players)!
                worst = Math.max(worst, Math.abs(dealt - mine))
            }
        }
        // The band is cut on unrounded averages; the shown OVRs are rounded.
        expect(worst).toBeLessThanOrEqual(RANDOM_WORLD_TUNING.SHUFFLE_OVR_BAND + 1)
    })
})

// ---------------------------------------------------------------- SMOKED-02

describe("SMOKED-02: computer clubs retrain only into a missing role, never their only specialist", () => {
    const always = { next: () => 0 } as never
    const player = (id: string, role: string, extra: Partial<PlayerSaveData> = {}) => ({ id, nickname: id, role, age: 22, skill: 60, rifle: 60, awp: 40, reaction: 60, leader: 40, tactic: 40, grenades: 40, teamwork: 40, energy: 100, ...extra } as unknown as PlayerSaveData)
    const world = (roster: PlayerSaveData[]) => {
        const team = { id: "cpu", name: "Cpu", rosterIds: roster.map(p => p.id), budget: 500_000, financialState: "HEALTHY", trainingSlotsUsed: 0, maxTrainingSlots: 10, activeRoleTraining: [] } as unknown as TeamSaveData
        const save = { currentWeek: 10, playerTeamId: "me", teams: [team], players: roster, contracts: [], staff: [], eventsLog: [], financeLedger: [], tournaments: [], scheduledMatches: [], completedMatches: [] } as unknown as GameSave
        return { team, save }
    }
    const train = (team: TeamSaveData, save: GameSave) => (AIManager as unknown as { considerRoleTraining: (t: TeamSaveData, s: GameSave, r: never) => void }).considerRoleTraining(team, save, always)

    test("a club with no IGL retrains its best-fitting spare rifler as IGL", () => {
        const { team, save } = world([player("awp", "AWPER", { age: 18 }), player("entry", "ENTRY_FRAGGER", { age: 19 }), player("sup", "SUPPORT", { age: 19 }), player("r1", "RIFLER", { age: 27, leader: 70, tactic: 66 }), player("r2", "RIFLER", { age: 24 })])
        train(team, save)
        expect(team.activeRoleTraining).toEqual([expect.objectContaining({ playerId: "r1", targetRole: "igl" })])
    })

    test("the only AWPer is never retrained, and a full role set is left alone", () => {
        // The youngest player is the only AWPer: the old rule picked him and a random role.
        const full = world([player("awp", "AWPER", { age: 17 }), player("igl", "IGL"), player("entry", "ENTRY_FRAGGER"), player("sup", "SUPPORT"), player("r1", "RIFLER")])
        train(full.team, full.save)
        expect(full.team.activeRoleTraining).toEqual([])
        const noRifler = world([player("awp", "AWPER", { age: 17 }), player("igl", "IGL"), player("e1", "ENTRY_FRAGGER", { rifle: 70 }), player("e2", "ENTRY_FRAGGER"), player("sup", "SUPPORT")])
        train(noRifler.team, noRifler.save)
        expect(noRifler.team.activeRoleTraining).toEqual([expect.objectContaining({ playerId: "e1", targetRole: "rifler" })])
    })

    test("a role already in training counts as covered", () => {
        const { team, save } = world([player("awp", "AWPER"), player("entry", "ENTRY_FRAGGER"), player("sup", "SUPPORT"), player("r1", "RIFLER"), player("r2", "RIFLER")])
        team.activeRoleTraining = [{ playerId: "r1", targetRole: "igl", weeksCompleted: 2, totalWeeks: 8, weeklyCost: 5000, startWeek: 8 }] as never
        train(team, save)
        expect(team.activeRoleTraining).toHaveLength(1)
    })

    test("a club left with nobody for IGL or AWPer names its best spare fit, locked", () => {
        const roster = [player("e1", "ENTRY_FRAGGER"), player("e2", "ENTRY_FRAGGER", { awp: 72, reaction: 70 }), player("sup", "SUPPORT"), player("r1", "RIFLER", { leader: 66, tactic: 70 }), player("r2", "RIFLER")]
        const { team } = world(roster)
        appointEmptySpecialists(team, roster)
        expect(roster.map(p => [p.id, p.role, !!p.roleLocked])).toEqual([["e1", "ENTRY_FRAGGER", false], ["e2", "AWPER", true], ["sup", "SUPPORT", false], ["r1", "IGL", true], ["r2", "RIFLER", false]])
        // The role reconciler keeps them next week although neither meets the profile.
        reconcileTeamRoles(roster)
        expect(roster.filter(p => p.role === "IGL" || p.role === "AWPER").map(p => p.id)).toEqual(["e2", "r1"])
    })

    test("nobody is named when the role is held or in training, or no one can move", () => {
        const held = [player("awp", "AWPER"), player("igl", "IGL"), player("e", "ENTRY_FRAGGER"), player("s", "SUPPORT"), player("r", "RIFLER")]
        appointEmptySpecialists(world(held).team, held)
        expect(held.some(p => p.roleLocked)).toBe(false)
        const training = [player("awp", "AWPER"), player("e", "ENTRY_FRAGGER"), player("s", "SUPPORT"), player("r1", "RIFLER"), player("r2", "RIFLER")]
        const t = world(training).team
        t.activeRoleTraining = [{ playerId: "r1", targetRole: "igl", weeksCompleted: 1, totalWeeks: 8, weeklyCost: 5000, startWeek: 9 }] as never
        appointEmptySpecialists(t, training)
        expect(training.some(p => p.roleLocked)).toBe(false)
        const four = [player("e", "ENTRY_FRAGGER"), player("s", "SUPPORT"), player("r1", "RIFLER"), player("r2", "RIFLER")]
        appointEmptySpecialists(world(four).team, four)
        expect(four.some(p => p.roleLocked)).toBe(false)
    })
})

// ---------------------------------------------------------------- SMOKEC-06 / SMOKEC-08

const row = (id: string, stage: string, home: string, away: string, week: number, winner?: string): BracketMatchSaveData =>
    ({ id, tournamentId: "cup_s1", stage, homeTeamId: home, awayTeamId: away, week, format: "BO3", seed: 1, isCompleted: !!winner, winnerId: winner, loserId: winner ? (winner === home ? away : home) : undefined } as BracketMatchSaveData)
const played = (r: BracketMatchSaveData, star: string, rating: number, other: string, otherRating: number): CompletedMatchSaveData => ({
    id: r.id, tournamentId: r.tournamentId, stage: r.stage, homeTeamId: r.homeTeamId!, awayTeamId: r.awayTeamId!, week: r.week, format: "BO3", seed: 1,
    result: { homeScore: r.winnerId === r.homeTeamId ? 2 : 0, awayScore: r.winnerId === r.homeTeamId ? 0 : 2, winnerId: r.winnerId!, mvpPlayerId: star, maps: [],
        playerStats: { [star]: { kills: 40, deaths: 20, rating, mapsPlayed: 2 }, [other]: { kills: 30, deaths: 30, rating: otherRating, mapsPlayed: 2 } } },
} as unknown as CompletedMatchSaveData)

describe("SMOKEC-06: an event whose matches were partly trimmed shows no statistics and names no MVP from what is left", () => {
    const sf1 = row("cup_s1_sf1", "Semi-final", "a", "b", 9, "a"), sf2 = row("cup_s1_sf2", "Semi-final", "c", "d", 9, "c")
    const bye = row("cup_s1_bye", "Round 1", "a", "BYE", 8, "a")
    const gf = row("cup_s1_gf", "Grand Final", "a", "c", 10)
    const event = { id: "cup_s1", format: "single_elim", playoffBracket: [bye, sf1, sf2, gf], standings: [] } as unknown as TournamentSaveData

    test("eventMatchesTrimmed: every completed row between two clubs needs its match; byes have none", () => {
        const all = [played(sf1, "a1", 1.3, "b1", 0.9), played(sf2, "c1", 1.2, "d1", 0.8)]
        expect(eventMatchesTrimmed(event, all)).toBe(false)
        expect(eventMatchesTrimmed(event, all.slice(1))).toBe(true)
        const league = { id: "lg", format: "league", playoffBracket: [], standings: [{ teamId: "a", matchesPlayed: 2 }, { teamId: "b", matchesPlayed: 1 }, { teamId: "c", matchesPlayed: 1 }] } as unknown as TournamentSaveData
        const m = (id: string) => ({ id, tournamentId: "lg" }) as CompletedMatchSaveData
        expect(eventMatchesTrimmed(league, [m("1"), m("2")])).toBe(false)
        expect(eventMatchesTrimmed(league, [m("2")])).toBe(true)
    })

    test("the Grand Final names no MVP when the semi-finals are gone, and the right one when they are kept", () => {
        const run = (keepSemis: boolean) => {
            const t = structuredClone({ ...event, name: "Cup", tier: "B_TIER", teamIds: ["a", "b", "c", "d"], currentStage: "Playoffs", prizePool: 0, startWeek: 8, duration: 3, endWeek: 10 }) as TournamentSaveData
            const final = t.playoffBracket!.find(r => r.id === gf.id)!
            const finalPlayed = played({ ...final, winnerId: "a" }, "a2", 1.1, "c2", 1.0)
            // A semi-finalist from a club out in the semis rated 1.9: only his match is left if the other was trimmed.
            const semis = keepSemis ? [played(sf1, "a2", 1.4, "b1", 0.9), played(sf2, "c1", 1.2, "d9", 1.9)] : [played(sf2, "c1", 1.2, "d9", 1.9)]
            const save = { tournaments: [t], completedMatches: [...semis, finalPlayed], scheduledMatches: [], players: [], teams: [], tournamentQualifications: [] } as unknown as GameSave
            TournamentManager.processMatchResult(save, t.id, gf.id, "a", "c")
            return t
        }
        expect(run(false).mvpPlayerId).toBeUndefined()
        expect(run(true).mvpPlayerId).toBe("d9")
    })
})

describe("SMOKEC-08: a title is dated to the week of its final", () => {
    test("the trophy and the record book carry the final's week, not the next tick's", () => {
        const t = { id: "lg_s1", name: "Test League", shortName: "TL", tier: "B_TIER", region: "EU", teamIds: ["a", "b"], format: "league", currentStage: "League",
            standings: ["a", "b"].map(teamId => ({ teamId, matchesPlayed: 0, wins: 0, losses: 0, mapsWon: 0, mapsLost: 0, points: 0, mapDiff: 0, roundDiff: 0 })),
            prizePool: 0, startWeek: 8, duration: 3, endWeek: 10, seasonNumber: 1 } as unknown as TournamentSaveData
        const final = { id: "lg_m1", tournamentId: "lg_s1", stage: "League", homeTeamId: "a", awayTeamId: "b", week: 10, format: "BO3", seed: 1, result: { homeScore: 2, awayScore: 0, winnerId: "a", maps: [] } } as unknown as CompletedMatchSaveData
        const save = { currentWeek: 11, playerTeamId: "x", teams: ["a", "b", "x"].map(id => ({ id, name: id, rosterIds: [], reputation: 50, followers: 0, budget: 0, trophies: [] })),
            players: [], contracts: [], staff: [], tournaments: [t], scheduledMatches: [], completedMatches: [final], financeLedger: [], eventsLog: [], newsFeed: [], tournamentQualifications: [] } as unknown as GameSave
        updateStandings(save)
        const team = save.teams.find(x => x.id === "a")!
        expect(team.trophies).toEqual([expect.objectContaining({ tournamentId: "lg_s1", week: 10 })])
        expect(save.recordBook!.open.flatMap(b => b.titles)).toEqual([expect.objectContaining({ tournamentId: "lg_s1", week: 10 })])
    })
})
