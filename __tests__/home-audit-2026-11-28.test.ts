/**
 * Regression tests for the 2026-11-28 Home audit fixes (HOME-*, NEWPLAYER-08/14/19/20,
 * CROSSCUT-07/09, I18N-02/13, MODES-02 pro career half).
 */
import { buildWeekReport, officialMatches, weekHeadline, type WeekReport } from "@/lib/week-report"
import type { ChangeEntry, ClubSnapshot } from "@/lib/week-changes"
import { matchCountText, resultsLabel, teamRows } from "@/components/report/report-model"
import { unansweredNote } from "@/engine/decision-deadlines"
import { storedText } from "@/lib/stored-text"
import { registerLocale, setLocale } from "@/lib/i18n"
import { readFileSync } from "fs"
import { menuGroupsFor, settingsItem } from "@/lib/navigation"
import { screenSearchFilter } from "@/lib/search-filter"

type ReportOver = Partial<Omit<WeekReport, "kpis">> & { kpis?: Partial<WeekReport["kpis"]> }
const report = (over: ReportOver = {}): WeekReport => ({
    v: 1, week: 3, teamId: "t", headline: "", names: { p1: "k1ncu" }, matches: [], warnings: [], changes: [],
    ...over,
    kpis: { budget: [110_000, 110_000], rank: [10, 10], elo: [0, 0], board: [50, 50], chemistry: [0, 0], morale: [50, 50], reputation: [0, 0], ...(over.kpis ?? {}) },
} as WeekReport)
const settle = (delta: number, type = "finance"): ChangeEntry => ({ kind: "money", subjectId: "t", label: "Weekly settlement", delta, cause: { type, label: "Weekly settlement" } } as ChangeEntry)
const match = (id: string, won: boolean, competition = "Europe Division 8", score = won ? "13–11" : "11–13") =>
    ({ id, opponentId: `o_${id}`, opponentName: `Opp ${id}`, won, score, competition })

describe("HOME-01: the routine weekly settlement is not headline news", () => {
    test("a −$114 net on $110k funds is dropped; a loss that matters still shows", () => {
        expect(weekHeadline(report({ changes: [settle(-114)] }))).toBe("A quiet week: nothing on your club changed.")
        expect(weekHeadline(report({ changes: [settle(-1_500)], kpis: { budget: [110_000, 108_500] } }))).toBe("A quiet week: nothing on your club changed.")
        // 2% of $108.5k is $2,170: a $3k loss is news.
        expect(weekHeadline(report({ changes: [settle(-3_000)], kpis: { budget: [110_000, 107_000] } }))).toContain("finances −⁠$3.0k")
        // Small funds: the $1,000 floor applies.
        expect(weekHeadline(report({ changes: [settle(-1_200)], kpis: { budget: [5_000, 3_800] } }))).toContain("finances −⁠$1.2k")
        // Prize money is news at any size.
        expect(weekHeadline(report({ changes: [settle(500, "prize")] }))).toContain("finances +⁠$500")
    })
})

describe("HOME-03: a score never breaks at its dash", () => {
    test("word joiners around the en dash", () => {
        expect(weekHeadline(report({ matches: [match("a", false)] }))).toBe("Lost to Opp a 11⁠–⁠13.")
    })
})

describe("HOME-04 / NEWPLAYER-08: scrims are not counted as results", () => {
    const scrim = (id: string, won: boolean) => match(id, won, "Scrim")
    test("headline and record count official matches only", () => {
        const r = report({ matches: [scrim("s1", true), scrim("s2", false), match("l", true)] })
        expect(officialMatches(r).map(m => m.id)).toEqual(["l"])
        expect(weekHeadline(r)).toBe("Beat Opp l 13⁠–⁠11.")
        expect(resultsLabel(r)).toBe("1–0")
        expect(matchCountText(r)).toBe("1 match · 2 scrims")
    })
    test("a scrims-only week is a training week with no record", () => {
        const r = report({ matches: [scrim("s1", true), scrim("s2", false)] })
        expect(weekHeadline(r)).toBe("A quiet week: nothing on your club changed.")
        expect(resultsLabel(r)).toBe("No matches")
        expect(matchCountText(r)).toBe("2 scrims")
        expect(matchCountText(report())).toBeNull()
    })
})

describe("MODES-02 (pro career): no board row and no money clause", () => {
    const board: ChangeEntry = { kind: "board", subjectId: "t", label: "Board confidence", delta: 2, cause: { type: "match", label: "Beat X" } } as ChangeEntry
    test("teamRows leaves the board out when asked", () => {
        expect(teamRows(report({ changes: [board] })).map(r => r.label)).toEqual(["Board confidence"])
        expect(teamRows(report({ changes: [board] }), false)).toEqual([])
    })
    test("an active pro career builds a moneyless report; a retired one does not", () => {
        const snap = { teamId: "t", week: 3, budget: 100_000, players: [], ledger: [], contracts: {} } as unknown as ClubSnapshot
        const build = (proCareer: { retiredWeek?: number } | null) => buildWeekReport({
            week: 3, teamId: "t", tracker: null, preAdvance: snap, final: { ...snap, budget: 90_000 },
            tickChanges: [settle(-10_000)],
            state: { currentWeek: 4, teams: [{ id: "t", name: "T", rosterIds: [] }], players: [], contracts: [], completedMatches: [], proCareer },
        })
        const pro = build({})
        expect(pro.moneyless).toBe(true)
        expect(pro.headline).not.toContain("finances")
        const retired = build({ retiredWeek: 2 })
        expect(retired.moneyless).toBeUndefined()
        expect(retired.headline).toContain("finances −⁠$10k")
    })
})

describe("HOME-11: the unanswered note says 'week' mid-sentence", () => {
    test("new notes lower case; an old save's 'Week' still translates", () => {
        expect(unansweredNote({ family: "x", defaultChoiceId: null, consequence: "lets the offer lapse" } as never, 16, null)).toBe("If you don't answer by week 16, the club lets the offer lapse.")
        registerLocale("de", JSON.parse(readFileSync(`${process.cwd()}/public/locales/de.json`, "utf8")))
        setLocale("de")
        try {
            expect(storedText("If you don't answer by Week 16, the club lets it lapse.")).toMatch(/^Ohne Antwort bis Woche 16/)
            expect(storedText("If you don't answer by week 16, the club lets it lapse.")).toMatch(/^Ohne Antwort bis Woche 16/)
        } finally {
            setLocale("en")
        }
    })
})

describe("HOME-14: 'save' finds the Save game command, not a screen", () => {
    test("no screen matches 'save'", () => {
        const groups = menuGroupsFor(false)
        expect(groups.length).toBeGreaterThan(0)
        const hits = [...groups.flatMap(g => g.items.map(i => ({ i, g }))), { i: settingsItem, g: { label: "Preferences" } }]
            .filter(({ i, g }) => screenSearchFilter(`${i.label} · ${g.label}`, "save", i.keywords?.split(" ")) > 0)
        expect(hits.map(h => h.i.label)).toEqual([])
    })
})

describe("HOME-18: social posts never write \"Wildcats's\"", () => {
    test("no template puts 's after a club name", () => {
        const src = readFileSync(`${process.cwd()}/lib/social-generator.ts`, "utf8")
        expect(src).not.toMatch(/\{(team|home|away|opp|top\d)\}'s/)
    })
})
