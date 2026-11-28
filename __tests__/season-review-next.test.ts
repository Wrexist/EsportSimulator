/**
 * Progression B6: the season review's last page, "Next season". Only lines
 * that are true when the review moment shows, read after the week tick that
 * closes the season (new split drawn, world tier moved, board objectives set
 * for the new season). No such page in a replay, a pro career or a Draft Cup,
 * and nothing new is stored in the save.
 */
import { createLaunchFixture, FixtureStorage } from "@/scripts/launch/fixtures"
import { SeededRNG } from "@/engine/rng"
import { SaveManager } from "@/engine/save-manager"
import { AtomicWeekProcessor } from "@/engine/atomic-week-processor"
import { recordTierMove } from "@/engine/official-stats"
import { closeSeason } from "@/engine/season-honours"
import { managerTotalXp } from "@/engine/manager-progression"
import { nextUnlockStep } from "@/engine/manager-unlocks"
import { buildSeasonReviewView, REVIEW_PAGE_LABEL } from "@/lib/season-review-view"
import { objectiveLabel } from "@/components/career/board-view"
import { unlockLabel } from "@/lib/level-unlock-text"
import { divisionPay } from "@/components/league/league-view"
import { buildSaveSnapshot } from "@/store/utils/build-save-snapshot"
import { useGameStore } from "@/store/game-store"
import type { GameSave, LeagueDivision, LeagueState } from "@/engine/save-types"
import { TrainingFocus } from "@/types"

jest.mock("@/engine/worker/week-processor-bridge", () => ({ weekProcessorBridge: { processWeek: jest.fn() } }))
jest.mock("@/engine/manager-career-profile", () => ({ recordCareerProgress: jest.fn().mockResolvedValue(undefined) }))

const money = (n: number) => `$${n.toLocaleString("en")}`

function division(id: string, level: number, teamIds: string[]): LeagueDivision {
    return { id, region: "EUROPE", level, name: `Europe Division ${level}`, format: "SINGLE", teamIds, fixtures: [], standings: teamIds.map(teamId => ({ teamId, played: 0, wins: 0, losses: 0, points: 0, mapDiff: 0, roundDiff: 0 })) }
}

/** Week 1 of season 2 after season 1 closed: promoted from Division 8 to 7, C-Tier to B-Tier, new board targets. */
function newSeason(): GameSave {
    const save = createLaunchFixture("first-week", 55001)
    const [mine, rival, third] = save.teams
    save.currentWeek = 52
    recordTierMove(save, 1, mine.id, "C_TIER", "B_TIER", 24)
    save.currentWeek = 53
    closeSeason(save, 1)
    save.league = {
        version: 1,
        history: [{ id: "s1_2", season: 1, split: 2, divisions: [{ id: "league_s1_europe_d8", name: "Europe Division 8", region: "EUROPE", level: 8, table: [[mine.id, 30, 10, 0], [rival.id, 20, 6, 4], [third.id, 3, 1, 9]], promoted: [mine.id, rival.id] }] }],
        current: { id: "s2_1", season: 2, split: 1, firstWeek: 54, lastWeek: 76, divisions: [division("league_s2_europe_d7", 7, [mine.id, rival.id, third.id, "x4"])] },
    } as LeagueState
    mine.leagueDivisionLevel = 7
    mine.worldRanking = 24
    save.managerDetails.level = 1
    save.managerDetails.xp = 120
    save.boardState = {
        teamId: mine.id, confidence: 60, seasonExpectation: "COMPETE", expectationSetSeason: 2, lastReviewedSeason: 1, onNotice: false, rankTarget: 30, warnings: 0, history: [],
        objectivesSeason: 2,
        objectives: [
            { id: "league", label: "Finish 3rd or better in Europe Division 7", target: 3, divisionId: "league_s2_europe_d7" },
            { id: "ranking", label: "Reach the world top 30", target: 30 },
        ],
    } as unknown as GameSave["boardState"]
    save.clubGoals = { done: { five: 0 } }
    return save
}

const page = (save: GameSave, options = { nextSeason: true }) => buildSeasonReviewView(save, 1, options)

