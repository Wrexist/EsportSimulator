/**
 * Tests for the events slice — focused on the read-state and news-feed
 * actions that are easy to isolate. The resolveEventChoice / acceptJobOffer
 * / negotiateJobOffer paths have heavy dependencies (JobOfferGenerator,
 * money math, team-switch side-effects) and are better suited to a
 * dedicated integration test.
 *
 * Coverage here:
 *   - acknowledgeEvent: marks the event read, appends to
 *     acknowledgedEventIds without dup
 *   - markAllEventsAsRead: bulk version, doesn't double-append
 *   - addNewsItem: prepends with deterministic id + current week,
 *     bounds the newsFeed at NEWS_FEED_CAP=50 (drops oldest)
 *   - acceptJobOffer: switches playerTeamId on success, returns
 *     error states on wrong event type / expired / missing team
 *   - declineJobOffer: surfaces a decline event and marks the
 *     offer acknowledged
 */

import { produce, enableMapSet } from "immer"
import { DECISION_SAVE_DEBOUNCE_MS, createEventsSlice } from "@/store/slices/events-slice"
import type { GameEventSaveData, TeamSaveData } from "@/engine/save-types"
import type { StoreState } from "@/store/types"

enableMapSet()

function makeHarness(initial: Partial<StoreState>) {
    let state = initial as StoreState
    const set = (
        patch: Partial<StoreState> | ((draft: StoreState) => void)
    ) => {
        if (typeof patch === "function") {
            state = produce(state, patch as (s: StoreState) => void)
        } else {
            state = { ...state, ...patch }
        }
    }
    const get = () => state
    return { state: () => state, set, get }
}

function makeTeam(id: string, overrides: Partial<TeamSaveData> = {}): TeamSaveData {
    return {
        id, name: id, shortName: id.slice(0, 4).toUpperCase(),
        budget: 100_000, rosterIds: [], staffIds: [],
        trophies: [], facilities: [], sponsors: [],
        fanbase: 1000, playstyle: "default", reputation: 50,
        region: "EU", facilitiesLevel: 1, leagueTier: "B_TIER",
        elo: 1500, recentForm: [],
        ...overrides,
    } as unknown as TeamSaveData
}

function makeEvent(id: string, overrides: Partial<GameEventSaveData> = {}): GameEventSaveData {
    return {
        id, type: "INFO", week: 5, acknowledged: false,
        data: { title: "test", message: "test", severity: "info" },
        ...overrides,
    } as unknown as GameEventSaveData
}

function makeBaseState(overrides: Partial<StoreState> = {}): Partial<StoreState> {
    return {
        managerDetails: { name: 'QA', level: 1, xp: 0, reputation: 50, careerWins: 0, careerLosses: 0, championships: 0 },
        completedMatches: [],
        financeLedger: [],

        teams: [makeTeam("player")],
        players: [],
        eventsLog: [],
        newsFeed: [],
        acknowledgedEventIds: [],
        currentWeek: 5,
        playerTeamId: "player",
        lastRngSeed: 1,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ...(overrides as any),
    }
}

