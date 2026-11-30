import {
    applyClubGoals, checkClubGoals, CLUB_GOALS, CLUB_GOAL_CHAPTERS, CLUB_GOALS_DONE_SHOW_WEEKS, clubGoalsDoneInWeek,
    clubGoalTitleRef, clubGoalsView, SCOUT_MISSION_COST, startClubGoals, type ClubGoalsState,
} from "@/engine/club-goals"
import { clubGoalToastRefs, syncClubGoals } from "@/store/utils/club-goals-sync"
import { levelUpEventIds, toastNewLevelUps } from "@/store/utils/level-up-toasts"
import { levelUpToastText } from "@/lib/level-unlock-text"
import { levelUpUnlocks } from "@/engine/manager-unlocks"
import { buildSaveSnapshot, type SaveSnapshotState } from "@/store/utils/build-save-snapshot"
import { DURABLE_CAREER_KEYS } from "@/lib/unsaved-changes"
import { PROGRESSION_TUNING } from "@/lib/balance-tuning"
import { HOME } from "@/locales/en/home"
import type { GameSave, TeamSaveData } from "@/engine/save-types"
import { produce } from "immer"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { registerLocale, setLocale } from "@/lib/i18n"
import { newFirstSession } from "@/lib/first-session"
import { storedText } from "@/lib/stored-text"
import { switchClubManagement } from "@/engine/club-management"
import { readFileSync } from "fs"
import { join } from "path"
import { PREMIUM_RANK } from "@/components/sponsorships/sponsor-tiers"
import { createTeamFacilitiesSlice } from "@/store/slices/team-facilities-slice"
import { createStaffManagementSlice } from "@/store/slices/staff-management-slice"
import { createScoutingSlice } from "@/store/slices/scouting-slice"
import { createTransferContractSlice } from "@/store/slices/transfer-contract-slice"

// The Home card test below loads the store (no browser worker in Node).
jest.mock("@/engine/worker/week-processor-bridge", () => {
    const { WeekProcessorBridge } = require("@/engine/worker/week-processor-client")
    return { weekProcessorBridge: new WeekProcessorBridge(() => { throw new Error("No browser worker in Node fixture") }) }
})

const ME = "me"
type Over = Record<string, unknown>

function team(over: Over = {}): TeamSaveData {
    return { id: ME, name: "Me", rosterIds: [], staffIds: [], sponsors: [], facilities: [], trophies: [], worldRanking: 180, leagueDivisionLevel: 6, ...over } as unknown as TeamSaveData
}

function save(over: Over = {}, teamOver: Over = {}): GameSave {
    return {
        playerTeamId: ME, currentWeek: 10,
        teams: [team(teamOver), { id: "x", name: "X", rosterIds: [], staffIds: [] }],
        players: [], staff: [], completedMatches: [], scheduledMatches: [], tournaments: [], transferHistory: [], scoutedPlayers: [],
        managerDetails: { name: "M", level: 1, xp: 0, reputation: 50, careerWins: 0, careerLosses: 0, championships: 0, tenureStartWeek: 1 },
        eventsLog: [], acknowledgedEventIds: [],
        ...over,
    } as unknown as GameSave
}

let n = 0
function match(over: Over = {}, won = true) {
    n++
    return {
        id: `m${n}`, homeTeamId: ME, awayTeamId: "x", week: 5, tournamentId: "t_open", format: "BO1",
        result: { winnerId: won ? ME : "x", homeScore: won ? 1 : 0, awayScore: won ? 0 : 1, maps: [{ map: "Mirage" }] },
        ...over,
    }
}

const goal = (id: string) => CLUB_GOALS.find(g => g.id === id)!
const met = (id: string, s: GameSave) => goal(id).isMet(s, s.teams.find(t => t.id === ME)!)
const roster = (count: number) => {
    const players = Array.from({ length: count }, (_, i) => ({ id: `p${i}`, nickname: `P${i}` }))
    return { players, rosterIds: players.map(p => p.id) }
}
const split = (id: string, table: string[], extra: Over = {}) => ({
    id, season: 1, split: 1,
    divisions: [{ id: `${id}_d`, name: "Europe Division 6", region: "EUROPE", level: 6, table: table.map((t, i) => [t, 30 - i, 9 - i, i]), ...extra }],
})
const ten = (pos: number) => Array.from({ length: 10 }, (_, i) => (i === pos - 1 ? ME : `c${i}`))

describe("club goals: the table", () => {
    test("twenty goals in four chapters of five, stable unique ids, every one with an English title and reason", () => {
        expect(CLUB_GOALS).toHaveLength(20)
        expect(new Set(CLUB_GOALS.map(g => g.id)).size).toBe(20)
        for (let c = 1; c <= CLUB_GOAL_CHAPTERS; c++) expect(CLUB_GOALS.filter(g => g.chapter === c)).toHaveLength(5)
        const en = HOME as Record<string, string>
        for (const g of CLUB_GOALS) {
            expect(en[`goal.${g.id}.t`]).toBeTruthy()
            expect(en[`goal.${g.id}.why`]).toBeTruthy()
            expect(clubGoalTitleRef(g.id)).toEqual({ key: `goal.${g.id}.t` })
        }
        for (let c = 1; c <= CLUB_GOAL_CHAPTERS; c++) expect(en[`goals.chapter.${c}`]).toBeTruthy()
    })

    test("links land on the screen where the goal is done (NEWPLAYER-14: sponsors, NEWPLAYER-15: staff)", () => {
        const s = save()
        const t = s.teams[0]
        expect(goal("sponsor").href(s, t)).toBe("/sponsorships")
        expect(goal("coach").href(s, t)).toBe("/staff")
        expect(goal("premium").href(s, t)).toBe("/sponsorships")
        // Scouting needs a scout first: Staff until one is hired, then the scouting board.
        expect(goal("scout").href(s, t)).toBe("/staff")
        const withScout = save({ staff: [{ id: "s1", role: "scout", teamId: ME }] }, { staffIds: ["s1"] })
        expect(goal("scout").href(withScout, withScout.teams[0])).toBe("/scouting")
    })
})

