/**
 * Audit 2026-11-28, fixer own2b: engine-side items.
 */
import { pickStrengths, simulateMapVeto } from "@/engine/match/map-veto"
import { SeededRNG } from "@/engine/rng"
import { simulationEngineV2 } from "@/engine"
import { autoVetoMaps } from "@/lib/auto-veto"
import { MapId } from "@/types"
import type { Player } from "@/types"
import { AIManager } from "@/engine/ai-manager"
import type { GameSave, PlayerSaveData, TeamSaveData } from "@/engine/save-types"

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
})

