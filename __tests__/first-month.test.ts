/**
 * First-month story (engine/content/first-month.ts): the hand-written beats of
 * a new career's first weeks. Selection and timing (one a week, quiet weeks,
 * board check-ins keep their week, drift and drop), the effects each answer
 * states, the follow-ups that remember the answer, once-only across the
 * compactor and save → load, and the modes that never get it.
 */

import type { GameEventSaveData, GameSave, PlayerSaveData, SponsorSaveData, TeamSaveData } from "@/engine/save-types"
import { CURRENT_SAVE_VERSION } from "@/engine/save-types"
import { FIRST_HOURS_TUNING } from "@/lib/balance-tuning"
import { beatEventId, beatSchedule, fanClubNear, fanClubOf, firstMonthApplies, firstMonthBeatDueThisWeek, firstMonthCause, firstMonthLog, processFirstMonth, type FirstMonthBeat } from "@/engine/content/first-month"
import { fanMeetText } from "@/engine/content/player-life"
import { FIRST_HOURS_SCHEDULE } from "@/lib/balance-tuning"
import { signSponsorOffer, sponsorSignBlock } from "@/engine/content/sponsor-meeting"
import { applyChoiceEffects, type ChoiceEffects } from "@/engine/event-choice"
import { decisionRuleFor, expireDecisions, normalizeDecisions } from "@/engine/decision-deadlines"
import { compactPersistentState } from "@/engine/processors/save-compactor"
import { describeChoice, getEventSender, getEventSubject, getEventBody, type InboxContext } from "@/components/inbox/inbox-model"
import { buildSaveSnapshot, type SaveSnapshotState } from "@/store/utils/build-save-snapshot"
import { runMigrationLadder } from "@/engine/save-migrations"
import { tRefEn, type TextRef } from "@/lib/i18n"
import { LIFE_TEMPLATES } from "@/engine/content/player-life"

const T = FIRST_HOURS_TUNING.FIRST_MONTH

// ---------------------------------------------------------------- fixtures

function player(id: string, skill: number, overrides: Partial<PlayerSaveData> = {}): PlayerSaveData {
    return {
        id, name: id, nickname: id, age: 22, nationality: "Russia", portraitPath: "", role: "RIFLER", tier: "PRO",
        energy: 100, maxEnergy: 100, skill, awp: skill, rifle: skill, pistol: skill, grenades: skill, creativity: skill,
        clutch: skill, tactic: skill, leader: skill, teamwork: skill, morale: 60, amicability: 70, productivity: 60,
        stressResistance: 60, loyalty: 60, reaction: skill, eyesight: skill, health: 90, strength: 60, endurance: 60,
        form: 60, fatigue: 20, potential: 80, matchesPlayed: 0, roundsPlayed: 0, avgRating: 1.0, clutchSuccessRate: 0,
        level: 1, xp: 0, xpToNextLevel: 1000, talentPoints: 0, unlockedTalentIds: [], traits: [], mapsPlayed: 0,
        personality: { archetype: "QUIET" },
        ...overrides,
    } as PlayerSaveData
}

function club(id: string, name: string, rank: number, rosterIds: string[] = [], overrides: Partial<TeamSaveData> = {}): TeamSaveData {
    return {
        id, name, shortName: id, tier: "PRO", region: "CIS", rosterIds, staffIds: [], reputation: 39, fanbase: 1000, followers: 23_400, chemistry: 60,
        facilitiesLevel: 1, trainingSlotsUsed: 0, maxTrainingSlots: 10, budget: 130_000, elo: 1500, leagueTier: "C_TIER",
        worldRanking: rank, trophies: [], facilities: [], sponsors: [], rivalries: [],
        ...overrides,
    } as unknown as TeamSaveData
}

const offer = (id: string, name: string, tier: SponsorSaveData["tier"], weeklyPayout: number, brandEffect?: SponsorSaveData["brandEffect"]): SponsorSaveData =>
    ({ id, name, tier, weeklyPayout, remainingWeeks: 24, requirements: "", ...(brandEffect ? { brandEffect } : {}) })

const IDS = ["star", "p1", "p2", "p3", "weak"]

/**
 * A new career at week `week`: the managed club "us" (#158, CIS Division 4,
 * five players, "star" the best and "weak" the worst), a division with two
 * rivals, three bigger clubs of the region outside the division, the board's
 * objectives and this week's sponsor offers.
 */
