/**
 * Progression update B5: the weekly report's Progress block (lib/week-progress.ts,
 * components/report/progress-view.ts). Fixture saves fill xpLog and clubGoals by
 * hand, so the tests hold whatever the level curve and the goal table become.
 */
import { buildWeekProgress, playerOvr, sanitizeProgress, snapshotProgress, PROGRESS_MAX_OVR_STEPS, type ProgressSnapshot, type ReportProgress, type SnapshotLike } from "@/lib/week-progress"
import { snapshotClub, WeekChangeRecorder, type ClubSnapshot } from "@/lib/week-changes"
import { buildWeekReport, pushWeekReport, sanitizeWeekReports, weekHeadline, type WeekReport } from "@/lib/week-report"
import { homeProgressLines, HOME_PROGRESS_SHOWN, progressLines, progressLineText, PROGRESS_OVR_SHOWN } from "@/components/report/progress-view"
import { evaluatePlayer } from "@/engine/player-evaluation"
import { managerTotalXp, managerXpProgress, MANAGER_LEVEL_CAP } from "@/engine/manager-progression"
import { levelUnlocks, nextUnlockStep } from "@/engine/manager-unlocks"
import { computeStandings } from "@/engine/season/regional-league"
import type { BoardObjective, LeagueDivision, ManagerXpEntry } from "@/engine/save-types"
import { createLaunchFixture } from "@/scripts/launch/fixtures"
import { useGameStore } from "@/store/game-store"
import { saveManager } from "@/engine"
import { debouncedStorage } from "@/engine/storage-adapter"
import { buildSaveSnapshot } from "@/store/utils/build-save-snapshot"

jest.mock("@/engine/worker/week-processor-bridge", () => {
    const { WeekProcessorBridge } = require("@/engine/worker/week-processor-client")
    return { weekProcessorBridge: new WeekProcessorBridge(() => { throw new Error("No browser worker in Node fixture") }) }
})
jest.mock("@/engine/manager-career-profile", () => ({ recordCareerProgress: jest.fn().mockResolvedValue(undefined) }))

const W = 10
const prog = (p: Partial<ProgressSnapshot> = {}): ProgressSnapshot => ({ xp: 1000, level: 3, xpLogged: 0, ...p })
const snap = (week: number, progress: ProgressSnapshot | undefined, players: SnapshotLike["players"] = []): SnapshotLike => ({ week, players, ...(progress ? { progress } : {}) })
const md = (level: number, xp: number, xpLog: ManagerXpEntry[] = []) => ({ level, xp, xpLog })
const text = (p: ReportProgress | undefined, names: Record<string, string> = {}, mode: "club" | "pro" | "cup" = "club") => progressLines({ progress: p, names }, mode).map(progressLineText)

describe("snapshots carry what the block compares", () => {
    test("OVR is the squad screen's number; the step-by-step diffs inside the tick skip it", () => {
        const save = createLaunchFixture("first-week")
        const team = save.teams.find(t => t.id === save.playerTeamId)!
        const s = snapshotClub(save, team.id)!
        for (const p of s.players) expect(p.ovr).toBe(evaluatePlayer(save.players.find(x => x.id === p.id)!).overallRating)
        expect(s.progress).toMatchObject({ xp: managerTotalXp(save.managerDetails), level: save.managerDetails.level })
        expect(snapshotClub(save, team.id, undefined, { progress: false })).not.toHaveProperty("progress")
        expect(snapshotClub(save, team.id, undefined, { progress: false })!.players[0]).not.toHaveProperty("ovr")
        expect(playerOvr(save.players[0])).toBe(evaluatePlayer(save.players[0]).overallRating)
        const rec = new WeekChangeRecorder(team.id)
        rec.begin(save)
        expect(rec.snapshot?.progress).toBeDefined()
        expect(rec.mark(save, { type: "other", label: "x" })).not.toHaveProperty("progress")
    })

    test("board statuses, the league place and this week's club goals are read live", () => {
        const div = { id: "d", region: "EUROPE", level: 4, name: "Europe Division 4", format: "DOUBLE", teamIds: ["me", "a", "b", "c"], standings: [],
            fixtures: [{ id: "f1", home: "me", away: "a", round: 1, week: 9, result: { winnerId: "me", homeMaps: 1, awayMaps: 0, homeRounds: 13, awayRounds: 3 } }] } as unknown as LeagueDivision
        div.standings = computeStandings(div)
        const objectives: BoardObjective[] = [{ id: "league", label: "x", target: 2, divisionId: "d" }, { id: "ranking", label: "y", target: 50 }]
        const s = snapshotProgress({
            currentWeek: W, playerTeamId: "me", teams: [{ id: "me", rosterIds: [], budget: 0, worldRanking: 80 }],
            managerDetails: md(2, 10, [{ week: W - 1, source: "match", amount: 100 }, { week: W, source: "match", amount: 100 }]),
            boardState: { teamId: "me", objectives }, league: { current: { divisions: [div] } } as never, completedMatches: [],
            clubGoals: { done: { coach: W, sponsor: W - 1, old: 0 } },
        }, "me")!
        expect(s.xpLogged).toBe(1)
        expect(s.board).toEqual({ "league:2:d": "ON_TRACK", "ranking:50:": "AT_RISK" })
        expect(s.league).toEqual({ division: "d", position: 1, size: 4, promotion: true })
        expect(s.goalsLogged).toEqual(["coach"])
    })
})