describe("club goals: every predicate, true and false", () => {
    test("five: a full starting five", () => {
        const five = roster(5), four = roster(4)
        expect(met("five", save({ players: five.players }, { rosterIds: five.rosterIds }))).toBe(true)
        expect(met("five", save({ players: four.players }, { rosterIds: four.rosterIds }))).toBe(false)
        const retired = roster(5)
        retired.players[0] = { ...retired.players[0], isRetired: true } as never
        expect(met("five", save({ players: retired.players }, { rosterIds: retired.rosterIds }))).toBe(false)
    })
    test("sponsor and premium", () => {
        expect(met("sponsor", save({}, { sponsors: [{ tier: "STANDARD" }] }))).toBe(true)
        expect(met("sponsor", save())).toBe(false)
        expect(met("premium", save({}, { sponsors: [{ tier: "PREMIUM" }] }))).toBe(true)
        expect(met("premium", save({}, { sponsors: [{ tier: "ELITE" }] }))).toBe(true)
        expect(met("premium", save({}, { sponsors: [{ tier: "STANDARD" }] }))).toBe(false)
    })
    test("coach: an active coach on the club's staff", () => {
        const coach = (end?: number) => save({ staff: [{ id: "c1", role: "coach", teamId: ME, contractEndWeek: end }] }, { staffIds: ["c1"] })
        expect(met("coach", coach(60))).toBe(true)
        expect(met("coach", coach(undefined))).toBe(true)
        expect(met("coach", coach(10))).toBe(false) // contract ran out this week
        expect(met("coach", save({ staff: [{ id: "a1", role: "analyst", teamId: ME }] }, { staffIds: ["a1"] }))).toBe(false)
        expect(met("coach", save({ staff: [{ id: "c1", role: "coach", teamId: ME }] }))).toBe(false) // not on the club's staff list
    })
    test("scrimWin and officialWin", () => {
        const scrim = match({ isScrim: true, tournamentId: "SCRIM" })
        expect(met("scrimWin", save({ completedMatches: [scrim] }))).toBe(true)
        expect(met("scrimWin", save({ completedMatches: [match({ isScrim: true, tournamentId: "SCRIM" }, false)] }))).toBe(false)
        expect(met("scrimWin", save({ completedMatches: [match()] }))).toBe(false)
        expect(met("officialWin", save({ completedMatches: [match()] }))).toBe(true)
        expect(met("officialWin", save({ completedMatches: [scrim] }))).toBe(false)
        expect(met("officialWin", save({ completedMatches: [match({}, false)] }))).toBe(false)
        // A forfeit has no maps: not a win that was played.
        const forfeit = match()
        forfeit.result.maps = []
        expect(met("officialWin", save({ completedMatches: [forfeit] }))).toBe(false)
        // Another club's win is not ours.
        expect(met("officialWin", save({ completedMatches: [match({ homeTeamId: "x", awayTeamId: "y" })] }))).toBe(false)
    })
    test("facility: a building made or raised, not the rooms a club is given", () => {
        expect(met("facility", save({}, { facilities: [{ id: "fac_1", type: "TACTICAL", level: 1 }] }))).toBe(true)
        expect(met("facility", save({}, { facilities: [{ id: "room_train", type: "TRAINING", level: 2 }] }))).toBe(true)
        expect(met("facility", save({}, { facilities: [{ id: "room_train", type: "TRAINING", level: 1 }, { id: "room_rec", type: "RECOVERY", level: 1 }] }))).toBe(false)
        expect(met("facility", save())).toBe(false)
    })
    test("scout: a mission running or a report made", () => {
        expect(met("scout", save({ activeScoutingMission: { playerId: "p", startWeek: 9, completionWeek: 11, scoutId: "s" } }))).toBe(true)
        expect(met("scout", save({ scoutedPlayers: [{ playerId: "p", scoutedWeek: 8, scoutLevel: "BASIC" }] }))).toBe(true)
        expect(met("scout", save())).toBe(false)
    })
    test("FIXES-05: while the scout goal is open, Home names the cheapest way to do it", () => {
        const scoutRow = (sv: GameSave) => clubGoalsView(sv)!.goals.find(g => g.id === "scout")!
        // Chapter 1 done so chapter 2 is on show.
        const ch1 = { clubGoals: { done: { five: 1, sponsor: 1, coach: 1, scrimWin: 1, officialWin: 1 } } }
        const market = [
            { id: "m1", name: "Dear Scout", role: "scout", salaryPerWeek: 2400 },
            { id: "m2", name: "Bruno Ferreira", role: "scout", salaryPerWeek: 1600 },
            { id: "m3", name: "Cheap Coach", role: "coach", salaryPerWeek: 500 },
        ]
        // No scout hired: the cheapest scout on the market, his wage, then one mission at its fee.
        expect(scoutRow(save({ ...ch1, marketStaff: market })).reasonRef).toEqual({ key: "goal.scout.hintHire", params: { name: "Bruno Ferreira", wage: "$1.6k", cost: "$3.0k" } })
        // A scout hired: the mission alone.
        const hired = save({ ...ch1, marketStaff: market, staff: [{ id: "s1", name: "Ana", role: "scout", teamId: ME }] }, { staffIds: ["s1"] })
        expect(scoutRow(hired).reasonRef).toEqual({ key: "goal.scout.hintMission", params: { name: "Ana", cost: "$3.0k" } })
        // No scout anywhere: the why line stays; a done goal keeps its why line too.
        expect(scoutRow(save({ ...ch1, marketStaff: [] })).reasonRef).toEqual({ key: "goal.scout.why" })
        const done = save({ clubGoals: { done: { ...ch1.clubGoals.done, scout: 8 } }, marketStaff: market })
        expect(scoutRow(done).reasonRef).toEqual({ key: "goal.scout.why" })
        // English for both hints; the engine's fee is the store's.
        const en = HOME as Record<string, string>
        expect(en["goal.scout.hintHire"]).toContain("{{wage}}")
        expect(en["goal.scout.hintMission"]).toContain("{{cost}}")
        const slice = readFileSync(join(process.cwd(), "store/slices/scouting-slice.ts"), "utf8")
        expect(slice).toMatch(new RegExp(`SCOUTING_COST_BASIC = ${SCOUT_MISSION_COST}\\b`))
    })
    test("signing: a player who joined the club", () => {
        expect(met("signing", save({ transferHistory: [{ id: "t", playerId: "p", toTeamId: ME, fromTeamId: null, type: "TRANSFER", week: 3, fee: 0 }] }))).toBe(true)
        expect(met("signing", save({ transferHistory: [{ id: "t", playerId: "p", fromTeamId: ME, toTeamId: null, type: "RELEASE", week: 3, fee: 0 }] }))).toBe(false)
        expect(met("signing", save({ transferHistory: [{ id: "t", playerId: "p", toTeamId: "x", type: "TRANSFER", week: 3, fee: 0 }] }))).toBe(false)
    })
    test("tournament: an event match played (the league does not count)", () => {
        expect(met("tournament", save({ completedMatches: [match({}, false)] }))).toBe(true)
        expect(met("tournament", save({ completedMatches: [match({ id: "league_s1_p1_r1", tournamentId: "league_s1_p1" })] }))).toBe(false)
        expect(met("tournament", save({ completedMatches: [match({ isScrim: true, tournamentId: "SCRIM" })] }))).toBe(false)
    })
    test("leagueWins: three league wins, from the tables or the match log", () => {
        const current = (wins: number) => ({ version: 1, history: [], current: { id: "s1p1", season: 1, split: 1, firstWeek: 2, lastWeek: 24, divisions: [{ id: "d", region: "EUROPE", level: 6, name: "D6", format: "DOUBLE", teamIds: [ME], fixtures: [], standings: [{ teamId: ME, played: wins, wins, losses: 0, points: wins * 3, mapDiff: 0, roundDiff: 0 }] }] } })
        expect(met("leagueWins", save({ league: current(3) }))).toBe(true)
        expect(met("leagueWins", save({ league: current(2) }))).toBe(false)
        const leagueWin = () => match({ id: `league_s1_p1_${n}`, tournamentId: "league_s1_p1" })
        expect(met("leagueWins", save({ completedMatches: [leagueWin(), leagueWin(), leagueWin()] }))).toBe(true)
        expect(met("leagueWins", save({ league: { version: 1, history: [split("h1", ten(4))] } }))).toBe(true) // 9-3=6 wins in that split
    })
    test("topHalf: a finished split in the top half of the table", () => {
        expect(met("topHalf", save({ league: { version: 1, history: [split("h1", ten(5))] } }))).toBe(true)
        expect(met("topHalf", save({ league: { version: 1, history: [split("h1", ten(6))] } }))).toBe(false)
        expect(met("topHalf", save())).toBe(false)
    })
    test("SMOKED-09: the top 30 goal opens at the rank where Premium sponsors sign (the Sponsors screen's and the store's number)", () => {
        expect(met("top30", save({}, { worldRanking: PREMIUM_RANK }))).toBe(true)
        expect(met("top30", save({}, { worldRanking: PREMIUM_RANK + 1 }))).toBe(false)
        // The store's own threshold is the Sponsors screen's (also checked in progression-league.test.ts).
        const slice = readFileSync(join(process.cwd(), "store/slices/team-facilities-slice.ts"), "utf8")
        expect(slice).toMatch(new RegExp(`PREMIUM_TIER_RANK_THRESHOLD = ${PREMIUM_RANK}\\b`))
    })

    test("world rank goals: top 150, top 85, top 30 (unranked never counts)", () => {
        expect(met("top150", save({}, { worldRanking: 150 }))).toBe(true)
        expect(met("top150", save({}, { worldRanking: 151 }))).toBe(false)
        expect(met("top150", save({}, { worldRanking: 0 }))).toBe(false)
        expect(met("top85", save({}, { worldRanking: 85 }))).toBe(true)
        expect(met("top85", save({}, { worldRanking: 86 }))).toBe(false)
        expect(met("top30", save({}, { worldRanking: 30 }))).toBe(true)
        expect(met("top30", save({}, { worldRanking: 31 }))).toBe(false)
    })
    test("promotion: promoted once, or already in the top division", () => {
        expect(met("promotion", save({ league: { version: 1, history: [split("h1", ten(1), { promoted: [ME] })] } }))).toBe(true)
        expect(met("promotion", save({ recordBook: { honours: [{ userClub: { teamId: ME, tierMove: "promoted" } }] } }))).toBe(true)
        expect(met("promotion", save({}, { leagueDivisionLevel: 1 }))).toBe(true)
        expect(met("promotion", save({ league: { version: 1, history: [split("h1", ten(1), { promoted: ["c1"] })] } }))).toBe(false)
        expect(met("promotion", save({ recordBook: { honours: [{ userClub: { teamId: "x", tierMove: "promoted" } }] } }))).toBe(false)
    })
    test("final and trophy", () => {
        expect(met("final", save({ completedMatches: [match({ stage: "Grand Final" }, false)] }))).toBe(true)
        expect(met("final", save({ scheduledMatches: [{ id: "gf", homeTeamId: "x", awayTeamId: ME, stage: "Grand Final", week: 11 }] }))).toBe(true)
        expect(met("final", save({ completedMatches: [match({ stage: "Semi-final 1" })] }))).toBe(false)
        expect(met("trophy", save({}, { trophies: [{ tournamentId: "t", tournamentName: "T", week: 5 }] }))).toBe(true)
        expect(met("final", save({}, { trophies: [{ tournamentId: "t", tournamentName: "T", week: 5 }] }))).toBe(true)
        // A trophy won before the manager arrived is not his.
        const before = save({ managerDetails: { tenureStartWeek: 8 } }, { trophies: [{ tournamentId: "t", tournamentName: "T", week: 5 }] })
        expect(met("trophy", before)).toBe(false)
    })
    test("academy and division 3", () => {
        expect(met("academy", save({}, { academyFacility: { level: 1 } }))).toBe(true)
        expect(met("academy", save({}, { academyFacility: { level: 0 } }))).toBe(false)
        expect(met("academy", save())).toBe(false)
        expect(met("division3", save({}, { leagueDivisionLevel: 3 }))).toBe(true)
        expect(met("division3", save({}, { leagueDivisionLevel: 1 }))).toBe(true)
        expect(met("division3", save({}, { leagueDivisionLevel: 4 }))).toBe(false)
        expect(met("division3", save({}, { leagueDivisionLevel: undefined }))).toBe(false)
    })
})