function world(week = 1, opts: { bench?: boolean; saveId?: string } = {}): GameSave {
    const ids = opts.bench ? [...IDS, "sub"] : IDS
    const skills: Record<string, number> = { star: 85, p1: 66, p2: 64, p3: 62, weak: 45, sub: 60 }
    const players = ids.map(id => player(id, skills[id]))
    const teams = [
        club("us", "WETERMELON", 158, [...ids]),
        club("r1", "JOMBO", 150), club("r2", "UlyBet", 170),
        club("big", "Spiryt", 5), club("mid", "Ynner Circle", 51), club("near", "B9", 17),
        club("abroad", "Faraway", 1, [], { region: "EUROPE" }),
    ]
    const fixtures = [
        { id: "f1", home: "us", away: "r1", round: 1, week: 2 },
        { id: "f2", home: "r2", away: "us", round: 2, week: 3 },
        { id: "f3", home: "us", away: "r2", round: 3, week: 6 },
        { id: "f4", home: "r1", away: "us", round: 4, week: 7 },
        { id: "f5", home: "us", away: "r1", round: 5, week: 8 },
        { id: "f6", home: "us", away: "r2", round: 6, week: 10 },
    ]
    return {
        saveVersion: CURRENT_SAVE_VERSION, saveId: opts.saveId ?? "save_fm", saveName: "t", createdAt: "", updatedAt: "", currentWeek: week, currentDay: 0,
        timeMode: "WEEKLY", gameStartDate: "2026-01-05T00:00:00.000Z", playerTeamId: "us",
        managerDetails: { name: "Alex", level: 1, xp: 0, reputation: 0, careerWins: 0, careerLosses: 0, championships: 0 },
        teams, players,
        contracts: ids.map(pid => ({ playerId: pid, teamId: "us", salaryPerWeek: pid === "star" ? 1890 : 300, startWeek: 1, endWeek: 120, buyout: 0 })),
        tournaments: [], staff: [], scheduledMatches: [], completedMatches: [], scheduledActivities: [], marketStaff: [],
        // Every life event already used this season: the light slot is the story's alone here
        // (the shared budget has its own tests, __tests__/light-budget.test.ts).
        financeLedger: [], hallOfFame: [], eventsLog: [], newsFeed: [], acknowledgedEventIds: LIFE_TEMPLATES.flatMap(t => ids.map(pid => `once:life:s1:w0:${t.id}:${pid}`)), lastRngSeed: 1,
        legendaryPlayers: [], weekTickState: null, scoutedPlayers: [], circuitPoints: [], tournamentQualifications: [],
        transferHistory: [], academyPlayers: [], academyMatchHistory: [], academyRoster: {}, academyTrainingSchedule: {},
        academyWeeklyReports: [], academyScoutingMissions: [], academyPendingProspects: [],
        sponsorOffers: [offer("o1", "PrizeStrike Esports", "STANDARD", 1900, { reputationPerWeek: -0.3, moralePerWeek: -0.3 }), offer("o2", "DHX Esports", "STANDARD", 1400, { followerGrowthPerWeek: 500 }), offer("o3", "Locked Global", "PREMIUM", 6000), offer("o4", "Elite Co", "ELITE", 9000)],
        boardState: {
            teamId: "us", confidence: 60, seasonExpectation: "SURVIVE", expectationSetSeason: 1, lastReviewedSeason: 0, onNotice: false,
            objectives: [
                { id: "league", label: "Avoid relegation from CIS Division 4 (7th or better)", target: 7, current: 4, status: "ON_TRACK", divisionId: "d4" },
                { id: "finance", label: "Budget discipline: end the season with at least $65,000 in the bank", target: 65_000, current: 130_000, status: "ON_TRACK" },
            ],
            history: [],
        },
        league: {
            version: 1, history: [],
            current: {
                id: "league_s1_p1", season: 1, split: 1, firstWeek: 2, lastWeek: 24,
                divisions: [{
                    id: "d4", region: "CIS", level: 4, name: "CIS Division 4", format: "DOUBLE", teamIds: ["us", "r1", "r2"], fixtures,
                    standings: [
                        { teamId: "r1", played: 0, wins: 0, losses: 0, points: 0, mapDiff: 0, roundDiff: 0 },
                        { teamId: "us", played: 0, wins: 0, losses: 0, points: 0, mapDiff: 0, roundDiff: 0 },
                        { teamId: "r2", played: 0, wins: 0, losses: 0, points: 0, mapDiff: 0, roundDiff: 0 },
                    ],
                }],
            },
        },
    } as unknown as GameSave
}

const team = (save: GameSave, id = "us") => save.teams.find(t => t.id === id)!
const P_ = (save: GameSave, id: string) => save.players.find(p => p.id === id)!
const fmDecisions = (save: GameSave) => save.eventsLog.filter(e => e.id.startsWith("fm_") && !e.id.includes("_fu_"))
const fmFollowUps = (save: GameSave) => save.eventsLog.filter(e => e.id.includes("_fu_"))
const eventOf = (save: GameSave, beat: FirstMonthBeat) => fmDecisions(save).find(e => e.id.startsWith(`fm_${beat}_`))
const en = (ref: unknown) => tRefEn(ref as TextRef)

/** Answer as the inbox does (store resolveEventChoice): the same effect code, then the record. */
function answer(save: GameSave, e: GameEventSaveData, choiceId: string): boolean {
    const choice = e.choices!.find(c => c.id === choiceId)!
    const ok = applyChoiceEffects(save, e, choice.effects as ChoiceEffects, { id: () => `fin_${e.id}`, description: choice.text })
    if (ok) {
        e.selectedChoiceId = choiceId
        e.data = { ...e.data, resolvedWeek: save.currentWeek }
    }
    return ok
}

/** The tick's order around the hook: expire overdue answers, the step, then deadlines. */
function tick(save: GameSave) {
    save.currentWeek++
    expireDecisions(save)
    const r = processFirstMonth(save)
    normalizeDecisions(save)
    return r
}

/** Weeks 1..`to`, answering each new first-month decision with `pick(beat)` the week it arrives. */
function play(save: GameSave, to: number, pick: (beat: FirstMonthBeat, e: GameEventSaveData) => string | null) {
    processFirstMonth(save)
    const answerNew = () => {
        for (const e of fmDecisions(save)) {
            if (e.selectedChoiceId !== undefined || e.week !== save.currentWeek) continue
            const id = pick(String((e.data as { firstMonth?: string }).firstMonth) as FirstMonthBeat, e)
            if (id) answer(save, e, id)
        }
    }
    answerNew()
    while (save.currentWeek < to) {
        tick(save)
        answerNew()
    }
}

/** A finished official match of the managed club. */
function match(save: GameSave, week: number, won: boolean, home = true, opp = "r1") {
    save.completedMatches.push({
        id: `m${week}_${opp}`, week, day: 1, tournamentId: "league_s1_p1", homeTeamId: home ? "us" : opp, awayTeamId: home ? opp : "us",
        result: { winnerId: won ? "us" : opp, homeScore: home === won ? 1 : 0, awayScore: home === won ? 0 : 1, maps: [] },
    } as never)
}

const ctx: InboxContext = { currentWeek: 1, playerTeamId: "us", rosterIds: new Set(IDS), playerName: id => id }

// ---------------------------------------------------------------- tests

describe("who gets the first-month story", () => {
    test("a new career at its first club does; a sandbox save too", () => {
        expect(firstMonthApplies(world())).toBe(true)
        const sandbox = world()
        sandbox.sandbox = { enabledWeek: 1, edits: 0, log: [] }
        expect(firstMonthApplies(sandbox)).toBe(true)
    })

    test.each([
        ["a Draft Cup or Weekly Challenge run", (s: GameSave) => { s.draftCup = {} as never }],
        ["a pro career", (s: GameSave) => { s.proCareer = { playerId: "star" } as never }],
        ["a dismissed or unemployed manager", (s: GameSave) => { s.gameOverReason = "UNEMPLOYED" }],
        ["a manager who changed club", (s: GameSave) => { s.managerDetails.lastJobChangeWeek = 30; s.managerDetails.tenureStartWeek = 30 }],
        ["no managed club", (s: GameSave) => { s.playerTeamId = "gone" }],
    ])("%s gets nothing", (_label, setup) => {
        const save = world()
        setup(save)
        expect(firstMonthApplies(save)).toBe(false)
        play(save, 10, () => null)
        expect(save.eventsLog.filter(e => e.id.startsWith("fm_"))).toHaveLength(0)
        expect(save.acknowledgedEventIds.filter(id => id.startsWith("once:fm:"))).toHaveLength(0)
    })

    test("nothing starts after LAST_WEEK (an older save loaded late)", () => {
        const save = world(T.LAST_WEEK + 1)
        expect(processFirstMonth(save).raised).toBeUndefined()
        expect(save.eventsLog).toHaveLength(0)
    })
})