describe("the Next season page", () => {
    test("is the last page of the review moment, with every true line", () => {
        const save = newSeason()
        const view = page(save)!
        expect(view.pages.at(-1)).toBe("next")
        expect(REVIEW_PAGE_LABEL.next).toBe("Next season")
        expect(view.next!.season).toBe(2)
        expect(view.next!.lines.map(l => l.id)).toEqual(["division", "tier", "board", "sponsors", "clubGoal", "level"])
    })

    test("division: promoted, with what the new division pays against the old one", () => {
        const line = page(newSeason())!.next!.lines.find(l => l.id === "division")!
        const pay = divisionPay(7), rise = pay.centralPayment - divisionPay(8).centralPayment
        expect(line).toMatchObject({ text: "Europe Division 7 · promoted", tone: "positive" })
        expect(line.details).toEqual([rise > 0
            ? `Central payment ${money(pay.centralPayment)} a week (+${money(rise)}) · split prize pool ${money(pay.prizePool)}`
            : `Central payment ${money(pay.centralPayment)} a week · split prize pool ${money(pay.prizePool)}`])
    })

    test("division: relegated, or the same division again", () => {
        const save = newSeason()
        const h = save.league!.history[0].divisions[0]
        h.level = 6; h.name = "Europe Division 6"; h.promoted = []; h.relegated = [save.playerTeamId!]
        expect(page(save)!.next!.lines.find(l => l.id === "division")).toMatchObject({ text: "Europe Division 7 · relegated", tone: "negative" })
        h.level = 7; h.relegated = []
        const same = page(save)!.next!.lines.find(l => l.id === "division")!
        expect(same).toMatchObject({ text: "Europe Division 7 again", tone: "neutral" })
        expect(same.details[0]).not.toContain("(")
    })

    test("division: no claim of a move when the club's last split is not on record", () => {
        const save = newSeason()
        save.league!.history = []
        expect(page(save)!.next!.lines.find(l => l.id === "division")).toMatchObject({ text: "Europe Division 7", tone: "neutral" })
    })

    test("division: left out until the new season's split is drawn", () => {
        const save = newSeason()
        save.league!.current!.season = 1
        expect(page(save)!.next!.lines.some(l => l.id === "division")).toBe(false)
    })

    test("world tier: the move from the stored honours; no line without a move", () => {
        const line = page(newSeason())!.next!.lines.find(l => l.id === "tier")!
        expect(line).toMatchObject({ text: "C-Tier → B-Tier", tone: "positive" })
        const save = newSeason()
        save.recordBook!.honours[0].userClub!.tierMove = "none"
        expect(page(save)!.next!.lines.some(l => l.id === "tier")).toBe(false)
    })

    test("SMOKEB-08: a move that opens two long event names lists the first and '+1 more'; the full list is the tooltip", () => {
        // C-Tier to B-Tier opens one event: the whole line, no tooltip of its own.
        const one = page(newSeason())!.next!.lines.find(l => l.id === "tier")!
        expect(one.details).toHaveLength(1)
        expect(one.details[0]).toMatch(/^Now open: \S/)
        expect(one.details[0]).not.toContain("more")
        expect(one.detailTitles).toBeUndefined()

        const save = newSeason()
        Object.assign(save.recordBook!.honours[0].userClub!, { tierFrom: "B_TIER", tierTo: "A_TIER" })
        const line = page(save)!.next!.lines.find(l => l.id === "tier")!
        expect(line.text).toBe("B-Tier → A-Tier")
        const [opens, closes] = line.details
        expect(opens).toMatch(/^Now open: .+ · \+1 more$/)
        expect(opens.length).toBeLessThanOrEqual(60)
        expect(closes).toMatch(/^No longer open: \S/)
        expect(line.detailTitles).toHaveLength(2)
        expect(line.detailTitles![0]).toMatch(/^Now open: .+ and .+$/)
        expect(line.detailTitles![0]).toContain(opens.replace("Now open: ", "").replace(" · +1 more", ""))
        expect(line.detailTitles![1]).toBe(closes)
    })

    test("board: the new season's targets, never last season's", () => {
        const save = newSeason()
        const line = page(save)!.next!.lines.find(l => l.id === "board")!
        expect(line.details).toEqual(save.boardState!.objectives!.map(o => objectiveLabel(o)))
        save.boardState!.objectivesSeason = 1
        expect(page(save)!.next!.lines.some(l => l.id === "board")).toBe(false)
        save.boardState!.objectivesSeason = 2
        save.boardState!.teamId = "another_club"
        expect(page(save)!.next!.lines.some(l => l.id === "board")).toBe(false)
    })

    test("sponsors: an open tier is the reached (gold) line with the next lock; all locked gives the distance", () => {
        const save = newSeason()
        const open = page(save)!.next!.lines.find(l => l.id === "sponsors")!
        expect(open).toMatchObject({ text: "Premium sponsors are open to you", tone: "gold" })
        expect(open.details[0]).toContain("#24")
        save.teams[0].worldRanking = 158
        expect(page(save)!.next!.lines.find(l => l.id === "sponsors")).toMatchObject({ tone: "neutral" })
        expect(page(save)!.next!.lines.find(l => l.id === "sponsors")!.text).toContain("#158")
    })

    test("club goal and level: the next goal, and the next level that opens something", () => {
        const save = newSeason()
        const lines = page(save)!.next!.lines
        expect(lines.find(l => l.id === "clubGoal")).toMatchObject({ label: "Next club goal", text: "Sign a sponsor" })
        const step = nextUnlockStep(1)!
        const xp = managerTotalXp({ level: step.level, xp: 0 }) - managerTotalXp(save.managerDetails)
        expect(lines.find(l => l.id === "level")).toMatchObject({
            text: `Level ${step.level} opens ${step.unlocks.map(u => unlockLabel(u)).join(" · ")}`,
            details: [`Level 1 now · ${xp.toLocaleString("en")} XP to go`],
        })
        // A career without its goal record yet: no goal line (the view would guess).
        delete save.clubGoals
        expect(page(save)!.next!.lines.some(l => l.id === "clubGoal")).toBe(false)
    })
    test("SMOKED-03: a sandbox career earns no manager XP, so no level line; the club goal stays", () => {
        const save = newSeason()
        save.sandbox = { enabledWeek: 1, edits: [] } as unknown as GameSave["sandbox"]
        const ids = page(save)!.next!.lines.map(l => l.id)
        expect(ids).not.toContain("level")
        expect(ids).toContain("clubGoal")
    })

    test("not in a replay, not in a later season, not before the season is closed", () => {
        const save = newSeason()
        expect(page(save, { nextSeason: false })!.pages).not.toContain("next")
        expect(buildSeasonReviewView(save, 1)!.pages).not.toContain("next")
        save.currentWeek = 120
        expect(page(save)!.pages).not.toContain("next")
        const open = createLaunchFixture("first-week", 55002)
        open.currentWeek = 30
        expect(buildSeasonReviewView(open, 1, { nextSeason: true })?.pages ?? []).not.toContain("next")
    })

    test("no page in a pro career, a Draft Cup or between clubs", () => {
        const pro = newSeason()
        pro.proCareer = { playerId: pro.players[0].id, startWeek: 1, clubs: [] }
        expect(page(pro)!.pages).not.toContain("next")
        pro.proCareer.retiredWeek = 40
        expect(page(pro)!.pages).toContain("next")
        const cup = newSeason()
        cup.draftCup = { teamId: cup.playerTeamId } as unknown as GameSave["draftCup"]
        expect(page(cup)!.pages).not.toContain("next")
        const sacked = newSeason()
        sacked.gameOverReason = "SACKED"
        expect(page(sacked)!.pages).not.toContain("next")
    })

    test("nothing is stored: a save → load round trip gives the same page, and the stored review is unchanged", () => {
        const save = newSeason()
        const honours = JSON.stringify(save.recordBook!.honours)
        const before = page(save)!.next
        const snap = JSON.parse(JSON.stringify(buildSaveSnapshot({ ...useGameStore.getState(), ...save } as never))) as GameSave
        expect(page(snap)!.next).toEqual(before)
        expect(JSON.stringify(save.recordBook!.honours)).toBe(honours)
        expect(Object.keys(save.recordBook!.honours[0])).not.toContain("next")
    })
})

