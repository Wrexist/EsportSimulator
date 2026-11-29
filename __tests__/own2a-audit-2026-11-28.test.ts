/**
 * Audit 2026-11-28, round 3 (fixer "own2a"): Weekly Challenge history
 * (WEEKLY-15), the dressing room's talk line (SQUAD-74), the board's
 * season-end cash target on Finances and in the deal panel (MARKET-22), the
 * welcome mail (START-81), the end-beat reload (MATCHDAY-12), the 1024 tables
 * (SMOKEC-02) and the pro career's /career page (SMOKEC-07).
 */
import fs from "fs"
import { nextWeeklyChangeAt, weeklyChallenge, weeklyChallengeForKey, WEEKLY_RULES } from "@/engine/weekly-challenge"
import { pastWeeklyBests, type WeeklyRunRecord } from "@/lib/weekly-runs"
import { talkLine } from "@/components/squad/DressingRoomPanel"
import { TALK_TUNING } from "@/engine/player-talks"
import type { PlayerSaveData } from "@/engine/save-types"

const src = (p: string) => fs.readFileSync(p, "utf8")

describe("WEEKLY-15: next week's rule and the bests of earlier weeks", () => {
    const run = (week: string, score: number, extra: Partial<WeeklyRunRecord> = {}): WeeklyRunRecord =>
        ({ week, saveId: `${week}-${score}`, teamName: "Night Owls", finish: "semi", score, at: `${week}-${score}`, ...extra })

    test("next week's rule is the next step of the fixed rotation", () => {
        for (const key of ["2026-W49", "2026-W50", "2026-W52", "2026-W53", "2027-W01"]) {
            const c = weeklyChallengeForKey(key)
            if (!c) continue
            const next = weeklyChallenge(nextWeeklyChangeAt(c))
            const i = WEEKLY_RULES.findIndex(r => r.id === c.rule.id)
            expect(next.rule.id).toBe(WEEKLY_RULES[(i + 1) % WEEKLY_RULES.length].id)
            expect(next.key).not.toBe(c.key)
        }
    })

    test("one best per earlier week, newest first, sandbox and modded runs left out, at most three", () => {
        const runs = [
            run("2026-W50", 900), // this week: not a past week
            run("2026-W49", 300), run("2026-W49", 700), run("2026-W49", 990, { sandbox: true }),
            run("2026-W48", 500, { modded: true }), run("2026-W48", 200),
            run("2026-W47", 100, { sandbox: true }),
            run("2026-W46", 420), run("2026-W45", 610),
        ]
        const past = pastWeeklyBests("2026-W50", runs)
        expect(past.map(r => [r.week, r.score])).toEqual([["2026-W49", 700], ["2026-W48", 200], ["2026-W46", 420]])
        expect(pastWeeklyBests("2026-W50", runs, 5).map(r => r.week)).toEqual(["2026-W49", "2026-W48", "2026-W46", "2026-W45"])
        expect(pastWeeklyBests("2026-W45", runs)).toEqual([])
        // Across the new year the ISO keys still sort by time.
        expect(pastWeeklyBests("2027-W01", [run("2026-W53", 10), run("2026-W52", 20)]).map(r => r.week)).toEqual(["2026-W53", "2026-W52"])
    })

    test("the setup panel shows both", () => {
        const s = src("components/draft-cup/DraftCupScreen.tsx")
        expect(s).toContain('t("wch.nextWeek", { rule: weeklyRuleName(next.rule) })')
        expect(s).toContain("pastWeeklyBests(challenge.key)")
        expect(s).toContain('t("wch.pastWeeks")')
    })
})

jest.mock("@/engine/worker/week-processor-bridge", () => {
    const { WeekProcessorBridge } = require("@/engine/worker/week-processor-client")
    return { weekProcessorBridge: new WeekProcessorBridge(() => { throw new Error("No browser worker in Node fixture") }) }
})

const player = (id: string, morale: number, talkWeek?: number) => ({
    id, nickname: id.toUpperCase(), morale,
    personality: talkWeek === undefined ? {} : { talks: [{ week: talkWeek, kind: "PRAISE", reaction: "GOOD", why: "deserved", moraleChange: 1, formChange: 0, loyaltyChange: 0 }] },
}) as unknown as PlayerSaveData

describe("SQUAD-74: the dressing room says who is ready for a talk", () => {
    const week = 20
    const recent = week - 1 // still on the cooldown

    test("the players off the cooldown, and the lowest morale among them", () => {
        const line = talkLine([player("a", 70), player("b", 41), player("c", 30, recent)], week)
        // c has the lowest morale but was talked to last week.
        expect(line.ready.map(p => p.id)).toEqual(["a", "b"])
        expect(line.lowest?.id).toBe("b")
    })

    test("nobody ready: the first week anyone is", () => {
        const line = talkLine([player("a", 70, recent), player("b", 41, recent)], week)
        expect(line.ready).toEqual([])
        expect(line.lowest).toBeUndefined()
        expect(line.nextWeek).toBe(recent + TALK_TUNING.COOLDOWN_WEEKS)
        expect(talkLine([], week).nextWeek).toBeNull()
    })

    test("a line with a link to his talk panel, only where talks exist (not in a pro career or a cup run)", () => {
        const panel = fs.readFileSync("components/squad/DressingRoomPanel.tsx", "utf8")
        expect(panel).toContain("talksOffered: !s.proCareer && !s.draftCup")
        expect(panel).toContain('href={`/player/${lowest.id}#talk`}')
        expect(panel).toContain('tn("dressing.talksReady", talkReady.length)')
        const talk = fs.readFileSync("components/player/TalkPanel.tsx", "utf8")
        expect(talk).toContain('id="talk"')
        expect(talk).toContain('window.location.hash === "#talk"')
    })
})