describe("selection and timing", () => {
    test("weeks 1-9 in a quiet season: week 1 stays with the welcome, then one beat a week at its nominal week", () => {
        const save = world()
        expect(processFirstMonth(save).raised).toBeUndefined()
        expect(firstMonthBeatDueThisWeek(save)).toBe(false)
        play(save, 9, (_b, e) => e.choices![0].id)
        const schedule = beatSchedule(save)
        const fired = firstMonthLog(save).filter(x => x.beat !== "agentRaise")
        expect(fired.map(x => [x.beat, x.week])).toEqual((Object.keys(schedule) as Array<keyof typeof schedule>).map(b => [b, schedule[b]]))
        // One decision per week, weeks 2-9.
        const weeks = fmDecisions(save).map(e => e.week)
        expect(new Set(weeks).size).toBe(weeks.length)
        expect(weeks.sort((a, b) => a - b)).toEqual([2, 3, 4, 5, 6, 7, 8, 9])
    })

    test("the streamer, fan club and scrim partner are shuffled per save id, deterministically", () => {
        const orders = new Set<string>()
        for (const id of ["a", "b", "c", "d", "e", "f", "g", "h"]) {
            const s1 = beatSchedule({ saveId: id }), s2 = beatSchedule({ saveId: id })
            expect(s1).toEqual(s2)
            expect([s1.streamer, s1.fanClub, s1.scrimPartner].sort()).toEqual([6, 7, 9])
            expect([s1.sponsors, s1.agent, s1.board1, s1.chance, s1.board2]).toEqual([2, 3, 4, 5, 8])
            orders.add(`${s1.streamer}${s1.fanClub}${s1.scrimPartner}`)
        }
        expect(orders.size).toBeGreaterThan(1)
    })

    test("idempotent within a week: a second run raises nothing", () => {
        const save = world(2)
        expect(processFirstMonth(save).raised).toBe("sponsors")
        expect(processFirstMonth(save).raised).toBeUndefined()
        expect(firstMonthBeatDueThisWeek(save)).toBe(true)
        expect(fmDecisions(save)).toHaveLength(1)
    })

    test("a week whose light slot is taken holds a light beat; a board check-in keeps its week; on its last chance the beat shares the week", () => {
        const save = world(2)
        save.acknowledgedEventIds.push("once:fm:agent|dropped")
        const other = (week: number): GameEventSaveData => ({ id: `fan_meet_${week}`, type: "FAN", week, acknowledged: false, data: {}, choices: [{ id: "ignore_fans", text: "x", effects: { morale: 2 } }] } as never)
        // Week 2: a fan meetup took the light slot, the sponsors wait.
        save.eventsLog.push(other(2))
        expect(processFirstMonth(save).raised).toBeUndefined()
        expect(firstMonthBeatDueThisWeek(save)).toBe(false)
        // Week 3: still taken. Week 4: the board check-in is outside the budget and keeps its week.
        for (const [w, raised] of [[3, undefined], [4, "board1"]] as const) {
            save.eventsLog.forEach(e => { e.selectedChoiceId = e.choices![0].id })
            save.currentWeek = w
            save.eventsLog.push(other(w))
            expect(processFirstMonth(save).raised).toBe(raised)
        }
        // A reactive decision (a losing run) never holds a light beat.
        const reactive = world(2)
        reactive.acknowledgedEventIds.push("once:fm:agent|dropped")
        reactive.eventsLog.push({ id: "streak_loss_2", type: "loss_streak", week: 2, acknowledged: false, data: {}, choices: [{ id: "shakeup", text: "x", effects: { morale: -2 } }] } as never)
        expect(processFirstMonth(reactive).raised).toBe("sponsors")
        // Week 5: the sponsors' last chance (nominal 2 + MAX_DRIFT_WEEKS 3): raised next to the other decision.
        save.eventsLog.forEach(e => { e.selectedChoiceId = "ignore_fans" })
        save.currentWeek = 2 + T.MAX_DRIFT_WEEKS
        save.eventsLog.push(other(save.currentWeek))
        expect(processFirstMonth(save).raised).toBe("sponsors")
    })

    test("a full desk holds the beat until its last chance, which goes anyway; past MAX_DRIFT_WEEKS it is dropped for good", () => {
        const save = world(2)
        save.acknowledgedEventIds.push("once:fm:agent|dropped", "once:fm:board1|dropped", "once:fm:chance|dropped")
        const open = (id: string): GameEventSaveData => ({ id, type: "MORALE", week: 0, acknowledged: false, data: {}, choices: [{ id: "a", text: "x", effects: { morale: 1 } }] } as never)
        save.eventsLog.push(open("old_a"), open("old_b"))
        for (let w = 2; w < 2 + T.MAX_DRIFT_WEEKS; w++) {
            save.currentWeek = w
            expect(processFirstMonth(save).raised).toBeUndefined()
        }
        save.currentWeek = 2 + T.MAX_DRIFT_WEEKS
        expect(processFirstMonth(save).raised).toBe("sponsors")
        // A save loaded late: the sponsors' week is long past.
        const late = world(3 + T.MAX_DRIFT_WEEKS)
        const r = processFirstMonth(late)
        expect(firstMonthLog(late).find(x => x.beat === "sponsors")).toMatchObject({ dropped: true })
        expect(r.raised).not.toBe("sponsors")
    })

    test("a board check-in keeps its week over a beat that slipped", () => {
        const save = world(4)
        save.acknowledgedEventIds.push("once:fm:sponsors|dropped")
        // The agent (nominal 3) slipped; board1 is due now.
        expect(processFirstMonth(save).raised).toBe("board1")
        save.currentWeek = 5
        eventOf(save, "board1")!.selectedChoiceId = "patience"
        expect(processFirstMonth(save).raised).toBe("agent")
    })

    test("a beat on its last chance goes before a board check-in; in a busy week only a last-chance beat may share it", () => {
        // Week 8: the chance talk (nominal 5) is on its last chance, the second check-in is due.
        const save = world(8)
        for (const b of ["sponsors", "agent", "streamer", "fanClub", "scrimPartner"]) save.acknowledgedEventIds.push(`once:fm:${b}|dropped`)
        save.acknowledgedEventIds.push("once:fm:board1|w=4|d=patience", "once:fm:board1=patience", "once:fm:board1:done")
        save.eventsLog.push({ id: "job_offer_8", type: "JOB_OFFER", week: 8, acknowledged: false, data: {}, choices: [{ id: "stay", text: "x", effects: {} }] } as never)
        expect(processFirstMonth(save).raised).toBe("chance")
        // Week 9, quiet: the check-in takes it, one week late.
        save.eventsLog.forEach(e => { e.selectedChoiceId = e.choices![0].id })
        save.currentWeek = 9
        expect(processFirstMonth(save).raised).toBe("board2")
    })

    test("the second board check-in keeps its week next to other decisions (a press conference, a losing run), like the first (SMOKE-07)", () => {
        const save = world(8)
        for (const b of ["sponsors", "agent", "chance", "streamer", "fanClub", "scrimPartner"]) save.acknowledgedEventIds.push(`once:fm:${b}|dropped`)
        save.acknowledgedEventIds.push("once:fm:board1|w=4|d=patience", "once:fm:board1=budget", "once:fm:board1:done")
        save.eventsLog.push(
            { id: "streak_loss_8", type: "loss_streak", week: 8, acknowledged: false, data: {}, choices: [{ id: "shakeup", text: "x", effects: { morale: -2 } }] } as never,
            { id: "press_league_r7_8", type: "PRESS", week: 8, acknowledged: false, data: {}, choices: [{ id: "no_one", text: "x", effects: {} }] } as never,
        )
        expect(processFirstMonth(save).raised).toBe("board2")
        expect(String(eventOf(save, "board2")!.data.message)).toContain("Last time the board found you $10,000")
    })

    test("two beats on their last chance in one week both arrive: none is dropped", () => {
        // Week 8: the chance talk (nominal 5) and the streamer (nominal 5 here, by hand) are both on their last chance.
        const save = world(8)
        for (const b of ["sponsors", "agent", "fanClub", "scrimPartner", "board2"]) save.acknowledgedEventIds.push(`once:fm:${b}|dropped`)
        save.acknowledgedEventIds.push("once:fm:board1|w=4|d=patience", "once:fm:board1=patience", "once:fm:board1:done")
        const at = beatSchedule(save).streamer
        save.currentWeek = Math.max(at, 5) + T.MAX_DRIFT_WEEKS
        if (at !== 5) save.acknowledgedEventIds.push("once:fm:chance|dropped")
        processFirstMonth(save)
        expect(firstMonthLog(save).filter(x => x.dropped).map(x => x.beat)).not.toContain("streamer")
        expect(eventOf(save, "streamer")).toBeDefined()
    })

    test("a beat that does not fit the club is dropped and the next one takes the week", () => {
        // Week 3: the sponsors (nominal 2, slipped a week) go first, but no offer can be signed.
        const save = world(3)
        save.sponsorOffers = [offer("o4", "Elite Co", "ELITE", 9000)]
        expect(processFirstMonth(save).raised).toBe("agent")
        expect(firstMonthLog(save).find(x => x.beat === "sponsors")).toMatchObject({ dropped: true })
    })
})

