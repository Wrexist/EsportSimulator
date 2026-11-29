/**
 * First hours: a rival from day one and press conferences for small clubs.
 *
 * The career rival is picked from the save (same division, closest world
 * ranking, never the club itself), recorded on both clubs as a HEATED
 * rivalry that stays a derby from the first meeting, and survives save ->
 * load. The press gets a debut, a division top clash and a cup giant tie, and
 * the career rival's derby.
 */

import type { CompletedMatchSaveData, GameSave, LeagueDivision, PlayerSaveData, TeamSaveData } from "@/engine/save-types"
import { CURRENT_SAVE_VERSION } from "@/engine/save-types"
import { FIRST_HOURS_RIVAL as FH, STORY_TUNING as S } from "@/lib/balance-tuning"
import {
    CAREER_RIVAL_EVENT_PREFIX, careerRivalInfoBetween, careerRivalOf, careerRivalReasonRef, clearCareerRival, isCareerRival, isCareerRivalMatch,
    NEW_CLUB_REASONS, pickCareerRival, rivalReasonRef, seedCareerRival,
} from "@/engine/content/career-rival"
import { isDerby, updateRivalries } from "@/engine/history-tracker"
import { biggestRival } from "@/engine/storylines/arcs/rivalry"
import { processStorylines } from "@/engine/storylines"
import { bigMatchReason, createPressConference, debutPressOnceId, pressDataOf } from "@/engine/storylines/press"
import { introContextLine, headToHeadOf } from "@/lib/match-intro"
import { compactPersistentState } from "@/engine/processors/save-compactor"
import { buildSaveSnapshot, type SaveSnapshotState } from "@/store/utils/build-save-snapshot"
import { runMigrationLadder } from "@/engine/save-migrations"
import { tRefEn } from "@/lib/i18n"

// ---------------------------------------------------------------- fixtures

function player(id: string): PlayerSaveData {
    return {
        id, name: id, nickname: id, age: 22, nationality: "Sweden", role: "RIFLER", tier: "PRO", skill: 60, leader: 50, morale: 60,
        loyalty: 60, form: 60, fatigue: 10, health: 100, energy: 100, maxEnergy: 100, potential: 70, matchesPlayed: 0, roundsPlayed: 0,
        avgRating: 1, level: 1, xp: 0, xpToNextLevel: 1000, talentPoints: 0, unlockedTalentIds: [], traits: [], personality: { archetype: "QUIET" },
    } as unknown as PlayerSaveData
}

function club(id: string, rank: number, rosterIds: string[] = []): TeamSaveData {
    return {
        id, name: id.toUpperCase(), shortName: id, tier: "AMATEUR", rosterIds, staffIds: [], reputation: 39, fanbase: 1000, followers: 10_000,
        chemistry: 60, budget: 100_000, elo: 1000, leagueTier: "C_TIER", worldRanking: rank, trophies: [], facilities: [], sponsors: [],
    } as unknown as TeamSaveData
}

const DIV = "league_s1_p1_cis_d4"
const ROSTER = ["p0", "p1", "p2", "p3", "p4"]