describe("acknowledgeEvent + markAllEventsAsRead", () => {
    test("acknowledgeEvent flips the flag and adds to acknowledgedEventIds", () => {
        const h = makeHarness(makeBaseState({
            eventsLog: [makeEvent("e1")],
        }))
        const slice = createEventsSlice(h.set, h.get)
        slice.acknowledgeEvent("e1")
        expect(h.state().eventsLog[0].acknowledged).toBe(true)
        expect(h.state().acknowledgedEventIds).toEqual(["e1"])
    })

    test("acknowledgeEvent on already-ack'd event doesn't push a duplicate id", () => {
        const h = makeHarness(makeBaseState({
            eventsLog: [makeEvent("e1", { acknowledged: true })],
            acknowledgedEventIds: ["e1"],
        }))
        const slice = createEventsSlice(h.set, h.get)
        slice.acknowledgeEvent("e1")
        expect(h.state().acknowledgedEventIds).toEqual(["e1"])
    })

    test("acknowledgeEvent on unknown id is a no-op on eventsLog + still pushes to acknowledged set", () => {
        const h = makeHarness(makeBaseState({
            eventsLog: [],
            acknowledgedEventIds: [],
        }))
        const slice = createEventsSlice(h.set, h.get)
        slice.acknowledgeEvent("ghost")
        expect(h.state().acknowledgedEventIds).toEqual(["ghost"])
    })

    test("markAllEventsAsRead marks every event ack'd and dedupes the id set", () => {
        const h = makeHarness(makeBaseState({
            eventsLog: [
                makeEvent("e1"),
                makeEvent("e2", { acknowledged: true }),
                makeEvent("e3"),
            ],
            acknowledgedEventIds: ["e2"], // pre-existing
        }))
        const slice = createEventsSlice(h.set, h.get)
        slice.markAllEventsAsRead()
        for (const e of h.state().eventsLog) {
            expect(e.acknowledged).toBe(true)
        }
        // No dup of e2, e1 and e3 added.
        expect([...h.state().acknowledgedEventIds].sort()).toEqual(["e1", "e2", "e3"])
    })
})

describe("addNewsItem", () => {
    test("prepends item with the current week stamped", () => {
        const h = makeHarness(makeBaseState({ currentWeek: 10 }))
        const slice = createEventsSlice(h.set, h.get)
        slice.addNewsItem({
            title: "Hot off the press", content: "Detail", category: "TRANSFER",
        })
        expect(h.state().newsFeed.length).toBe(1)
        expect(h.state().newsFeed[0].title).toBe("Hot off the press")
        expect(h.state().newsFeed[0].week).toBe(10)
        expect(h.state().newsFeed[0].id).toBeDefined()
    })

    test("bounds the newsFeed at NEWS_FEED_CAP=50 — oldest is dropped on overflow", () => {
        // Seed with 50 items, then push one more.
        const seeded = Array.from({ length: 50 }, (_, i) => ({
            id: `old_${i}`, title: `Old ${i}`, content: "", category: "INFO", week: 1,
        }))
        const h = makeHarness(makeBaseState({
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            newsFeed: seeded as any,
        }))
        const slice = createEventsSlice(h.set, h.get)
        slice.addNewsItem({ title: "Fresh", content: "", category: "TRANSFER" })
        // Length still capped at 50.
        expect(h.state().newsFeed.length).toBe(50)
        // Newest is at index 0.
        expect(h.state().newsFeed[0].title).toBe("Fresh")
        // Oldest (old_49 — was at the END because we unshift new items
        // and pop the tail) is now gone.
        expect(h.state().newsFeed.find(n => n.id === "old_49")).toBeUndefined()
    })
})

