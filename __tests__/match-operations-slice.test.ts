/**
 * Tests for the match-operations slice.
 *
 * Three actions, all money-touching:
 *   - updateScheduledMatch: heavy sanitization on every writable field
 *     (vetoComplete only with non-empty maps; maps deduped + length-capped
 *     by format; mapStartingSides only for teams playing this match and
 *     maps in the resolved pool)
 *   - performVODReview: one-shot $cost gate + +25 tacticalPrep + ledger
 *   - performMentalReset: $cost gate + +15 morale to all roster (clamped
 *     to 100) + optional match.mentalPrep flag + ledger
 */

import { produce, enableMapSet } from "immer"
import { createMatchOperationsSlice } from "@/store/slices/match-operations-slice"
import { VOD_REVIEW_COST, MENTAL_RESET_COST } from "@/store/utils/helpers"
import type { MatchSaveData, TeamSaveData, PlayerSaveData } from "@/engine/save-types"
import type { StoreState } from "@/store/types"

enableMapSet()

function makeHarness(initial: Partial<StoreState>) {
    let state = initial as StoreState
    const set = (
        patch: Partial<StoreState> | ((draft: StoreState) => void)
    ) => {
        if (typeof patch === "function") {
            state = produce(state, patch as (s: StoreState) => void)
        } else {
            state = { ...state, ...patch }
        }
    }
    const get = () => state
    return { state: () => state, set, get }
}

function makeMatch(id: string, overrides: Partial<MatchSaveData> = {}): MatchSaveData {
    return {
        id, homeTeamId: "player", awayTeamId: "opp",
        tournamentId: null, stage: "Group Stage",
        week: 12, format: "BO3", seed: 0,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ...(overrides as any),
    } as unknown as MatchSaveData
}

function makeTeam(id: string, overrides: Partial<TeamSaveData> = {}): TeamSaveData {
    return {
        id, name: id, shortName: id.slice(0, 4).toUpperCase(),
        budget: 100_000, rosterIds: [], staffIds: [],
        trophies: [], facilities: [], sponsors: [],
        fanbase: 1000, playstyle: "default", reputation: 50,
        region: "EU", facilitiesLevel: 1, leagueTier: "B_TIER",
        elo: 1500, recentForm: [],
        ...overrides,
    } as unknown as TeamSaveData
}

function makePlayer(id: string, morale = 60): PlayerSaveData {
    return {
        id, nickname: id, firstName: id, lastName: "P",
        age: 22, nationality: "US", role: "RIFLER",
        rifle: 70, awp: 60, pistol: 65, grenades: 60, creativity: 60,
        clutch: 60, tactic: 60, leader: 55, teamwork: 65,
        reaction: 70, eyesight: 70,
        morale, form: 70, fatigue: 0, energy: 100, maxEnergy: 100,
        level: 1, xp: 0, xpToNextLevel: 1000, availableSkillPoints: 0, talentPoints: 0,
        unlockedTalentIds: [], majorWins: 0, matchesPlayed: 0,
        totalKills: 0, totalDeaths: 0, totalMVPs: 0,
        skill: 70, potential: 85, productivity: 60, endurance: 70,
    } as unknown as PlayerSaveData
}

function makeBaseState(overrides: Partial<StoreState> = {}): Partial<StoreState> {
    return {
        teams: [makeTeam("player", { rosterIds: ["p1", "p2"] })],
        players: [makePlayer("p1"), makePlayer("p2")],
        scheduledMatches: [],
        financeLedger: [],
        currentWeek: 10,
        playerTeamId: "player",
        lastRngSeed: 1,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ...(overrides as any),
    }
}

