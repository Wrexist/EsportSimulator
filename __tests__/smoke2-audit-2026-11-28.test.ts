/**
 * Smoke test A (2026-11-28) fixes: SMOKEA-02, 03, 04, 05, 06, 07, 08, 10.
 */
import * as fs from "node:fs"
import { EventProcessor } from "@/engine/processors/event-processor"
import { SeededRNG } from "@/engine/rng"
import type { GameSave, TeamSaveData } from "@/engine/save-types"
import { historyStageName } from "@/components/player/PlayerMatchHistory"
import { cashRunway, runwayDisplay } from "@/engine/finance-forecast"
import { coachCallBlocked, roundDecidedAt } from "@/engine/match/coach-calls"
import type { RoundScript } from "@/engine/match/round-script-types"
import { weekHeadline, type WeekReport } from "@/lib/week-report"

jest.mock("@/engine/worker/week-processor-bridge", () => ({ weekProcessorBridge: {} }))

describe("SMOKEA-08: one losing-run decision per run", () => {
    type M = { id: string; week: number; day?: number; win: boolean }
    function world(matches: M[], currentWeek: number): GameSave {
        return {
            currentWeek, eventsLog: [], players: [{ id: "p1", nickname: "ace", morale: 70, fatigue: 10, rosterIds: [] }],
            teams: [{ id: "t", name: "Ligion", rosterIds: ["p1"], sponsors: [] } as unknown as TeamSaveData],
            completedMatches: matches.map(m => ({ id: m.id, week: m.week, day: m.day, homeTeamId: "t", awayTeamId: "o", result: { winnerId: m.win ? "t" : "o", homeScore: m.win ? 1 : 0, awayScore: m.win ? 0 : 1, maps: [] } })),
            playerTeamId: "t",
        } as unknown as GameSave
    }
    async function tick(save: GameSave) {
        const tx = { generatedEventIds: [] as string[] }
        const saveManager = { recordEventGenerated: async (t: typeof tx, id: string) => { t.generatedEventIds.push(id) } }
        await EventProcessor.generateEvents(save, tx as never, new SeededRNG(99), "t", saveManager as never)
        return save.eventsLog.filter(e => e.type === "loss_streak")
    }
    const losses: M[] = [{ id: "a", week: 4, day: 1, win: false }, { id: "b", week: 4, day: 3, win: false }, { id: "c", week: 5, day: 1, win: false }]

    it("asks once after the third loss, not again in the weeks without a match", async () => {
        const save = world(losses, 6)
        expect(await tick(save)).toHaveLength(1)
        save.currentWeek = 7
        expect(await tick(save)).toHaveLength(1)
        save.currentWeek = 8
        expect(await tick(save)).toHaveLength(1)
    })

    it("a new losing run after a win asks again", async () => {
        const save = world(losses, 6)
        await tick(save)
        save.completedMatches.push(...world([{ id: "w", week: 7, win: true }, { id: "d", week: 8, win: false }, { id: "e", week: 9, win: false }, { id: "f", week: 10, win: false }], 0).completedMatches)
        save.currentWeek = 11
        expect(await tick(save)).toHaveLength(2)
    })

    it("an older save's losing-run event (no match id) still counts for the run it was raised in", async () => {
        const save = world(losses, 7)
        save.eventsLog.push({ id: "streak_loss_6", type: "loss_streak", week: 6, acknowledged: false, data: { streak: 3, teamId: "t" } })
        expect(await tick(save)).toHaveLength(1)
    })
})

describe("SMOKEA-07: the match history drops every bracket match index", () => {
    it("Round of 16 Match 1 reads as the round of 16", () => {
        expect(historyStageName("Round of 16 Match 1")).toBe("Round of 16")
        expect(historyStageName("Round of 32 Match 12")).toBe("Round of 32")
        expect(historyStageName("Quarter-final 1")).toBe("Quarter-finals")
        expect(historyStageName("Swiss Round 1 (0-0)")).toBe("Swiss round 1 (0–0)")
    })
})