describe("acceptJobOffer", () => {
    function makeJobOfferState() {
        const offerEvent = makeEvent("offer1", {
            type: "JOB_OFFER",
            data: {
                offeringTeamId: "team_b",
                deadlineWeek: 10,
                managerName: "Test Coach",
                offeredSalary: 5000,
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
            } as any,
        })
        return makeBaseState({
            currentWeek: 5,
            playerTeamId: "team_a",
            teams: [makeTeam("team_a"), makeTeam("team_b", { name: "Beta" })],
            eventsLog: [offerEvent],
        })
    }

    test("switches playerTeamId on a valid in-window offer", () => {
        const h = makeHarness(makeJobOfferState())
        const slice = createEventsSlice(h.set, h.get)
        const res = slice.acceptJobOffer("offer1")
        expect(res.success).toBe(true)
        expect(h.state().playerTeamId).toBe("team_b")
        expect(res.message).toContain("Beta")
        // A welcome-event was prepended.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect(((h.state().eventsLog[0] as any).data).title).toContain("Beta")
    })

    // Phase 3.2 — the advertised signing bonus is now actually paid.
    test("credits the signing bonus (salaryOffer * 4) to the new club budget + ledger", () => {
        const offerEvent = makeEvent("offer1", {
            type: "JOB_OFFER",
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            data: { offeringTeamId: "team_b", deadlineWeek: 10, salaryOffer: 10_000 } as any,
        })
        const h = makeHarness(makeBaseState({
            currentWeek: 5, playerTeamId: "team_a",
            teams: [makeTeam("team_a"), makeTeam("team_b", { name: "Beta", budget: 200_000 })],
            eventsLog: [offerEvent],
            financeLedger: [],
        }))
        const res = createEventsSlice(h.set, h.get).acceptJobOffer("offer1")

        expect(res.success).toBe(true)
        const teamB = h.state().teams.find(t => t.id === "team_b")!
        expect(teamB.budget).toBe(200_000 + 40_000) // salaryOffer 10k * 4
        const ledger = h.state().financeLedger.filter(e => e.teamId === "team_b")
        expect(ledger).toHaveLength(1)
        expect(ledger[0].amount).toBe(40_000)
        expect(ledger[0].type).toBe("INCOME")
    })

    test("a higher (negotiated) salaryOffer yields a proportionally higher bonus", () => {
        const mkHarness = (salary: number) => {
            const offerEvent = makeEvent("offer1", {
                type: "JOB_OFFER",
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                data: { offeringTeamId: "team_b", deadlineWeek: 10, salaryOffer: salary } as any,
            })
            return makeHarness(makeBaseState({
                currentWeek: 5, playerTeamId: "team_a",
                teams: [makeTeam("team_a"), makeTeam("team_b", { budget: 100_000 })],
                eventsLog: [offerEvent], financeLedger: [],
            }))
        }
        const low = mkHarness(5_000); createEventsSlice(low.set, low.get).acceptJobOffer("offer1")
        const high = mkHarness(20_000); createEventsSlice(high.set, high.get).acceptJobOffer("offer1")
        const lowB = low.state().teams.find(t => t.id === "team_b")!.budget
        const highB = high.state().teams.find(t => t.id === "team_b")!.budget
        expect(highB - lowB).toBe((20_000 - 5_000) * 4)
    })

    test("no bonus / no crash when the offer carries no salary", () => {
        const offerEvent = makeEvent("offer1", {
            type: "JOB_OFFER",
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            data: { offeringTeamId: "team_b", deadlineWeek: 10 } as any,
        })
        const h = makeHarness(makeBaseState({
            currentWeek: 5, playerTeamId: "team_a",
            teams: [makeTeam("team_a"), makeTeam("team_b", { budget: 100_000 })],
            eventsLog: [offerEvent], financeLedger: [],
        }))
        const res = createEventsSlice(h.set, h.get).acceptJobOffer("offer1")
        expect(res.success).toBe(true)
        expect(h.state().teams.find(t => t.id === "team_b")!.budget).toBe(100_000)
    })

    test("rejects when current week is past deadlineWeek", () => {
        const h = makeHarness({
            ...makeJobOfferState(),
            currentWeek: 11, // past the deadlineWeek 10
        })
        const slice = createEventsSlice(h.set, h.get)
        const res = slice.acceptJobOffer("offer1")
        expect(res.success).toBe(false)
        expect(res.message).toContain("expired")
        expect(h.state().playerTeamId).toBe("team_a") // unchanged
    })

    test("rejects when the offering team no longer exists", () => {
        const state = makeJobOfferState()
        state.teams = [makeTeam("team_a")] // team_b removed
        const h = makeHarness(state)
        const slice = createEventsSlice(h.set, h.get)
        const res = slice.acceptJobOffer("offer1")
        expect(res.success).toBe(false)
        expect(res.message).toContain("no longer exists")
    })

    test("rejects when the event isn't a JOB_OFFER", () => {
        const h = makeHarness(makeBaseState({
            eventsLog: [makeEvent("wrong_event", { type: "INFO" })],
        }))
        const slice = createEventsSlice(h.set, h.get)
        const res = slice.acceptJobOffer("wrong_event")
        expect(res.success).toBe(false)
        expect(res.message).toContain("Job offer not found")
    })

    // Anti-exploit: each accept pays a salary×4 signing bonus, so without a
    // cooldown a player could job-hop to farm cash. A recent change blocks the
    // next move.
    test("blocks accepting another offer within the job-change cooldown", () => {
        const h = makeHarness({
            ...makeJobOfferState(),
            currentWeek: 8,
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            managerDetails: { name: "C", level: 1, xp: 0, reputation: 50, careerWins: 0, careerLosses: 0, championships: 0, lastJobChangeWeek: 2 } as any,
        })
        const res = createEventsSlice(h.set, h.get).acceptJobOffer("offer1")
        expect(res.success).toBe(false)
        expect(res.message).toContain("week") // "...for N more weeks"
        expect(h.state().playerTeamId).toBe("team_a") // not switched
        // No farmed bonus.
        expect(h.state().teams.find(t => t.id === "team_b")!.budget).toBe(makeTeam("team_b").budget)
    })

    test("allows the move once the cooldown has elapsed and records the new change week", () => {
        const h = makeHarness({
            ...makeJobOfferState(),
            currentWeek: 20, // well past lastJobChangeWeek 2 + 12
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            managerDetails: { name: "C", level: 1, xp: 0, reputation: 50, careerWins: 0, careerLosses: 0, championships: 0, lastJobChangeWeek: 2 } as any,
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            teams: [makeTeam("team_a"), makeTeam("team_b", { name: "Beta" })] as any,
            // deadline must be in the future for week 20
        })
        // bump the offer deadline past week 20
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ;(h.state().eventsLog[0].data as any).deadlineWeek = 25
        const res = createEventsSlice(h.set, h.get).acceptJobOffer("offer1")
        expect(res.success).toBe(true)
        expect(h.state().playerTeamId).toBe("team_b")
        expect(h.state().managerDetails.lastJobChangeWeek).toBe(20)
    })
})