/** A career already checked once with nothing met. */
const checked = (over: Over = {}, teamOver: Over = {}, state: ClubGoalsState = { done: {} }) => save({ clubGoals: state, ...over }, teamOver)
const xpLog = (s: GameSave) => s.managerDetails.xpLog ?? []

describe("club goals: checking and rewards", () => {
    test("an older career gets every goal it meets marked at week 0, quietly, with no XP", () => {
        const veteran = save({ currentWeek: 260, completedMatches: [match(), match({ isScrim: true, tournamentId: "SCRIM" })] }, {
            worldRanking: 20, leagueDivisionLevel: 1, sponsors: [{ tier: "PREMIUM" }], trophies: [{ tournamentId: "t", tournamentName: "T", week: 100 }],
        })
        const applied = applyClubGoals(veteran)!
        expect(applied.silent).toBe(true)
        expect(applied.xp).toBe(0)
        expect(applied.goals).toEqual(expect.arrayContaining(["sponsor", "scrimWin", "officialWin", "top150", "promotion", "final", "trophy", "top85", "division3", "top30", "premium"]))
        expect(Object.values(veteran.clubGoals!.done).every(w => w === 0)).toBe(true)
        expect(veteran.managerDetails.xp).toBe(0)
        expect(xpLog(veteran)).toEqual([])
        expect(clubGoalToastRefs(applied, () => 1)).toEqual([])
        expect(clubGoalsDoneInWeek(veteran, 0)).toEqual([])
        // The first check also creates the record when nothing is met.
        const empty = save()
        expect(applyClubGoals(empty)!.silent).toBe(true)
        expect(empty.clubGoals).toEqual({ done: {} })
        expect(applyClubGoals(empty)).toBeNull()
    })

    test("a goal completed after the first check fires once, in its week, with XP logged by source", () => {
        const s = checked({}, { sponsors: [{ tier: "STANDARD" }] })
        const applied = applyClubGoals(s)!
        expect(applied.silent).toBe(false)
        expect(applied.goals).toEqual(["sponsor"])
        expect(applied.xp).toBe(PROGRESSION_TUNING.CLUB_GOAL_XP)
        expect(s.clubGoals!.done.sponsor).toBe(10)
        expect(xpLog(s)).toEqual([{ week: 10, source: "clubGoal", amount: PROGRESSION_TUNING.CLUB_GOAL_XP }])
        expect(clubGoalsDoneInWeek(s, 10)).toEqual(["sponsor"])
        // Never again, even after more weeks.
        expect(applyClubGoals(s)).toBeNull()
        s.currentWeek = 30
        expect(applyClubGoals(s)).toBeNull()
        expect(xpLog(s)).toHaveLength(1)
        expect(clubGoalToastRefs(applied, id => goal(id).chapter)).toEqual([{ type: "info", ref: { key: "goals.toast.one", params: { goal: { key: "goal.sponsor.t" } } } }])
    })

    test("each goal fires exactly once as it comes true", () => {
        const s = checked()
        const fired: string[] = []
        const step = (mutate: (x: GameSave) => void) => {
            mutate(s)
            const r = applyClubGoals(s)
            if (r) fired.push(...r.goals)
            expect(applyClubGoals(s)).toBeNull()
        }
        step(x => { x.teams[0].sponsors = [{ tier: "STANDARD" } as never] })
        step(x => { x.staff = [{ id: "c1", role: "coach", teamId: ME } as never]; x.teams[0].staffIds = ["c1"] })
        step(x => { x.completedMatches = [match() as never] })
        step(x => { x.teams[0].worldRanking = 140 })
        step(x => { x.teams[0].worldRanking = 160 }) // dropping back out takes nothing away
        expect(fired).toEqual(["sponsor", "coach", "officialWin", "tournament", "top150"])
        expect(s.clubGoals!.done.top150).toBe(10)
    })

    test("finishing a chapter pays the chapter XP once and gives one toast for it", () => {
        const ch1 = CLUB_GOALS.filter(g => g.chapter === 1).map(g => g.id)
        const done = Object.fromEntries(ch1.filter(id => id !== "officialWin").map(id => [id, 3]))
        const s = checked({ completedMatches: [match({ id: "league_s1_p1_a", tournamentId: "league_s1_p1" })] }, {}, { done })
        const applied = applyClubGoals(s)!
        expect(applied.goals).toEqual(["officialWin"])
        expect(applied.chapters).toEqual([1])
        expect(applied.xp).toBe(PROGRESSION_TUNING.CLUB_GOAL_XP + PROGRESSION_TUNING.CLUB_CHAPTER_XP)
        expect(xpLog(s).map(e => e.source)).toEqual(["clubGoal", "clubChapter"])
        expect(s.clubGoals!.chapters).toEqual({ "1": 10 })
        const toasts = clubGoalToastRefs(applied, id => goal(id).chapter)
        expect(toasts).toHaveLength(1)
        expect(toasts[0].ref.key).toBe("goals.toast.chapter")
        expect(applyClubGoals(s)).toBeNull()
        expect(xpLog(s)).toHaveLength(2)
    })

    test("a later chapter's goal that comes true early is recorded, and the view stays on the open chapter", () => {
        const s = checked({}, { academyFacility: { level: 1 } })
        expect(applyClubGoals(s)!.goals).toEqual(["academy"])
        const view = clubGoalsView(s)!
        expect(view.chapter).toBe(1)
        expect(view.doneTotal).toBe(1)
        expect(view.doneInChapter).toBe(0)
        expect(view.next!.id).toBe("five")
    })

    test("several goals at once give one line, and the XP for each", () => {
        const s = checked({ staff: [{ id: "c1", role: "coach", teamId: ME }] }, { sponsors: [{ tier: "STANDARD" }], staffIds: ["c1"] })
        const applied = applyClubGoals(s)!
        expect(applied.goals).toEqual(["sponsor", "coach"])
        expect(applied.xp).toBe(2 * PROGRESSION_TUNING.CLUB_GOAL_XP)
        expect(clubGoalToastRefs(applied, id => goal(id).chapter)).toEqual([{ type: "info", ref: { key: "goals.toast.many", count: 2 } }])
    })

    test("the last chapter says all goals are done", () => {
        const all = { "1": 3, "2": 5, "3": 9, "4": 12 }
        expect(clubGoalToastRefs({ silent: false, goals: ["premium"], chapters: [4], xp: 200, state: { done: {}, chapters: all } }, id => goal(id).chapter))
            .toEqual([{ type: "achievement", ref: { key: "goals.toast.allDone" } }])
    })

    test("SMOKED-02: chapters finished out of order name the chapter the card shows next, and all done needs every chapter", () => {
        const chapterToast = (n: number, next: number) => ({ type: "achievement", ref: { key: "goals.toast.chapter", params: { n, name: { key: `goals.chapter.${n}` }, next, nextName: { key: `goals.chapter.${next}` } } } })
        // Chapter 4 before chapter 3: not "all done"; the card shows chapter 3.
        expect(clubGoalToastRefs({ silent: false, goals: ["premium"], chapters: [4], xp: 200, state: { done: {}, chapters: { "1": 3, "2": 5, "4": 12 } } }, id => goal(id).chapter))
            .toEqual([chapterToast(4, 3)])
        // Chapter 1 after chapter 2: next is chapter 3, not the finished chapter 2.
        expect(clubGoalToastRefs({ silent: false, goals: ["officialWin"], chapters: [1], xp: 200, state: { done: {}, chapters: { "1": 12, "2": 5 } } }, id => goal(id).chapter))
            .toEqual([chapterToast(1, 3)])
        // The last open chapter is chapter 3, finished after 4: all four are done.
        expect(clubGoalToastRefs({ silent: false, goals: ["trophy"], chapters: [3], xp: 200, state: { done: {}, chapters: { "1": 3, "2": 5, "3": 14, "4": 12 } } }, id => goal(id).chapter))
            .toEqual([{ type: "achievement", ref: { key: "goals.toast.allDone" } }])
        // Two chapters ending the table in one check: one line.
        expect(clubGoalToastRefs({ silent: false, goals: ["trophy", "premium"], chapters: [3, 4], xp: 400, state: { done: {}, chapters: { "1": 3, "2": 5, "3": 14, "4": 14 } } }, id => goal(id).chapter))
            .toEqual([{ type: "achievement", ref: { key: "goals.toast.allDone" } }])
        // From a real check: chapter 4 done while chapter 3 is open.
        const ch = (c: number) => CLUB_GOALS.filter(g => g.chapter === c).map(g => g.id)
        const done = Object.fromEntries([...ch(1), ...ch(2), ...ch(4).filter(id => id !== "premium")].map(id => [id, 3]))
        const s = checked({}, { sponsors: [{ tier: "PREMIUM" }] }, { done, chapters: { "1": 3, "2": 3 } })
        const applied = applyClubGoals(s)!
        expect(applied.chapters).toEqual([4])
        expect(clubGoalToastRefs(applied, id => goal(id).chapter)).toEqual([chapterToast(4, 3)])
        expect(clubGoalsView(s)!.chapter).toBe(3)
    })
})