describe("Progress block lines", () => {
    test("XP gain with the XP to the next level (from the groundwork helper)", () => {
        const state = { managerDetails: md(3, 340) }
        const p = buildWeekProgress({ start: snap(W, prog({ xp: 1000 })), end: snap(W + 1, prog({ xp: 1225 })), state })!
        const toNext = managerXpProgress(state.managerDetails).xpToNext
        expect(p.xp).toEqual({ gained: 225, level: 3, toNext })
        expect(text(p)).toEqual([`Manager XP +225 · ${toNext.toLocaleString("en-US")} to level 4`])
    })

    test("a level-up says so, gold, and lists what opened from levelUnlocks", () => {
        const step = nextUnlockStep(1)!
        const state = { managerDetails: md(step.level, 20) }
        const p = buildWeekProgress({ start: snap(W, prog({ xp: 100, level: step.level - 1 })), end: snap(W + 1, prog({ xp: 400, level: step.level })), state })!
        expect(p.xp).toMatchObject({ gained: 300, level: step.level, from: step.level - 1 })
        const lines = progressLines({ progress: p, names: {} })
        expect(progressLineText(lines[0])).toBe(`Manager XP +300 · level ${step.level} reached`)
        expect(lines[0].parts[1].tone).toBe("gold")
        expect(lines[1].parts[0].tone).toBe("gold")
        expect(progressLineText(lines[1])).toMatch(/^Now open: /)
        if (levelUnlocks(step.level).some(u => u.kind === "trainingSlots")) expect(progressLineText(lines[1])).toMatch(/\d+ training slots a week/)
        // A level that opens nothing has no second line.
        const quietLevel = [...Array(MANAGER_LEVEL_CAP).keys()].map(i => i + 2).find(l => l <= MANAGER_LEVEL_CAP && levelUnlocks(l).length === 0)
        if (quietLevel) {
            const q = buildWeekProgress({ start: snap(W, prog({ level: quietLevel - 1 })), end: snap(W + 1, prog({ xp: 1100, level: quietLevel })), state: { managerDetails: md(quietLevel, 5) } })!
            expect(text(q)).toHaveLength(1)
        }
    })

    test("SMOKED-06: a damaged XP log (not a list, or bad entries) reads as no sources, never a throw", () => {
        for (const bad of [{ week: W } as never, "log" as never, 7 as never, [null, "x", { week: W + 1 }] as never]) {
            const p = buildWeekProgress({ start: snap(W, prog()), end: snap(W + 1, prog({ xp: 1100 })), state: { managerDetails: md(3, 100, bad) } })!
            expect(p.xp).toMatchObject({ gained: 100 })
            expect(p.xp).not.toHaveProperty("sources")
            expect(snapshotProgress({ currentWeek: W, teams: [], managerDetails: md(3, 100, bad) }, "me")).toMatchObject({ xpLogged: 0 })
        }
    })

    test("at the level cap only the amount shows", () => {
        const p = buildWeekProgress({ start: snap(W, prog({ level: MANAGER_LEVEL_CAP })), end: snap(W + 1, prog({ xp: 1100, level: MANAGER_LEVEL_CAP })), state: { managerDetails: md(MANAGER_LEVEL_CAP, 999) } })!
        expect(p.xp).toEqual({ gained: 100, level: MANAGER_LEVEL_CAP })
        expect(text(p)).toEqual(["Manager XP +100"])
    })

    test("non-match XP sources logged since the baseline are named; older and match entries are not", () => {
        const log: ManagerXpEntry[] = [
            { week: W - 1, source: "promotion", amount: 999 }, // last week
            { week: W, source: "title", amount: 50 },          // this week, before the baseline was taken
            { week: W, source: "match", amount: 100 },
            { week: W + 1, source: "promotion", amount: 300 }, // the tick that closed the week
            { week: W + 1, source: "objective", amount: 200 },
        ]
        const p = buildWeekProgress({ start: snap(W, prog({ xpLogged: 1 })), end: snap(W + 1, prog({ xp: 1600 })), state: { managerDetails: md(3, 100, log) } })!
        expect(p.xp?.sources).toEqual({ promotion: 300, objective: 200 })
        expect(text(p)[0]).toMatch(/^Manager XP \+600 · [\d,]+ to level 4 · Promotion \+300 · Board objectives \+200$/)
    })

    test("SMOKED-09: match and scrim XP is the gain itself, never a named source, even in a stored report", () => {
        const stored = { xp: { gained: 400, level: 3, sources: { match: 100, scrim: 25, promotion: 300 } } } as ReportProgress
        expect(text(stored)).toEqual(["Manager XP +400 · Promotion +300"])
    })

    test("OVR steps: ups first, drops quiet, unchanged and missing-old values give nothing, the rest folds", () => {
        const start = snap(W, prog(), [{ id: "ace", ovr: 64 }, { id: "drop", ovr: 70 }, { id: "same", ovr: 60 }, { id: "old" }, { id: "big", ovr: 50 }])
        const end = snap(W + 1, prog(), [{ id: "ace", ovr: 65 }, { id: "drop", ovr: 69 }, { id: "same", ovr: 60 }, { id: "old", ovr: 75 }, { id: "big", ovr: 53 }, { id: "new", ovr: 80 }])
        const p = buildWeekProgress({ start, end, state: {} })!
        expect(p.ovr).toEqual([{ id: "big", from: 50, to: 53, starter: true }, { id: "ace", from: 64, to: 65, starter: true }, { id: "drop", from: 70, to: 69, starter: true }])
        const lines = progressLines({ progress: p, names: { ace: "ACE", drop: "DROP", big: "BIG" } })
        expect(lines.map(progressLineText)).toEqual(["BIG 50 → 53 OVR", "ACE 64 → 65 OVR", "DROP 70 → 69 OVR"])
        expect(lines[2].parts[0].tone).toBe("muted")
        // Many steps: a few shown, the rest folded (also those beyond what the save keeps).
        const many = Array.from({ length: PROGRESS_MAX_OVR_STEPS + 2 }, (_, i) => ({ id: `p${i}` }))
        const p2 = buildWeekProgress({ start: snap(W, prog(), many.map(x => ({ ...x, ovr: 60 }))), end: snap(W + 1, prog(), many.map(x => ({ ...x, ovr: 61 }))), state: {} })!
        expect(p2.ovr).toHaveLength(PROGRESS_MAX_OVR_STEPS)
        expect(p2.ovrMore).toBe(2)
        const shown = text(p2)
        expect(shown).toHaveLength(PROGRESS_OVR_SHOWN + 1)
        expect(shown[PROGRESS_OVR_SHOWN]).toBe(`+${PROGRESS_MAX_OVR_STEPS + 2 - PROGRESS_OVR_SHOWN} more`)
    })

    test("board: only a status change, of the same objective", () => {
        const a = prog({ board: { "league:2:d": "AT_RISK", "ranking:50:": "AT_RISK", "finance:9:": "ON_TRACK" } })
        const b = prog({ board: { "league:2:d": "ON_TRACK", "ranking:50:": "AT_RISK", "finance:9:": "AT_RISK", "trophies:1:": "MET", "ranking:40:": "ON_TRACK" } })
        const p = buildWeekProgress({ start: snap(W, a), end: snap(W + 1, b), state: {} })!
        expect(p.board).toEqual([{ id: "league", status: "ON_TRACK" }, { id: "finance", status: "AT_RISK" }])
        expect(text(p)).toEqual(["Board: league objective now on track", "Board: finance objective now at risk"])
        const met = buildWeekProgress({ start: snap(W, prog({ board: { "trophies:1:": "ON_TRACK" } })), end: snap(W + 1, prog({ board: { "trophies:1:": "MET" } })), state: {} })!
        const [line] = progressLines({ progress: met, names: {} })
        expect(progressLineText(line)).toBe("Board: trophy objective met")
        expect(line.parts[0].tone).toBe("gold")
    })

    test("league: a move in the same division, and into or out of the promotion places", () => {
        const lg = (position: number, promotion: boolean, division = "d") => prog({ league: { division, position, size: 10, promotion } })
        expect(text(buildWeekProgress({ start: snap(W, lg(3, false)), end: snap(W + 1, lg(2, true)), state: {} }))).toEqual(["League: 3rd → 2nd · into the promotion places"])
        expect(text(buildWeekProgress({ start: snap(W, lg(5, false)), end: snap(W + 1, lg(7, false)), state: {} }))).toEqual(["League: 5th → 7th"])
        expect(text(buildWeekProgress({ start: snap(W, lg(2, true)), end: snap(W + 1, lg(3, false)), state: {} }))).toEqual(["League: 2nd → 3rd · out of the promotion places"])
        expect(buildWeekProgress({ start: snap(W, lg(2, true)), end: snap(W + 1, lg(2, true)), state: {} })).toBeUndefined()
        // A new split (another division): no move to compare.
        expect(buildWeekProgress({ start: snap(W, lg(2, true)), end: snap(W + 1, lg(5, false, "d2")), state: {} })).toBeUndefined()
    })

    test("club goals done this week, from clubGoalsDoneInWeek, without last week's", () => {
        const state = { clubGoals: { done: { sponsor: W, coach: W + 1, early: W, last: W - 1, start: 0 } } }
        const p = buildWeekProgress({ start: snap(W, prog({ goalsLogged: ["early"] })), end: snap(W + 1, prog()), state })!
        expect(p.goals).toEqual(["sponsor", "coach"])
        const lines = progressLines({ progress: p, names: {} })
        expect(lines.every(l => l.parts[0].tone === "gold")).toBe(true)
        // Until the goal table ships its titles, a line never shows a raw key.
        expect(lines.map(progressLineText).every(l => l.startsWith("Club goal done"))).toBe(true)
        expect(lines.map(progressLineText).join()).not.toMatch(/goal\.\w+\.t/)
    })

    test("SMOKEA-08: Home shows two gold lines and says how many more the report has", () => {
        const progress = { xp: { gained: 300, level: 3, from: 2 }, goals: ["sponsor", "coach", "scout"], ovr: [{ id: "a", from: 60, to: 61 }] } as ReportProgress
        const home = homeProgressLines({ progress, names: { a: "A" } }).map(progressLineText)
        // Gold: level reached, opened, three goals; the OVR line is not gold.
        expect(home).toHaveLength(HOME_PROGRESS_SHOWN + 1)
        expect(home[HOME_PROGRESS_SHOWN]).toBe("+3 more")
        // Nothing cut: no "+N more" line.
        const two = homeProgressLines({ progress: { goals: ["sponsor", "coach"] } as ReportProgress, names: {} })
        expect(two.map(progressLineText).some(l => l.endsWith("more"))).toBe(false)
        expect(two).toHaveLength(2)
    })

    test("a quiet week has no block, and so does a Draft Cup run", () => {
        expect(buildWeekProgress({ start: snap(W, prog(), [{ id: "a", ovr: 60 }]), end: snap(W + 1, prog(), [{ id: "a", ovr: 60 }]), state: {} })).toBeUndefined()
        const busy = { start: snap(W, prog(), [{ id: "a", ovr: 60 }]), end: snap(W + 1, prog({ xp: 1500 }), [{ id: "a", ovr: 61 }]) }
        expect(buildWeekProgress({ ...busy, state: { draftCup: { difficulty: "normal" } } })).toBeUndefined()
        expect(text({ ovr: [{ id: "a", from: 1, to: 2 }] }, {}, "cup")).toEqual([])
    })

    test("a pro career shows only what is true there: OVR and the league, no manager lines", () => {
        const p = buildWeekProgress({
            start: snap(W, prog({ board: { "ranking:5:": "AT_RISK" }, league: { division: "d", position: 4, size: 10, promotion: false } }), [{ id: "a", ovr: 60 }]),
            end: snap(W + 1, prog({ xp: 1500, board: { "ranking:5:": "ON_TRACK" }, league: { division: "d", position: 3, size: 10, promotion: false } }), [{ id: "a", ovr: 61 }]),
            state: { proCareer: { retiredWeek: null }, clubGoals: { done: { x: W } } },
        })!
        expect(Object.keys(p).sort()).toEqual(["league", "ovr"])
        // A report from before the pro career started still hides manager lines in pro mode.
        expect(text({ xp: { gained: 5, level: 2 }, ovr: [{ id: "a", from: 1, to: 2 }] }, { a: "A" }, "pro")).toEqual(["A 1 → 2 OVR"])
    })

    test("old snapshots (no progress, no OVR) give no lines and no fake jumps", () => {
        const oldStart = snap(W, undefined, [{ id: "a" }])
        expect(buildWeekProgress({ start: oldStart, end: snap(W + 1, prog({ xp: 99_999, level: 9, board: { "ranking:5:": "MET" } }), [{ id: "a", ovr: 80 }]), state: { managerDetails: md(9, 5), clubGoals: { done: { g: W } } } })).toBeUndefined()
        // A snapshot without a manager (no managerDetails in its source) cannot fake a gain either.
        expect(buildWeekProgress({ start: snap(W, {}), end: snap(W + 1, prog({ xp: 5000 })), state: {} })).toBeUndefined()
    })

    test("headline: a starter's whole OVR step is the growth clause", () => {
        const report = {
            v: 1 as const, week: W, teamId: "t", names: { ace: "ACE" }, matches: [], warnings: [], changes: [],
            kpis: { budget: [0, 0] as [number, number], rank: [5, 5] as [number, number], elo: [0, 0] as [number, number], board: [0, 0] as [number, number], chemistry: [0, 0] as [number, number], morale: [0, 0] as [number, number], reputation: [0, 0] as [number, number] },
        }
        expect(weekHeadline({ ...report, progress: { ovr: [{ id: "ace", from: 64, to: 65, starter: true }] } })).toBe("Training week: ACE up to 65 OVR.")
        // A bench player's step, or a drop, is not headline news (SMOKEB-07: but the week, with a Progress line, is not quiet).
        expect(weekHeadline({ ...report, progress: { ovr: [{ id: "ace", from: 64, to: 65 }] } })).toBe("Training week")
        expect(weekHeadline({ ...report, progress: { ovr: [{ id: "ace", from: 65, to: 64, starter: true }] } })).toBe("Training week")
    })
})