describe("resolveEventChoice — legend coach hire affordability", () => {
    function legendEventState(budget: number) {
        return makeBaseState({
            currentWeek: 5,
            playerTeamId: "player",
            teams: [makeTeam("player", { budget } as never)],
            staff: [],
            financeLedger: [],
            toasts: [],
            acknowledgedEventIds: [],
            eventsLog: [makeEvent("legend_coach_opportunity_x", {
                type: "INFO",
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                data: { legendId: "L1", legendName: "Legend", salaryCost: 15000 } as any,
            })],
        })
    }

    test("refuses the hire when the team can't pay — no debt, choice stays open", () => {
        const h = makeHarness(legendEventState(3_000))
        createEventsSlice(h.set, h.get).resolveEventChoice("legend_coach_opportunity_x", "hire")
        const after = h.state()
        expect(after.teams[0].budget).toBe(3_000) // unchanged, not -12k
        expect(after.staff).toHaveLength(0)
        // Choice NOT consumed — can hire later once funds exist.
        expect(after.eventsLog[0].selectedChoiceId).toBeUndefined()
        expect(after.toasts.some(t => t.message.includes("Insufficient funds"))).toBe(true)
    })

    test("hires + charges + ledgers when affordable", () => {
        const h = makeHarness(legendEventState(50_000))
        createEventsSlice(h.set, h.get).resolveEventChoice("legend_coach_opportunity_x", "hire")
        const after = h.state()
        expect(after.teams[0].budget).toBe(35_000)
        expect(after.staff).toHaveLength(1)
        const entry = after.financeLedger.find(e => e.description.includes("Legend coach"))
        expect(entry).toBeDefined()
        expect(entry!.type).toBe("EXPENSE")
        expect(entry!.amount).toBe(15_000)
        expect(after.eventsLog[0].selectedChoiceId).toBe("hire")
    })

    test("the legend joins team.staffIds (weekly wages are paid from it) and replaces the old coach there", () => {
        const state = legendEventState(50_000)
        state.teams = [makeTeam("player", { budget: 50_000, staffIds: ["old_coach", "analyst_1"] } as never)]
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        state.staff = [{ id: "old_coach", teamId: "player", role: "coach", salaryPerWeek: 2_000 }, { id: "analyst_1", teamId: "player", role: "analyst", salaryPerWeek: 1_000 }] as any
        const h = makeHarness(state)
        createEventsSlice(h.set, h.get).resolveEventChoice("legend_coach_opportunity_x", "hire")
        const after = h.state()
        const legend = after.staff.find(s => s.role === "coach")!
        expect(legend.id).toMatch(/^legend_coach_/)
        expect(after.teams[0].staffIds).toEqual(["analyst_1", legend.id])
    })
})