describe("the beats", () => {
    test("the agent call names the best player and the region's top club, with a stated default", () => {
        const save = world(3)
        save.acknowledgedEventIds.push("once:fm:sponsors|dropped")
        processFirstMonth(save)
        const e = eventOf(save, "agent")!
        expect(e.type).toBe("FIRST_MONTH")
        expect((e.data as { playerId: string }).playerId).toBe("star")
        expect(String(e.data.message)).toContain("Spiryt (world #5)")
        expect(e.data.titleRef).toBeDefined()
        expect(e.data.messageRef).toBeDefined()
        expect(e.choices!.map(c => c.id)).toEqual(["reassure", "raise", "listen"])
        expect(e.choices!.every(c => (c as { ref?: unknown }).ref)).toBe(true)
        expect(e.data.deadlineWeek).toBe(3 + T.DECISION_WINDOW)
        expect(String(e.data.ifUnanswered)).toBe("If you don't answer by week 4, the club lets star listen to Spiryt.")
        expect(decisionRuleFor(e)).toMatchObject({ family: "story:fm:agent", defaultChoiceId: "listen" })
        // The inbox: the agent sends it, the effects show under each answer.
        expect(getEventSender(e, ctx)).toBe("star's agent")
        expect(getEventSubject(e, ctx)).toBe("star's agent wants a word")
        expect(getEventBody(e, ctx)).toContain("If you don't answer by week 4")
        expect(describeChoice(e, e.choices![0] as never, 0).chips.map(c => c.label)).toEqual(["+4 morale", "+4 loyalty", "He judges the league table in 4 weeks"])
        expect(describeChoice(e, e.choices![2] as never, 0).chips.map(c => c.label)).toEqual(["+6 morale", "-6 loyalty", "Spiryt decide within weeks"])
    })

    test("two sponsors from the week's real offers: only signable ones, one slot, the answer signs it", () => {
        const save = world(2)
        save.acknowledgedEventIds.push("once:fm:agent|dropped")
        processFirstMonth(save)
        const e = eventOf(save, "sponsors")!
        expect(e.choices!.map(c => c.id)).toEqual(["signA", "signB", "wait"])
        expect(String(e.data.message)).toContain("PrizeStrike Esports and DHX Esports")
        expect(String(e.data.message)).toContain("betting brand")
        expect(String(e.data.message)).toContain("one or the other")
        expect(String(e.data.message)).not.toContain("Locked Global")
        expect((e.data as { link?: { href: string } }).link?.href).toBe("/sponsorships")
        expect(getEventSender(e, ctx)).toBe("Commercial team")
        const chips = describeChoice(e, e.choices![1] as never, 0).chips.map(c => c.label)
        expect(chips[0]).toMatch(/^\+\$[\d,]+\/wk for 24 wks$/)
        expect(chips).toContain("+500 fans/wk")
        // The offers refresh the next week; the answer still signs the offer it named.
        save.currentWeek = 3
        save.sponsorOffers = [offer("n1", "Other", "STANDARD", 1000)]
        expect(answer(save, e, "signB")).toBe(true)
        expect(team(save).sponsors!.map(s => s.name)).toEqual(["DHX Esports"])
        expect(team(save).sponsors![0].signedWeek).toBe(3)
        // One standard deal: the other can no longer be signed.
        expect(sponsorSignBlock(team(save), e.choices![0].effects!.sponsor as SponsorSaveData, 3)).toBe("tierTaken")
    })

    test("a single signable offer gives sign or wait; a club that already signed one gets no meeting", () => {
        const save = world(2)
        save.acknowledgedEventIds.push("once:fm:agent|dropped")
        save.sponsorOffers = [offer("o2", "DHX Esports", "STANDARD", 1400)]
        processFirstMonth(save)
        expect(eventOf(save, "sponsors")!.choices!.map(c => c.id)).toEqual(["signA", "wait"])

        const signed = world(2)
        signed.acknowledgedEventIds.push("once:fm:agent|dropped")
        team(signed).sponsors = [{ ...offer("x", "Cybase", "STANDARD", 2700), signedWeek: 1 }]
        processFirstMonth(signed)
        expect(eventOf(signed, "sponsors")).toBeUndefined()
        expect(firstMonthLog(signed).find(x => x.beat === "sponsors")).toMatchObject({ dropped: true })
    })

    test("sponsor rules: Premium only inside the top 30, no Elite, slots, brand, cooldown", () => {
        const t = team(world())
        expect(sponsorSignBlock(t, offer("a", "A", "PREMIUM", 1), 1)).toBe("rank")
        expect(sponsorSignBlock({ ...t, worldRanking: 20 }, offer("a", "A", "PREMIUM", 1), 1)).toBeNull()
        expect(sponsorSignBlock(t, offer("a", "A", "ELITE", 1), 1)).toBe("tier")
        expect(sponsorSignBlock({ ...t, sponsorCooldowns: { A: 5 } }, offer("a", "A", "STANDARD", 1), 3)).toBe("cooldown")
        expect(sponsorSignBlock({ ...t, sponsors: [offer("s1", "A", "PREMIUM", 1)] }, offer("a", "A", "STANDARD", 1), 3)).toBe("signed")
        expect(sponsorSignBlock({ ...t, sponsors: [offer("s1", "X", "PREMIUM", 1), offer("s2", "Y", "ELITE", 1), offer("s3", "Z", "BASIC" as never, 1)] }, offer("a", "A", "STANDARD", 1), 3)).toBe("slots")
        expect(sponsorSignBlock(t, { ...offer("a", "A", "STANDARD", 1), remainingWeeks: 0 }, 3)).toBe("terms")
        const pool = [offer("a", "A", "STANDARD", 10)]
        expect(signSponsorOffer(t, pool[0], 2, pool)).toBe(true)
        expect(pool).toHaveLength(0)
        expect(signSponsorOffer(t, offer("b", "B", "STANDARD", 10), 2)).toBe(false)
    })

    test("a five-man squad: the weakest starter asks if his place is safe", () => {
        const save = world(5)
        save.acknowledgedEventIds.push("once:fm:agent|dropped", "once:fm:sponsors|dropped", "once:fm:board1|dropped")
        // Rounds 1 and 2 are played: the next league match is at home to UlyBet.
        for (const f of save.league!.current!.divisions[0].fixtures.slice(0, 2)) f.result = { winnerId: "us", homeMaps: 1, awayMaps: 0, homeRounds: 13, awayRounds: 7 }
        processFirstMonth(save)
        const e = eventOf(save, "chance")!
        expect((e.data as { playerId: string }).playerId).toBe("weak")
        expect(String(e.data.message)).toContain("against UlyBet")
        expect(e.choices!.map(c => c.id)).toEqual(["back", "earn", "replace"])
        answer(save, e, "replace")
        expect(P_(save, "weak")).toMatchObject({ morale: 52, loyalty: 52 })
    })

    test("the chance talk leaves out a player in an open story (SMOKE-02) and says nothing about the transfer list (SMOKE-04)", () => {
        const slump = (playerId: string) => ({ id: `SLUMP_us_${playerId}_4`, kind: "SLUMP", teamId: "us", managed: true, playerIds: [playerId], clubIds: [], beat: 1, startedWeek: 4, updatedWeek: 4, nextWeek: 6, state: "ACTIVE", facts: {}, log: [] })
        const save = world(5)
        save.acknowledgedEventIds.push("once:fm:agent|dropped", "once:fm:sponsors|dropped", "once:fm:board1|dropped")
        save.storylines = [slump("weak")] as never
        processFirstMonth(save)
        const e = eventOf(save, "chance")!
        // The next weakest starter asks instead.
        expect((e.data as { playerId: string }).playerId).toBe("p3")
        expect(String(e.data.message)).toContain("one of the lowest in your starting five")
        expect(String(e.data.message)).not.toMatch(/transfer list/i)

        // Both of the bottom two in a story: the talk waits a week (not dropped).
        const busy = world(5)
        busy.acknowledgedEventIds.push("once:fm:agent|dropped", "once:fm:sponsors|dropped", "once:fm:board1|dropped")
        busy.storylines = [slump("weak"), slump("p3")] as never
        expect(processFirstMonth(busy).raised).toBeUndefined()
        expect(firstMonthLog(busy).find(x => x.beat === "chance")).toBeUndefined()
        // A resolved story no longer counts.
        busy.storylines!.forEach(a => { a.state = "RESOLVED" })
        busy.currentWeek = 6
        expect(processFirstMonth(busy).raised).toBe("chance")
        expect((eventOf(busy, "chance")!.data as { playerId: string }).playerId).toBe("weak")
    })

    test("a bench player asks to start: the answer swaps him in for the weakest starter", () => {
        const save = world(5, { bench: true })
        save.acknowledgedEventIds.push("once:fm:agent|dropped", "once:fm:sponsors|dropped", "once:fm:board1|dropped")
        processFirstMonth(save)
        const e = eventOf(save, "chance")!
        expect((e.data as { playerId: string }).playerId).toBe("sub")
        expect(e.choices!.map(c => c.id)).toEqual(["start", "explain", "promise"])
        const chips = describeChoice(e, e.choices![0] as never, 0).chips.map(c => c.label)
        expect(chips).toEqual(["+8 morale", "-4 morale (weak)", "Starts in place of weak"])
        expect(answer(save, e, "start")).toBe(true)
        expect(team(save).rosterIds.slice(0, 5)).toContain("sub")
        expect(team(save).rosterIds[5]).toBe("weak")
        expect(P_(save, "sub").morale).toBe(68)
        expect(P_(save, "weak").morale).toBe(56)
        // Refused once he is no longer outside the five.
        expect(applyChoiceEffects(save, e, e.choices![0].effects as ChoiceEffects, { id: () => "x", description: "x" })).toBe(false)
    })

    test("the board check-in reads the objectives and the cash pace; the answers move confidence and money", () => {
        const save = world(4)
        save.acknowledgedEventIds.push("once:fm:agent|dropped", "once:fm:sponsors|dropped", "once:fm:chance|dropped")
        processFirstMonth(save)
        const e = eventOf(save, "board1")!
        const msg = String(e.data.message)
        expect(msg).toContain("avoid relegation from CIS Division 4 (7th or better)")
        expect(msg).toContain("4th against a target of 7th")
        expect(msg).toMatch(/Cash: \$130,000, [+-]\$[\d,]+ a week\. At this rate the season ends with -?\$[\d,]+/)
        expect(getEventSender(e, ctx)).toBe("Club board")
        const budget = team(save).budget
        expect(answer(save, e, "budget")).toBe(true)
        expect(team(save).budget).toBe(budget + T.BOARD.BUDGET_AMOUNT)
        expect(save.boardState!.confidence).toBe(60 + T.BOARD.BUDGET_BOARD)
        expect(save.boardState!.history![0].delta).toBe(T.BOARD.BUDGET_BOARD)
        // The second check-in remembers the first answer, and asking again costs more.
        save.acknowledgedEventIds.push("once:fm:streamer|dropped", "once:fm:fanClub|dropped", "once:fm:scrimPartner|dropped")
        for (let w = 5; w <= 8; w++) tick(save)
        const second = eventOf(save, "board2")!
        expect(second.week).toBe(8)
        expect(String(second.data.message)).toContain("Last time the board found you $10,000")
        expect(second.choices!.find(c => c.id === "budget")!.effects).toMatchObject({ board: T.BOARD.BUDGET_AGAIN_BOARD })
    })

    test("streamer, fan club and scrim partner carry their trade-offs", () => {
        const save = world(1, { saveId: "save_fm" })
        play(save, 9, (_b, e) => e.choices![0].id)
        const st = eventOf(save, "streamer")!
        expect(st.choices!.find(c => c.id === "stream")!.effects).toMatchObject(T.STREAMER.STREAM)
        const fan = eventOf(save, "fanClub")!
        expect(fan.choices!.find(c => c.id === "meet")!.effects).toMatchObject(T.FAN_CLUB.MEET)
        expect(getEventSender(fan, ctx)).toBe("Fan club")
        const sc = eventOf(save, "scrimPartner")!
        // The partner: a region club ranked near 158 / 3, outside the division.
        expect(String(sc.data.message)).toContain("Ynner Circle (world #51)")
        expect(getEventSender(sc, ctx)).toBe("Ynner Circle")
    })
})