/** Managed club "us" (#158) in a nine-club division, plus "away" (#120) in another region and a giant (#20). */
function world(saveId = "career_a"): GameSave {
    const ranks: Record<string, number> = { a: 128, b: 130, c: 135, d: 141, e: 151, f: 154, g: 157, us: 158, h: 159 }
    const teams = Object.entries(ranks).map(([id, r]) => club(id, r, id === "us" ? ROSTER : id === "g" ? ["g0", "g1"] : []))
    teams.push(club("away", 156), club("giant", 20))
    const division: LeagueDivision = {
        id: DIV, region: "CIS", level: 4, name: "CIS Division 4", format: "DOUBLE", teamIds: Object.keys(ranks),
        fixtures: [], standings: Object.keys(ranks).map(teamId => ({ teamId, played: 0, wins: 0, losses: 0, points: 0, mapDiff: 0, roundDiff: 0 })),
    }
    const other: LeagueDivision = { ...division, id: "league_s1_p1_eu_d4", region: "EUROPE", name: "Europe Division 4", teamIds: ["away"], standings: [] }
    return {
        saveVersion: CURRENT_SAVE_VERSION, saveId, saveName: "t", createdAt: "", updatedAt: "", currentWeek: 1, currentDay: 0,
        timeMode: "WEEKLY", gameStartDate: "2025-01-01T00:00:00.000Z", playerTeamId: "us",
        managerDetails: { name: "Alex", level: 1, xp: 0, reputation: 0, careerWins: 0, careerLosses: 0, championships: 0 },
        teams, players: [...ROSTER.map(player), player("g0"), player("g1")], contracts: [],
        tournaments: [{ id: "cup", name: "Spring Cup", tier: "C_TIER" }], staff: [], scheduledMatches: [
            { id: `${DIV}_r8_us_g`, homeTeamId: "us", awayTeamId: "g", tournamentId: DIV, stage: "CIS Division 4 · Round 8", week: 10, day: 1, format: "BO1", seed: 1 },
            { id: `${DIV}_r1_us_b`, homeTeamId: "us", awayTeamId: "b", tournamentId: DIV, stage: "CIS Division 4 · Round 1", week: 2, day: 1, format: "BO1", seed: 1 },
        ], completedMatches: [], scheduledActivities: [], marketStaff: [],
        financeLedger: [], hallOfFame: [], eventsLog: [], newsFeed: [], acknowledgedEventIds: [], lastRngSeed: 1,
        legendaryPlayers: [], weekTickState: null, scoutedPlayers: [], circuitPoints: [], tournamentQualifications: [],
        transferHistory: [], academyPlayers: [], academyMatchHistory: [], academyRoster: {}, academyTrainingSchedule: {},
        academyWeeklyReports: [], academyScoutingMissions: [], academyPendingProspects: [],
        league: { version: 1, current: { id: "league_s1_p1", season: 1, split: 1, firstWeek: 2, lastWeek: 24, divisions: [division, other] }, history: [] },
    } as unknown as GameSave
}

const T_ = (save: GameSave, id: string) => save.teams.find(t => t.id === id)!

function played(home: string, away: string, winner: string, week: number, id: string, tournamentId: string | null = DIV): CompletedMatchSaveData {
    const homeWon = winner === home
    return {
        id, homeTeamId: home, awayTeamId: away, tournamentId, stage: "CIS Division 4 · Round 1", week, day: 1, format: "BO1", seed: 1,
        result: {
            winnerId: winner, homeScore: homeWon ? 1 : 0, awayScore: homeWon ? 0 : 1, mvpPlayerId: "p0",
            maps: [{ map: "de_mirage", finalScore: { team1: homeWon ? 13 : 9, team2: homeWon ? 9 : 13 }, rounds: [] }], playerStats: {},
        },
    } as unknown as CompletedMatchSaveData
}

// ---------------------------------------------------------------- the pick