describe("resolveEventChoice — answered decisions are saved (HOME-07)", () => {
    beforeEach(() => jest.useFakeTimers())
    afterEach(() => jest.useRealTimers())

    function withSave(budget: number) {
        const state = makeBaseState({
            currentWeek: 5,
            playerTeamId: "player",
            saveId: "save_1",
            isInitialized: true,
            isLoading: false,
            teams: [makeTeam("player", { budget } as never)],
            staff: [],
            financeLedger: [],
            toasts: [],
            acknowledgedEventIds: [],
            eventsLog: [
                makeEvent("legend_coach_opportunity_x", { type: "INFO", data: { legendId: "L1", legendName: "Legend", salaryCost: 15000 } as never }),
                makeEvent("legend_coach_opportunity_y", { type: "INFO", data: { legendId: "L2", legendName: "Legend 2", salaryCost: 15000 } as never }),
            ],
        })
        const saveGame = jest.fn().mockResolvedValue(undefined)
        return { state: { ...state, saveGame } as StoreState, saveGame }
    }

    test("one debounced save after a burst of answers", () => {
        const { state, saveGame } = withSave(100_000)
        const h = makeHarness(state)
        const slice = createEventsSlice(h.set, h.get)
        slice.resolveEventChoice("legend_coach_opportunity_x", "hire")
        slice.resolveEventChoice("legend_coach_opportunity_y", "decline")
        expect(saveGame).not.toHaveBeenCalled()
        jest.advanceTimersByTime(DECISION_SAVE_DEBOUNCE_MS)
        expect(saveGame).toHaveBeenCalledTimes(1)
    })

    test("a refused answer writes nothing", () => {
        const { state, saveGame } = withSave(1_000)
        const h = makeHarness(state)
        createEventsSlice(h.set, h.get).resolveEventChoice("legend_coach_opportunity_x", "hire")
        jest.advanceTimersByTime(DECISION_SAVE_DEBOUNCE_MS * 2)
        expect(saveGame).not.toHaveBeenCalled()
    })
})

describe("resolveEventChoice — team-wide choices", () => {
    test("a team event's morale choice applies to every roster player (was a no-op)", () => {
        const h = makeHarness(makeBaseState({
            teams: [makeTeam("player", { rosterIds: ["p1", "p2"] } as never)],
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            players: [{ id: "p1", morale: 50, loyalty: 50, fatigue: 20 }, { id: "p2", morale: 95, loyalty: 50, fatigue: 20 }, { id: "x9", morale: 50, loyalty: 50, fatigue: 20 }] as any,
            eventsLog: [makeEvent("equipment_deal_5", {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                choices: [{ id: "accept_deal", text: "Accept Deal (-$3k, Morale +8)", effects: { money: -3000, morale: 8 } }] as any,
            })],
        }))
        createEventsSlice(h.set, h.get).resolveEventChoice("equipment_deal_5", "accept_deal")
        const after = h.state()
        expect(after.players.map(p => p.morale)).toEqual([58, 100, 50])
        expect(after.teams[0].budget).toBe(97_000)
        expect(after.eventsLog[0].selectedChoiceId).toBe("accept_deal")
    })

    test("a player event's morale choice still targets only that player", () => {
        const h = makeHarness(makeBaseState({
            teams: [makeTeam("player", { rosterIds: ["p1", "p2"] } as never)],
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            players: [{ id: "p1", morale: 50, loyalty: 50, fatigue: 20 }, { id: "p2", morale: 50, loyalty: 50, fatigue: 20 }] as any,
            eventsLog: [makeEvent("morale_p1_5", {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                data: { playerId: "p1" } as any,
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                choices: [{ id: "talk", text: "One-on-One Talk (Morale +10)", effects: { morale: 10 } }] as any,
            })],
        }))
        createEventsSlice(h.set, h.get).resolveEventChoice("morale_p1_5", "talk")
        expect(h.state().players.map(p => p.morale)).toEqual([60, 50])
    })
})