describe("club goals: modes", () => {
    test("nothing in a Draft Cup or Weekly Challenge run", () => {
        const s = save({ draftCup: { tournamentId: "cup", teamId: ME } }, { sponsors: [{ tier: "STANDARD" }] })
        expect(checkClubGoals(s)).toBeNull()
        expect(applyClubGoals(s)).toBeNull()
        expect(s.clubGoals).toBeUndefined()
        expect(clubGoalsView(s)).toBeNull()
        expect(startClubGoals(s)).toBeUndefined()
    })
    test("nothing in an active pro career; a retired pro's career has them again", () => {
        const pro = checked({ proCareer: { playerId: "p", startWeek: 1, clubs: [] } }, { sponsors: [{ tier: "STANDARD" }] })
        expect(applyClubGoals(pro)).toBeNull()
        expect(clubGoalsView(pro)).toBeNull()
        const retired = checked({ proCareer: { playerId: "p", startWeek: 1, clubs: [], retiredWeek: 9 } }, { sponsors: [{ tier: "STANDARD" }] })
        expect(applyClubGoals(retired)!.goals).toEqual(["sponsor"])
    })
    test("SMOKEB-03: retiring a pro pays nothing for what the staff-run club met; later goals pay again", () => {
        const { createLaunchFixture } = jest.requireActual("@/scripts/launch/fixtures")
        const { startProCareer, retirePro } = jest.requireActual("@/engine/pro-career")
        const s = createLaunchFixture("first-week") as GameSave
        s.clubGoals = startClubGoals(s)
        const before = structuredClone(s.clubGoals)
        expect(startProCareer(s, { nickname: "Smoke", role: "RIFLER" })).toBeTruthy()
        // The staff sign a sponsor and win a scrim during the pro career: nothing is recorded or paid.
        const club = s.teams.find(t => t.id === s.playerTeamId)!
        club.sponsors = [{ id: "sp", name: "Acme", tier: "STANDARD", weeklyPayout: 1, remainingWeeks: 5 } as never]
        expect(checkClubGoals(s)).toBeNull()
        expect(applyClubGoals(s)).toBeNull()
        expect(s.clubGoals).toEqual(before)
        expect(retirePro(s)).toBe(true)
        expect(s.clubGoals!.rebase).toBe(true)
        const xp = s.managerDetails.xp
        const first = applyClubGoals(s)!
        expect(first.silent).toBe(true)
        expect(first.xp).toBe(0)
        expect(s.clubGoals!.done.sponsor).toBe(0)
        expect(s.clubGoals!.rebase).toBeUndefined()
        expect(s.managerDetails.xp).toBe(xp)
        expect(clubGoalToastRefs(first, () => 0)).toEqual([])
        // A goal the manager completes afterwards pays as usual.
        expect(s.clubGoals!.done.scrimWin).toBeUndefined()
        const m = match({ id: "after", homeTeamId: s.playerTeamId, isScrim: true, tournamentId: "SCRIM", week: s.currentWeek }) as { result: { winnerId: string } }
        m.result.winnerId = s.playerTeamId!
        s.completedMatches.push(m as never)
        const next = applyClubGoals(s)!
        expect(next.silent).toBe(false)
        expect(next.goals).toContain("scrimWin")
        expect(next.xp).toBeGreaterThan(0)
    })
    test("nothing between clubs", () => {
        expect(checkClubGoals(checked({ gameOverReason: "SACKED" }, { sponsors: [{ tier: "STANDARD" }] }))).toBeNull()
    })
    test("a sandbox save records goals but earns no XP", () => {
        const s = checked({ sandbox: { enabled: true } }, { sponsors: [{ tier: "STANDARD" }] })
        const applied = applyClubGoals(s)!
        expect(applied.goals).toEqual(["sponsor"])
        expect(applied.xp).toBe(0)
        expect(s.managerDetails.xp).toBe(0)
        expect(xpLog(s)).toEqual([])
    })
    test("determinism: the same save gives the same result", () => {
        const a = checked({ completedMatches: [match({ id: "fixed" })] }, { sponsors: [{ tier: "STANDARD" }] })
        const b = structuredClone(a)
        expect(checkClubGoals(a)).toEqual(checkClubGoals(b))
    })
})