describe("updateScheduledMatch — sanitization", () => {
    test("unknown match id is a no-op", () => {
        const h = makeHarness(makeBaseState())
        const slice = createMatchOperationsSlice(h.set, h.get)
        expect(() => slice.updateScheduledMatch("ghost", { vetoComplete: true })).not.toThrow()
    })

    test("vetoComplete is rejected when no maps resolved (otherwise engine picks from empty pool)", () => {
        const h = makeHarness(makeBaseState({
            scheduledMatches: [makeMatch("m1", { maps: [] })],
        }))
        const slice = createMatchOperationsSlice(h.set, h.get)
        slice.updateScheduledMatch("m1", { vetoComplete: true })
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((h.state().scheduledMatches[0] as any).vetoComplete).not.toBe(true)
    })

    test("vetoComplete WITH a valid map pool is accepted", () => {
        const h = makeHarness(makeBaseState({
            scheduledMatches: [makeMatch("m1", { format: "BO1" })],
        }))
        const slice = createMatchOperationsSlice(h.set, h.get)
        // de_mirage is a real ALLOWED_MAP_ID; pin a BO1 → 1 map.
        slice.updateScheduledMatch("m1", {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            maps: ["Mirage"] as any,
            vetoComplete: true,
        })
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((h.state().scheduledMatches[0] as any).vetoComplete).toBe(true)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((h.state().scheduledMatches[0] as any).maps).toEqual(["Mirage"])
    })

    test("maps array: unknown map ids are filtered out", () => {
        const h = makeHarness(makeBaseState({
            scheduledMatches: [makeMatch("m1")],
        }))
        const slice = createMatchOperationsSlice(h.set, h.get)
        slice.updateScheduledMatch("m1", {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            maps: ["Mirage", "de_FAKE_MAP", "Inferno"] as any,
        })
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const result = (h.state().scheduledMatches[0] as any).maps
        // Real maps survive; the fake one is filtered.
        expect(result).toContain("Mirage")
        expect(result).toContain("Inferno")
        expect(result).not.toContain("de_FAKE_MAP")
    })

    test("maps array deduplicated even if caller passes the same map twice", () => {
        const h = makeHarness(makeBaseState({
            scheduledMatches: [makeMatch("m1")],
        }))
        const slice = createMatchOperationsSlice(h.set, h.get)
        slice.updateScheduledMatch("m1", {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            maps: ["Mirage", "Mirage", "Inferno"] as any,
        })
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const result = (h.state().scheduledMatches[0] as any).maps
        expect(result.length).toBe(2) // dedup
    })

    test("BO1 caps maps array length at 1 even if caller passes 5", () => {
        const h = makeHarness(makeBaseState({
            scheduledMatches: [makeMatch("m1", { format: "BO1" })],
        }))
        const slice = createMatchOperationsSlice(h.set, h.get)
        slice.updateScheduledMatch("m1", {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            maps: ["Mirage", "Inferno", "Sandstone", "Nuke", "Overpass"] as any,
        })
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((h.state().scheduledMatches[0] as any).maps.length).toBe(1)
    })
})

describe("updateScheduledMatch — a finished veto is saved at once (MATCHDAY-02)", () => {
    const career = (overrides: Partial<StoreState> = {}) => {
        const saveGame = jest.fn(() => Promise.resolve())
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const h = makeHarness(makeBaseState({ isInitialized: true, saveId: "s1", saveGame, ...(overrides as any) } as any))
        return { h, saveGame, slice: createMatchOperationsSlice(h.set, h.get) }
    }

    test("maps and starting sides of a completed BO3 veto are written to the save", () => {
        const { h, saveGame, slice } = career({ scheduledMatches: [makeMatch("m1", { format: "BO3" })] })
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        slice.updateScheduledMatch("m1", { vetoComplete: true, maps: ["Anubis", "Ancient", "Inferno"] as any, mapStartingSides: { Anubis: "player", Inferno: "opp" } })
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const m = h.state().scheduledMatches[0] as any
        expect(m.vetoComplete).toBe(true)
        expect(m.maps).toEqual(["Anubis", "Ancient", "Inferno"])
        expect(m.mapStartingSides).toEqual({ Anubis: "player", Inferno: "opp" })
        expect(saveGame).toHaveBeenCalledTimes(1)
    })

    test("the same veto written again (Continue after the auto-complete) does not save twice", () => {
        const { saveGame, slice } = career({ scheduledMatches: [makeMatch("m1", { format: "BO1" })] })
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const veto = { vetoComplete: true, maps: ["Ancient"] as any, mapStartingSides: { Ancient: "opp" } }
        slice.updateScheduledMatch("m1", veto)
        slice.updateScheduledMatch("m1", veto)
        expect(saveGame).toHaveBeenCalledTimes(1)
    })

    test("an unfinished veto (maps only) and a refused one do not save", () => {
        const { saveGame, slice } = career({ scheduledMatches: [makeMatch("m1", { format: "BO3" }), makeMatch("m2", { format: "BO1" })], activeMatchId: "m2" })
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        slice.updateScheduledMatch("m1", { maps: ["Anubis"] as any })
        // m2 is being played live: prep is locked, nothing changes, nothing is saved.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        slice.updateScheduledMatch("m2", { vetoComplete: true, maps: ["Ancient"] as any })
        expect(saveGame).not.toHaveBeenCalled()
    })

    test("no career loaded: nothing is saved", () => {
        const { saveGame, slice } = career({ scheduledMatches: [makeMatch("m1", { format: "BO1" })], saveId: null })
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        slice.updateScheduledMatch("m1", { vetoComplete: true, maps: ["Ancient"] as any })
        expect(saveGame).not.toHaveBeenCalled()
    })
})

