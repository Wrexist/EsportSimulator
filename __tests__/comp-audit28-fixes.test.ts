/**
 * Audit 2026-11-28, competition (COMP-xx): regression tests.
 */
import { getTournamentById, type TournamentDefinition } from "@/data/tournament-calendar"
import { buildEventField } from "@/engine/tournament/event-field"
import {
    DECLINED_INVITE, RANKING_PLACE, earnsRankingPlace, entryPathText, hasRankingPlaces, withdrawFromEvent,
} from "@/engine/tournament/qualification-path"
import { SeededRNG } from "@/engine/rng"
import type { GameSave, QualificationStatus } from "@/engine/save-types"

const def = (id: string) => getTournamentById(id) as TournamentDefinition

/** `n` clubs ranked 1..n; the managed club is `me` at rank `myRank`. */
function world(currentWeek: number, myRank: number, n = 60): GameSave {
    const teams = Array.from({ length: n }, (_, i) => ({ id: `c${String(i + 1).padStart(2, "0")}`, name: `Club ${i + 1}`, region: "EU", worldRanking: i + 1, rosterIds: [], elo: 1500 }))
    teams[myRank - 1] = { ...teams[myRank - 1], id: "me", name: "Mine" }
    return {
        currentWeek, currentDay: 0, gameStartDate: "2026-01-05", teams, players: [], contracts: [], staff: [], tournaments: [],
        scheduledMatches: [], completedMatches: [], eventsLog: [], leagues: [], circuitPoints: [], financeLedger: [], newsFeed: [],
        tournamentQualifications: [], playerTeamId: "me",
    } as unknown as GameSave
}

function tick(save: GameSave) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { atomicWeekProcessor } = require("../engine/atomic-week-processor") as typeof import("../engine/atomic-week-processor")
    atomicWeekProcessor.processTournaments(save, "me", new SeededRNG(5))
}

const mine = (save: GameSave, instanceId: string) =>
    save.tournamentQualifications.find(q => q.teamId === "me" && (q.instanceId === instanceId || q.tournamentId === instanceId))

describe("COMP-01: the managed club gets the ranking places it earns", () => {
    test("events with ranking places: no qualifier feeds them", () => {
        for (const id of ["blast_spring_showdown", "blast_fall_showdown", "betway_masters", "cct_online_finals", "skyesports_championship", "perfect_world_shanghai"]) {
            expect([id, hasRankingPlaces(def(id))]).toEqual([id, true])
        }
        for (const id of ["major_copenhagen", "iem_katowice", "thunderpick_wc", "yalla_compass", "dreamhack_open", "iem_katowice_closed_eu"]) {
            expect([id, hasRankingPlaces(def(id))]).toEqual([id, false])
        }
    })

    test("world #5 is invited to a Showdown (4 invites + 8 ranking places) and plays it; it is never entered silently", () => {
        const s = world(1, 5)
        expect(entryPathText(s, s.teams[4], def("blast_spring_showdown"), 1, 1, d => d.name)).toEqual({ key: "tm.path.invite", params: { week: 1, n: 12 } })
        tick(s)
        expect(mine(s, "blast_spring_showdown_s1")).toMatchObject({ status: "QUALIFIED", qualifiedVia: RANKING_PLACE })
        const invite = s.eventsLog.find(e => e.id === "invite_notif_blast_spring_showdown_s1")!
        expect(invite.data).toMatchObject({ messageRef: { key: "evn.invite.m" } })
        // Four ranked invites went to the top 4 as before.
        expect(s.tournamentQualifications.filter(q => q.qualifiedVia === "Direct Invite" && q.instanceId === "blast_spring_showdown_s1").map(q => q.teamId).sort())
            .toEqual(["c01", "c02", "c03", "c04"])
        // The next week neither invites again nor adds a second message.
        s.currentWeek = 2
        tick(s)
        expect(s.tournamentQualifications.filter(q => q.teamId === "me" && q.instanceId === "blast_spring_showdown_s1")).toHaveLength(1)
        expect(s.eventsLog.filter(e => e.id === "invite_notif_blast_spring_showdown_s1")).toHaveLength(1)
        // Week 3: the event starts with the club in its field, ranks 1-12.
        s.currentWeek = 3
        tick(s)
        const showdown = s.tournaments.find(t => t.id === "blast_spring_showdown_s1")!
        expect(showdown.teamIds).toContain("me")
        expect(showdown.teamIds).toHaveLength(12)
        expect(showdown.teamIds.filter(id => id !== "me").sort()).toEqual(Array.from({ length: 12 }, (_, i) => `c${String(i + 1).padStart(2, "0")}`).filter(id => id !== "c05"))
    })

    test("a club outside the places gets no invite, and the computer clubs' field is the same as before", () => {
        const s = world(1, 30)
        expect(earnsRankingPlace(s, def("blast_spring_showdown"), 1, "me")).toBe(false)
        expect(entryPathText(s, s.teams[29], def("blast_spring_showdown"), 1, 1, d => d.name)).toEqual({ key: "tm.path.rank", params: { n: 12, rank: 30 } })
        tick(s)
        expect(mine(s, "blast_spring_showdown_s1")).toBeUndefined()
        expect(s.eventsLog.some(e => e.id === "invite_notif_blast_spring_showdown_s1")).toBe(false)
        s.currentWeek = 3
        const field = buildEventField(s, def("blast_spring_showdown"), "blast_spring_showdown_s1", 1, "me")
        expect(field).toEqual(Array.from({ length: 12 }, (_, i) => `c${String(i + 1).padStart(2, "0")}`))
    })

    test("when the clubs above are busy in the same weeks, the club earns the place the fill would give it", () => {
        const s = world(45, 30)
        // Ranks 1-35 (not the club) play another event in week 49.
        const busyIds = s.teams.filter(t => (t.worldRanking ?? 0) <= 35 && t.id !== "me").map(t => t.id)
        s.tournaments = [{ id: "iem_rio_s1", currentStage: "Group Stage", isCompleted: false, teamIds: busyIds, startWeek: 49, endWeek: 51, format: "bracket" }] as never
        expect(earnsRankingPlace(s, def("cct_online_finals"), 1, "me")).toBe(true)
        // Nobody busy: rank 30 of a 16-club event earns nothing.
        s.tournaments = []
        expect(earnsRankingPlace(s, def("cct_online_finals"), 1, "me")).toBe(false)
    })

    test("the club can turn the place down: the invite is marked declined, never sent again, and the field goes on without it", () => {
        const s = world(1, 5)
        tick(s)
        expect(withdrawFromEvent(s, "me", "blast_spring_showdown_s1")).toBe(true)
        expect(mine(s, "blast_spring_showdown_s1")).toMatchObject({ status: "ELIMINATED", qualifiedVia: DECLINED_INVITE })
        expect(earnsRankingPlace(s, def("blast_spring_showdown"), 1, "me")).toBe(false)
        s.currentWeek = 2
        tick(s)
        expect(s.tournamentQualifications.filter((q: QualificationStatus) => q.teamId === "me" && q.instanceId === "blast_spring_showdown_s1")).toHaveLength(1)
        s.currentWeek = 3
        tick(s)
        expect(s.tournaments.find(t => t.id === "blast_spring_showdown_s1")!.teamIds).not.toContain("me")
    })
})
