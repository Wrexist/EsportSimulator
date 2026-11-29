/**
 * Audit 2026-11-28, Weekly Challenge and Draft Cup screens (fixer "weeklyui"):
 * local week dates (WEEKLY-02), the side kept for "Try again" (WEEKLY-06),
 * Load game's week and rule (WEEKLY-11), the cup's week report (MODES-02),
 * the demo tour (MODES-12) and the counted texts (I18N-04, NEWPLAYER-11).
 */
import fs from "fs"
import { weeklyChallenge, weeklyChallengeForKey } from "@/engine/weekly-challenge"
import { weeklyChangesAt, weeklyStartsAt } from "@/lib/weekly-dates"
import { cupEventName, weeklyChangeText, weeklyLabel, weeklyRunParts } from "@/lib/weekly-text"
import { draftCupOutcome } from "@/engine/draft-cup"
import { normalizeDraftCupBoard, sideOnlyBoard, type DraftCupBoard } from "@/lib/draft-cup-board"
import { teamRows } from "@/components/report/report-model"
import { demoTourStopForPath } from "@/lib/demo-tour"
import { registerLocale, setLocale, t, tn } from "@/lib/i18n"
import type { DraftPool } from "@/engine/draft-cup"
import type { WeekReport } from "@/lib/week-report"

afterEach(() => setLocale("en"))

describe("WEEKLY-02: the week change in the player's own time", () => {
    const w50 = weeklyChallengeForKey("2026-W50")!

    test("a challenge runs from Monday 00:00 UTC to the next Monday 00:00 UTC", () => {
        expect(weeklyStartsAt(w50).toISOString()).toBe("2026-12-07T00:00:00.000Z")
        expect(weeklyChangesAt(w50).toISOString()).toBe("2026-12-14T00:00:00.000Z")
        // The next challenge starts at that instant, and not a moment earlier.
        const next = weeklyChangesAt(w50)
        expect(weeklyChallenge(next).key).toBe("2026-W51")
        expect(weeklyChallenge(new Date(next.getTime() - 1)).key).toBe("2026-W50")
    })

    test("Los Angeles on Sunday 13 Dec, 18:00: the new week began that afternoon; the next one starts Sunday 20 Dec, 16:00", () => {
        const now = new Date("2026-12-14T02:00:00Z") // Sun 13 Dec 18:00 in Los Angeles
        const c = weeklyChallenge(now)
        expect(c.key).toBe("2026-W51")
        expect(weeklyLabel(c, "America/Los_Angeles")).toBe("Week of Dec 13")
        expect(weeklyChangeText(c, "America/Los_Angeles")).toBe("Sun, Dec 20, 4:00 PM")
    })

    test("Auckland on Monday 14 Dec, 09:00: the change is today at 13:00, not 'Dec 14' with no time", () => {
        const now = new Date("2026-12-13T20:00:00Z") // Mon 14 Dec 09:00 in Auckland
        const c = weeklyChallenge(now)
        expect(c.key).toBe("2026-W50")
        expect(weeklyLabel(c, "Pacific/Auckland")).toBe("Week of Dec 7")
        expect(weeklyChangeText(c, "Pacific/Auckland")).toBe("Mon, Dec 14, 1:00 PM")
    })

    test("in UTC the dates are the challenge's own Monday and the next Monday, 00:00", () => {
        expect(weeklyLabel(w50, "UTC")).toBe("Week of Dec 7")
        expect(weeklyChangeText(w50, "UTC")).toBe("Mon, Dec 14, 12:00 AM")
    })
})

describe("WEEKLY-06 / NEWPLAYER-12: Try again keeps the side, not the deal", () => {
    const pool = Object.fromEntries(["IGL", "AWPER", "ENTRY_FRAGGER", "RIFLER", "SUPPORT"].map((role, i) => [role, [{ playerId: `p${i}`, nickname: `n${i}`, role, overall: 70, price: 10, fromTeamId: "" }]])) as unknown as DraftPool
    const board: DraftCupBoard = {
        version: 1, step: "draft", worldSeed: 42, managerName: "Ana", teamName: "Night Owls", shortName: "OWL", swatch: 3, difficulty: "elite", rerolls: 0,
        deal: { difficulty: "elite", opponentIds: ["t1"], pool, picks: { IGL: "p0" } },
    }

    test("the names, tag, colours and week seed stay; the deal and the draft step go", () => {
        const kept = sideOnlyBoard(board)
        expect(kept).toEqual({ version: 1, step: "setup", worldSeed: 42, managerName: "Ana", teamName: "Night Owls", shortName: "OWL", swatch: 3, difficulty: "elite", rerolls: 0 })
        expect(kept.deal).toBeUndefined()
        // It reads back as a valid board (what the setup restores on the next open).
        expect(normalizeDraftCupBoard(JSON.parse(JSON.stringify(kept)))).toEqual(kept)
    })
})

describe("WEEKLY-11: Load game names a weekly run by its week and rule", () => {
    test("week and rule from the stored run", () => {
        expect(weeklyRunParts({ key: "2026-W50", rule: "standard" }, "Pro")[1]).toBe("Straight draft")
        expect(weeklyRunParts({ key: "2026-W50", rule: "standard" }, "Pro")[0]).toMatch(/^Week of Dec (6|7)$/)
    })

    test("an unknown rule or a malformed week falls back without breaking the label", () => {
        expect(weeklyRunParts({ key: "nonsense", rule: "future" }, "Pro")).toEqual(["Pro"])
    })
})

