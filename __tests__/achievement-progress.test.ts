/**
 * Progression A5: the Career page's achievements card picks the nearest
 * locked achievements (lib/achievement-progress.ts).
 */
import fs from "fs"
import path from "path"
import { ACHIEVEMENTS, SteamService, checkAchievements } from "@/engine/steam-service"
import { ACHIEVEMENT_TARGETS, achievementSummary } from "@/lib/achievement-progress"

const list = (unlocked: string[] = []) => Object.values(ACHIEVEMENTS).map(a => ({ id: a.id, hidden: a.hidden, unlocked: unlocked.includes(a.id) }))
const counts = (wins = 0, budget = 0, majorWins = 0) => ({ wins, budget, majorWins })

describe("achievementSummary", () => {
    test("counts every achievement, hidden ones too (as Settings does)", () => {
        const s = achievementSummary(list(["FIRST_WIN", "GRAND_SLAM"]), counts())
        expect(s.total).toBe(Object.keys(ACHIEVEMENTS).length)
        expect(s.total).toBe(31)
        expect(s.unlocked).toBe(2)
    })

    test("7 official wins: Momentum 7 of 10 leads; only the lowest locked rung of a ladder shows", () => {
        const s = achievementSummary(list(["FIRST_WIN"]), counts(7, 290_000))
        expect(s.nearest[0]).toEqual({ id: "WIN_10", progress: { metric: "wins", current: 7, target: 10 } })
        expect(s.nearest[1]).toEqual({ id: "FIRST_MILLION", progress: { metric: "budget", current: 290_000, target: 1_000_000 } })
        expect(s.nearest).toHaveLength(3)
        const ids = s.nearest.map(n => n.id)
        expect(ids).not.toContain("WIN_25")
        expect(ids).not.toContain("BUDGET_10M")
    })

    test("a fresh career: shares tie at 0 and follow the list order", () => {
        const s = achievementSummary(list(), counts(0, 0))
        expect(s.nearest.map(n => n.id)).toEqual(["FIRST_WIN", "FIRST_TOURNAMENT", "WIN_B_TIER"])
    })

    test("hidden locked achievements never show; an unlocked hidden one is just counted", () => {
        const hidden = Object.values(ACHIEVEMENTS).filter(a => a.hidden).map(a => a.id)
        expect(hidden.length).toBeGreaterThan(0)
        const everythingElse = Object.values(ACHIEVEMENTS).filter(a => !a.hidden).map(a => a.id)
        const s = achievementSummary(list(everythingElse), counts(999, 1e8, 9))
        expect(s.nearest).toEqual([])
        expect(s.unlocked).toBe(s.total - hidden.length)
    })

    test("progress is capped at the target and survives bad input", () => {
        const s = achievementSummary(list(["FIRST_WIN"]), counts(12, NaN, -2))
        expect(s.nearest[0]).toEqual({ id: "WIN_10", progress: { metric: "wins", current: 10, target: 10 } })
        const money = achievementSummary(list(["FIRST_WIN", "WIN_10"]), counts(0, NaN), 40).nearest.find(n => n.id === "FIRST_MILLION")
        expect(money?.progress?.current).toBe(0)
        expect(achievementSummary(list(), counts(), 0).nearest).toEqual([])
    })

    test("every ladder target is the number checkAchievements unlocks at", () => {
        const svc = SteamService.getInstance() as unknown as { unlockedAchievements: Set<string>; isInitialized: boolean; electronBridge: unknown; updatePlayerStats: () => Promise<void> }
        const prev = { set: svc.unlockedAchievements, init: svc.isInitialized, bridge: svc.electronBridge }
        svc.isInitialized = true
        svc.electronBridge = null
        try {
            for (const [id, rule] of Object.entries(ACHIEVEMENT_TARGETS)) {
                const state = (n: number) => rule.metric === "wins" ? { totalWins: n } : rule.metric === "budget" ? { budget: n } : { totalMajorWins: n }
                svc.unlockedAchievements = new Set()
                checkAchievements(state(rule.target - 1))
                expect({ id, below: svc.unlockedAchievements.has(id) }).toEqual({ id, below: false })
                checkAchievements(state(rule.target))
                expect({ id, at: svc.unlockedAchievements.has(id) }).toEqual({ id, at: true })
            }
        } finally {
            svc.unlockedAchievements = prev.set
            svc.isInitialized = prev.init
            svc.electronBridge = prev.bridge
        }
    })
})

describe("Career page wiring", () => {
    test("one line on the Career page after the club timeline, and the Settings tab opens from the link", () => {
        const career = fs.readFileSync(path.join(process.cwd(), "app/career/page.tsx"), "utf8")
        expect(career).toMatch(/<ClubTimelinePanel \/>\n\s*<AchievementsCard \/>/)
        const card = fs.readFileSync(path.join(process.cwd(), "components/career/AchievementsCard.tsx"), "utf8")
        expect(card).toContain('"/settings?tab=achievements"')
        // Off where nothing is earned.
        expect(card).toMatch(/IS_DEMO \|\| s\.off \|\| steamService\.isSandboxed/)
        expect(card).toContain("!!st.draftCup || !!st.sandbox")
        const settings = fs.readFileSync(path.join(process.cwd(), "app/settings/page.tsx"), "utf8")
        expect(settings).toContain('get("tab") === "achievements") setActiveTab("ACHIEVEMENTS")')
    })
})
