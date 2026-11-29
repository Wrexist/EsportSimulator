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
        // SMOKEC-09: in week 1 the invite comes with the tick into week 2.
        expect(entryPathText(s, s.teams[4], def("blast_spring_showdown"), 1, 1, d => d.name)).toEqual({ key: "tm.path.invite", params: { week: 2, n: 12 } })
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

describe("COMP-02/08: the event page shows what was paid", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { updateStandings, paidPlacements, computePrizeAwards, prizeSplit } = require("../engine/processors/standings-processor") as typeof import("../engine/processors/standings-processor")
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { runMigrationLadder } = require("../engine/save-migrations") as typeof import("../engine/save-migrations")
    const TID = "cup_s1"
    const TEAMS = Array.from({ length: 16 }, (_, i) => `t${String(i + 1).padStart(2, "0")}`)
    const bm = (id: string, stage: string, home: string, away: string) =>
        ({ id: `${TID}_${id}`, tournamentId: TID, stage, homeTeamId: home, awayTeamId: away, isCompleted: true, winnerId: home, loserId: away, week: 5, sourceMatchIds: [] })
    function sixteen(): GameSave {
        const bracket = [
            ...Array.from({ length: 8 }, (_, i) => bm(`r16_${i + 1}`, `Round of 16 Match ${i + 1}`, TEAMS[i], TEAMS[15 - i])),
            ...Array.from({ length: 4 }, (_, i) => bm(`qf_${i + 1}`, `Quarter-final ${i + 1}`, TEAMS[i], TEAMS[7 - i])),
            bm("sf_1", "Semi-final 1", TEAMS[0], TEAMS[3]), bm("sf_2", "Semi-final 2", TEAMS[1], TEAMS[2]),
            bm("grand_final", "Grand Final", TEAMS[0], TEAMS[1]),
        ]
        const completed = bracket.map(b => ({ id: b.id, homeTeamId: b.homeTeamId, awayTeamId: b.awayTeamId, tournamentId: TID, stage: b.stage, week: 5, day: 5,
            result: { homeScore: 2, awayScore: 0, winnerId: b.homeTeamId, maps: [] } }))
        return {
            currentWeek: 6, gameStartDate: "2026-11-02T00:00:00.000Z", playerTeamId: "t16", lastRngSeed: 1,
            teams: TEAMS.map((id, i) => ({ id, name: id, rosterIds: [], reputation: 50, trophies: [], followers: 0, budget: 0, elo: 1600 - i * 10 })),
            players: [], contracts: [], staff: [], scheduledMatches: [], completedMatches: completed, financeLedger: [], eventsLog: [],
            tournamentQualifications: [], circuitPoints: [],
            tournaments: [{ id: TID, name: "Cup 2027", shortName: "Cup", tier: "B_TIER", region: "EU", teamIds: TEAMS, format: "bracket", currentStage: "Grand Final",
                standings: [], prizePool: 250_000, startWeek: 5, duration: 1, endWeek: 6, playoffBracket: bracket }],
        } as unknown as GameSave
    }

    test("places are stored as paid, and later Elo changes do not move them", () => {
        const s = sixteen()
        updateStandings(s)
        const cup = s.tournaments[0]
        expect(cup.finalPlacements).toHaveLength(16)
        for (const p of cup.finalPlacements!) {
            const ledger = s.financeLedger.find(e => e.teamId === p.teamId && e.category === "PRIZE")
            expect([p.teamId, p.prize]).toEqual([p.teamId, ledger?.amount ?? 0])
        }
        // Weeks later the Round-of-16 losers' Elo order flips: the stored places stand.
        const before = paidPlacements(s, cup).map(p => [p.teamId, p.position, p.prize])
        for (const team of s.teams) team.elo = 1000 + Number(team.id.slice(1)) * 10
        expect(paidPlacements(s, cup).map(p => [p.teamId, p.position, p.prize])).toEqual(before)
        expect(paidPlacements(s, { ...cup, finalPlacements: undefined }).map(p => [p.teamId, p.position])).not.toEqual(before.map(b => b.slice(0, 2)))
    })

    test("an event from an older save (no stored places) loads and is recounted with the payout's rounding", () => {
        const s = sixteen()
        updateStandings(s)
        const old = JSON.parse(JSON.stringify(s))
        delete old.tournaments[0].finalPlacements
        const loaded = runMigrationLadder(old) as unknown as GameSave
        const cup = loaded.tournaments.find(t => t.id === TID)!
        expect(cup.finalPlacements).toBeUndefined()
        const recount = paidPlacements(loaded, cup)
        expect(recount).toHaveLength(16)
        // The same Elo as on payday: the recount matches the ledger to the dollar.
        for (const p of recount) expect([p.teamId, p.prize]).toEqual([p.teamId, s.financeLedger.find(e => e.teamId === p.teamId && e.category === "PRIZE")?.amount ?? 0])
        // A settled event is not settled again.
        updateStandings(loaded)
        expect(loaded.tournaments.find(t => t.id === TID)!.finalPlacements).toBeUndefined()
    })

    test("a 12-club event's listed places use the payout's rounding and add up to the pool (COMP-08)", () => {
        const split = prizeSplit(12)
        const amounts = computePrizeAwards(250_000, Object.keys(split).map(place => ({ teamId: place, position: Number(place) })))
        expect(amounts.find(a => a.position === 1)?.amount).toBe(93_749)
        expect(amounts.reduce((sum, a) => sum + a.amount, 0)).toBe(250_000)
    })
})