describe("MODES-02: a cup run's week report has no board row", () => {
    const report = {
        week: 2, teamId: "t", names: {}, matches: [], warnings: [], headline: "",
        kpis: { budget: [0, 0], rank: [null, null], board: [60, 61], morale: [70, 70] },
        changes: [
            { kind: "board", subjectId: "t", label: "Board confidence", delta: 0.8, cause: { type: "match", label: "Beat Sherks" } },
            { kind: "chemistry", subjectId: "t", label: "Chemistry", delta: 2, cause: { type: "match", label: "Beat Sherks" } },
        ],
    } as unknown as WeekReport

    test("club: board and chemistry; cup: chemistry only", () => {
        expect(teamRows(report).map(r => r.label)).toEqual(["Board confidence", "Chemistry"])
        expect(teamRows(report, "club").map(r => r.label)).toEqual(["Board confidence", "Chemistry"])
        expect(teamRows(report, "cup").map(r => r.label)).toEqual(["Chemistry"])
        // The home fixer's pro-career half shares the mechanism (NO_BOARD_MODES).
        expect(teamRows(report, "pro").map(r => r.label)).toEqual(["Chemistry"])
    })
})

describe("MODES-12: the demo tour counts the Weekly Challenge as a Draft Cup run", () => {
    test("both setup routes tick the stop", () => {
        expect(demoTourStopForPath("/new-game/draft-cup")).toBe("draftCup")
        expect(demoTourStopForPath("/new-game/weekly-challenge")).toBe("draftCup")
    })
})

describe("I18N-04 / NEWPLAYER-11: counted and honest texts", () => {
    const load = (l: string) => registerLocale(l, JSON.parse(fs.readFileSync(`public/locales/${l}.json`, "utf8")))
    const summary = (n: number) => tn("dc.res.summary", n, { won: 4, lost: 2, diff: "+16" })

    test("'1 series' agrees with its number", () => {
        expect(summary(1)).toBe("1 series won · maps 4–2 · rounds +16")
        load("de"); setLocale("de")
        expect(summary(1)).toBe("1 Serie gewonnen · Maps 4–2 · Runden +16")
        expect(summary(2)).toBe("2 Serien gewonnen · Maps 4–2 · Runden +16")
        load("fr"); setLocale("fr")
        expect(summary(1)).toMatch(/^1 série gagnée/)
        expect(summary(3)).toMatch(/^3 séries gagnées/)
        load("ru"); setLocale("ru")
        expect(summary(2)).toBe("Выиграно серий: 2 · карты 4–2 · раунды +16")
    })

    test("the Russian share line never counts points with the wrong word form", () => {
        load("ru"); setLocale("ru")
        for (const score of [281, 282, 285]) {
            const line = t("wch.share", { week: "2026-W50", rule: "x", finish: "y", team: "z", score, five: "a, b" })
            expect(line).toContain(`очки: ${score}`)
            expect(line).not.toMatch(/\d+ очк/)
        }
    })

    test("the share lines name the ISO week and the drafted five in every language", () => {
        for (const l of ["en", "de", "es", "fr", "pl", "pt-BR", "ru"]) {
            if (l !== "en") load(l)
            setLocale(l)
            const line = t("wch.share", { week: "2026-W50", rule: "R", finish: "F", team: "T", score: 1833, five: "A, B, C, D, E" })
            expect(line).toContain("2026-W50")
            expect(line).toContain("A, B, C, D, E")
            expect(t("dc.share", { difficulty: "D", finish: "F", team: "T", score: 963, five: "A, B, C, D, E" })).toContain("A, B, C, D, E")
        }
    })

    test("match screens name a weekly run's cup the Weekly Challenge, in the reader's language", () => {
        expect(cupEventName(true)).toBe("Weekly Challenge")
        expect(cupEventName(false)).toBe("Draft Cup")
        load("de"); setLocale("de")
        expect(cupEventName(true)).toBe("Wochen-Challenge")
    })

    test("the score breakdown's round difference has a real minus sign", () => {
        const save = {
            draftCup: { tournamentId: "c", teamId: "us", difficulty: "open", budget: 100, picks: [], startWeek: 1 },
            tournaments: [{ id: "c", playoffBracket: [{ id: "m1", stage: "Quarter-final 1", homeTeamId: "us", awayTeamId: "x", isCompleted: true, winnerId: "x" }] }],
            completedMatches: [{ id: "m1", tournamentId: "c", homeTeamId: "us", awayTeamId: "x", result: { winnerId: "x", maps: [{ homeScore: 5, awayScore: 13 }, { homeScore: 13, awayScore: 8 }, { homeScore: 9, awayScore: 13 }] } }],
        }
        const out = draftCupOutcome(save as never)!
        expect(out.roundDiff).toBe(-7)
        expect(out.breakdown.map(b => b.label)).toContain("Round difference −7")
    })

    test("no screen promises seven opponents to play", () => {
        for (const l of ["de", "es", "fr", "pl", "pt-BR", "ru"]) load(l)
        expect(t("wch.subtitle", { budget: 100 })).toContain("three knockout series")
        expect(t("wch.subtitle", { budget: 100 })).not.toContain("seven opponents")
        expect(t("wch.rule.elite.body")).not.toMatch(/^Your seven opponents/)
    })
})