describe("follow-ups remember the answer", () => {
    test("reassured, on track: he settles (+loyalty), stated in the message", () => {
        const save = world()
        play(save, 3 + T.AGENT.REASSURE_FOLLOW_UP_WEEKS, beat => (beat === "agent" ? "reassure" : null))
        const fu = fmFollowUps(save).find(e => e.id.startsWith("fm_agent_fu_"))!
        expect(fu.week).toBe(3 + T.AGENT.REASSURE_FOLLOW_UP_WEEKS)
        expect(String(fu.data.message)).toContain("2nd in the table")
        expect(String(fu.data.message)).toContain(`Effect: +${T.AGENT.SETTLED_LOYALTY} loyalty (star).`)
        expect(P_(save, "star").loyalty).toBe(60 + T.AGENT.REASSURE.loyalty + T.AGENT.SETTLED_LOYALTY)
        expect(fu.choices).toBeUndefined()
    })

    test("reassured, below the board's target: the agent calls again (-morale)", () => {
        const save = world()
        const division = save.league!.current!.divisions[0]
        division.teamIds.push(...["a", "b", "c", "d", "e", "f", "g"])
        division.standings = [...["a", "b", "c", "d", "e", "f", "g", "r1"].map(teamId => ({ teamId, played: 1, wins: 1, losses: 0, points: 3, mapDiff: 0, roundDiff: 0 })), { teamId: "us", played: 1, wins: 0, losses: 1, points: 0, mapDiff: 0, roundDiff: 0 }]
        play(save, 3 + T.AGENT.REASSURE_FOLLOW_UP_WEEKS, beat => (beat === "agent" ? "reassure" : null))
        const fu = fmFollowUps(save).find(e => e.id.startsWith("fm_agent_fu_"))!
        expect(String(fu.data.message)).toContain("only 9th in the table")
        expect(P_(save, "star").morale).toBe(60 + T.AGENT.REASSURE.morale + T.AGENT.UNSETTLED_MORALE)
    })

    test("unanswered, the agent lets him listen (the stated default), and the bigger club passes later", () => {
        const save = world()
        play(save, 3 + T.AGENT.LISTEN_FOLLOW_UP_WEEKS + 1, () => null)
        const e = eventOf(save, "agent")!
        expect(e.selectedChoiceId).toBe("listen")
        expect(firstMonthLog(save).find(x => x.beat === "agent")).toMatchObject({ answer: "listen", done: true })
        const fu = fmFollowUps(save).find(e => e.id.startsWith("fm_agent_fu_"))!
        expect(String(fu.data.title)).toBe("Spiryt pass on star")
        expect(P_(save, "star").loyalty).toBe(60 + T.AGENT.LISTEN.loyalty + T.AGENT.LISTEN_BACK.loyalty)
    })

    test("a promised raise comes back as its own decision; refusing breaks your word", () => {
        const save = world()
        play(save, 3 + T.AGENT.RAISE_FOLLOW_UP_WEEKS, beat => (beat === "agent" ? "raise" : null))
        const raise = eventOf(save, "agentRaise")!
        expect(raise.week).toBe(3 + T.AGENT.RAISE_FOLLOW_UP_WEEKS)
        const pay = raise.choices!.find(c => c.id === "pay")!
        expect(pay.effects).toMatchObject({ renew: { salary: 2270, weeks: T.AGENT.RAISE_WEEKS, current: 1890 } })
        expect(String(raise.data.message)).toContain(`${T.AGENT.RAISE_FOLLOW_UP_WEEKS} weeks ago you promised star a raise`)
        const before = { ...P_(save, "star") }
        answer(save, raise, "refuse")
        expect(P_(save, "star").loyalty).toBe(before.loyalty + T.AGENT.BROKEN.loyalty)
        expect(P_(save, "star").morale).toBe(before.morale + T.AGENT.BROKEN.morale)
    })

    test("paying the raise renews the deal at the stated wage", () => {
        const save = world()
        play(save, 3 + T.AGENT.RAISE_FOLLOW_UP_WEEKS, beat => (beat === "agent" ? "raise" : beat === "agentRaise" ? "pay" : null))
        const c = save.contracts.find(x => x.playerId === "star")!
        expect(c.salaryPerWeek).toBe(2270)
        expect(c.endWeek).toBe(120 + T.AGENT.RAISE_WEEKS)
    })

    test("sponsor signed: the brand's first report brings fans; waited: the offers moved on", () => {
        const signed = world(2)
        signed.acknowledgedEventIds.push("once:fm:agent|dropped")
        play(signed, 2 + T.SPONSORS.FOLLOW_UP_WEEKS, beat => (beat === "sponsors" ? "signA" : null))
        const report = fmFollowUps(signed).find(e => e.id.startsWith("fm_sponsors_fu_"))!
        expect(String(report.data.title)).toBe("First report from PrizeStrike Esports")
        expect(String(report.data.message)).toContain(`+${T.SPONSORS.REPORT_FANS} fans`)

        const waited = world(2)
        waited.acknowledgedEventIds.push("once:fm:agent|dropped")
        play(waited, 2 + T.SPONSORS.FOLLOW_UP_WEEKS, beat => (beat === "sponsors" ? "wait" : null))
        const moved = fmFollowUps(waited).find(e => e.id.startsWith("fm_sponsors_fu_"))!
        expect(String(moved.data.message)).toContain("Sponsors page")
        expect((moved.data as { link?: { href: string } }).link?.href).toBe("/sponsorships")
    })

    test("the chance follow-up reads his form: backed and good, pushed and poor", () => {
        const good = world(5)
        good.acknowledgedEventIds.push("once:fm:agent|dropped", "once:fm:sponsors|dropped", "once:fm:board1|dropped")
        play(good, 4 + T.CHANCE.FOLLOW_UP_WEEKS, beat => (beat === "chance" ? "back" : null))
        P_(good, "weak").formWindow = { clubId: "us", ratings: [1.1, 1.2, 1.15] }
        tick(good)
        const fu = fmFollowUps(good).find(e => e.id.startsWith("fm_chance_fu_"))!
        expect(fu.week).toBe(5 + T.CHANCE.FOLLOW_UP_WEEKS)
        expect(String(fu.data.message)).toContain("1.15 rating over his last 3 maps")
        expect(P_(good, "weak").loyalty).toBe(60 + T.CHANCE.BACK.loyalty + T.CHANCE.BACKED_GOOD.loyalty!)

        const poor = world(5)
        poor.acknowledgedEventIds.push("once:fm:agent|dropped", "once:fm:sponsors|dropped", "once:fm:board1|dropped")
        play(poor, 4 + T.CHANCE.FOLLOW_UP_WEEKS, beat => (beat === "chance" ? "earn" : null))
        P_(poor, "weak").formWindow = { clubId: "us", ratings: [0.7, 0.8, 0.75] }
        tick(poor)
        expect(P_(poor, "weak").morale).toBe(60 + T.CHANCE.EARN.morale + T.CHANCE.PUSHED_POOR.morale)
    })

    test("a promise of results is checked against the league objective", () => {
        const save = world(4)
        save.acknowledgedEventIds.push("once:fm:agent|dropped", "once:fm:sponsors|dropped", "once:fm:chance|dropped", "once:fm:streamer|dropped", "once:fm:fanClub|dropped", "once:fm:scrimPartner|dropped", "once:fm:board2|dropped")
        // Kept: 4th against a target of 7th at the check.
        play(save, 4 + T.BOARD.PROMISE_CHECK_WEEKS, beat => (beat === "board1" ? "promise" : null))
        expect(fmFollowUps(save)).toHaveLength(1)
        expect(fmFollowUps(save)[0].week).toBe(4 + T.BOARD.PROMISE_CHECK_WEEKS)
        expect(save.boardState!.confidence).toBe(60 + T.BOARD.PROMISE_BOARD + T.BOARD.PROMISE_KEPT_BOARD)

        // Broken: the table slipped below the target before the check.

        const broken = world(4)
        broken.acknowledgedEventIds.push("once:fm:agent|dropped", "once:fm:sponsors|dropped", "once:fm:chance|dropped", "once:fm:streamer|dropped", "once:fm:fanClub|dropped", "once:fm:scrimPartner|dropped", "once:fm:board2|dropped")
        play(broken, 7, beat => (beat === "board1" ? "promise" : null))
        Object.assign(broken.boardState!.objectives![0], { current: 9, status: "AT_RISK" })
        tick(broken)
        const fu = fmFollowUps(broken)[0]
        expect(String(fu.data.message)).toContain("9th against a target of 7th")
        expect(broken.boardState!.confidence).toBe(60 + T.BOARD.PROMISE_BOARD + T.BOARD.PROMISE_BROKEN_BOARD)
    })

    test("streamed scrims and a loss: the opponent watched (-morale, squad)", () => {
        const at = beatSchedule(world()).streamer
        const save = world(at)
        for (const b of ["agent", "sponsors", "chance", "board1", "fanClub", "scrimPartner", "board2"]) save.acknowledgedEventIds.push(`once:fm:${b}|dropped`)
        play(save, at, beat => (beat === "streamer" ? "stream" : null))
        expect(eventOf(save, "streamer")!.week).toBe(at)
        match(save, at + 1, false, false, "r2")
        tick(save)
        const fu = fmFollowUps(save)[0]
        expect(String(fu.data.message)).toContain("UlyBet won 1–0")
        expect(P_(save, "p1").morale).toBe(60 + T.STREAMER.LEAK_MORALE)
    })

    test("a single map is told by its rounds, with an en dash (MODES-05); the weekly report cause carries its key (MODES-02)", () => {
        const at = beatSchedule(world()).streamer
        const save = world(at)
        for (const b of ["agent", "sponsors", "chance", "board1", "fanClub", "scrimPartner", "board2"]) save.acknowledgedEventIds.push(`once:fm:${b}|dropped`)
        play(save, at, beat => (beat === "streamer" ? "stream" : null))
        save.completedMatches.push({
            id: "bo1", week: at + 1, day: 1, tournamentId: "league_s1_p1", homeTeamId: "us", awayTeamId: "r2",
            result: { winnerId: "r2", homeScore: 0, awayScore: 1, maps: [{ map: "Mirage", finalScore: { team1: 2, team2: 13 } }] },
        } as never)
        save.currentWeek++
        const r = processFirstMonth(save)
        const fu = fmFollowUps(save)[0]
        expect(String(fu.data.message)).toContain("UlyBet won 13–2")
        const cause = firstMonthCause(r)
        expect(cause).toEqual({ type: "event", label: "The stream was watched", ref: { key: "fm.st.fu.leak.t" } })
        expect(firstMonthCause({ followUps: [], applied: [], appliedRefs: [] })).toEqual({ type: "event", label: "Storylines" })
    })

    test("a fan club you ignored goes quiet after a home loss; one you met is loud after a home win", () => {
        for (const [choice, won, fans] of [["ignore", false, T.FAN_CLUB.IGNORED_LOSS.fans], ["meet", true, T.FAN_CLUB.MEET.fans + T.FAN_CLUB.MET_WIN.fans]] as const) {
            const at = beatSchedule(world()).fanClub
            const save = world(at)
            for (const b of ["agent", "sponsors", "chance", "board1", "streamer", "scrimPartner", "board2"]) save.acknowledgedEventIds.push(`once:fm:${b}|dropped`)
            const followers = team(save).followers!
            play(save, at, beat => (beat === "fanClub" ? choice : null))
            const division = save.league!.current!.divisions[0]
            // The next home league match after the fan club formed.
            const home = division.fixtures.find(f => f.home === "us" && f.week >= at)!
            Object.assign(home, { result: { winnerId: won ? "us" : home.away, homeMaps: 0, awayMaps: 0, homeRounds: 0, awayRounds: 0 } })
            tick(save)
            const fu = fmFollowUps(save)[0]
            expect(String(fu.data.message)).toContain(team(save, home.away).name)
            expect(team(save).followers).toBe(followers + fans)
        }
    })

    test("accepted scrims and then a loss: they read your setups", () => {
        const at = beatSchedule(world()).scrimPartner
        const save = world(at)
        for (const b of ["agent", "sponsors", "chance", "board1", "streamer", "fanClub", "board2"]) save.acknowledgedEventIds.push(`once:fm:${b}|dropped`)
        play(save, at, beat => (beat === "scrimPartner" ? "accept" : null))
        const chemistry = team(save).chemistry
        match(save, at + 1, true)
        match(save, at + 2, false, true, "r2")
        tick(save); tick(save); tick(save)
        const fu = fmFollowUps(save)[0]
        expect(String(fu.data.title)).toBe("Ynner Circle read your setups")
        expect(team(save).chemistry).toBe(chemistry + T.SCRIM_PARTNER.READ_SETUPS.chemistry)
    })

    test("one follow-up a week at most", () => {
        const save = world()
        play(save, 12, (_b, e) => e.choices![0].id)
        const weeks = fmFollowUps(save).map(e => e.week)
        expect(new Set(weeks).size).toBe(weeks.length)
    })
})