describe("social feed actions", () => {
    function socialState() {
        return makeBaseState({
            currentWeek: 8,
            saveId: "save_x",
            playerTeamId: "player",
            teams: [
                makeTeam("player", { rosterIds: ["p1", "p2"], worldRanking: 5, followers: 50_000 } as never),
                makeTeam("rivA", { worldRanking: 1 } as never),
                makeTeam("rivB", { worldRanking: 2 } as never),
            ],
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            players: [{ id: "p1", nickname: "ace", role: "RIFLER" }, { id: "p2", nickname: "smokey", role: "AWPER" }] as any,
            staff: [],
            completedMatches: [],
            scheduledMatches: [],
            financeLedger: [],
            socialFeed: [],
        })
    }

    test("syncSocialFeed populates the feed and is idempotent within a week", () => {
        const h = makeHarness(socialState())
        const slice = createEventsSlice(h.set, h.get)
        slice.syncSocialFeed()
        const n = h.state().socialFeed!.length
        expect(n).toBeGreaterThan(0)
        slice.syncSocialFeed() // same week → no duplicates
        expect(h.state().socialFeed!.length).toBe(n)
        // Every post stamped with the current week + unique ids.
        const ids = h.state().socialFeed!.map(p => p.id)
        expect(new Set(ids).size).toBe(ids.length)
        expect(h.state().socialFeed!.every(p => p.week === 8)).toBe(true)
    })

    test("PLAY-06: a reaction saved with the week the inbox opened takes its match's week on the next sync", () => {
        const state = socialState()
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ;(state as any).completedMatches = [{ id: "m7", homeTeamId: "player", awayTeamId: "rivA", week: 7, result: { homeScore: 1, awayScore: 0, maps: [{ homeScore: 13, awayScore: 9 }] } }]
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ;(state as any).socialFeed = [{ id: "sp_official_m7", week: 8, content: "old", likes: 1, retweets: 0, replies: 0, user: { name: "x", handle: "@x", avatar: "X", isVerified: true }, timestamp: "2h" }]
        const h = makeHarness(state)
        createEventsSlice(h.set, h.get).syncSocialFeed()
        expect(h.state().socialFeed!.find(p => p.id === "sp_official_m7")!.week).toBe(7)
    })

    test("publishSocialPost prepends a verified player-authored post; sync preserves it", () => {
        const h = makeHarness(socialState())
        const slice = createEventsSlice(h.set, h.get)
        slice.publishSocialPost("  We move different. GGs everyone 🔥  ")
        const top = h.state().socialFeed![0]
        expect(top.authoredByPlayer).toBe(true)
        expect(top.user.isVerified).toBe(true)
        expect(top.content).toBe("We move different. GGs everyone 🔥") // trimmed
        expect(top.likes).toBeGreaterThan(0) // engagement scaled by followers

        slice.syncSocialFeed()
        expect(h.state().socialFeed!.some(p => p.authoredByPlayer && p.content.includes("We move different"))).toBe(true)
    })

    test("publishSocialPost ignores empty/whitespace content", () => {
        const h = makeHarness(socialState())
        const slice = createEventsSlice(h.set, h.get)
        slice.publishSocialPost("   ")
        expect(h.state().socialFeed!.length).toBe(0)
    })
})
