/**
 * START-81 (audit 2026-11-28): the welcome mail is the first mail of a new
 * career (the league draw used to land on top of it) and signs off with the
 * manager's name, not "Coach".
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

test("START-81: the welcome mail comes first and is signed with the manager's name", async () => {
    const { snapshotLoader } = jest.requireMock("@/data") as typeof import("@/data")
    await snapshotLoader.loadSnapshot()
    const teams = snapshotLoader.getSnapshot()!.teams as unknown as { id: string; reputation: number }[]
    const club = [...teams].sort((a, b) => a.reputation - b.reputation || a.id.localeCompare(b.id))[5]
    await useGameStore.getState().initializeNewGame("Sam Novak", club.id)
    const s = useGameStore.getState()
    expect(s.error ?? null).toBeNull()
    expect(s.eventsLog.some(e => e.id.startsWith("league_draw_"))).toBe(true)
    expect(s.eventsLog[0].id.startsWith("evt_welcome_")).toBe(true)
    const message = s.eventsLog[0].data.message as string
    expect(message.endsWith("Good luck, Sam Novak!")).toBe(true)
    expect(message).not.toContain("Coach")
    // Round 3: short and about this club: squad, first fixture, the board's objectives, the Home guide.
    expect(s.eventsLog[0].data.messageRef.key).toBe("wel.start.m")
    expect(message).toContain("in the squad and a team rating of")
    expect(message).toContain("First fixture:")
    expect(message).toContain("THE BOARD'S OBJECTIVES")
    const objectives = s.boardState?.objectives ?? []
    expect(objectives.length).toBeGreaterThan(0)
    for (const o of objectives) expect(message).toContain(`• ${o.label}`)
    expect(message).not.toContain("{{")
    expect(message).not.toContain("qualify for a Major")
    expect(message.split("\n").length).toBeLessThan(14)
    // The reader's language at read time: the Russian body has the same parts.
    const { registerLocale, setLocale, tRef } = jest.requireActual("@/lib/i18n") as typeof import("@/lib/i18n")
    registerLocale("ru", JSON.parse(require("fs").readFileSync("public/locales/ru.json", "utf8")))
    setLocale("ru")
    const ru = tRef(s.eventsLog[0].data.messageRef)
    setLocale("en")
    expect(ru).toContain("ЦЕЛИ РУКОВОДСТВА")
    expect(ru).toContain("Удачи, Sam Novak!")
    expect(ru).not.toContain("{{")
    const { buildInboxItems } = jest.requireActual("@/components/inbox/inbox-model") as typeof import("@/components/inbox/inbox-model")
    const items = buildInboxItems({ eventsLog: s.eventsLog, newsFeed: s.newsFeed, socialFeed: [] }, { playerTeamId: s.playerTeamId, teams: s.teams, players: s.players } as never)
    expect(items[0].key.startsWith("evt_welcome_")).toBe(true)
}, 300_000)

test("START-81: the welcome mail links to Squad and Calendar", () => {
    const pane = require("fs").readFileSync("components/inbox/InboxReadingPane.tsx", "utf8") as string
    expect(pane).toContain('if (event.id.startsWith("evt_welcome_")) links.push(["/squad", t("nav.roster")], ["/schedule", t("nav.calendar")])')
})