describe("SMOKEA-03: a weekly loss never reads 'No deficit'", () => {
    it("a small loss on a large balance is a long runway, not no deficit", () => {
        expect(runwayDisplay(cashRunway(96_666, -16), -16)).toBe("long")
        expect(runwayDisplay(cashRunway(84_540, -126), -126)).toBe("long")
    })
    it("a zero or positive net is no deficit; a short runway is in weeks", () => {
        expect(runwayDisplay(cashRunway(50_000, 200), 200)).toBe("none")
        expect(runwayDisplay(cashRunway(50_000, 0), 0)).toBe("none")
        expect(runwayDisplay(cashRunway(10_000, -500), -500)).toBe("weeks")
        expect(runwayDisplay(cashRunway(-10, 100), 100)).toBe("weeks")
    })
    it("the staff offer, the deal panel and /finances use it", () => {
        for (const f of ["components/staff/StaffNegotiationModal.tsx", "components/transfer/DealTerms.tsx", "app/finances/page.tsx"]) {
            const src = fs.readFileSync(f, "utf8")
            expect([f, /runwayDisplay\(/.test(src), /runwayWeeks >= 999 \?|runway >= 999 \?/.test(src)]).toEqual([f, true, false])
        }
    })
})

describe("SMOKEA-02: after the round is decided every call reads 'The round is over'", () => {
    const sides = { c1: "CT", c2: "CT", t1: "T", t2: "T" } as RoundScript["sides"]
    const death = (victimId: string, t: number) => ({ t, victimId, killerId: "x", at: { x: 0, y: 0 }, from: { x: 0, y: 0 } }) as unknown as RoundScript["deaths"][number]

    it("a defuse, an explosion, a CT wipe or a T wipe before the plant decides the round", () => {
        expect(roundDecidedAt({ sides, deaths: [], bomb: { carrier: [], plant: { t: 40, site: "A", at: { x: 0, y: 0 }, planterId: "t1" } as never, defuse: { tStart: 70, tEnd: 75, defuserId: "c1", success: true } } })).toBe(75)
        expect(roundDecidedAt({ sides, deaths: [], bomb: { carrier: [], plant: { t: 40 } as never, explodeAt: 80 } })).toBe(80)
        expect(roundDecidedAt({ sides, deaths: [death("c1", 20), death("c2", 30)], bomb: { carrier: [] } })).toBe(30)
        expect(roundDecidedAt({ sides, deaths: [death("t1", 20), death("t2", 30)], bomb: { carrier: [] } })).toBe(30)
        // Ts all dead after the plant: the bomb still decides it.
        expect(roundDecidedAt({ sides, deaths: [death("t1", 50), death("t2", 55)], bomb: { carrier: [], plant: { t: 40 } as never } })).toBeUndefined()
        expect(roundDecidedAt({ sides, deaths: [death("t1", 20)], bomb: { carrier: [] } })).toBeUndefined()
    })

    it("Hold for retake after a defuse says the round is over, not that no site is under attack", () => {
        const decided = 75
        const at = 80
        const blocked = coachCallBlocked("hold", { t: at, ct: true, calls: [], planted: false, over: at >= decided, noSite: true })
        expect(blocked).toBe("The round is over")
    })

    it("the call bar and the live hook pass the decided second", () => {
        expect(fs.readFileSync("components/match/live/CoachCallBar.tsx", "utf8")).toMatch(/decidedAt !== undefined && now >= decidedAt/)
        expect(fs.readFileSync("app/match/[id]/live/page.tsx", "utf8")).toMatch(/decidedAt=\{roundScript \? roundDecidedAt\(roundScript\.script\) : undefined\}/)
        expect(fs.readFileSync("hooks/useLiveMatch.ts", "utf8")).toMatch(/roundDecidedAt\(live\.script\)/)
    })
})

describe("SMOKEA-10: a recovery beat leads without the 'Slump:' label", () => {
    const report = (story: WeekReport["story"]) => ({
        v: 1, week: 9, teamId: "t", changes: [], matches: [], warnings: [], names: {},
        kpis: { rank: [null, null], budget: [100_000, 100_000] }, story,
    }) as unknown as Omit<WeekReport, "headline">

    it("'Fr0sh is back in form' has no Slump prefix", () => {
        const ref = { key: "sl.slump.recovered", params: { name: "Fr0sh", rating: "1.01", maps: 3 } }
        const h = weekHeadline(report({ kind: "SLUMP", label: "Slump", text: "Fr0sh is back in form, rated 1.01 over his last 3 official maps.", ref }))
        expect(h).toBe("Fr0sh is back in form, rated 1.01 over his last 3 official maps.")
    })

    it("an older report without the key is matched by its English line", () => {
        const h = weekHeadline(report({ kind: "SLUMP", label: "Slump", text: "Fr0sh is back in form, rated 1.01 over his last 3 official maps." }))
        expect(h.startsWith("Slump")).toBe(false)
    })

    it("a slump beat keeps its label", () => {
        const ref = { key: "sl.slump.logAsk", params: { name: "Br4ck" } }
        const h = weekHeadline(report({ kind: "SLUMP", label: "Slump", text: "The press asks whether Br4ck keeps his place.", ref }))
        expect(h).toBe("Slump: the press asks whether Br4ck keeps his place.")
    })
})

describe("SMOKEA-04 / 05 / 06: layout pins", () => {
    it("the selected bench row's sticky Cancel cell carries the selection tint", () => {
        expect(fs.readFileSync("app/squad/page.tsx", "utf8")).toMatch(/isSelected \? "before:bg-gold\/\[0\.08\]"/)
    })
    it("a narrow decision card keeps the countdown on one line", () => {
        expect(fs.readFileSync("components/match/live/DecisionCard.tsx", "utf8")).toMatch(/<span className="whitespace-nowrap">.*<span className="@max-\[52rem\]:hidden">\{t\("decision\.autoIn"\)\} <\/span><Countdown/)
    })
    it("SMOKEA-01: the picker's Back / Cancel stay beside the subtitle from 1024 px", () => {
        expect(fs.readFileSync("app/new-game/page.tsx", "utf8")).toMatch(/<ScreenHeader\n\s+className="lg:flex-nowrap"\n\s+eyebrow=\{t\("ng\.step2\.eyebrow"\)\}/)
    })
    it("veto cards without the read edge keep its line when another card shows it", () => {
        expect(fs.readFileSync("app/match/[id]/veto/page.tsx", "utf8")).toMatch(/anyEdgeRow && <div className="invisible" aria-hidden="true" data-testid="veto-edge-spacer">/)
    })
})
