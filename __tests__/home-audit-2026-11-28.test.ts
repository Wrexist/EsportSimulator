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
import { generateNarrativeNews } from "@/engine/processors/narrative-news"
import { SeededRNG } from "@/engine/rng"
import type { GameSave } from "@/engine/save-types"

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
    test("teamRows leaves the board out in a pro career", () => {
        expect(teamRows(report({ changes: [board] })).map(r => r.label)).toEqual(["Board confidence"])
        expect(teamRows(report({ changes: [board] }), "club").map(r => r.label)).toEqual(["Board confidence"])
        expect(teamRows(report({ changes: [board] }), "pro")).toEqual([])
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

describe("HOME-10: other clubs' wide-gap upsets no longer flood the news", () => {
    const team = (id: string, elo: number) => ({ id, name: id.toUpperCase(), elo, budget: 0, rosterIds: [] as string[] })
    const done = (id: string, winner: string, loser: string) => ({ id, homeTeamId: winner, awayTeamId: loser, week: 9, tournamentId: "cup_1", stage: "Group", format: "BO1", seed: 1, result: { winnerId: winner, homeScore: 1, awayScore: 0, maps: [] } })
    const world = () => ({
        currentWeek: 10, playerTeamId: "us", players: [], contracts: [], tournaments: [], scheduledMatches: [], newsFeed: [],
        teams: [team("us", 1500), team("big", 1900), team("big2", 1780), team("mid", 1800), team("mid2", 1650), team("acad", 1700), team("acad2", 1100)],
        completedMatches: [done("m_big", "big2", "big"), done("m_mid", "mid2", "mid"), done("m_acad", "acad2", "acad")],
    }) as unknown as GameSave
    test("a 600-point gap counts like any upset; the bigger clubs' upsets take the two slots", () => {
        const save = world()
        generateNarrativeNews(save, new SeededRNG(5))
        expect(save.newsFeed.filter(n => n.id.startsWith("headline_")).map(n => n.matchId).sort()).toEqual(["m_big", "m_mid"])
    })
    test("the body varies with the title's draw", () => {
        const keys = new Set<string>()
        for (let seed = 0; seed < 40; seed++) {
            const save = world()
            generateNarrativeNews(save, new SeededRNG(seed))
            for (const n of save.newsFeed) if (n.id.startsWith("headline_") && n.contentRef) keys.add(n.contentRef.key)
        }
        expect([...keys].sort()).toEqual(["nw.head.cUpset", "nw.head.cUpset1", "nw.head.cUpset2"])
    })
})

describe("I18N-13: the training cause follows the reading language", () => {
    test("archetype and coach factor are stored in English and shown in the active language", () => {
        const de = JSON.parse(readFileSync(`${process.cwd()}/public/locales/de.json`, "utf8")) as Record<string, string>
        const ru = JSON.parse(readFileSync(`${process.cwd()}/public/locales/ru.json`, "utf8")) as Record<string, string>
        registerLocale("de", de)
        registerLocale("ru", ru)
        const src = readFileSync(`${process.cwd()}/engine/processors/training-processor.ts`, "utf8")
        expect(src).toContain("tRefEn({ key: `arch.${archetype}.label` })")
        setLocale("ru")
        try {
            const shown = storedText("Aim training · coach ×1.15 · Professional +20%")
            expect(shown).toContain(ru["arch.PROFESSIONAL.label"])
            expect(shown).toContain("1,15")
            expect(shown).not.toContain("Professional")
        } finally {
            setLocale("en")
        }
        expect(storedText("Aim training · coach ×1.15 · Professional +20%")).toBe("Aim training · coach ×1.15 · Professional +20%")
    })
})
