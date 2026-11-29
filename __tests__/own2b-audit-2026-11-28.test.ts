/**
 * Audit 2026-11-28, fixer own2b: engine-side items.
 */
import { pickStrengths, simulateMapVeto } from "@/engine/match/map-veto"
import { SeededRNG } from "@/engine/rng"
import { simulationEngineV2 } from "@/engine"
import { autoVetoMaps } from "@/lib/auto-veto"
import { MapId } from "@/types"
import type { Player } from "@/types"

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