describe("career rival: the pick", () => {
    test("same division, closest world ranking (ties to the higher-ranked club), never the club itself", () => {
        const save = world()
        const pick = pickCareerRival(save, "us")!
        // #157 and #159 are both one place away: the higher-ranked #157 wins.
        expect(pick.rival.id).toBe("g")
        expect(save.league!.current!.divisions[0].teamIds).toContain(pick.rival.id)
        expect(pick.rival.id).not.toBe("us")
        // "away" (#156, closer than nothing but in another division) is never picked.
        T_(save, "g").worldRanking = 140
        expect(pickCareerRival(save, "us")!.rival.id).toBe("h")
    })

    test("deterministic from the save: the same save gives the same rival and reason; no league, no rival", () => {
        const a = pickCareerRival(world("career_x"), "us")!, b = pickCareerRival(world("career_x"), "us")!
        expect(a.rival.id).toBe(b.rival.id)
        expect(a.info).toEqual(b.info)
        // Over many save ids the reason varies within the pool, the rival does not.
        const reasons = new Set(Array.from({ length: 40 }, (_, i) => pickCareerRival(world(`s${i}`), "us")!).map(p => (expect(p.rival.id).toBe("g"), p.info.reason)))
        expect(reasons.size).toBeGreaterThan(3)
        const noLeague = world()
        noLeague.league = undefined
        expect(pickCareerRival(noLeague, "us")).toBeNull()
        const alone = world()
        alone.league!.current!.divisions[0].teamIds = ["us"]
        expect(pickCareerRival(alone, "us")).toBeNull()
    })

    test("the 'player' reason names a player on the rival's roster", () => {
        for (let i = 0; i < 60; i++) {
            const p = pickCareerRival(world(`s${i}`), "us")!
            if (p.info.reason !== "player") continue
            expect(["g0", "g1"]).toContain(p.info.playerName)
            expect(tRefEn(rivalReasonRef(p.info, "US", "G"))).toBe(`${p.info.playerName} left US for G last summer, and he has not stopped talking about it since.`)
            return
        }
        throw new Error("no save id picked the player reason")
    })

    test("a club founded today (Create your own team) gets only a reason that needs no history (MODES-03)", () => {
        const reasons = new Set<string>()
        for (let i = 0; i < 40; i++) {
            const save = world(`s${i}`)
            T_(save, "us").customTeam = true
            reasons.add(pickCareerRival(save, "us")!.info.reason)
        }
        expect([...reasons].sort()).toEqual([...NEW_CLUB_REASONS].sort())
    })
})

// ---------------------------------------------------------------- seeding and the derby flag

