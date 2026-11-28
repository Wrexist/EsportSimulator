/**
 * Match-day audit fixes (2026-11-28): MATCHDAY-01/05/06/11/12, NEWPLAYER-06/07/09,
 * CROSSCUT-04/08. Logic is tested directly; wiring that only exists inside
 * React components is pinned by source checks. Screens were checked in the
 * running game (fixes/matchday/).
 */
import fs from "fs"
import path from "path"
import type { ActiveMatchState } from "@/types"
import { durableCheckpointKey, finalFeedLine } from "@/hooks/useLiveMatch"
import { bracketRoundOf } from "@/lib/display-names"
import { oddsLine } from "@/lib/match-reasons"
import { t } from "@/lib/i18n"
import { contextFor } from "@/scripts/launch/l21-paired-scenarios"
import { createLaunchFixture } from "@/scripts/launch/fixtures"
import { createDefaultTactics } from "@/engine/default-tactics"
import { createLegacySeriesState, playLegacyRound } from "@/engine/match/legacy-series"
import { restoreLivePlayback } from "@/engine/match/live-checkpoint"
import { restoreLiveSeriesState } from "@/lib/live-match-builders"

jest.setTimeout(60_000)
jest.mock("@/engine/worker/week-processor-bridge", () => {
    const { WeekProcessorBridge } = require("@/engine/worker/week-processor-client")
    return { weekProcessorBridge: new WeekProcessorBridge(() => { throw new Error("No browser worker in Node fixture") }) }
})

const src = (rel: string) => fs.readFileSync(path.resolve(__dirname, "..", rel), "utf8")

describe("MATCHDAY-11 / NEWPLAYER-07: the Final feed line", () => {
    const runtime = (maps: string[]) => ({ homeTeam: { id: "H", name: "Home Club" }, awayTeam: { id: "A", name: "Away Club" }, canonicalMaps: maps }) as never
    const map = (m: string, h: number, a: number) => ({ map: m, homeScore: h, awayScore: a, rounds: [{}] }) as never
    const bo3 = [map("Mirage", 9, 13), map("Inferno", 11, 13)]

    test("a lost BO3 of the manager's club: 'lose … to', own scores first", () => {
        expect(finalFeedLine(runtime(["Mirage", "Inferno", "Nuke"]), bo3, { homeSeriesScore: 0, awaySeriesScore: 2 }, "H"))
            .toBe("Final: Home Club lose 0–2 to Away Club (Mirage 9–13, Inferno 11–13)")
    })
    test("a won BO3 (club away): 'win', own scores first", () => {
        expect(finalFeedLine(runtime(["Mirage", "Inferno", "Nuke"]), bo3, { homeSeriesScore: 0, awaySeriesScore: 2 }, "A"))
            .toBe("Final: Away Club win 2–0 (Mirage 13–9, Inferno 13–11)")
    })
    test("someone else's match: about the winner", () => {
        expect(finalFeedLine(runtime(["Mirage", "Inferno", "Nuke"]), bo3, { homeSeriesScore: 0, awaySeriesScore: 2 }, "X"))
            .toBe("Final: Away Club win 2–0 (Mirage 13–9, Inferno 13–11)")
    })
    test("BO1 keeps the single-map line", () => {
        expect(finalFeedLine(runtime(["Mirage"]), [map("Mirage", 9, 13)], { homeSeriesScore: 0, awaySeriesScore: 1 }, "H"))
            .toBe("Final: Away Club win 13–9 on Mirage")
    })
})