describe("saving", () => {
    const fullBlock: ReportProgress = {
        xp: { gained: 225, level: 4, from: 3, toNext: 640, sources: { promotion: 300 } },
        ovr: [{ id: "ace", from: 64, to: 65, starter: true }, { id: "b", from: 70, to: 69 }], ovrMore: 3,
        board: [{ id: "league", status: "ON_TRACK" }],
        league: { from: 3, to: 2, size: 10, promotion: "in" },
        goals: ["coach"],
    }
    const baseReport = (progress?: ReportProgress): WeekReport => ({
        v: 1, week: W, teamId: "t", headline: "h", names: { ace: "ACE" }, matches: [], warnings: [], changes: [],
        kpis: { budget: [0, 0], rank: [5, 5], elo: [0, 0], board: [0, 0], chemistry: [0, 0], morale: [0, 0], reputation: [0, 0] },
        ...(progress ? { progress } : {}),
    })

    test("build → serialise → sanitise gives the same Progress block", () => {
        const start: ClubSnapshot = { teamId: "t", week: W, budget: 0, reputation: 0, chemistry: 50, elo: 0, worldRanking: null, board: null, contracts: {}, ledger: [],
            players: [{ id: "ace", name: "ACE", a: [], morale: 50, form: 50, fatigue: 0, energy: 100, injury: null, ovr: 64 }],
            progress: prog({ xp: 1000, level: 3, league: { division: "d", position: 3, size: 10, promotion: false } }) }
        const final: ClubSnapshot = { ...start, week: W + 1, players: [{ ...start.players[0], ovr: 65 }], progress: prog({ xp: 1225, level: 4, league: { division: "d", position: 2, size: 10, promotion: true } }) }
        const report = buildWeekReport({
            week: W, teamId: "t", tracker: { week: W, teamId: "t", baseline: start, changes: [] }, preAdvance: start, tickChanges: [], final,
            state: { currentWeek: W + 1, teams: [{ id: "t", name: "T", rosterIds: ["ace"] }], players: [], contracts: [], completedMatches: [], managerDetails: md(4, 25) },
        })
        expect(report.progress).toMatchObject({ xp: { gained: 225, level: 4, from: 3 }, ovr: [{ id: "ace", from: 64, to: 65, starter: true }], league: { from: 3, to: 2, promotion: "in" } })
        const saved = JSON.parse(JSON.stringify(pushWeekReport(null, report, { week: W + 1, teamId: "t", baseline: final, changes: [] })))
        const loaded = sanitizeWeekReports(saved)!
        expect(loaded.history[0].progress).toEqual(report.progress)
        expect(loaded.tracker!.baseline.progress).toEqual(final.progress)
        expect(loaded.tracker!.baseline.players[0].ovr).toBe(65)
        // Every part of a full block survives too.
        expect(sanitizeWeekReports(JSON.parse(JSON.stringify({ tracker: null, history: [baseReport(fullBlock)] })))!.history[0].progress).toEqual(fullBlock)
    })

    test("an old-shape report and an old-shape snapshot still load, and the next report shows no fake jumps", () => {
        const oldReport = baseReport()
        const oldBaseline = { teamId: "t", week: W, budget: 0, reputation: 0, chemistry: 50, elo: 0, worldRanking: null, board: null, contracts: {}, ledger: [],
            players: [{ id: "ace", name: "ACE", a: [], morale: 50, form: 50, fatigue: 0, energy: 100, injury: null }] }
        const loaded = sanitizeWeekReports(JSON.parse(JSON.stringify({ tracker: { week: W, teamId: "t", baseline: oldBaseline, changes: [] }, history: [oldReport] })))!
        expect(loaded.history[0]).not.toHaveProperty("progress")
        expect(loaded.tracker!.baseline).not.toHaveProperty("progress")
        const final: ClubSnapshot = { ...(oldBaseline as ClubSnapshot), week: W + 1, players: [{ ...oldBaseline.players[0], ovr: 70 }], progress: prog({ xp: 50_000, level: 8 }) }
        const report = buildWeekReport({
            week: W, teamId: "t", tracker: loaded.tracker, preAdvance: loaded.tracker!.baseline, tickChanges: [], final,
            state: { currentWeek: W + 1, teams: [{ id: "t", name: "T", rosterIds: ["ace"] }], players: [], contracts: [], completedMatches: [], managerDetails: md(8, 1) },
        })
        expect(report).not.toHaveProperty("progress")
    })

    test("malformed saved blocks are dropped, not trusted", () => {
        expect(sanitizeProgress({ xp: { gained: "a" }, ovr: [{ id: 3 }], board: [{ id: "league", status: "WINNING" }], league: { from: 1 }, goals: [4] })).toBeUndefined()
        expect(sanitizeProgress({ xp: { gained: 5, level: 2, sources: { promotion: -1, title: 40 } } })).toEqual({ xp: { gained: 5, level: 2, sources: { title: 40 } } })
        const loaded = sanitizeWeekReports({ tracker: null, history: [{ ...baseReport(), progress: "junk" }] })!
        expect(loaded.history[0]).not.toHaveProperty("progress")
        const badBaseline = sanitizeWeekReports({ tracker: { week: W, teamId: "t", baseline: { teamId: "t", week: W, players: [], ledger: [], contracts: {}, progress: { xp: "x", league: { division: 1 } } }, changes: [] }, history: [] })!
        expect(badBaseline.tracker!.baseline).not.toHaveProperty("progress")
    })
})