describe("career rival: seeded as a derby from the first meeting", () => {
    test("both clubs get a HEATED career record; the inbox names the rival and the first meeting", () => {
        const save = world()
        expect(seedCareerRival(save, "us")?.rival.id).toBe("g")
        const mine = careerRivalOf(T_(save, "us"))!, theirs = careerRivalOf(T_(save, "g"))!
        expect(mine).toMatchObject({ opponentTeamId: "g", matchesPlayed: 0, intensity: "HEATED" })
        expect(theirs).toMatchObject({ opponentTeamId: "us", intensity: "HEATED" })
        expect(theirs.career).toEqual(mine.career)
        expect(isCareerRivalMatch(T_(save, "us"), T_(save, "g"))).toBe(true)
        expect(isCareerRivalMatch(T_(save, "us"), T_(save, "b"))).toBe(false)
        const mail = save.eventsLog.find(e => e.id === `${CAREER_RIVAL_EVENT_PREFIX}us`)!
        expect(mail.data?.title).toBe("Your rival: G")
        expect(String(mail.data?.message)).toContain("First meeting: Week 10, season 1 in CIS Division 4.")
        expect((mail.data as { messageRef?: unknown }).messageRef).toBeDefined()
        // Once only.
        expect(seedCareerRival(save, "us")).toBeNull()
        expect(save.eventsLog.filter(e => e.id.startsWith(CAREER_RIVAL_EVENT_PREFIX))).toHaveLength(1)
    })

    test("not in a Draft Cup or a pro career; a pro career drops it", () => {
        const cup = world()
        cup.draftCup = {} as never
        expect(seedCareerRival(cup, "us")).toBeNull()
        const pro = world()
        seedCareerRival(pro, "us")
        clearCareerRival(pro)
        expect(careerRivalOf(T_(pro, "us"))).toBeUndefined()
        expect(T_(pro, "g").rivalries).toEqual([])
        expect(pro.eventsLog.some(e => e.id.startsWith(CAREER_RIVAL_EVENT_PREFIX))).toBe(false)
    })

    test("the first meeting stays a derby (an ordinary first meeting is FRIENDLY); the rivalry storyline and intro read it", () => {
        const save = world()
        seedCareerRival(save, "us")
        expect(biggestRival(T_(save, "us"))?.opponentTeamId).toBe("g")
        updateRivalries(save, played("us", "g", "us", 10, "m1"))
        expect(careerRivalOf(T_(save, "us"))).toMatchObject({ matchesPlayed: 1, wins: 1, intensity: "HEATED" })
        expect(careerRivalOf(T_(save, "g"))).toMatchObject({ matchesPlayed: 1, losses: 1, intensity: "HEATED" })
        updateRivalries(save, played("us", "b", "us", 2, "m2"))
        expect(T_(save, "us").rivalries!.find(r => r.opponentTeamId === "b")!.intensity).toBe("FRIENDLY")
        expect(isDerby(careerRivalOf(T_(save, "us"))!.intensity)).toBe(true)
        expect(careerRivalInfoBetween(T_(save, "g"), T_(save, "us"))?.reason).toBe(careerRivalOf(T_(save, "us"))!.career!.reason)
        const line = introContextLine({ home: T_(save, "us"), away: T_(save, "g"), playerTeamId: "us", stage: "CIS Division 4 · Round 8", competitionName: "CIS Division 4", h2h: headToHeadOf(save.completedMatches, "us", "g") })
        expect(line).toMatch(/^Derby: US v G · /)
        // Another club with more meetings (and at least RIVAL_MIN_MEETINGS) takes over as the biggest rival.
        T_(save, "us").rivalries!.find(r => r.opponentTeamId === "b")!.matchesPlayed = S.RIVAL_MIN_MEETINGS + 1
        expect(biggestRival(T_(save, "us"))?.opponentTeamId).toBe("b")
    })

    test("the rivalry storyline starts before the first meeting (split 1), with the reason instead of a 0–0 head-to-head", () => {
        const save = world()
        save.currentWeek = 9
        seedCareerRival(save, "us")
        processStorylines(save)
        const arc = save.storylines?.find(a => a.kind === "RIVALRY")
        expect(arc).toMatchObject({ state: "ACTIVE", clubIds: ["g"] })
        const why = tRefEn(rivalReasonRef(careerRivalOf(T_(save, "us"))!.career!, "US", "G"))
        expect(save.newsFeed[0]).toMatchObject({ title: "US v G: the first derby", content: `US meet G in Week 10 (CIS Division 4), the first derby since the new manager arrived. ${why}` })
    })

    test("isCareerRival and the reason ref for the own-result story's derby angle", () => {
        const save = world()
        seedCareerRival(save, "us")
        expect(isCareerRival(save, "g")).toBe(true)
        expect(isCareerRival(save, "b")).toBe(false)
        expect(tRefEn(careerRivalReasonRef(save, "g")!)).toBe(tRefEn(rivalReasonRef(careerRivalOf(T_(save, "us"))!.career!, "US", "G")))
        expect(careerRivalReasonRef(save, "b")).toBeNull()
        expect(isCareerRival(world(), "g")).toBe(false)
    })
})

// ---------------------------------------------------------------- save -> load

describe("career rival: save round trip", () => {
    test("the career record survives the save builder, JSON, the migration ladder and the compactor", () => {
        const save = world()
        seedCareerRival(save, "us")
        const before = structuredClone(T_(save, "us").rivalries)
        const snap = JSON.parse(JSON.stringify(buildSaveSnapshot(save as unknown as SaveSnapshotState))) as GameSave
        const loaded = runMigrationLadder(snap) as GameSave
        compactPersistentState(loaded)
        expect(T_(loaded, "us").rivalries).toEqual(before)
        expect(careerRivalOf(T_(loaded, "g"))?.career).toEqual(before![0].career)
        expect(loaded.eventsLog.some(e => e.id === `${CAREER_RIVAL_EVENT_PREFIX}us`)).toBe(true)
    })

    test("an older save (no career record) picks no rival and its derbies are unchanged", () => {
        const save = world()
        T_(save, "us").rivalries = [{ opponentTeamId: "g", matchesPlayed: 1, wins: 1, losses: 0, lastPlayed: 3, intensity: "FRIENDLY" }]
        updateRivalries(save, played("us", "g", "us", 4, "m1"))
        expect(T_(save, "us").rivalries![0].intensity).toBe("FRIENDLY")
        expect(careerRivalOf(T_(save, "us"))).toBeUndefined()
    })
})