describe("COMP-07: invites name the event with its year", () => {
    test("the invite and the clash question use the instance names", () => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { instanceName } = require("../lib/tournament-instances") as typeof import("../lib/tournament-instances")
        const s = world(1, 2)
        tick(s)
        const invite = s.eventsLog.find(e => e.id === "invite_notif_blast_spring_showdown_s1")!
        const event = (invite.data as { messageRef: { params: { event: string } } }).messageRef.params.event
        expect(event).toBe(instanceName(def("blast_spring_showdown"), 1, s.gameStartDate))
        expect(event).toMatch(/ 20\d\d$/)
        // The clash question names both events the same way.
        const c = world(30, 2)
        c.tournamentQualifications = [{ tournamentId: "thunderpick_wc_s1", instanceId: "thunderpick_wc_s1", teamId: "me", status: "QUALIFIED", qualifiedVia: "Direct Invite" } as QualificationStatus]
        tick(c)
        const clash = c.eventsLog.find(e => e.id === "invite_notif_major_shanghai_s1")!
        expect((clash.data as { messageRef: { params: Record<string, string> } }).messageRef.params).toMatchObject({
            event: instanceName(def("major_shanghai"), 1, c.gameStartDate), other: instanceName(def("thunderpick_wc"), 1, c.gameStartDate),
        })
        expect(clash.choices?.[1].text ?? JSON.stringify(clash.choices?.[1])).toContain(instanceName(def("thunderpick_wc"), 1, c.gameStartDate))
    })
})

describe("COMP-03: a sign-up can be taken back before the event starts", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { produce } = require("immer") as typeof import("immer")
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { createTournamentSlice } = require("../store/slices/tournament-slice") as typeof import("../store/slices/tournament-slice")
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { applyAutoRegistration } = require("../engine/processors/auto-registration-processor") as typeof import("../engine/processors/auto-registration-processor")
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { WITHDRAWN, canWithdraw } = require("../engine/tournament/qualification-path") as typeof import("../engine/tournament/qualification-path")

    function harness(currentWeek: number) {
        const roster = ["p1", "p2", "p3", "p4", "p5"]
        let state = {
            ...world(currentWeek, 40),
            players: roster.map(id => ({ id, nickname: id })),
            contracts: roster.map(id => ({ playerId: id, teamId: "me", startWeek: 1, endWeek: 200 })),
            circuitPoints: [], eventsLog: [], lastRngSeed: 1,
        } as unknown as GameSave & Record<string, unknown>
        state.teams = state.teams.map(t => t.id === "me" ? { ...t, rosterIds: roster, leagueTier: "B_TIER" } : t)
        const set = (patch: unknown) => { state = typeof patch === "function" ? produce(state, patch as (s: typeof state) => void) : { ...state, ...(patch as object) } }
        const slice = createTournamentSlice(set as never, (() => state) as never, undefined as never)
        return { slice, state: () => state }
    }

    test("withdraw, stay out of automatic entry, and sign up again", () => {
        const h = harness(22)
        expect(h.slice.registerForTournament("dreamhack_open_s1").success).toBe(true)
        expect(canWithdraw(h.state(), "me", "dreamhack_open_s1")).toBe(true)
        expect(h.slice.withdrawFromTournament("dreamhack_open_s1")).toBe(true)
        expect(mine(h.state(), "dreamhack_open_s1")).toMatchObject({ status: "ELIMINATED", qualifiedVia: WITHDRAWN })
        // Automatic entry does not sign the club up again.
        const after = JSON.parse(JSON.stringify(h.state())) as GameSave
        applyAutoRegistration(after, { playerTeamId: "me", nextId: (_s, prefix) => `${prefix}_x` })
        expect(after.tournamentQualifications.filter(q => q.teamId === "me" && q.instanceId === "dreamhack_open_s1")).toHaveLength(1)
        expect(mine(after, "dreamhack_open_s1")?.qualifiedVia).toBe(WITHDRAWN)
        // The Register button may sign it up again.
        expect(h.slice.registerForTournament("dreamhack_open_s1").success).toBe(true)
        expect(h.state().tournamentQualifications.filter(q => q.teamId === "me" && q.instanceId === "dreamhack_open_s1").map(q => q.status)).toEqual(["REGISTERED"])
    })

    test("a place won in a qualifier, or a started event, cannot be left", () => {
        const h = harness(10)
        const s = h.state()
        s.tournamentQualifications = [{ tournamentId: "major_copenhagen_s1", instanceId: "major_copenhagen_s1", teamId: "me", status: "QUALIFIED", qualifiedVia: "Via EU RMR" } as QualificationStatus]
        expect(canWithdraw(s, "me", "major_copenhagen_s1")).toBe(false)
        expect(h.slice.withdrawFromTournament("major_copenhagen_s1")).toBe(false)
        expect(mine(h.state(), "major_copenhagen_s1")?.status).toBe("QUALIFIED")
        const started = {
            tournamentQualifications: [{ tournamentId: "dreamhack_open_s1", instanceId: "dreamhack_open_s1", teamId: "me", status: "REGISTERED" } as QualificationStatus],
            tournaments: [{ id: "dreamhack_open_s1", currentStage: "Round of 16", isCompleted: false, teamIds: ["me"] }] as never,
        }
        expect(canWithdraw(started, "me", "dreamhack_open_s1")).toBe(false)
    })
})