describe("the fan club and the fan meetup (SMOKE-03)", () => {
    test("no fan meetup near the fan-club beat; once it formed, the meetup comes from it by name", () => {
        const save = world(1)
        const at = beatSchedule(save).fanClub
        const gap = FIRST_HOURS_SCHEDULE.FAN_CLUB_GAP_WEEKS
        for (const [w, near] of [[at - gap - 1, false], [at - gap, true], [at, true], [at + gap, true], [at + gap + 1, false]] as const) {
            save.currentWeek = w
            expect(fanClubNear(save)).toBe(near)
        }
        expect(fanClubOf(save)).toBeNull()
        expect(fanMeetText(save, "WETERMELON", fanClubOf(save)).message).not.toMatch(/fan club/i)
        // It slipped to a later week: the window moves with it.
        save.acknowledgedEventIds.push(`once:fm:fanClub|w=${at + 2}|d=ignore|n=2`)
        save.currentWeek = at + 2 + gap
        expect(fanClubNear(save)).toBe(true)
        save.currentWeek = at + 3 + gap
        expect(fanClubNear(save)).toBe(false)
        const text = fanMeetText(save, "WETERMELON", fanClubOf(save))
        expect(text.title).toBe("Eco Round Crew ask for an evening")
        expect(text.message).toContain("Eco Round Crew, the WETERMELON fan club")
        // Dropped, or another mode: no window.
        const dropped = world(at)
        dropped.acknowledgedEventIds.push("once:fm:fanClub|dropped")
        expect(fanClubNear(dropped)).toBe(false)
        const cup = world(at)
        cup.draftCup = {} as never
        expect(fanClubNear(cup)).toBe(false)
    })

    test("none of the fan meetup texts claims a fan club before it exists", () => {
        const save = world(1)
        for (let i = 0; i < 4; i++) {
            const text = fanMeetText(save, "WETERMELON")
            expect(`${text.title} ${text.message}`).not.toMatch(/fan club/i)
            save.eventsLog.push({ id: `fan_meet_${i}`, type: "FAN", week: i, acknowledged: true, data: {} } as never)
        }
    })
})

