import { levelLadder, levelUnlocks, nextUnlockStep } from "@/engine/manager-unlocks"
import { awardManagerXp, managerTotalXp, managerXpInWeek, managerXpProgress, MANAGER_XP_LOG_CAP, ManagerProgression } from "@/engine/manager-progression"
import { managerTrainingSlots } from "@/engine/training-manager"
import type { GameSave } from "@/engine/save-types"

const game = (level = 1, xp = 0) => ({
    currentWeek: 7,
    managerDetails: { name: "M", level, xp, reputation: 50, careerWins: 0, careerLosses: 0, championships: 0 },
    eventsLog: [],
}) as unknown as GameSave

describe("levelUnlocks", () => {
    test("level 3 opens the eleventh training slot, level 4 nothing", () => {
        expect(levelUnlocks(3)).toEqual([{ kind: "trainingSlots", slots: 11 }])
        expect(levelUnlocks(4)).toEqual([])
    })
    test("level 5 opens Regional scouting and clubs with reputation 40+", () => {
        expect(levelUnlocks(5)).toEqual([{ kind: "scouting", tier: "REGIONAL" }, { kind: "clubs", minReputation: 40 }])
    })
    test("level 10 opens International scouting and the top clubs", () => {
        expect(levelUnlocks(10)).toEqual([{ kind: "scouting", tier: "INTERNATIONAL" }, { kind: "clubs", minReputation: 75 }])
    })
    test("every slot the rules give shows up on the ladder", () => {
        const slotSteps = levelLadder().flatMap(s => s.unlocks.filter(u => u.kind === "trainingSlots"))
        expect(slotSteps.length).toBe(managerTrainingSlots(20) - managerTrainingSlots(1))
    })
    test("nextUnlockStep skips empty levels and ends at the cap", () => {
        expect(nextUnlockStep(3)?.level).toBe(5)
        expect(nextUnlockStep(1)?.level).toBe(3)
        expect(nextUnlockStep(20)).toBeNull()
    })
})

describe("manager XP helpers", () => {
    test("awardManagerXp adds XP and logs the source", () => {
        const g = game()
        const res = awardManagerXp(g, 120, "promotion")
        expect(res.amount).toBe(120)
        expect(g.managerDetails.xpLog).toEqual([{ week: 7, source: "promotion", amount: 120 }])
        expect(managerXpInWeek(g.managerDetails, 7)).toEqual({ total: 120, bySource: { promotion: 120 } })
        expect(managerXpInWeek(g.managerDetails, 8).total).toBe(0)
    })
    test("zero or negative amounts do nothing", () => {
        const g = game()
        expect(awardManagerXp(g, 0, "match").amount).toBe(0)
        expect(awardManagerXp(g, -5, "match").amount).toBe(0)
        expect(g.managerDetails.xpLog).toBeUndefined()
    })
    test("the XP log is capped", () => {
        const g = game()
        for (let i = 0; i < MANAGER_XP_LOG_CAP + 10; i++) awardManagerXp(g, 1, "match")
        expect(g.managerDetails.xpLog?.length).toBe(MANAGER_XP_LOG_CAP)
    })
    test("progress and total XP agree with the level table", () => {
        const next = ManagerProgression.getXPForLevel(3)
        const p = managerXpProgress({ level: 2, xp: Math.floor(next / 2) })
        expect(p.xpForNext).toBe(next)
        expect(p.xpToNext).toBe(next - Math.floor(next / 2))
        expect(Math.round(p.pct)).toBe(Math.round((Math.floor(next / 2) / next) * 100))
        expect(managerTotalXp({ level: 2, xp: 10 })).toBe(ManagerProgression.getXPForLevel(2) + 10)
        expect(managerXpProgress({ level: 20, xp: 5 }).atCap).toBe(true)
    })
})