describe("performVODReview", () => {
    test("debits cost + bumps tacticalPrep +25 + writes ledger row", () => {
        const h = makeHarness(makeBaseState({
            teams: [makeTeam("player", { budget: 50_000, tacticalPrep: 30 })],
            scheduledMatches: [makeMatch("m1")],
        }))
        const slice = createMatchOperationsSlice(h.set, h.get)
        slice.performVODReview("m1")
        expect(h.state().teams[0].budget).toBe(50_000 - VOD_REVIEW_COST)
        expect(h.state().teams[0].tacticalPrep).toBe(55)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((h.state().scheduledMatches[0] as any).vodReviewed).toBe(true)
        const row = h.state().financeLedger.find(e => e.category === "FACILITIES")
        expect(row).toBeDefined()
        expect(row!.amount).toBe(VOD_REVIEW_COST)
    })

    test("one-shot: subsequent VOD reviews on the same match are refused", () => {
        const h = makeHarness(makeBaseState({
            teams: [makeTeam("player", { budget: 50_000, tacticalPrep: 30 })],
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            scheduledMatches: [makeMatch("m1", { vodReviewed: true } as any)],
        }))
        const slice = createMatchOperationsSlice(h.set, h.get)
        slice.performVODReview("m1")
        expect(h.state().teams[0].budget).toBe(50_000) // unchanged
        expect(h.state().teams[0].tacticalPrep).toBe(30) // unchanged
    })

    test("refuses on insufficient budget", () => {
        const h = makeHarness(makeBaseState({
            teams: [makeTeam("player", { budget: 100, tacticalPrep: 30 })],
            scheduledMatches: [makeMatch("m1")],
        }))
        const slice = createMatchOperationsSlice(h.set, h.get)
        slice.performVODReview("m1")
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((h.state().scheduledMatches[0] as any).vodReviewed).not.toBe(true)
        expect(h.state().teams[0].budget).toBe(100)
    })

    test("refuses on past-week match (already happened)", () => {
        const h = makeHarness(makeBaseState({
            currentWeek: 20,
            teams: [makeTeam("player", { budget: 50_000, tacticalPrep: 30 })],
            scheduledMatches: [makeMatch("m1", { week: 5 })],
        }))
        const slice = createMatchOperationsSlice(h.set, h.get)
        slice.performVODReview("m1")
        expect(h.state().teams[0].budget).toBe(50_000)
    })

    test("refuses when player team isn't actually playing the match", () => {
        const h = makeHarness(makeBaseState({
            teams: [makeTeam("player", { budget: 50_000 })],
            scheduledMatches: [makeMatch("m1", { homeTeamId: "ai_a", awayTeamId: "ai_b" })],
        }))
        const slice = createMatchOperationsSlice(h.set, h.get)
        slice.performVODReview("m1")
        expect(h.state().teams[0].budget).toBe(50_000) // unchanged
    })
})