describe("once only: compaction and save → load", () => {
    test("a trimmed events log and a save → load never bring a beat or follow-up back", () => {
        const save = world()
        play(save, 7, (_b, e) => e.choices![0].id)
        const before = firstMonthLog(save)
        const raised = fmDecisions(save).map(e => e.id)
        expect(raised.length).toBeGreaterThanOrEqual(5)

        // The compactor keeps the once:fm: record even when every event is gone.
        save.eventsLog = []
        compactPersistentState(save)
        expect(save.acknowledgedEventIds.filter(id => id.startsWith("once:fm:")).length).toBeGreaterThan(before.length)

        // Save → load (the store's snapshot builder, JSON, the migration ladder).
        const loaded = runMigrationLadder(JSON.parse(JSON.stringify(buildSaveSnapshot(save as unknown as SaveSnapshotState)))) as GameSave
        expect(firstMonthLog(loaded)).toEqual(before)

        // Re-running the same week and the next ones raises none of the old beats again.
        processFirstMonth(loaded)
        for (let w = 0; w < 3; w++) tick(loaded)
        const again = loaded.eventsLog.filter(e => e.id.startsWith("fm_") && !e.id.includes("_fu_")).map(e => e.id)
        for (const id of again) expect(raised).not.toContain(id)
        const beatsAgain = again.map(id => id.replace(/_\d+$/, ""))
        expect(new Set(beatsAgain).size).toBe(beatsAgain.length)
    })

    test("a decision that vanished from the log before it was answered counts as its default", () => {
        const save = world(3)
        save.acknowledgedEventIds.push("once:fm:sponsors|dropped")
        processFirstMonth(save)
        save.eventsLog = []
        tick(save)
        expect(firstMonthLog(save).find(x => x.beat === "agent")).toMatchObject({ answer: "listen" })
    })

    test("the decision event id is stable per beat and week", () => {
        expect(beatEventId("agent", 1)).toBe("fm_agent_1")
    })
})

describe("text", () => {
    test("every stored line resolves to English with no missing keys or placeholders", () => {
        const save = world(1, { bench: true })
        play(save, 12, (_b, e) => e.choices![e.choices!.length - 1].id)
        const all = save.eventsLog.filter(e => e.id.startsWith("fm_"))
        expect(all.length).toBeGreaterThan(8)
        for (const e of all) {
            for (const v of [en(e.data.titleRef), en(e.data.messageRef), ...(e.choices ?? []).map(c => en((c as { ref?: unknown }).ref))]) {
                expect(v).not.toMatch(/\{\{|fm\.|ib\.|sl\./)
                expect(v).not.toContain("!")
            }
        }
    })
})
