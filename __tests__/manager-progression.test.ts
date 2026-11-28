/**
 * Tests for ManagerProgression — the career-mode XP/level/tier system
 * that gates which teams a player can sign with. Drives the
 * tier-locked job-offer flow and the manager level shown in the UI.
 *
 * Coverage:
 *   getXPForLevel: step costs from PROGRESSION_TUNING for levels 2-10,
 *                  +LEVEL_STEP_GROWTH_AFTER_10 a step past 10
 *   getManagerLevel: read with safe fallback to 1
 *   gainXP: accumulates, levels up multiple times in one call,
 *           caps at 20, surfaces MANAGER_LEVEL_UP event
 *   getTeamTier: reputation buckets → ManagerTier (ELITE/CHAL/ROOKIE)
 *   isTeamUnlocked: tier × level gating contract
 */

import { awardManagerXp, ManagerProgression, ManagerTier, managerTotalXp, managerXpInWeek, noteManagerXp } from "@/engine/manager-progression"
import { PROGRESSION_TUNING } from "@/lib/balance-tuning"
import type { GameSave } from "@/engine/save-types"

function makeGame(overrides: Partial<GameSave["managerDetails"]> = {}): GameSave {
    return {
        currentWeek: 5,
        managerDetails: {
            name: "Test Mgr",
            level: 1,
            xp: 0,
            reputation: 50,
            careerWins: 0,
            careerLosses: 0,
            championships: 0,
            ...overrides,
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
        } as any,
        eventsLog: [],
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any as GameSave
}

describe("getXPForLevel", () => {
    // Updated 2026-11-28 (progression update): the curve now reads PROGRESSION_TUNING.
    test("level <= 0 returns the smallest step (300)", () => {
        expect(ManagerProgression.getXPForLevel(0)).toBe(300)
        expect(ManagerProgression.getXPForLevel(-1)).toBe(300)
    })

    test("levels 2-10 cost the tuning steps; level 1 costs nothing", () => {
        expect(ManagerProgression.getXPForLevel(1)).toBe(0)
        expect([2, 3, 4, 5, 6, 7, 8, 9, 10].map(l => ManagerProgression.getXPForLevel(l))).toEqual([...PROGRESSION_TUNING.LEVEL_STEP_XP])
        expect(ManagerProgression.getXPForLevel(2)).toBe(300)
        expect(ManagerProgression.getXPForLevel(5)).toBe(900)
        expect(ManagerProgression.getXPForLevel(10)).toBe(3000)
    })

    test("past level 10 each step costs 600 more: 3,600 for level 11 … 9,000 for level 20", () => {
        expect(ManagerProgression.getXPForLevel(11)).toBe(3600)
        expect(ManagerProgression.getXPForLevel(12)).toBe(4200)
        expect(ManagerProgression.getXPForLevel(20)).toBe(9000)
    })

    test("cumulative: level 5 at 2,400 XP, level 10 at 12,400", () => {
        expect(managerTotalXp({ level: 5, xp: 0 })).toBe(2400)
        expect(managerTotalXp({ level: 10, xp: 0 })).toBe(12400)
    })
})

describe("getManagerLevel", () => {
    test("returns the persisted level", () => {
        const g = makeGame({ level: 7 })
        expect(ManagerProgression.getManagerLevel(g)).toBe(7)
    })

    test("returns 1 when managerDetails is missing", () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect(ManagerProgression.getManagerLevel({} as any)).toBe(1)
    })

    test("returns 1 when called without arguments", () => {
        expect(ManagerProgression.getManagerLevel()).toBe(1)
    })
})