describe("COMP-04: the 40-place rule for job offers counts world-ranking places", () => {
    test("a club 42 world places below never offers, even when it is close by Elo", () => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { JobOfferGenerator } = require("../engine/job-offer-generator") as typeof import("../engine/job-offer-generator")
        const teams = Array.from({ length: 60 }, (_, i) => ({ id: `c${i + 1}`, name: `C${i + 1}`, worldRanking: i + 1, elo: 2000 - i * 10, reputation: 30, budget: 100_000 }))
        // Club #43 has the Elo of a top-10 club this week.
        teams[42].elo = 1915
        const save = { teams, playerTeamId: "c1", tournaments: [], managerDetails: { level: 1 } } as unknown as GameSave
        const eligible = (JobOfferGenerator as unknown as { getEligibleOfferingTeams: (s: GameSave, t: unknown) => { id: string }[] }).getEligibleOfferingTeams(save, teams[0]).map(t => t.id)
        expect(eligible).toContain("c41")
        expect(eligible).not.toContain("c42")
        expect(eligible).not.toContain("c43")
    })
})

describe("Owner decision B9 (COMP-04): at most one job offer every eight weeks", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { JobOfferGenerator, JOB_OFFER_MIN_GAP_WEEKS } = require("../engine/job-offer-generator") as typeof import("../engine/job-offer-generator")
    const always = { next: () => 0, getState: () => 1 } as never
    const world = (pastOffers: { week: number; afterDismissal?: boolean }[]) => {
        const teams = Array.from({ length: 6 }, (_, i) => ({ id: `c${i + 1}`, name: `C${i + 1}`, worldRanking: i + 1, elo: 2000 - i * 10, reputation: 30, budget: 100_000, rosterIds: [] }))
        return {
            teams, playerTeamId: "c3", currentWeek: 40, tournaments: [], completedMatches: [], managerDetails: { level: 1 },
            eventsLog: pastOffers.map((o, i) => ({ id: `old_${i}`, type: "JOB_OFFER", week: o.week, acknowledged: true, selectedChoiceId: "DECLINE", data: { deadlineWeek: o.week + 1, afterDismissal: o.afterDismissal } })),
        } as unknown as GameSave
    }
    const newOffers = (save: GameSave) => save.eventsLog.filter(e => e.type === "JOB_OFFER" && e.week === save.currentWeek).length

    test("an offer seven weeks ago holds the next one back; eight weeks ago lets it come", () => {
        expect(JOB_OFFER_MIN_GAP_WEEKS).toBe(8)
        const soon = world([{ week: 33 }])
        JobOfferGenerator.processWeeklyJobOffers(soon, always)
        expect(newOffers(soon)).toBe(0)
        const later = world([{ week: 32 }])
        JobOfferGenerator.processWeeklyJobOffers(later, always)
        expect(newOffers(later)).toBe(1)
    })

    test("no earlier offer, or only offers from a spell between clubs, does not hold one back", () => {
        for (const save of [world([]), world([{ week: 38, afterDismissal: true }])]) {
            JobOfferGenerator.processWeeklyJobOffers(save, always)
            expect(newOffers(save)).toBe(1)
        }
    })
})

