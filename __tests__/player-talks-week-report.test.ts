/**
 * HOME-09 (audit 2026-11-28): a one-to-one talk is recorded in the weekly
 * report as the talk it was ("Ask how he is doing"), like a drill or an event
 * answer, not as "Your decisions this week". Runs the real store coordinator.
 */
import { useGameStore } from "@/store/game-store"
import { createLaunchFixture } from "@/scripts/launch/fixtures"

jest.mock("@/engine/worker/week-processor-bridge", () => ({ weekProcessorBridge: { processWeek: jest.fn() } }))
jest.mock("@/engine/manager-career-profile", () => ({ recordCareerProgress: jest.fn().mockResolvedValue(undefined) }))

const initial = { ...useGameStore.getState() }

test("a talk's morale change is attributed to that talk; a blocked talk records nothing", () => {
    const save = createLaunchFixture("first-week")
    useGameStore.setState({
        ...initial, ...structuredClone(save), league: undefined, boardState: undefined,
        weekReports: null, isLoading: false, isInitialized: true, addToast: jest.fn(),
    } as never)
    const state = useGameStore.getState()
    expect(state.saveId).toBeTruthy()
    const team = state.teams.find(t => t.id === state.playerTeamId)!
    const id = team.rosterIds[0]
    // Low morale: a check-in lifts it in full, so there is a change to record.
    useGameStore.setState(s => { s.players.find(p => p.id === id)!.morale = 30 })

    const result = useGameStore.getState().talkToPlayer(id, "CHECK_IN")
    expect(result.success).toBe(true)
    const changes = useGameStore.getState().weekReports!.tracker!.changes
    const morale = changes.find(e => e.subjectId === id && e.kind === "morale")!
    expect(morale.delta).toBe(result.outcome!.moraleChange)
    expect(morale.cause).toEqual({ type: "dressing_room", label: "Ask how he is doing", ref: { key: "talk.kind.CHECK_IN" } })

    // On cooldown now: nothing happens, nothing is recorded.
    expect(useGameStore.getState().talkToPlayer(id, "PRAISE")).toEqual({ success: false, block: "COOLDOWN" })
    expect(useGameStore.getState().weekReports!.tracker!.changes).toHaveLength(changes.length)
})