describe("gainXP", () => {
    test("accumulates XP without levelling up when under threshold", () => {
        const g = makeGame({ level: 3, xp: 100 })
        const res = ManagerProgression.gainXP(g, 200)
        expect(res.leveledUp).toBe(false)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((g.managerDetails as any).xp).toBe(300)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((g.managerDetails as any).level).toBe(3)
    })

    test("REGRESSION: level 1 → level 2 takes the first step (300 XP), not 20000", () => {
        // Pre-fix bug: getXPForLevel(level) used `|| 20000` which masked
        // table[0]=0 to 20000, and gainXP asked for getXPForLevel(currentLevel)
        // instead of (currentLevel + 1). Combined effect: level-1 players
        // needed 20000 XP (200 wins!) to reach level 2. Now correct.
        const g = makeGame({ level: 1, xp: 0 })
        expect(ManagerProgression.gainXP(makeGame({ level: 1, xp: 0 }), 299).leveledUp).toBe(false)
        const res = ManagerProgression.gainXP(g, 300)
        expect(res.leveledUp).toBe(true)
        expect(res.newLevel).toBe(2)
    })

    test("level 2 → level 3 takes 500 XP", () => {
        const g = makeGame({ level: 2, xp: 400 })
        const res = ManagerProgression.gainXP(g, 200)
        expect(res.leveledUp).toBe(true)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((g.managerDetails as any).level).toBe(3)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((g.managerDetails as any).xp).toBe(100) // 400 + 200 - 500 = 100
    })

    test("levels up MULTIPLE times in one call when bulk XP is granted", () => {
        // Start at level 1, gain 300 + 500 + 700 = 1500 → level 4 exactly.
        const g = makeGame({ level: 1, xp: 0 })
        const res = ManagerProgression.gainXP(g, 1500)
        expect(res.leveledUp).toBe(true)
        expect(res.newLevel).toBe(4)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((g.managerDetails as any).level).toBe(4)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((g.managerDetails as any).xp).toBe(0)
    })

    test("level cap at 20 — extra XP just accumulates", () => {
        const g = makeGame({ level: 20, xp: 0 })
        ManagerProgression.gainXP(g, 100_000)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((g.managerDetails as any).level).toBe(20)
        // XP accumulates but doesn't level past 20.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((g.managerDetails as any).xp).toBe(100_000)
    })

    test("surfaces a MANAGER_LEVEL_UP event on level-up", () => {
        // Level 2 needs 500 XP to advance to 3.
        const g = makeGame({ level: 2, xp: 400 })
        ManagerProgression.gainXP(g, 200)
        const evt = g.eventsLog.find(e => e.id.startsWith("mgr_levelup_"))
        expect(evt).toBeDefined()
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((evt as any).type).toBe("MANAGER_LEVEL_UP")
        // Updated 2026-11-28: the message is saved as keys and names what opened.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((evt as any).data.newLevel).toBe(3)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((evt as any).data.message).toContain("Manager level 3.")
    })

    test("no event fired when XP is gained without a level-up", () => {
        const g = makeGame({ level: 3, xp: 100 })
        ManagerProgression.gainXP(g, 50)
        const evt = g.eventsLog.find(e => e.id.startsWith("mgr_levelup_"))
        expect(evt).toBeUndefined()
    })

    test("game with no managerDetails returns leveledUp=false (safe fallback)", () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const g = { currentWeek: 5, eventsLog: [] } as any as GameSave
        const res = ManagerProgression.gainXP(g, 1000)
        expect(res.leveledUp).toBe(false)
        expect(res.newLevel).toBe(1)
    })
})

describe("a damaged XP log (SMOKED-06)", () => {
    test.each([["an object", { week: 5 }], ["a string", "log"], ["a number", 3]])("%s does not throw on the next gain; the log starts again", (_label, bad) => {
        const game = makeGame({ xpLog: bad as never })
        expect(() => awardManagerXp(game, 100, "match")).not.toThrow()
        expect(game.managerDetails.xp).toBe(100)
        expect(game.managerDetails.xpLog).toEqual([{ week: 5, source: "match", amount: 100 }])
        const md = makeGame({ xpLog: bad as never }).managerDetails
        expect(managerXpInWeek(md, 5)).toEqual({ total: 0, bySource: {} })
        noteManagerXp(md, 5, "scrim", 6)
        expect(md.xpLog).toEqual([{ week: 5, source: "scrim", amount: 6 }])
    })
    test("bad entries inside a list are skipped when read", () => {
        const md = makeGame({ xpLog: [null, "x", { week: 5, source: "match", amount: 100 }] as never }).managerDetails
        expect(managerXpInWeek(md, 5)).toEqual({ total: 100, bySource: { match: 100 } })
    })
})

describe("getTeamTier", () => {
    test("reputation ≥ 75 → ELITE", () => {
        expect(ManagerProgression.getTeamTier(75)).toBe(ManagerTier.ELITE)
        expect(ManagerProgression.getTeamTier(100)).toBe(ManagerTier.ELITE)
    })

    test("40 ≤ reputation < 75 → CHALLENGER", () => {
        expect(ManagerProgression.getTeamTier(40)).toBe(ManagerTier.CHALLENGER)
        expect(ManagerProgression.getTeamTier(74)).toBe(ManagerTier.CHALLENGER)
    })

    test("reputation < 40 → ROOKIE", () => {
        expect(ManagerProgression.getTeamTier(39)).toBe(ManagerTier.ROOKIE)
        expect(ManagerProgression.getTeamTier(0)).toBe(ManagerTier.ROOKIE)
    })
})

describe("isTeamUnlocked + getRequiredLevel", () => {
    test("ROOKIE teams require level 1 (always unlocked at fresh start)", () => {
        expect(ManagerProgression.isTeamUnlocked(20, 1)).toBe(true)
        expect(ManagerProgression.getRequiredLevel(20)).toBe(1)
    })

    test("CHALLENGER teams require level 5", () => {
        expect(ManagerProgression.isTeamUnlocked(50, 4)).toBe(false)
        expect(ManagerProgression.isTeamUnlocked(50, 5)).toBe(true)
        expect(ManagerProgression.getRequiredLevel(50)).toBe(5)
    })

    test("ELITE teams require level 10", () => {
        expect(ManagerProgression.isTeamUnlocked(90, 9)).toBe(false)
        expect(ManagerProgression.isTeamUnlocked(90, 10)).toBe(true)
        expect(ManagerProgression.getRequiredLevel(90)).toBe(10)
    })
})
