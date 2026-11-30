/**
 * First-hours beats (2026-11-29), item 6c: the between-maps beat of a live series.
 */
import { coachLine, mapBreakBeat, mapMvp, type BreakMap, type BreakRound } from "@/lib/map-break-beat"
import { tRefEn } from "@/lib/i18n"

const A = "team_a", B = "team_b"

/** A map from a string of round winners ("A"/"B"); a1 gets two kills a round A wins, b1 one a round B wins. */
function map(winners: string, mvpPlayerId?: string): BreakMap {
    const rounds: BreakRound[] = [...winners].map(w => ({
        winner: "ct", ctTeam: w === "A" ? A : B, tTeam: w === "A" ? B : A,
        kills: w === "A" ? [{ playerId: "a1", kills: 2 }, { playerId: "a2", kills: 1 }] : [{ playerId: "b1", kills: 3 }],
        deaths: w === "A" ? [{ playerId: "b1", deaths: 1 }] : [{ playerId: "a1", deaths: 1 }],
    }))
    return { rounds, ...(mvpPlayerId ? { mvpPlayerId } : {}) }
}
const line = (m: BreakMap, own: number, opp: number, bestOf = 3, next?: string) => coachLine(m, A, { own, opp, bestOf }, next).key

describe("map MVP", () => {
    test("the engine's pick when it has one, else the most kills", () => {
        const m = map("AAAAAAAAAAAAB")
        expect(mapMvp(m)).toEqual({ playerId: "a1", kills: 24, deaths: 1 })
        expect(mapMvp(map("AAAAAAAAAAAAB", "a2"))).toEqual({ playerId: "a2", kills: 12, deaths: 0 })
        // An unknown pick falls back to the count.
        expect(mapMvp(map("AB", "ghost"))?.playerId).toBe("b1")
    })
})

describe("coach line after a map", () => {
    test("won: overtime, comeback, one-sided, one map from the series, close, plain", () => {
        expect(line(map("A".repeat(12) + "B".repeat(12) + "AAAB" + "AA"), 1, 0)).toBe("live.beat.wonOvertime")
        expect(line(map("BBBBBB" + "A".repeat(13)), 1, 0)).toBe("live.beat.comeback")
        expect(tRefEn(coachLine(map("BBBBBB" + "A".repeat(13)), A, { own: 1, opp: 0, bestOf: 3 }))).toContain("6 rounds down")
        expect(line(map("A".repeat(13) + "BB"), 1, 0)).toBe("live.beat.wonBig")
        // BO5, first map: not yet one map from the series.
        expect(line(map("A".repeat(13) + "B".repeat(6)), 1, 0, 5)).toBe("live.beat.won")
        expect(line(map("A".repeat(13) + "B".repeat(6)), 1, 0, 3)).toBe("live.beat.onePoint")
        expect(line(map("A".repeat(13) + "B".repeat(11)), 1, 0, 5)).toBe("live.beat.wonClose")
    })

    test("lost: overtime, must-win, one-sided, close, plain", () => {
        expect(line(map("B".repeat(12) + "A".repeat(12) + "BBBA" + "BB"), 0, 1)).toBe("live.beat.lostOvertime")
        expect(line(map("B".repeat(13) + "A".repeat(6)), 0, 1, 3)).toBe("live.beat.mustWin")
        expect(line(map("B".repeat(13) + "A"), 0, 1, 5)).toBe("live.beat.lostBig")
        expect(line(map("B".repeat(13) + "A".repeat(11)), 0, 1, 5)).toBe("live.beat.lostClose")
        expect(line(map("B".repeat(13) + "A".repeat(7)), 0, 1, 5)).toBe("live.beat.lost")
    })

    test("a decider comes first and names the map", () => {
        const ref = coachLine(map("B".repeat(13)), A, { own: 1, opp: 1, bestOf: 3 }, "Anubis")
        expect(ref.key).toBe("live.beat.decider")
        expect(tRefEn(ref)).toBe("“One map each. It all comes down to Anubis.”")
        expect(line(map("B".repeat(13)), 1, 1, 3)).toBe("live.beat.deciderNoMap")
    })

    test("no line when the managed club does not play; nothing for an empty map", () => {
        expect(mapBreakBeat(map("AB"), null, { own: 1, opp: 0, bestOf: 3 }).line).toBeUndefined()
        expect(mapBreakBeat(map("AB"), null, { own: 1, opp: 0, bestOf: 3 }).mvp).toBeDefined()
        expect(mapBreakBeat({ rounds: [] }, A, { own: 1, opp: 0, bestOf: 3 })).toEqual({})
        expect(mapBreakBeat(undefined, A, { own: 1, opp: 0, bestOf: 3 })).toEqual({})
    })
})
