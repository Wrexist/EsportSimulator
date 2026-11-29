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
import { resumesOnDecidedEnd } from "@/hooks/useLiveMatch"
import { contextFor } from "@/scripts/launch/l21-paired-scenarios"
import { createLaunchFixture } from "@/scripts/launch/fixtures"
import { createDefaultTactics } from "@/engine/default-tactics"
import { createLegacySeriesState, playLegacyRound } from "@/engine/match/legacy-series"
import { restoreLivePlayback } from "@/engine/match/live-checkpoint"
import { restoreLiveSeriesState } from "@/lib/live-match-builders"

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

describe("MATCHDAY-12 (end beat): a reload after the deciding round was shown lands on the end", () => {
    test("only a deciding round, still in flight, whose end this tab already showed", () => {
        expect(resumesOnDecidedEnd(true, "SERIES_END", true)).toBe(true)
        expect(resumesOnDecidedEnd(true, "SERIES_END", false)).toBe(false) // reloaded mid-round: resume paused as before
        expect(resumesOnDecidedEnd(true, "MAP_END", true)).toBe(false)
        expect(resumesOnDecidedEnd(false, "SERIES_END", true)).toBe(false)
        expect(resumesOnDecidedEnd(true, undefined, true)).toBe(false)
    })

    test("the last durable checkpoint of a finished BO1 restores the deciding round in flight, flagged SERIES_END", () => {
        const save = createLaunchFixture("first-week", 3921)
        const tactics = createDefaultTactics()
        const ctx = contextFor(save, 4040, tactics)
        let s = createLegacySeriesState(ctx)
        let events: { time: number }[] = []
        for (let i = 0; i < 60 && s.sim.lastRound?.transition !== "SERIES_END"; i++) {
            const step = playLegacyRound(ctx, s, { customTactics: tactics })
            s = step.state
            events = step.round.events as never[]
        }
        const last = s.sim.lastRound!
        expect(last.transition).toBe("SERIES_END")
        const midRound = Math.min(...events.map(e => e.time)) + 0.1
        const checkpoint = JSON.parse(JSON.stringify({
            matchId: "match_1",
            playback: { version: 1, engine: ctx.engineVersion, saveId: "save_1", events, processedTime: midRound, exactTime: true, maps: ctx.maps, seed: ctx.seed, homeRoster: ctx.home.players.map(p => p.id), awayRoster: ctx.away.players.map(p => p.id) },
            gameState: { round: last.roundNumber, homeScore: 0, awayScore: 0, homeSeriesScore: 0, awaySeriesScore: 0, status: "IN_PROGRESS", time: midRound, isPaused: false, currentMapIndex: 0 },
            simState: s.sim, homeRoster: [], awayRoster: [], logs: [], isWaitingForStrategy: false, timeoutsRemaining: 2, timeoutBoostRounds: 0, matchResult: { maps: s.maps },
        }))
        const restored = restoreLiveSeriesState({ ctx, checkpoint, playback: restoreLivePlayback(checkpoint), homePlayers: ctx.home.players, awayPlayers: ctx.away.players })
        expect(restored.inFlight).toBe(true)
        expect(resumesOnDecidedEnd(restored.inFlight, restored.sim.lastRound?.transition, true)).toBe(true)
    })

    test("the hook plays such a round out at once, quietly", () => {
        const hook = src("hooks/useLiveMatch.ts")
        expect(hook).toContain("resumeDecidedRef.current = resumesOnDecidedEnd(inFlight, sanitizedSimState.lastRound?.transition, outcomeCuePlayed(String(foundMatch.id)))")
        expect(hook).toMatch(/silentPlaybackRef\.current = true\s+try \{\s+liveClock\.seek\(end\)\s+advanceTo\(end\)/)
    })
})

describe("SMOKEC-02: at 1024 the last column of Scouting, Staff and Load game stays on screen", () => {
    test("Scouting folds Club and Status under the name below 1536", () => {
        const board = src("components/transfer/MarketBoard.tsx")
        expect(board).not.toContain("xl:max-2xl:")
        expect(board).toContain("max-2xl:")
    })

    test("Staff folds Role under the name and drops the fixed width below 1280", () => {
        const page = src("app/staff/page.tsx")
        expect(page).not.toContain('"w-full min-w-[900px]')
        expect(page.match(/xl:min-w-\[900px\]/g)).toHaveLength(2)
        expect(page.match(/className="hidden px-3 xl:table-cell">\{t\("st\.col\.role"\)\}/g)).toHaveLength(2)
        expect(page).toContain('<p className="text-xs text-ink-2 xl:hidden">{roleLabel(s.role)}{roleExtra}</p>')
    })

    test("Load game folds the save date under the progress below 1280", () => {
        const page = src("app/load-game/page.tsx")
        expect(page).toContain('className="hidden px-3 xl:table-cell">{t("lg.col.lastSaved")}')
        expect(page).toContain('<span className="block text-xs text-ink-3 xl:hidden">{formatDate(slot.updatedAt)}</span>')
    })
})

describe("SMOKEC-07 remainder: a pro career is not a manager's appointment", () => {
    test("starting a pro career drops the manager's welcome mail", () => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { useGameStore } = require("@/store/game-store") as typeof import("@/store/game-store")
        const save = createLaunchFixture("first-week", 3921)
        save.eventsLog = [
            { id: `evt_welcome_1_${save.saveId}`, type: "CAREER_UPDATE", week: 1, acknowledged: false, data: { title: "Welcome", message: "Congratulations on your appointment as manager!" } },
            { id: "league_draw_x", type: "TOURNAMENT", week: 1, acknowledged: false, data: { title: "League draw" } },
        ] as never
        useGameStore.setState({ ...structuredClone(save), saveGame: async () => {} } as never)
        expect(useGameStore.getState().startProCareer({ nickname: "kid", role: "RIFLER" } as never)).toBe(true)
        const ids = useGameStore.getState().eventsLog.map(e => e.id)
        expect(ids.some(id => id.startsWith("evt_welcome_"))).toBe(false)
        expect(ids).toContain("league_draw_x")
        expect(ids.some(id => id.startsWith("pro_start_"))).toBe(true)
    })

    test("/career: a pro's subtitle and log leave out the manager's legacy and appointment", () => {
        const page = src("app/career/page.tsx")
        expect(page).toContain('subtitle={proActive ? t("car.subtitlePro") : t("car.subtitle")}')
        expect(page).toContain('if (proActive && e.id.startsWith("evt_welcome_")) continue')
    })
})