describe("store: the report keeps its Progress block through a save and a load", () => {
    const initial = { ...useGameStore.getState() }
    afterEach(async () => { jest.restoreAllMocks(); await debouncedStorage.flush() })

    test("manager XP earned in the week shows in the report and survives save → load", async () => {
        const save = createLaunchFixture("first-week")
        save.scheduledMatches = []
        useGameStore.setState({
            ...initial, ...structuredClone(save), league: undefined, boardState: undefined,
            weekReports: null, continueRun: null, advanceStop: null, advanceSeenKeys: [], weekReportOpen: null, weekReportToast: null,
            isLoading: false, isInitialized: true, _completedMatchIds: new Set(), addToast: jest.fn(),
        } as never)
        jest.spyOn(saveManager, "saveGame").mockResolvedValue({ success: true })
        // Week 1 sets the baseline the next week is measured from.
        await useGameStore.getState().advanceWeek()
        const before = managerTotalXp(useGameStore.getState().managerDetails)
        // XP from a source the week processor does not touch (as a live match would add it).
        useGameStore.setState(s => { s.managerDetails.xp += 120 })
        await useGameStore.getState().advanceWeek()
        const state = useGameStore.getState()
        const report = state.weekReports!.history[0]
        expect(report.progress?.xp?.gained).toBe(managerTotalXp(state.managerDetails) - before)
        expect(report.progress!.xp!.gained).toBeGreaterThanOrEqual(120)
        const reloaded = sanitizeWeekReports(JSON.parse(JSON.stringify(buildSaveSnapshot(state))).weekReports)!
        expect(reloaded.history[0].progress).toEqual(report.progress)
        expect(reloaded.tracker!.baseline.progress).toEqual(state.weekReports!.tracker!.baseline.progress)
        expect(typeof reloaded.tracker!.baseline.players[0].ovr).toBe("number")
    })
})