describe("after the real week tick that closes the season", () => {
    test("week 52 → 53: the page shows the new season's board targets and division", async () => {
        const save = createLaunchFixture("season-boundary", 55003)
        save.scheduledMatches = []
        const processor = new AtomicWeekProcessor(new SaveManager(new FixtureStorage()))
        const res = await processor.processWeek(save, { playerTeamId: save.playerTeamId!, trainingFocus: new Map([[save.playerTeamId!, { focus: TrainingFocus.AIM, intensity: 5 }]]) }, new SeededRNG(9))
        expect(res.success).toBe(true)
        expect(save.currentWeek).toBe(53)
        expect(save.momentQueue!.some(m => m.kind === "season-review")).toBe(true)
        // The board set the new season's objectives in the same tick, before the review shows.
        expect(save.boardState!.objectivesSeason).toBe(2)
        const view = page(save)!
        expect(view.pages.at(-1)).toBe("next")
        const board = view.next!.lines.find(l => l.id === "board")
        expect(board?.details).toEqual(save.boardState!.objectives!.map(o => objectiveLabel(o)))
        const own = save.league?.current?.season === 2 ? save.league.current.divisions.find(d => d.teamIds.includes(save.playerTeamId!)) : undefined
        expect(view.next!.lines.some(l => l.id === "division")).toBe(!!own)
    })
})
