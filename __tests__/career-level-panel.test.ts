/** SMOKEB-02: the Career page's manager level panel by mode. */
import { careerLevelPanel } from "@/components/career/career-level-panel"

test("a Draft Cup or Weekly Challenge run has no level panel; sandbox has one without XP; a pro has his own", () => {
    expect(careerLevelPanel({})).toBe("full")
    expect(careerLevelPanel({ draftCup: { tournamentId: "dc", teamId: "t" } })).toBe("none")
    expect(careerLevelPanel({ draftCup: { tournamentId: "dc", teamId: "t" }, sandbox: { enabledWeek: 1 } })).toBe("none")
    expect(careerLevelPanel({ sandbox: { enabledWeek: 1 } })).toBe("noXp")
    expect(careerLevelPanel({ proCareer: { retiredWeek: null } })).toBe("pro")
    expect(careerLevelPanel({ proCareer: { retiredWeek: 30 } })).toBe("full")
})

test("the page renders the panel from that rule only", () => {
    const src: string = jest.requireActual("node:fs").readFileSync(jest.requireActual("node:path").join(process.cwd(), "app/career/page.tsx"), "utf8")
    expect(src).toContain('levelPanel === "none" ? null')
    expect(src).not.toMatch(/managerXpBlocked\(/)
})