describe("SMOKEB-06: the report's Progress line wraps between sources, never inside one", () => {
    test("each source is one unbreakable piece; the full text stays the title; Home keeps its one clamped line", () => {
        const { createElement } = jest.requireActual("react")
        const { renderToStaticMarkup } = jest.requireActual("react-dom/server")
        const { ProgressLineView } = jest.requireActual("@/components/report/WeekReportView")
        const [line] = progressLines({ progress: { xp: { gained: 1_100, level: 4, toNext: 600, sources: { promotion: 300, divisionTitle: 400, clubChapter: 150 } } } as ReportProgress, names: {} })
        const full = progressLineText(line)
        expect(full).toContain("Division title +400")
        const html: string = renderToStaticMarkup(createElement(ProgressLineView, { line, wrap: true }))
        expect(html).not.toContain("truncate")
        expect(html).toContain(`title="${full}"`)
        const pieces = [...html.matchAll(/<span class="whitespace-nowrap">(.*?)<\/span><\/span>/g)].map(m => m[1].replace(/<[^>]+>/g, ""))
        expect(pieces.map(p => p.replace(/^· /, ""))).toEqual(line.parts.map(p => p.text))
        expect(renderToStaticMarkup(createElement(ProgressLineView, { line }))).toContain("truncate")
        const src: string = jest.requireActual("node:fs").readFileSync(jest.requireActual("node:path").join(process.cwd(), "components/report/WeekReportView.tsx"), "utf8")
        expect(src).toContain("<ProgressLineView key={line.id} line={line} wrap ")
    })
})

describe("SMOKEB-07: a week with progress is not a quiet week", () => {
    const base = (progress?: ReportProgress): Omit<WeekReport, "headline"> => ({
        v: 1, week: 12, teamId: "t", names: {}, matches: [], warnings: [], changes: [],
        kpis: { budget: [0, 0], rank: [5, 5], elo: [0, 0], board: [0, 0], chemistry: [0, 0], morale: [0, 0], reputation: [0, 0] },
        ...(progress ? { progress } : {}),
    })
    test("XP, a level or a club goal make the headline a training week; nothing at all stays quiet", () => {
        expect(weekHeadline(base())).toBe("A quiet week: nothing on your club changed.")
        expect(weekHeadline(base({ xp: { gained: 150, level: 2, toNext: 400, sources: { clubGoal: 150 } } }))).toBe("Training week")
        expect(weekHeadline(base({ goals: ["sponsor"] }))).toBe("Training week")
        expect(weekHeadline(base({ xp: { gained: 300, level: 3, from: 2 } }))).not.toMatch(/quiet/i)
    })
})