describe("COMP-06: one rule says when the club is out of a running event", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { clubEliminated } = require("../engine/tournament/club-elimination") as typeof import("../engine/tournament/club-elimination")
    const lost = (id: string, loserId = "me") => ({ id, stage: "x", isCompleted: true, loserId, winnerId: "other", tournamentId: "e" })
    const row = (teamId: string, losses: number) => ({ teamId, wins: 3, losses, matchesPlayed: 3 + losses, mapsWon: 0, mapsLost: 0, points: 9, mapDiff: 0, roundDiff: 0 })
    const ev = (format: string, playoffBracket: object[], extra: object = {}) => ({ format, playoffBracket, standings: [], ...extra }) as never

    test("a Major: a playoff loss after a 3-0 Swiss stage is out; Swiss losses below three are not", () => {
        expect(clubEliminated(ev("swiss", [lost("major_s2_swiss_r2_me_x"), lost("major_s2_sf_1")], { standings: [row("me", 1)] }), "me")).toBe(true)
        expect(clubEliminated(ev("swiss", [lost("major_s2_swiss_r2_me_x")], { standings: [row("me", 2)] }), "me")).toBe(false)
        expect(clubEliminated(ev("swiss", [], { standings: [row("me", 3)] }), "me")).toBe(true)
        // Two-stage Major: out in stage 1, not in the stage-2 table.
        expect(clubEliminated(ev("swiss", [], { standings: [row("x", 0)], swissStage1: [row("me", 3)] }), "me")).toBe(true)
    })

    test("a double-elimination event: upper and lower-final losses go on, other lower and playoff losses are out", () => {
        expect(clubEliminated(ev("double_elim", [lost("wc_s1_groupA_upper_final")]), "me")).toBe(false)
        expect(clubEliminated(ev("double_elim", [lost("wc_s1_groupA_opening_0"), lost("wc_s1_groupA_lower_final")]), "me")).toBe(false)
        expect(clubEliminated(ev("double_elim", [lost("wc_s1_groupA_lower_semi_1")]), "me")).toBe(true)
        expect(clubEliminated(ev("double_elim", [lost("wc_s1_groupA_upper_final"), lost("wc_s1_qf_1")]), "me")).toBe(true)
    })

    test("single elimination: any loss; a league: never", () => {
        expect(clubEliminated(ev("bracket", [lost("cup_qf_1")]), "me")).toBe(true)
        expect(clubEliminated(ev("bracket", [lost("cup_qf_1", "other")]), "me")).toBe(false)
        expect(clubEliminated(ev("league", [lost("l_1")]), "me")).toBe(false)
    })
})

describe("COMP-11: the league draw news counts weeks of the season", () => {
    test("season 2's draw says weeks 2-24 and the first fixture's season week", () => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { makeWorld } = require("./league-fixtures") as typeof import("./league-fixtures")
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { drawDueLeagueSplit } = require("../engine/season/regional-league") as typeof import("../engine/season/regional-league")
        const save = makeWorld({ EU: 25, CIS: 10 })
        save.currentWeek = 53
        const split = drawDueLeagueSplit(save)!
        expect(split.firstWeek).toBe(54)
        const news = save.eventsLog.find(e => e.id.startsWith("league_draw_"))!
        const params = (news.data as { messageRef: { params: { from: number; to: number; first: { params: { week: number } } } } }).messageRef.params
        expect([params.from, params.to]).toEqual([2, 24])
        expect(params.first.params.week).toBeGreaterThanOrEqual(2)
        expect(params.first.params.week).toBeLessThanOrEqual(24)
    })
})

describe("COMP-15: the Rookie of the year is not the Player of the season", () => {
    test("a teenage Player of the season leaves the rookie award to the next-best rookie", () => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { decideAwards } = require("../engine/season-honours") as typeof import("../engine/season-honours")
        const row = (id: string, age: number, ratingSum: number) => ({
            player: { id, nickname: id, name: id, age, role: "RIFLER" }, maps: 40, rounds: 900, kills: 700, deaths: 600, damage: 70_000,
            ratingSum, impact: ratingSum * 200, trophies: 0, majors: 0, mvps: 0, clubId: "c1",
        }) as never
        const awards = decideAwards([row("star", 19, 52), row("kid", 20, 46), row("vet", 28, 48)], 1, 52)
        expect(awards.mvp?.player.id).toBe("star")
        expect(awards.rookie?.player.id).toBe("kid")
        // No other rookie: no rookie award rather than the same player twice.
        expect(decideAwards([row("star", 19, 52), row("vet", 28, 48)], 1, 52).rookie).toBeUndefined()
    })
})