// ---------------------------------------------------------------- press

describe("press conferences for small clubs", () => {
    const week = (save: GameSave, w: number) => { save.currentWeek = w; return save }
    const standings = (save: GameSave, order: string[], playedN: number) => {
        const d = save.league!.current!.divisions[0]
        d.standings = order.map(teamId => ({ teamId, played: playedN, wins: 0, losses: 0, points: 0, mapDiff: 0, roundDiff: 0 }))
    }

    test("debut: the first official match of the spell, once, with the board's target and the captain", () => {
        const save = week(world(), 2)
        save.boardState = { teamId: "us", confidence: 60, seasonExpectation: "SURVIVE", expectationSetSeason: 1, lastReviewedSeason: 0, onNotice: false, objectives: [{ id: "league", label: "", target: 7, divisionId: DIV }] }
        const e = createPressConference(save)!
        const press = pressDataOf(e)!
        expect(press.reason).toBe("DEBUT")
        expect(e.data?.title).toBe("Press conference: B (first match in charge)")
        expect(press.questions.map(q => q.id)).toEqual(["match", "target", "player"])
        expect(press.questions[0].text).toBe("Your first official match in charge of US, against B. What should the fans expect?")
        expect(press.questions[1].text).toBe("The board wants US 7th or better in CIS Division 4. Can you deliver?")
        expect(press.questions[1].answers.map(a => a.effects)).toEqual([
            { board: FH.TARGET_PROMISE_BOARD, morale: FH.TARGET_PROMISE_MORALE },
            { board: FH.TARGET_PATIENCE_BOARD, morale: FH.TARGET_PATIENCE_MORALE },
        ])
        expect(save.acknowledgedEventIds).toContain(debutPressOnceId("us", 1))
        // Once: next week, still nothing played (withdrawn match), no second debut.
        save.eventsLog = []
        save.scheduledMatches[1].week = 3
        expect(bigMatchReason(save, save.scheduledMatches[1], "us")).toBeNull()
        // A played official match ends the debut window too (no once id).
        const fresh = week(world(), 2)
        fresh.completedMatches.push(played("us", "c", "us", 1, "m0", "cup"))
        expect(bigMatchReason(fresh, fresh.scheduledMatches[1], "us")).toBeNull()
        // A friendly does not.
        const friendly = week(world(), 2)
        friendly.completedMatches.push({ ...played("us", "c", "us", 1, "m0", "SCRIM"), isScrim: true })
        expect(bigMatchReason(friendly, friendly.scheduledMatches[1], "us")?.reason).toBe("DEBUT")
    })

    test("the career rival's first meeting is a derby with its reason, and never waits for the gap", () => {
        const save = week(world(), 10)
        seedCareerRival(save, "us")
        save.completedMatches.push(played("us", "b", "us", 2, "m0"))
        save.eventsLog.push({ id: "press_old", type: "PRESS", week: 9, acknowledged: true, data: {} } as never)
        const e = createPressConference(save)!
        const press = pressDataOf(e)!
        expect(press.reason).toBe("DERBY")
        const why = tRefEn(rivalReasonRef(careerRivalOf(T_(save, "us"))!.career!, "US", "G"))
        expect(press.questions[0].text).toBe(`The first derby against G. ${why} What does this one mean?`)
        expect(e.data?.title).toBe("Press conference: G (derby)")
    })

    test("division top clash: both in the top 3, after TOP_CLASH_MIN_PLAYED matches", () => {
        const save = week(world(), 10)
        save.completedMatches.push(played("us", "b", "us", 2, "m0"))
        const m = save.scheduledMatches[0]
        standings(save, ["g", "us", "a", "b", "c", "d", "e", "f", "h"], FH.TOP_CLASH_MIN_PLAYED)
        expect(bigMatchReason(save, m, "us")?.reason).toBe("TOP_CLASH")
        const e = createPressConference(save)!
        expect(pressDataOf(e)!.questions[0].text).toBe("US are 2nd and G 1st in CIS Division 4. Is this a title race?")
        standings(save, ["g", "us", "a", "b", "c", "d", "e", "f", "h"], FH.TOP_CLASH_MIN_PLAYED - 1)
        expect(bigMatchReason(save, m, "us")).toBeNull()
        standings(save, ["g", "a", "b", "us", "c", "d", "e", "f", "h"], FH.TOP_CLASH_MIN_PLAYED)
        expect(bigMatchReason(save, m, "us")).toBeNull()
    })

    test("cup tie against a much higher-ranked club (the giant-killer rank gap); a close rank is not", () => {
        const save = week(world(), 6)
        save.completedMatches.push(played("us", "b", "us", 2, "m0"))
        const tie = { id: "cup_r1", homeTeamId: "giant", awayTeamId: "us", tournamentId: "cup", stage: "Round of 16", week: 6, day: 3, format: "BO3", seed: 1 }
        save.scheduledMatches.push(tie)
        expect(bigMatchReason(save, tie, "us")?.reason).toBe("CUP_GIANT")
        const e = createPressConference(save)!
        expect(pressDataOf(e)!.questions[0].text).toBe("GIANT are world #20, US #158. Does anyone give you a chance?")
        // #158 needs a club at least max(GIANT_RANK_GAP, 40% of 158 = 64) places above: #95 is, #100 is not.
        T_(save, "giant").worldRanking = 158 - Math.max(S.GIANT_RANK_GAP, Math.ceil(158 * S.GIANT_RANK_SHARE))
        expect(bigMatchReason(save, tie, "us")?.reason).toBe("CUP_GIANT")
        T_(save, "giant").worldRanking += 1
        expect(bigMatchReason(save, tie, "us")).toBeNull()
    })

    test("early in a spell the gap between conferences is PRESS_EARLY_MIN_WEEKS_BETWEEN, later PRESS_MIN_WEEKS_BETWEEN", () => {
        const make = (w: number, last: number, tenure = 1) => {
            const save = week(world(), w)
            save.managerDetails.tenureStartWeek = tenure
            save.completedMatches.push(played("us", "b", "us", 2, "m0"))
            const tie = { id: "cup_r1", homeTeamId: "giant", awayTeamId: "us", tournamentId: "cup", stage: "Round of 16", week: w, day: 3, format: "BO3", seed: 1 }
            save.scheduledMatches = [tie]
            save.eventsLog.push({ id: "press_old", type: "PRESS", week: last, acknowledged: true, data: {} } as never)
            return createPressConference(save)
        }
        expect(make(6, 6 - FH.PRESS_EARLY_MIN_WEEKS_BETWEEN)).not.toBeNull()
        expect(make(6, 6 - FH.PRESS_EARLY_MIN_WEEKS_BETWEEN + 1)).toBeNull()
        const late = 1 + FH.PRESS_EARLY_WEEKS
        expect(make(late, late - FH.PRESS_EARLY_MIN_WEEKS_BETWEEN)).toBeNull()
        expect(make(late, late - S.PRESS_MIN_WEEKS_BETWEEN)).not.toBeNull()
    })

    test("no new reasons in a Draft Cup or a pro career", () => {
        for (const mode of ["draftCup", "proCareer"] as const) {
            const save = week(world(), 2)
            ;(save as unknown as Record<string, unknown>)[mode] = {}
            expect(bigMatchReason(save, save.scheduledMatches[1], "us")).toBeNull()
        }
    })
})
