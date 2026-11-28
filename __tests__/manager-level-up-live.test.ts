/**
 * A level-up from a match played from the match screen (store saveMatchResult
 * via simulateInstantMatch): the message names the training slot, the slot is
 * booked at once, the gain is logged, and the toast is the short level-up line.
 */
import { useGameStore } from "@/store/game-store"

jest.mock("@/data", () => {
    const actual = jest.requireActual("@/data")
    const { SnapshotLoader } = jest.requireActual("@/data/snapshot-loader")
    const nodePath = jest.requireActual("node:path")
    return { ...actual, snapshotLoader: new SnapshotLoader(nodePath.join(process.cwd(), "public/data/snapshot")) }
})
jest.mock("@/engine/worker/week-processor-bridge", () => {
    const { WeekProcessorBridge } = require("@/engine/worker/week-processor-client")
    return { weekProcessorBridge: new WeekProcessorBridge(() => { throw new Error("No browser worker in Node fixture") }) }
})
jest.mock("@/engine/manager-career-profile", () => ({ recordCareerProgress: jest.fn().mockResolvedValue(undefined), recordNewCampaign: jest.fn() }))

test("a live-match level-up to level 3 carries the training-slot line", async () => {
    const { createLaunchFixture } = jest.requireActual("@/scripts/launch/fixtures")
    const { saveManager } = jest.requireActual("@/engine")
    const { debouncedStorage } = jest.requireActual("@/engine/storage-adapter")
    const save = createLaunchFixture("first-week")
    save.currentWeek = 8
    save.timeMode = "WEEKLY"
    save.currentDay = 6
    const me = save.playerTeamId
    const opp = save.teams.find((t: { id: string; rosterIds: string[] }) => t.id !== me && t.rosterIds.length >= 5)!.id
    // 495 of the 500 XP level 3 costs: a win or a loss levels up.
    save.managerDetails = { ...save.managerDetails, level: 2, xp: 495, xpLog: [] }
    save.teams.find((t: { id: string }) => t.id === me)!.maxTrainingSlots = 10
    const fixture = { id: "m_live", homeTeamId: me, awayTeamId: opp, week: 8, day: 6, format: "BO1", seed: 11, tournamentId: "league_s1_p1_europe_d8", stage: "Europe Division 8 · Round 7" }
    useGameStore.setState({
        ...useGameStore.getState(), ...structuredClone({ ...save, scheduledMatches: [fixture], completedMatches: [] }), league: undefined, boardState: undefined,
        weekReports: null, continueRun: null, advanceStop: null, advanceSeenKeys: [], weekReportOpen: null, weekReportToast: null, toasts: [],
        isLoading: false, isInitialized: true, _completedMatchIds: new Set(), activeMatchId: null, activeMatchState: null,
    } as never)
    const spy = jest.spyOn(saveManager, "saveGame").mockResolvedValue({ success: true })

    expect(await useGameStore.getState().prepAndSimMatch("m_live")).toBe(true)
    const s = useGameStore.getState()
    expect(s.completedMatches.some(m => m.id === "m_live")).toBe(true)
    expect(s.managerDetails.level).toBe(3)
    expect(s.managerDetails.xpLog?.map(e => e.source)).toEqual(["match"])
    const ev = s.eventsLog.find(e => e.id === "mgr_levelup_8_3")!
    expect(ev.type).toBe("MANAGER_LEVEL_UP")
    expect((ev.data as { message: string }).message).toBe("Manager level 3. You can now book 11 training slots a week. Next: level 5 opens Regional scouting and clubs with reputation 40+.")
    expect(s.teams.find(t => t.id === me)!.maxTrainingSlots).toBe(11)
    expect(s.toasts.map(t => t.message)).toContain("Manager level 3. Now open: 11 training slots a week.")
    // Toasted, so read: the week tick does not toast it a second time.
    expect(ev.acknowledged).toBe(true)
    // SMOKED-04: the match keeps what its own gain did, for the result screen.
    expect(s.completedMatches.find(m => m.id === "m_live")!.managerXp).toEqual({ amount: 100, fromLevel: 2, toLevel: 3 })
    spy.mockRestore()
    await debouncedStorage.flush()
}, 180_000)

test("SMOKED-01: a level-up paid by the club goal a live match completes is toasted once, then read", async () => {
    const { createLaunchFixture } = jest.requireActual("@/scripts/launch/fixtures")
    const { saveManager } = jest.requireActual("@/engine")
    const { debouncedStorage } = jest.requireActual("@/engine/storage-adapter")
    const { startClubGoals, CLUB_GOALS } = jest.requireActual("@/engine/club-goals")
    const save = createLaunchFixture("first-week")
    save.currentWeek = 8
    save.timeMode = "WEEKLY"
    save.currentDay = 6
    const me = save.playerTeamId
    const opp = save.teams.find((t: { id: string; rosterIds: string[] }) => t.id !== me && t.rosterIds.length >= 5)!.id
    // Level 2 with 300 of 500: the match alone (a win, +100) does not level up; the
    // first official win (+50) and chapter 1 (+150) it completes do.
    save.managerDetails = { ...save.managerDetails, level: 2, xp: 300, xpLog: [] }
    const done: Record<string, number> = { ...(startClubGoals({ ...save, completedMatches: [] })?.done ?? {}) }
    for (const g of CLUB_GOALS) if (g.chapter === 1) done[g.id] = 3
    delete done.officialWin
    save.clubGoals = { done }
    const fixture = { id: "m_goal", homeTeamId: me, awayTeamId: opp, week: 8, day: 6, format: "BO1", seed: 11, tournamentId: "league_s1_p1_europe_d8", stage: "Europe Division 8 · Round 7" }
    useGameStore.setState({
        ...useGameStore.getState(), ...structuredClone({ ...save, scheduledMatches: [fixture], completedMatches: [] }), league: undefined, boardState: undefined,
        weekReports: null, continueRun: null, advanceStop: null, advanceSeenKeys: [], weekReportOpen: null, weekReportToast: null, toasts: [],
        isLoading: false, isInitialized: true, _completedMatchIds: new Set(), activeMatchId: null, activeMatchState: null,
    } as never)
    const spy = jest.spyOn(saveManager, "saveGame").mockResolvedValue({ success: true })

    expect(await useGameStore.getState().prepAndSimMatch("m_goal")).toBe(true)
    const s = useGameStore.getState()
    expect(s.completedMatches.find(m => m.id === "m_goal")!.result!.winnerId).toBe(me)
    expect(s.clubGoals!.done.officialWin).toBe(8)
    expect(s.managerDetails.xpLog?.map(e => e.source)).toEqual(expect.arrayContaining(["match", "clubGoal", "clubChapter"]))
    expect(s.managerDetails.level).toBe(3)
    const levelToasts = s.toasts.filter(t => t.type === "level_up")
    expect(levelToasts.map(t => t.message)).toEqual(["Manager level 3. Now open: 11 training slots a week."])
    expect(s.eventsLog.find(e => e.id === "mgr_levelup_8_3")!.acknowledged).toBe(true)
    spy.mockRestore()
    await debouncedStorage.flush()
}, 180_000)