describe("club goals: a job change", () => {
    test("the first check at the new club is silent: what it already meets is recorded at week 0, no XP, no toasts; then goals pay again", () => {
        // A small club with chapter 1 partly done, then a move to a strong club.
        const s = checked({ currentWeek: 40 }, {}, { done: { five: 0, sponsor: 12, coach: 20 }, chapters: {} })
        const strong = { id: "big", name: "Big", rosterIds: [], staffIds: [], sponsors: [{ tier: "PREMIUM" }], facilities: [], trophies: [{ tournamentId: "t", tournamentName: "T", week: 30 }], worldRanking: 20, leagueDivisionLevel: 1, academyFacility: { level: 1 } }
        s.teams.push(strong as never)
        switchClubManagement(s, s.teams[0], s.teams.find(t => t.id === "big")!)
        expect(s.playerTeamId).toBe("big")
        expect(s.clubGoals!.rebase).toBe(true)
        const quiet = applyClubGoals(s)!
        expect(quiet.silent).toBe(true)
        expect(quiet.xp).toBe(0)
        expect(clubGoalToastRefs(quiet, id => goal(id).chapter)).toEqual([])
        expect(xpLog(s)).toEqual([])
        expect(s.managerDetails.xp).toBe(0)
        // The career's record is kept; what the new club meets is added at week 0; the flag is gone.
        expect(s.clubGoals!.done).toMatchObject({ five: 0, sponsor: 12, coach: 20, top150: 0, top85: 0, top30: 0, premium: 0, academy: 0, division3: 0, promotion: 0 })
        expect(s.clubGoals!.rebase).toBeUndefined()
        expect(clubGoalsDoneInWeek(s, 40)).toEqual([])
        // Nothing new: no check result. Then a real completion at the new club pays as before.
        expect(applyClubGoals(s)).toBeNull()
        s.completedMatches = [match({ homeTeamId: "big", result: { winnerId: "big", homeScore: 1, awayScore: 0, maps: [{ map: "Mirage" }] } }) as never]
        const paid = applyClubGoals(s)!
        expect(paid.silent).toBe(false)
        expect(paid.goals).toContain("officialWin")
        expect(paid.xp).toBeGreaterThan(0)
    })

    test("a career without a goal record yet gets none from a move (its first check is silent anyway)", () => {
        const s = save()
        switchClubManagement(s, s.teams[0], s.teams[1])
        expect(s.clubGoals).toBeUndefined()
        expect(applyClubGoals(s)!.silent).toBe(true)
    })
})