describe("MATCHDAY-12: a round decided on screen is checkpointed at once", () => {
    const state = (homeScore: number, awayScore: number, waiting = false) => ({ gameState: { currentMapIndex: 0, round: 12, homeScore, awayScore }, isWaitingForStrategy: waiting }) as unknown as ActiveMatchState
    test("the durable key changes when the round's score is revealed", () => {
        expect(durableCheckpointKey(state(6, 5))).not.toBe(durableCheckpointKey(state(7, 5)))
        expect(durableCheckpointKey(state(7, 5))).toBe(durableCheckpointKey(state(7, 5)))
        expect(durableCheckpointKey(state(7, 5))).not.toBe(durableCheckpointKey(state(7, 5, true)))
    })
    test("a checkpoint written after round 12 is decided restores to the second-half pistol, not the old round", () => {
        const save = createLaunchFixture("first-week", 3921)
        const tactics = createDefaultTactics()
        const ctx = contextFor(save, 4040, tactics)
        let s = createLegacySeriesState(ctx)
        let events: never[] = []
        for (let i = 0; i < 12; i++) { const step = playLegacyRound(ctx, s, { customTactics: tactics }); s = step.state; events = step.round.events as never[] }
        const last = s.sim.lastRound!
        const roundEnd = Math.max(...events.map((e: { time: number }) => e.time))
        const checkpoint = JSON.parse(JSON.stringify({
            matchId: "match_1",
            playback: { version: 1, engine: ctx.engineVersion, saveId: "save_1", events, processedTime: roundEnd + 0.5, exactTime: true, maps: ctx.maps, seed: ctx.seed, homeRoster: ctx.home.players.map(p => p.id), awayRoster: ctx.away.players.map(p => p.id) },
            gameState: { round: last.roundNumber, homeScore: last.homeRounds, awayScore: last.awayRounds, homeSeriesScore: 0, awaySeriesScore: 0, status: "IN_PROGRESS", time: roundEnd + 0.5, isPaused: false, currentMapIndex: 0 },
            simState: s.sim, homeRoster: [], awayRoster: [], logs: [], isWaitingForStrategy: false, timeoutsRemaining: 2, timeoutBoostRounds: 0, matchResult: { maps: s.maps },
        })) as ActiveMatchState
        const restored = restoreLiveSeriesState({ ctx, checkpoint, playback: restoreLivePlayback(checkpoint), homePlayers: ctx.home.players, awayPlayers: ctx.away.players })
        expect(restored.inFlight).toBe(false)
        expect(restored.sim.currentRound).toBe(13)
        expect(restored.sim.homeStartsCT).toBe(s.sim.homeStartsCT)
    })
    test("the hook keys its durable write on it", () => {
        expect(src("hooks/useLiveMatch.ts")).toMatch(/const key = durableCheckpointKey\(s\)/)
    })
})

describe("NEWPLAYER-07: the qualifier path counts the whole bracket round", () => {
    test("stage names lose their match number", () => {
        expect(bracketRoundOf("Round of 16 Match 3")).toBe("Round of 16")
        expect(bracketRoundOf("Quarter-final 2")).toBe("Quarter-final")
        expect(bracketRoundOf("Semi-final 1")).toBe("Semi-final")
        expect(bracketRoundOf("Grand Final")).toBe("Grand Final")
        const r16 = Array.from({ length: 8 }, (_, i) => `Round of 16 Match ${i + 1}`)
        const teams = 2 * r16.filter(s => bracketRoundOf(s) === bracketRoundOf(r16[0])).length
        expect(Math.log2(teams / 4)).toBe(2)
    })
    test("the prep screen uses it", () => {
        expect(src("app/match/[id]/tactics/page.tsx")).toMatch(/filter\(m => bracketRoundOf\(m\.stage\) === round\)/)
    })
})

describe("NEWPLAYER-06: the result's odds line agrees with the prep screen's win chance", () => {
    test("labels only when the recorded win chance agrees", () => {
        expect(oddsLine(0.3, true)).toBe(t("why.odds.upset", { pct: 30 }))
        expect(oddsLine(0.3, true, 0.4)).toBe(t("why.odds.upset", { pct: 30 }))
        expect(oddsLine(0.3, true, 0.62)).toBe(t("why.odds.upsetPlain", { pct: 30 }))
        expect(oddsLine(0.7, false, 0.45)).toBe(t("why.odds.setbackPlain", { pct: 70 }))
        expect(oddsLine(0.7, true, 0.4)).toBe(t("why.odds.expectedPlain", { pct: 70 }))
        expect(oddsLine(0.3, false, 0.6)).toBe(t("why.odds.strongerPlain", { pct: 30 }))
        expect(oddsLine(0.5, true, 0.9)).toBe(t("why.odds.even", { pct: 50 }))
    })
    test("the win chance is recorded with the result and passed for the managed side", () => {
        expect(src("store/slices/match-simulation-slice.ts")).toMatch(/completedMatch\.homeWinChance = /)
        expect(src("app/match/[id]/result/page.tsx")).toMatch(/isPlayerHome \? match\.homeWinChance : 1 - match\.homeWinChance/)
    })
})