describe("performMentalReset", () => {
    test("happy path: debits cost + +15 morale across roster + ledger", () => {
        const h = makeHarness(makeBaseState({
            teams: [makeTeam("player", { budget: 50_000, rosterIds: ["p1", "p2"] })],
            players: [makePlayer("p1", 50), makePlayer("p2", 60)],
        }))
        const slice = createMatchOperationsSlice(h.set, h.get)
        slice.performMentalReset()
        expect(h.state().teams[0].budget).toBe(50_000 - MENTAL_RESET_COST)
        expect(h.state().players[0].morale).toBe(65)
        expect(h.state().players[1].morale).toBe(75)
        const row = h.state().financeLedger.find(e => e.category === "WAGES_STAFF")
        expect(row).toBeDefined()
    })

    test("morale clamps at 100", () => {
        const h = makeHarness(makeBaseState({
            teams: [makeTeam("player", { budget: 50_000, rosterIds: ["p1"] })],
            players: [makePlayer("p1", 95)],
        }))
        const slice = createMatchOperationsSlice(h.set, h.get)
        slice.performMentalReset()
        expect(h.state().players[0].morale).toBe(100)
    })

    test("with matchId: flags match.mentalPrep + mentalPrepTeamId", () => {
        const h = makeHarness(makeBaseState({
            teams: [makeTeam("player", { budget: 50_000, rosterIds: ["p1"] })],
            players: [makePlayer("p1")],
            scheduledMatches: [makeMatch("m1")],
        }))
        const slice = createMatchOperationsSlice(h.set, h.get)
        slice.performMentalReset("m1")
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((h.state().scheduledMatches[0] as any).mentalPrep).toBe(true)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((h.state().scheduledMatches[0] as any).mentalPrepTeamId).toBe("player")
    })

    test("refuses on insufficient budget", () => {
        const h = makeHarness(makeBaseState({
            teams: [makeTeam("player", { budget: 100, rosterIds: ["p1"] })],
            players: [makePlayer("p1", 50)],
        }))
        const slice = createMatchOperationsSlice(h.set, h.get)
        slice.performMentalReset()
        expect(h.state().teams[0].budget).toBe(100)
        expect(h.state().players[0].morale).toBe(50) // unchanged
    })
})


test('veto maps and side selections are frozen while a match is active or recoverable', () => {
    for (const playing of [{ activeMatchId: 'm1' }, { activeMatchState: { matchId: 'm1' } }]) {
        const original = makeMatch('m1', { maps: ['Nuke'], mapStartingSides: { Nuke: 'player' } })
        const h = makeHarness(makeBaseState({ scheduledMatches: [original], ...playing } as any))
        createMatchOperationsSlice(h.set, h.get).updateScheduledMatch('m1', { maps: ['Sandstone'], mapStartingSides: { Sandstone: 'away' } })
        expect(h.state().scheduledMatches[0]).toEqual(original)
    }
})


test('L21 generic fixture edits cannot mint or reset paid preparation', () => {
    const h = makeHarness(makeBaseState({ scheduledMatches: [makeMatch('m1')] }))
    const slice = createMatchOperationsSlice(h.set, h.get)
    slice.updateScheduledMatch('m1', { vodReviewed: true, mentalPrep: true })
    expect(h.state().scheduledMatches[0].vodReviewed).toBeUndefined()
    expect(h.state().scheduledMatches[0].mentalPrep).toBeUndefined()
    slice.performVODReview('m1'); slice.performMentalReset('m1')
    const paid = JSON.stringify(h.state())
    slice.updateScheduledMatch('m1', { vodReviewed: false, mentalPrep: false })
    slice.performVODReview('m1'); slice.performMentalReset('m1')
    expect(JSON.stringify(h.state())).toBe(paid)
})