describe("club goals: the view", () => {
    test("before the first check, met goals already count as done", () => {
        const s = save({}, { sponsors: [{ tier: "STANDARD" }] })
        const view = clubGoalsView(s)!
        expect(view.chapter).toBe(1)
        expect(view.goals.find(g => g.id === "sponsor")!.done).toBe(true)
        expect(view.doneInChapter).toBe(1)
        expect(view.next).toEqual({ id: "five", titleRef: { key: "goal.five.t" }, reasonRef: { key: "goal.five.why" }, href: "/transfers" })
    })
    test("chapters follow on; all done shows a few weeks, then the card leaves", () => {
        const all = Object.fromEntries(CLUB_GOALS.map(g => [g.id, 3]))
        const ch1 = Object.fromEntries(CLUB_GOALS.filter(g => g.chapter === 1).map(g => [g.id, 3]))
        const second = clubGoalsView(checked({}, {}, { done: ch1 }))!
        expect(second.chapter).toBe(2)
        expect(second.goals.map(g => g.id)).toEqual(CLUB_GOALS.filter(g => g.chapter === 2).map(g => g.id))
        expect(second.next!.id).toBe("facility")

        const finished = { done: { ...all, premium: 40 }, chapters: { "1": 3, "2": 3, "3": 3, "4": 40 } }
        const shown = clubGoalsView(checked({ currentWeek: 40 + CLUB_GOALS_DONE_SHOW_WEEKS }, {}, finished))!
        expect(shown.allDone).toBe(true)
        expect(shown.next).toBeNull()
        expect(shown.finishedWeek).toBe(40)
        expect(shown.showAllDone).toBe(true)
        expect(clubGoalsView(checked({ currentWeek: 41 + CLUB_GOALS_DONE_SHOW_WEEKS }, {}, finished))!.showAllDone).toBe(false)
        // Everything already done at the first check: nothing to celebrate, no card.
        const quiet = { done: Object.fromEntries(CLUB_GOALS.map(g => [g.id, 0])), chapters: { "1": 0, "2": 0, "3": 0, "4": 0 } }
        expect(clubGoalsView(checked({}, {}, quiet))!.showAllDone).toBe(false)
    })
    test("clubGoalsDoneInWeek lists table order and ignores unknown ids", () => {
        const s = checked({}, {}, { done: { premium: 7, five: 7, coach: 6, gone: 7 } })
        expect(clubGoalsDoneInWeek(s, 7)).toEqual(["five", "premium"])
        expect(clubGoalsDoneInWeek(s, 6)).toEqual(["coach"])
        expect(clubGoalsDoneInWeek({}, 7)).toEqual([])
    })
})

describe("club goals: persistence", () => {
    test("clubGoals survives the save builder and JSON, and counts as unsaved progress", () => {
        const clubGoals: ClubGoalsState = { done: { five: 0, sponsor: 7 }, chapters: { "1": 9 } }
        const state = { saveId: "s", saveName: "S", gameStartDate: "2026-01-01T00:00:00.000Z", currentWeek: 9, currentDay: 1, timeMode: "WEEKLY", playerTeamId: ME, managerDetails: {}, teams: [], players: [], contracts: [], tournaments: [], staff: [], scheduledMatches: [], completedMatches: [], financeLedger: [], eventsLog: [], acknowledgedEventIds: [], lastRngSeed: 1, clubGoals } as unknown as SaveSnapshotState
        const disk = JSON.parse(JSON.stringify(buildSaveSnapshot(state)))
        expect(disk.clubGoals).toEqual(clubGoals)
        expect(buildSaveSnapshot({ ...state, clubGoals: undefined }).clubGoals).toBeUndefined()
        expect(DURABLE_CAREER_KEYS).toContain("clubGoals")
    })
})