describe("live screen wiring", () => {
    const hook = src("hooks/useLiveMatch.ts")
    const page = src("app/match/[id]/live/page.tsx")
    const bar = src("components/match/LiveMatchControlBar.tsx")
    test("MATCHDAY-01: the speed follows the settings once they load, until the manager picks one", () => {
        expect(hook).toMatch(/useSettingsStore\.persist\.onFinishHydration\(follow\)/)
        expect(hook).toMatch(/speedPickedRef\.current = true/)
    })
    test("MATCHDAY-05 / NEWPLAYER-09: an open hub or skip dialog holds the auto buy and the pistol start", () => {
        expect(hook).toMatch(/if \(dialogHoldRef\.current\) \{/)
        expect(hook).toMatch(/if \(holdStart \|\| dialogHold\) return/)
        expect(page).toMatch(/onDialogOpen=\{holdForDialog\}\s+onDialogCancel=\{releaseDialog\}/)
        expect(bar.match(/onCancel=\{onDialogCancel\}/g)?.length).toBe(2)
    })
    test("MATCHDAY-06: clicking the Auto switch drops its focus so Space pauses", () => {
        expect(bar).toMatch(/if \(e\.detail > 0\) e\.currentTarget\.blur\(\)/)
    })
    test("CROSSCUT-08: finishing replaces the live screen in history", () => {
        expect(hook).toMatch(/router\.replace\(`\/match\/\$\{[^}]+\}\/result`\)/)
    })
    test("CROSSCUT-04: an unknown result id shows not-found at once", () => {
        expect(src("app/match/[id]/result/page.tsx")).toMatch(/const missing = !match && teams\.length > 0 && !completedMatches\.some\(m => m\.id === id\)/)
    })
})

describe("live screen layout at 1024 / short windows", () => {
    test("MATCHDAY-02: a narrow buy card shows short prices that cannot be cut mid-digit", () => {
        const card = src("components/match/live/DecisionCard.tsx")
        expect(card).toMatch(/hidden max-w-full truncate @max-\[52rem\]:block">\{money\(o\.total, true\)\}/)
        expect(card.match(/@max-\[52rem\]:grid-cols-\[72px_/g)?.length).toBe(2)
    })
    test("MATCHDAY-03: club names on the break card break only between words", () => {
        const card = src("components/match/live/IntermissionCard.tsx")
        expect(card).not.toMatch(/overflow-wrap:anywhere/)
        expect(card.match(/\[overflow-wrap:normal\] @max-\[30rem\]:text-lg/g)?.length).toBe(2)
    })
    test("MATCHDAY-08: the loss bonus drops its word below 1280 px and never cuts the amount", () => {
        const sb = src("components/match/LiveMatchScoreboard.tsx")
        expect(sb).toMatch(/max-\[1279px\]:sr-only">\{t\("scoreboard\.lossBonus"\)\}/)
        expect(sb).toMatch(/shrink-0 whitespace-nowrap tabular-nums text-ink-2">\$\{bonus/)
    })
    test("MATCHDAY-09: on a short window the decision card sits at the top of the radar, the timeout in its header when folded", () => {
        expect(src("app/match/[id]/live/page.tsx")).toMatch(/overlayTopWhenShort=\{!!decisionOverlay\}/)
        expect(src("components/match/MapRadarPanel.tsx")).toMatch(/overlayTopWhenShort && "\[@media\(max-height:719px\)\]:justify-start"/)
        expect(src("components/match/live/DecisionCard.tsx")).toMatch(/\{folded && \(/)
    })
    test("MATCHDAY-10: the live tip floats over the radar and steps aside for cards", () => {
        const page = src("app/match/[id]/live/page.tsx")
        expect(page).toMatch(/\{!decisionOverlay && !roundBeat && !breakCard && \(/)
        expect(page.indexOf("<FirstVisitTip")).toBeGreaterThan(page.indexOf('className="live-radar-stage'))
    })
})