test.each(['BO1', 'BO3', 'BO5'])('L21 %s veto seals only a complete pool and clears obsolete sides', format => {
    const maps = ['Mirage', 'Inferno', 'Nuke', 'Overpass', 'Sandstone'].slice(0, format === 'BO1' ? 1 : format === 'BO3' ? 3 : 5)
    const h = makeHarness(makeBaseState({ scheduledMatches: [makeMatch('m1', { format })] }))
    const slice = createMatchOperationsSlice(h.set, h.get)
    slice.updateScheduledMatch('m1', { maps, vetoComplete: true, mapStartingSides: { Mirage: 'player' } })
    expect(h.state().scheduledMatches[0].vetoComplete).toBe(true)
    slice.updateScheduledMatch('m1', { maps: maps.slice(1) })
    expect(h.state().scheduledMatches[0].vetoComplete).toBe(false)
    expect(h.state().scheduledMatches[0].mapStartingSides).toEqual({})
})

test('L21 stale, completed, foreign and active matches reject preparation and veto edits', () => {
    for (const override of [
        { currentWeek: 13 }, { currentWeek: 12, currentDay: 3, timeMode: 'HYBRID_DAILY' },
        { activeMatchId: 'm1' }, { activeMatchState: { matchId: 'm1' } },
        { completedMatches: [{ id: 'm1' }] }, { playerTeamId: 'foreign' },
    ]) {
        const h = makeHarness(makeBaseState({ scheduledMatches: [makeMatch('m1', { day: 2 })], ...override } as any))
        const slice = createMatchOperationsSlice(h.set, h.get), before = JSON.stringify(h.state())
        slice.performVODReview('m1'); slice.performMentalReset('m1')
        slice.updateScheduledMatch('m1', { maps: ['Nuke'] })
        expect(JSON.stringify(h.state())).toBe(before)
    }
})

test('L21 generic mental reset is weekly and zero morale receives exactly fifteen', () => {
    const h = makeHarness(makeBaseState({ players: [makePlayer('p1', 0)] }))
    const slice = createMatchOperationsSlice(h.set, h.get)
    slice.performMentalReset()
    expect(h.state().players[0].morale).toBe(15)
    const after = JSON.stringify(h.state()); slice.performMentalReset()
    expect(JSON.stringify(h.state())).toBe(after)
})

test('Audit 28 MODES-09: in an active pro career VOD review and mental reset spend nothing and change nothing', () => {
    const pro = { playerId: 'p1', startWeek: 1, clubs: [{ teamId: 'player', fromWeek: 1 }] }
    const h = makeHarness(makeBaseState({ scheduledMatches: [makeMatch('m1')], proCareer: pro } as any))
    const slice = createMatchOperationsSlice(h.set, h.get), before = JSON.stringify(h.state())
    slice.performVODReview('m1'); slice.performMentalReset('m1'); slice.performMentalReset()
    expect(JSON.stringify(h.state())).toBe(before)
    // Once the pro retires, the manager's prep is paid as before.
    const retired = makeHarness(makeBaseState({ scheduledMatches: [makeMatch('m1')], proCareer: { ...pro, retiredWeek: 5 } } as any))
    const s2 = createMatchOperationsSlice(retired.set, retired.get)
    s2.performVODReview('m1'); s2.performMentalReset('m1')
    expect(retired.state().teams[0].budget).toBe(100_000 - VOD_REVIEW_COST - MENTAL_RESET_COST)
})

test('Owner decision B4 (MODES-01): no paid prep in a Draft Cup or Weekly Challenge run', () => {
    const cup = { tournamentId: 't', teamId: 'player', difficulty: 'open', budget: 0, picks: [], startWeek: 1 }
    for (const draftCup of [cup, { ...cup, weekly: { key: '2026-W48', rule: 'standard' } }]) {
        const h = makeHarness(makeBaseState({ scheduledMatches: [makeMatch('m1')], draftCup } as any))
        const slice = createMatchOperationsSlice(h.set, h.get), before = JSON.stringify(h.state())
        slice.performVODReview('m1'); slice.performMentalReset('m1'); slice.performMentalReset()
        expect(JSON.stringify(h.state())).toBe(before)
    }
    // A normal career still pays for prep.
    const career = makeHarness(makeBaseState({ scheduledMatches: [makeMatch('m1')], draftCup: null } as any))
    const s2 = createMatchOperationsSlice(career.set, career.get)
    s2.performVODReview('m1')
    expect(career.state().teams[0].budget).toBe(100_000 - VOD_REVIEW_COST)
})