describe("club goals: ticked at the action, not a week later", () => {
    // Same immer harness as the slice tests (team-facilities-slice.test.ts).
    type S = Record<string, unknown> & { toasts: Array<{ message: string; type: string }> }
    function harness(initial: Over) {
        let state = { ...initial, toasts: [] } as unknown as S
        const set = (patch: unknown) => { state = typeof patch === "function" ? produce(state, patch as (s: S) => void) : { ...state, ...(patch as object) } }
        const get = () => ({
            ...state,
            addToast: (t: { message: string; type: string }) => { state = { ...state, toasts: [...state.toasts, t] } },
            acknowledgeEvent: (id: string) => set((d: S) => { const e = (d.eventsLog as Array<{ id: string; acknowledged: boolean }>).find(x => x.id === id); if (e) e.acknowledged = true }),
        }) as never
        return { get: () => state, set, getter: get }
    }
    const career = (over: Over = {}) => ({
        ...save({ clubGoals: { done: {} }, financeLedger: [], newsFeed: [], marketStaff: [], sponsorOffers: [], lastRngSeed: 1, currentDay: 0, ...over }, { budget: 1_000_000, worldRanking: 158 }),
    })

    test("signing a sponsor ticks the goal, pays its XP and says so", () => {
        const h = harness(career({ sponsorOffers: [{ id: "o1", name: "Acme", tier: "STANDARD", weeklyPayout: 2700, remainingWeeks: 12, requirements: "None" }] }))
        const slice = createTeamFacilitiesSlice(h.set as never, h.getter)
        expect(slice.signSponsor(ME, { id: "o1", name: "Acme", tier: "STANDARD" } as never).success).toBe(true)
        const s = h.get() as unknown as GameSave & S
        expect(s.clubGoals!.done.sponsor).toBe(10)
        expect(s.managerDetails.xpLog).toEqual([{ week: 10, source: "clubGoal", amount: PROGRESSION_TUNING.CLUB_GOAL_XP }])
        expect(s.toasts).toHaveLength(1)
        expect(s.toasts[0].message).toContain("Sign a sponsor")
        expect(s.toasts[0].message).toContain(`+${PROGRESSION_TUNING.CLUB_GOAL_XP} manager XP`)
    })

    test("SMOKED-01: a level-up paid by a club goal is toasted at the action, once, and marked read", () => {
        const offer = { id: "o1", name: "Acme", tier: "STANDARD", weeklyPayout: 2700, remainingWeeks: 12, requirements: "None" }
        const h = harness(career({ sponsorOffers: [offer], managerDetails: { name: "M", level: 1, xp: 280, reputation: 50, careerWins: 0, careerLosses: 0, championships: 0, tenureStartWeek: 1 } }))
        const slice = createTeamFacilitiesSlice(h.set as never, h.getter)
        expect(slice.signSponsor(ME, { id: "o1", name: "Acme", tier: "STANDARD" } as never).success).toBe(true)
        const s = h.get() as unknown as GameSave & S
        expect(s.managerDetails.level).toBe(2)
        const ev = s.eventsLog.find(e => e.type === "MANAGER_LEVEL_UP")!
        expect(ev.id).toBe("mgr_levelup_10_2")
        expect(ev.acknowledged).toBe(true)
        expect(s.toasts.map(t => t.type)).toEqual(["info", "level_up"])
        expect(s.toasts[1].message).toMatch(/^Manager level 2\b/)
        // Nothing new: no second toast from the next check.
        syncClubGoals(h.getter, h.set as never)
        expect((h.get() as unknown as S).toasts).toHaveLength(2)
    })

    test("SMOKED-01: several level-ups at once are one climb and one toast", () => {
        const ev = (level: number, fromLevel: number) => ({ id: `mgr_levelup_9_${level}`, type: "MANAGER_LEVEL_UP", week: 9, acknowledged: false, data: { newLevel: level, fromLevel, unlocks: levelUpUnlocks(fromLevel, level) } })
        const h = harness({ eventsLog: [{ id: "old", type: "MANAGER_LEVEL_UP", week: 2, acknowledged: false, data: { newLevel: 2, fromLevel: 1, unlocks: [] } }] })
        const before = levelUpEventIds(h.getter() as never)
        h.set((d: S) => { (d.eventsLog as unknown[]).unshift(ev(5, 3), ev(3, 2)) })
        toastNewLevelUps(h.getter, before)
        const s = h.get() as unknown as GameSave & S
        expect(s.toasts).toEqual([{ type: "level_up", message: levelUpToastText({ newLevel: 5, unlocks: levelUpUnlocks(2, 5) }) }])
        expect(s.toasts[0].message).toBe("Manager level 5. Now open: 11 training slots a week, Regional scouting and clubs with reputation 40+.")
        expect(s.eventsLog.filter(e => e.acknowledged).map(e => e.id).sort()).toEqual(["mgr_levelup_9_3", "mgr_levelup_9_5"])
        // The event that was there before is left alone.
        expect(s.eventsLog.find(e => e.id === "old")!.acknowledged).toBe(false)
        toastNewLevelUps(h.getter, before)
        expect((h.get() as unknown as S).toasts).toHaveLength(1)
    })

    test("hiring a coach ticks the goal; a failed hire changes nothing", () => {
        const coach = { id: "c1", name: "Emir", role: "coach", level: 3, salaryPerWeek: 941, stats: {} }
        const h = harness(career({ marketStaff: [coach] }))
        const slice = createStaffManagementSlice(h.set as never, h.getter)
        expect(slice.hireStaff("nobody").success).toBe(false)
        expect((h.get() as unknown as GameSave).clubGoals).toEqual({ done: {} })
        expect(slice.hireStaff("c1").success).toBe(true)
        const s = h.get() as unknown as GameSave & S
        expect(s.clubGoals!.done.coach).toBe(10)
        expect(s.toasts.map(t => t.message).join(" ")).toContain("Hire a coach")
    })

    test("SMOKEA-06: while the first-session guide runs a goal is recorded and paid without its toast; a level-up it pays is still toasted", () => {
        const offer = { id: "o1", name: "Acme", tier: "STANDARD", weeklyPayout: 2700, remainingWeeks: 12, requirements: "None" }
        const h = harness(career({ sponsorOffers: [offer], firstSession: newFirstSession(), managerDetails: { name: "M", level: 1, xp: 280, reputation: 50, careerWins: 0, careerLosses: 0, championships: 0, tenureStartWeek: 1 } }))
        const slice = createTeamFacilitiesSlice(h.set as never, h.getter)
        expect(slice.signSponsor(ME, { id: "o1", name: "Acme", tier: "STANDARD" } as never).success).toBe(true)
        const s = h.get() as unknown as GameSave & S
        expect(s.clubGoals!.done.sponsor).toBe(10)
        expect(s.managerDetails.xpLog).toEqual([{ week: 10, source: "clubGoal", amount: PROGRESSION_TUNING.CLUB_GOAL_XP }])
        expect(s.toasts.map(t => t.type)).toEqual(["level_up"])
        expect(s.toasts[0].message).toMatch(/^Manager level 2\b/)
        // The weekly report still lists it.
        expect(clubGoalsDoneInWeek(s, 10)).toEqual(["sponsor"])
        // A finished or skipped guide: the toast is back.
        const done = harness(career({ sponsorOffers: [offer], firstSession: { ...newFirstSession(), status: "dismissed" } }))
        createTeamFacilitiesSlice(done.set as never, done.getter).signSponsor(ME, { id: "o1", name: "Acme", tier: "STANDARD" } as never)
        expect((done.get() as unknown as S).toasts.map(t => t.message).join(" ")).toContain("Sign a sponsor")
    })

    test("SMOKEA-04: starting a scouting mission ticks the scout goal; a refused one changes nothing", () => {
        const scout = { id: "s1", name: "Ana", role: "scout", level: 2, salaryPerWeek: 800, teamId: ME, stats: { accuracy: 60 } }
        const target = { id: "fa1", nickname: "Target" }
        const h = harness(career({ staff: [scout], players: [target], teamStaff: undefined }))
        h.set((d: S) => { (d.teams as TeamSaveData[])[0].staffIds = ["s1"] })
        const slice = createScoutingSlice(h.set as never, h.getter)
        slice.startScoutingMission("nobody")
        expect((h.get() as unknown as GameSave).clubGoals).toEqual({ done: {} })
        slice.startScoutingMission("fa1")
        const s = h.get() as unknown as GameSave & S
        expect(s.activeScoutingMission).toMatchObject({ playerId: "fa1" })
        expect(s.clubGoals!.done.scout).toBe(10)
        expect(s.toasts.map(t => t.message).join(" ")).toContain("Hire a scout and scout a player")
    })

    test("SMOKEA-04: signing a free agent ticks the signing goal at once; a sale to another club does not", () => {
        const fa = { id: "fa1", nickname: "Free", role: "RIFLER" }
        const h = harness(career({ players: [fa], contracts: [], academyPlayers: [] }))
        const slice = createTransferContractSlice(h.set as never, h.getter)
        const contract = { salaryPerWeek: 500, startWeek: 10, endWeek: 62, buyout: 0 }
        const r = slice.transferPlayer("fa1", null, ME, 0, contract)
        expect(r.message).toBe("Transfer successful")
        const s = h.get() as unknown as GameSave & S
        expect(s.clubGoals!.done.signing).toBe(10)
        expect(s.toasts.map(t => t.message).join(" ")).toContain("Sign a player")
        // The managed club selling: no goal check from this call.
        const sold = harness(career({ players: [fa], contracts: [] }))
        sold.set((d: S) => { (d.teams as TeamSaveData[])[0].rosterIds = ["fa1", "a", "b", "c", "d", "e"]; (d.teams as TeamSaveData[])[1].budget = 10_000 })
        const sellSlice = createTransferContractSlice(sold.set as never, sold.getter)
        expect(sellSlice.transferPlayer("fa1", ME, "x", 0, contract).message).toBe("Transfer successful")
        expect((sold.get() as unknown as GameSave).clubGoals).toEqual({ done: {} })
    })
})

