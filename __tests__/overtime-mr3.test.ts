/**
 * MATCHENGINE-06: after three tied overtime sets the map keeps going in MR3
 * sets (CS2), it is not decided by the next round.
 * MATCHENGINE-01 (2026-11-28): overtime keeps the sides the second half ended
 * on and switches only at each overtime set's half-time, as in CS2.
 */
import { prepareLegacySeries } from "@/engine/match/legacy-prepare"
import { applyLegacyTransition, createLegacySeriesState, overtimeMapWinThreshold, runLegacySeries } from "@/engine/match/legacy-series"
import { buildSide, even } from "@/engine/match/calibration/fixtures"

function series(seed = 3) {
    const home = buildSide({ id: "HOME", skills: even(70) }), away = buildSide({ id: "AWAY", skills: even(70) })
    return prepareLegacySeries({
        match: { id: `ot-${seed}`, seed, format: "BO1", maps: ["Mirage"], engineVersion: "script-v1" },
        homeTeam: home.team, awayTeam: away.team, homePlayers: home.players, awayPlayers: away.players, staff: [], managedTeamId: "nobody",
    })
}

function fourthSet(homeRounds: number, awayRounds: number, currentRound: number) {
    const ctx = series()
    const { sim } = createLegacySeriesState(ctx)
    Object.assign(sim, { isOvertime: true, currentOTSet: 4, homeRounds, awayRounds, currentRound })
    return { ctx, sim }
}

test("overtime thresholds keep growing by three", () => {
    expect([1, 2, 3, 4, 5].map(overtimeMapWinThreshold)).toEqual([16, 19, 22, 25, 28])
})

test("22-21 in the fourth overtime set does not end the map", () => {
    const { ctx, sim } = fourthSet(22, 21, 45)
    expect(applyLegacyTransition(ctx, sim)).toBe("NONE")
})

test("the fourth set is won at 25 (4-2 in the set)", () => {
    const { ctx, sim } = fourthSet(25, 23, 49)
    expect(applyLegacyTransition(ctx, sim)).toBe("SERIES_END")
    expect(sim.homeSeriesScore).toBe(1)
})

test("a fourth tied set starts a fifth on the same sides, with fresh money", () => {
    const { ctx, sim } = fourthSet(24, 24, 49)
    const ct = sim.homeStartsCT
    sim.homeEconomy = Object.fromEntries(Object.keys(sim.homeEconomy).map(id => [id, { ...sim.homeEconomy[id], cash: 50 }]))
    expect(applyLegacyTransition(ctx, sim)).toBe("OVERTIME_SWITCH")
    expect(sim.currentOTSet).toBe(5)
    expect(sim.homeStartsCT).toBe(ct)
    expect(Object.values(sim.homeEconomy).every(e => e.cash === 12500)).toBe(true)
})

describe("MATCHENGINE-01: overtime sides", () => {
    test("12-12: overtime starts on the sides the second half ended on, with overtime money", () => {
        const ctx = series()
        const { sim } = createLegacySeriesState(ctx)
        Object.assign(sim, { homeRounds: 12, awayRounds: 12, currentRound: 25, homeWinStreak: 3 })
        const ct = sim.homeStartsCT
        expect(applyLegacyTransition(ctx, sim)).toBe("OVERTIME")
        expect(sim.homeStartsCT).toBe(ct)
        expect(sim.homeWinStreak).toBe(0)
        expect(Object.values(sim.awayEconomy).every(e => e.cash === 12500)).toBe(true)
    })
    test("the overtime set's half-time (after its third round) switches sides", () => {
        const { ctx, sim } = fourthSet(15, 12, 28)
        Object.assign(sim, { currentOTSet: 1 })
        const ct = sim.homeStartsCT
        expect(applyLegacyTransition(ctx, sim)).toBe("OVERTIME_SWITCH")
        expect(sim.homeStartsCT).toBe(!ct)
        expect(sim.currentOTSet).toBe(1)
    })
    test("played maps: CT team by round follows CS2 (24 = 25 = 27, 28 flips, 31 = 30)", () => {
        let checked = 0
        for (let seed = 1; seed <= 300 && checked < 4; seed++) {
            const ctx = series(seed)
            const r = runLegacySeries(ctx).state.maps[0].rounds
            if (r.length <= 24) continue
            checked++
            expect(r[12].ctTeam).not.toBe(r[11].ctTeam)
            expect(r[24].ctTeam).toBe(r[23].ctTeam)
            expect(r[26].ctTeam).toBe(r[24].ctTeam)
            if (r.length > 27) expect(r[27].ctTeam).not.toBe(r[26].ctTeam)
            if (r.length > 30) expect(r[30].ctTeam).toBe(r[29].ctTeam)
        }
        expect(checked).toBe(4)
    })
})