describe("SMOKEC-02: a club goal toast with its XP translates as one text", () => {
    beforeAll(() => registerLocale("de", JSON.parse(readFileSync(join(process.cwd(), "public", "locales", "de.json"), "utf8"))))
    afterEach(() => setLocale("en"))

    test("the toast (goal and XP) reads in German where the toast is shown", () => {
        const s = checked({}, { sponsors: [{ tier: "STANDARD" }] })
        const toasts: Array<{ message: string }> = []
        let state = s as unknown as Record<string, unknown>
        syncClubGoals(() => ({ ...state, addToast: (t: { message: string }) => toasts.push(t) }) as never, (r: (d: never) => void) => { state = produce(state, r as never) })
        expect(toasts.map(t => t.message)).toEqual([`Club goal done: Sign a sponsor. +${PROGRESSION_TUNING.CLUB_GOAL_XP} manager XP.`])
        setLocale("de")
        const de = storedText(toasts[0].message)
        expect(de).toContain("Einen Sponsor gewinnen")
        expect(de).toContain(`+${PROGRESSION_TUNING.CLUB_GOAL_XP} Manager-XP.`)
        expect(de).not.toContain("Club goal done")
    })
})

describe("SMOKEC-01: the Home card is in the active language", () => {
    beforeAll(() => registerLocale("de", JSON.parse(readFileSync(join(process.cwd(), "public", "locales", "de.json"), "utf8"))))
    afterEach(() => setLocale("en"))

    test("chapter name, goal titles and reasons render with the language, not the English kept for toasts", () => {
        const { useGameStore } = jest.requireActual("@/store/game-store")
        const { ClubGoalsCard } = jest.requireActual("@/components/dashboard/ClubGoalsCard")
        const s = checked()
        useGameStore.setState({ ...s, isInitialized: true, isLoading: false, activeMatchId: null, weekProgress: null, firstSession: { ...newFirstSession(), status: "dismissed" } } as never)
        // A server render reads the store's initial state (the pattern of demo-edition.test.tsx).
        const initial = { ...useGameStore.getInitialState() }
        Object.assign(useGameStore.getInitialState(), useGameStore.getState())
        setLocale("de")
        let html = ""
        try { html = renderToStaticMarkup(createElement(ClubGoalsCard)) } finally { Object.assign(useGameStore.getInitialState(), initial) }
        expect(html).toContain("Fuß fassen")
        expect(html).toContain("Einen Sponsor gewinnen")
        expect(html).toContain("Ein Sponsor zahlt dem Verein jede Woche Geld.")
        expect(html).not.toContain("Sign a sponsor")
    })
})
