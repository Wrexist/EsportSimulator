/**
 * First hours (2026-11-29, PROPOSAL item 4, builder "earlier"): existing
 * content reaches a small new club inside the first 14 weeks.
 *
 *  a) Media interviews and equipment deals below the old reputation gates,
 *     with small-club wording, at a chance that scales with reputation.
 *  b) One short opening deal, so the contract standoff can open early.
 *  c) A legend mentorship pity timer (weeks 6-12 of the first season).
 *
 * None of it draws from the week tick's RNG: the RNG state after the step is
 * the same as without the new content.
 */

import type { GameSave, PersonalityArchetype, PlayerSaveData, TeamSaveData } from "@/engine/save-types"
import { CURRENT_SAVE_VERSION } from "@/engine/save-types"
import { SeededRNG } from "@/engine/rng"
import { EventsManager } from "@/engine/events-manager"
import { LegendEventsManager } from "@/engine/legend-events-manager"
import { FIRST_HOURS_EARLIER as T, FIRST_HOURS_SCHEDULE, STORY_TUNING as S } from "@/lib/balance-tuning"
import {
    LEGEND_MENTOR_ONCE, SHORT_DEAL_ONCE_PREFIX, earlyRoll, hadLegendMentorship, lastLegendMentorshipWeek, legendPityDue, legendPityWeek,
    restoreOpeningContract, shortenOpeningContract, smallClubChance, smallClubEquipmentDeal, smallClubInterview,
} from "@/engine/content/early-content"
import { ARC_DEFINITIONS } from "@/engine/storylines"
import { buildContext } from "@/engine/storylines/common"
import { compactPersistentState } from "@/engine/processors/save-compactor"
import { tRefEn } from "@/lib/i18n"
import { startProCareer } from "@/engine/pro-career"
import { applyChoiceEffects, type ChoiceEffects } from "@/engine/event-choice"

// ---------------------------------------------------------------- fixtures

function player(id: string, archetype: PersonalityArchetype, skill: number): PlayerSaveData {
    return {
        id, name: id, nickname: id, age: 24, nationality: "Sweden", portraitPath: "", role: "RIFLER", tier: "PRO",
        energy: 100, maxEnergy: 100, skill, awp: skill - 10, rifle: skill, pistol: skill, grenades: skill - 5, creativity: 50,
        clutch: 50, tactic: 55, leader: 50, teamwork: 60, morale: 60, amicability: 70, productivity: 60,
        stressResistance: 60, loyalty: 60, reaction: skill, eyesight: skill, health: 90, strength: 60, endurance: 60,
        form: 60, fatigue: 20, potential: 75, matchesPlayed: 0, roundsPlayed: 0, avgRating: 1.02, clutchSuccessRate: 0,
        level: 1, xp: 0, xpToNextLevel: 1000, talentPoints: 0, unlockedTalentIds: [], traits: [], mapsPlayed: 0,
        availableSkillPoints: 0, personality: { archetype },
    } as unknown as PlayerSaveData
}

function club(id: string, rosterIds: string[], reputation: number): TeamSaveData {
    return {
        id, name: id.toUpperCase(), shortName: id, tier: "SEMI_PRO", rosterIds, staffIds: [], reputation, fanbase: 1000, followers: 20_000,
        chemistry: 60, facilitiesLevel: 1, trainingSlotsUsed: 0, maxTrainingSlots: 10, budget: 500_000, elo: 1400, leagueTier: "C_TIER",
        worldRanking: 158, trophies: [], facilities: [], sponsors: [], rivalries: [], recentForm: [], region: "CIS",
    } as unknown as TeamSaveData
}

const IDS = ["p0", "p1", "p2", "p3", "p4", "p5"]

function world(opts: { week?: number; rep?: number; saveId?: string; archetypes?: Partial<Record<string, PersonalityArchetype>> } = {}): GameSave {
    const { week = 1, rep = 39, saveId = "save_fh_1", archetypes = {} } = opts
    const players = IDS.map((id, i) => player(id, archetypes[id] ?? "QUIET", 75 - i * 5))
    return {
        saveVersion: CURRENT_SAVE_VERSION, saveId, saveName: "t", createdAt: "", updatedAt: "", currentWeek: week, currentDay: 0,
        timeMode: "WEEKLY", gameStartDate: "2025-01-01T00:00:00.000Z", playerTeamId: "us",
        managerDetails: { name: "Alex", level: 1, xp: 0, reputation: 0, careerWins: 0, careerLosses: 0, championships: 0, tenureStartWeek: 1 },
        teams: [club("us", [...IDS], rep), club("them", [], 60)],
        players,
        contracts: IDS.map((pid, i) => ({ playerId: pid, teamId: "us", salaryPerWeek: 1000 + i * 100, startWeek: 1, endWeek: 100 + i * 10, buyout: 50_000 + i })),
        tournaments: [], staff: [], scheduledMatches: [], completedMatches: [], scheduledActivities: [], marketStaff: [],
        financeLedger: [], hallOfFame: [], eventsLog: [], newsFeed: [], acknowledgedEventIds: [], lastRngSeed: 1,
        legendaryPlayers: [], weekTickState: null, scoutedPlayers: [], circuitPoints: [], tournamentQualifications: [],
        transferHistory: [], academyPlayers: [],
    } as unknown as GameSave
}

const team = (save: GameSave) => save.teams.find(t => t.id === "us")!
const contract = (save: GameSave, id: string) => save.contracts.find(c => c.playerId === id)!
/** The RNG's position after a call (its next value). */
const nextOf = (rng: SeededRNG) => rng.next()

// ---------------------------------------------------------------- a) interviews and equipment deals

describe("a) interviews and equipment deals for a small club", () => {
    test("the chance scales from 0 at the floor to the old chance at the old gate", () => {
        expect(smallClubChance(T.SMALL_CLUB_MIN_REP, T.INTERVIEW_FULL_REP, T.INTERVIEW_CHANCE)).toBe(0)
        expect(smallClubChance(10, T.INTERVIEW_FULL_REP, T.INTERVIEW_CHANCE)).toBe(0)
        expect(smallClubChance(NaN, T.INTERVIEW_FULL_REP, T.INTERVIEW_CHANCE)).toBe(0)
        expect(smallClubChance(T.INTERVIEW_FULL_REP, T.INTERVIEW_FULL_REP, T.INTERVIEW_CHANCE)).toBeCloseTo(T.INTERVIEW_CHANCE)
        expect(smallClubChance(39, T.INTERVIEW_FULL_REP, T.INTERVIEW_CHANCE)).toBeCloseTo(0.0448, 4)
        expect(smallClubChance(39, T.EQUIPMENT_FULL_REP, T.EQUIPMENT_CHANCE)).toBeCloseTo(0.028, 4)
    })

    test("a rep-39 club sees about one interview or equipment offer in 14 weeks (2,000 careers)", () => {
        let offers = 0, withOne = 0
        const careers = 2000
        for (let c = 0; c < careers; c++) {
            let mine = 0
            for (let week = 1; week <= 14; week++) {
                const save = world({ week, saveId: `save_${c}` })
                EventsManager.generateModernEvents(save, new SeededRNG(1000 + week))
                mine += save.eventsLog.filter(e => e.id.startsWith("media_interview_") || e.id.startsWith("equipment_deal_")).length
            }
            offers += mine
            if (mine > 0) withOne++
        }
        expect(offers / careers).toBeGreaterThan(0.8)
        expect(offers / careers).toBeLessThan(1.25)
        expect(withOne / careers).toBeGreaterThan(0.55)
    })

    test("the small path never draws from the tick RNG (same RNG position as a rep-20 club)", () => {
        let fired = 0
        for (let week = 1; week <= 300; week++) {
            const small = world({ week, rep: 39 }), none = world({ week, rep: 20 })
            const a = new SeededRNG(week * 31), b = new SeededRNG(week * 31)
            EventsManager.generateModernEvents(small, a)
            EventsManager.generateModernEvents(none, b)
            fired += small.eventsLog.filter(e => e.id.startsWith("media_interview_") || e.id.startsWith("equipment_deal_")).length
            expect(nextOf(a)).toBe(nextOf(b))
        }
        expect(fired).toBeGreaterThan(0)
    })

    test("above the old gates the old seeded roll runs as before (rep 80: no small wording)", () => {
        let small = 0, big = 0
        for (let seed = 1; seed < 400; seed++) {
            const save = world({ week: 5, rep: 80 })
            EventsManager.generateModernEvents(save, new SeededRNG(seed))
            for (const e of save.eventsLog) {
                if (!e.id.startsWith("media_interview_") && !e.id.startsWith("equipment_deal_")) continue
                if ((e.data as { smallClub?: boolean }).smallClub) small++
                else big++
            }
        }
        expect(small).toBe(0)
        expect(big).toBeGreaterThan(0)
    })

    test("a small show's interview: named outlet, small wording, stated cost", () => {
        const week = Array.from({ length: 400 }, (_, i) => i + 1).find(w => smallClubInterview(world({ week: w }), team(world({ week: w }))))!
        expect(week).toBeDefined()
        const save = world({ week })
        const event = smallClubInterview(save, team(save))!
        const data = event.data as { title: string; message: string; messageRef: { key: string }; outlet: string; journalist: string }
        expect(event.id).toBe(`media_interview_${week}`)
        expect(data.messageRef.key).toBe("rnd.interview.small.m")
        expect(data.title).toContain(data.outlet)
        expect(data.message).toContain(data.journalist)
        expect(data.message).not.toMatch(/\{\{|rnd\./)
        expect(data.message).not.toContain("!")
        expect(event.choices?.map(c => c.id)).toEqual(["accept", "decline"])
        expect(event.choices?.[0].effects).toEqual({ reputation: T.SMALL_INTERVIEW_REPUTATION, fans: T.SMALL_INTERVIEW_FANS, fatigue: T.SMALL_INTERVIEW_FATIGUE })
        // Same week, same save: the same request.
        expect(smallClubInterview(world({ week }), team(world({ week })))).toEqual(event)
    })

    test("accepting the small interview applies what the answer states", () => {
        const week = Array.from({ length: 400 }, (_, i) => i + 1).find(w => smallClubInterview(world({ week: w }), team(world({ week: w }))))!
        const save = world({ week })
        const event = smallClubInterview(save, team(save))!
        const before = { rep: team(save).reputation, fans: team(save).followers, fatigue: save.players[0].fatigue }
        expect(applyChoiceEffects(save, event, event.choices![0].effects as ChoiceEffects, { id: () => "l1", description: "x" })).toBe(true)
        expect(team(save).reputation).toBe(before.rep + T.SMALL_INTERVIEW_REPUTATION)
        expect(team(save).followers).toBe(before.fans + T.SMALL_INTERVIEW_FANS)
        expect(save.players[0].fatigue).toBe(before.fatigue + T.SMALL_INTERVIEW_FATIGUE)
    })

    test("a small brand's deal: small wording, discount in range, smaller costs", () => {
        const weeks = Array.from({ length: 2000 }, (_, i) => i + 1).filter(w => smallClubEquipmentDeal(world({ week: w }), team(world({ week: w }))))
        expect(weeks.length).toBeGreaterThan(0)
        for (const week of weeks) {
            const save = world({ week })
            const event = smallClubEquipmentDeal(save, team(save))!
            const data = event.data as { message: string; messageRef: { key: string }; discount: number; brand: string }
            expect(data.messageRef.key).toBe("rnd.gear.small.m")
            expect(data.message).toContain(data.brand)
            expect(data.message).toContain("US")
            expect(data.discount).toBeGreaterThanOrEqual(T.SMALL_GEAR_DISCOUNT_MIN)
            expect(data.discount).toBeLessThanOrEqual(T.SMALL_GEAR_DISCOUNT_MAX)
            expect(event.choices?.map(c => c.effects)).toEqual([
                { money: -T.SMALL_GEAR_COST, morale: T.SMALL_GEAR_MORALE },
                { money: -T.SMALL_GEAR_COUNTER_COST, morale: T.SMALL_GEAR_COUNTER_MORALE },
                {},
            ])
        }
    })

    test("rep 41-50: equipment stays on the old roll, interviews use the small path", () => {
        for (let week = 1; week <= 400; week++) {
            const save = world({ week, rep: 45 })
            expect(smallClubEquipmentDeal(save, team(save))).toBeNull()
        }
        expect(Array.from({ length: 400 }, (_, i) => i + 1).some(w => smallClubInterview(world({ week: w, rep: 45 }), team(world({ week: w, rep: 45 }))))).toBe(true)
    })

    test("never in a Draft Cup / Weekly Challenge run or a pro career", () => {
        for (let week = 1; week <= 400; week++) {
            const cup = world({ week }); cup.draftCup = { weekly: undefined } as never
            const pro = world({ week }); pro.proCareer = { playerId: "p0", startWeek: 1, clubs: [] } as never
            for (const save of [cup, pro]) {
                expect(smallClubInterview(save, team(save))).toBeNull()
                expect(smallClubEquipmentDeal(save, team(save))).toBeNull()
            }
        }
    })

    test("every new English key resolves", () => {
        for (const key of ["rnd.interview.small.m", "rnd.interview.small.frame0", "rnd.interview.small.frame1", "rnd.interview.small.frame2",
            "rnd.interview.small.topic0", "rnd.interview.small.topic1", "rnd.interview.small.topic2", "rnd.interview.small.topic3", "rnd.gear.small.m"]) {
            expect(tRefEn({ key, params: { framing: "x", journalist: "j", outlet: "o", topic: "t", club: "c", brand: "b", discount: 20 } })).not.toBe(key)
        }
    })
})

// ---------------------------------------------------------------- b) one short opening deal

describe("b) a short opening deal for the contract standoff", () => {
    const archetypes = { p1: "MERCENARY", p3: "AMBITIOUS" } as const

    test("the best Ambitious/Mercenary top-5 player gets a deal ending in weeks 21-31; wage and buyout unchanged", () => {
        const save = world({ archetypes })
        const before = { ...contract(save, "p1") }
        expect(shortenOpeningContract(save, "us")).toBe("p1")
        const after = contract(save, "p1")
        expect(after.endWeek).toBeGreaterThanOrEqual(1 + T.OPENING_SHORT_DEAL_MIN_WEEKS)
        expect(after.endWeek).toBeLessThanOrEqual(1 + T.OPENING_SHORT_DEAL_MAX_WEEKS)
        expect(after.salaryPerWeek).toBe(before.salaryPerWeek)
        expect(after.buyout).toBe(before.buyout)
        expect(after.startWeek).toBe(before.startWeek)
        // Only his deal moved.
        expect(contract(save, "p3").endWeek).toBe(130)
        expect(save.acknowledgedEventIds).toContain(`${SHORT_DEAL_ONCE_PREFIX}p1:${before.endWeek}`)
        // Once only.
        expect(shortenOpeningContract(save, "us")).toBeNull()
    })

    test("deterministic from the save id, and the length spreads over the window", () => {
        const end = (saveId: string) => { const s = world({ archetypes, saveId }); shortenOpeningContract(s, "us"); return contract(s, "p1").endWeek }
        expect(end("a")).toBe(end("a"))
        const ends = new Set(Array.from({ length: 200 }, (_, i) => end(`s${i}`)))
        expect(ends.size).toBeGreaterThan(6)
        for (const e of ends) expect(e - 1).toBeGreaterThanOrEqual(T.OPENING_SHORT_DEAL_MIN_WEEKS)
    })

    test("the standoff can open after its grace weeks and not before", () => {
        const save = world({ archetypes })
        shortenOpeningContract(save, "us")
        const end = contract(save, "p1").endWeek
        save.currentWeek = 4
        expect(ARC_DEFINITIONS.CONTRACT_STANDOFF.detect(buildContext(save))).toEqual([])
        save.currentWeek = 5
        expect(ARC_DEFINITIONS.CONTRACT_STANDOFF.detect(buildContext(save)).map(c => c.subject)).toEqual(["p1"])
        // Still open to start at week 16 (6+ weeks left).
        save.currentWeek = 16
        expect(end - 16).toBeGreaterThanOrEqual(S.STANDOFF_MIN_WEEKS)
        expect(ARC_DEFINITIONS.CONTRACT_STANDOFF.detect(buildContext(save)).map(c => c.subject)).toEqual(["p1"])
    })

    test("nothing when no top-5 player is Ambitious or Mercenary (p5 is sixth)", () => {
        const save = world({ archetypes: { p5: "MERCENARY" } })
        expect(shortenOpeningContract(save, "us")).toBeNull()
        expect(save.contracts.map(c => c.endWeek)).toEqual(world().contracts.map(c => c.endWeek))
    })

    test("nothing when such a deal already ends inside the window", () => {
        const save = world({ archetypes })
        contract(save, "p3").endWeek = 25
        expect(shortenOpeningContract(save, "us")).toBeNull()
        expect(contract(save, "p1").endWeek).toBe(110)
    })

    test("skips a player the club signed in the pre-season window", () => {
        const save = world({ archetypes })
        save.transferHistory = [{ playerId: "p1", toTeamId: "us", fromTeamId: "x", week: 1, type: "TRANSFER", fee: 0 }] as never
        expect(shortenOpeningContract(save, "us")).toBe("p3")
    })

    test("not in a Draft Cup run", () => {
        const save = world({ archetypes }); save.draftCup = {} as never
        expect(shortenOpeningContract(save, "us")).toBeNull()
    })

    test("the marker survives the save compactor", () => {
        const save = world({ archetypes })
        shortenOpeningContract(save, "us")
        compactPersistentState(save)
        expect(save.acknowledgedEventIds.some(id => id.startsWith(SHORT_DEAL_ONCE_PREFIX))).toBe(true)
        expect(JSON.parse(JSON.stringify(save)).acknowledgedEventIds).toEqual(save.acknowledgedEventIds)
    })

    test("a pro career started on the new career restores the original length", () => {
        const save = world({ archetypes })
        shortenOpeningContract(save, "us")
        restoreOpeningContract(save)
        expect(contract(save, "p1").endWeek).toBe(110)
        const started = world({ archetypes })
        shortenOpeningContract(started, "us")
        expect(startProCareer(started, { nickname: "Rook", role: "RIFLER" } as never)).not.toBeNull()
        expect(contract(started, "p1").endWeek).toBe(110)
        // Later in a career the deal is left alone.
        const later = world({ archetypes })
        shortenOpeningContract(later, "us")
        const short = contract(later, "p1").endWeek
        later.currentWeek = 10
        restoreOpeningContract(later)
        expect(contract(later, "p1").endWeek).toBe(short)
    })
})

// ---------------------------------------------------------------- c) legend mentorship pity timer

/** Seeds whose first draw misses the mentorship roll and whose second misses the coach roll. */
function missSeeds(count: number): number[] {
    const out: number[] = []
    for (let seed = 1; out.length < count; seed++) {
        const r = new SeededRNG(seed)
        if (r.next() > 0.1 && r.next() > 0.1) out.push(seed)
    }
    return out
}

describe("c) legend mentorship pity timer", () => {
    test("the pity week lies in the window and is deterministic", () => {
        const weeks = new Set<number>()
        for (let i = 0; i < 300; i++) {
            const w = legendPityWeek({ saveId: `s${i}`, currentWeek: 1 })
            expect(w).toBeGreaterThanOrEqual(T.LEGEND_PITY_FIRST_WEEK)
            expect(w).toBeLessThanOrEqual(T.LEGEND_PITY_LAST_WEEK)
            weeks.add(w)
        }
        expect(weeks.size).toBe(T.LEGEND_PITY_LAST_WEEK - T.LEGEND_PITY_FIRST_WEEK + 1)
        expect(legendPityWeek({ saveId: "a", currentWeek: 3 })).toBe(legendPityWeek({ saveId: "a", currentWeek: 9 }))
    })

    test("without a natural visit, exactly one comes in the pity week; the RNG position is unchanged", () => {
        const seeds = missSeeds(20)
        const save = world()
        const pity = legendPityWeek(save)
        for (let week = 1; week <= 20; week++) {
            save.currentWeek = week
            const a = new SeededRNG(seeds[week - 1]), b = new SeededRNG(seeds[week - 1])
            LegendEventsManager.processWeeklyLegendEvents(save, "us", a)
            // The same draws as a Draft Cup save (no pity there).
            const cup = world({ week }); cup.draftCup = {} as never
            LegendEventsManager.processWeeklyLegendEvents(cup, "us", b)
            expect(nextOf(a)).toBe(nextOf(b))
            expect(cup.eventsLog).toHaveLength(0)
        }
        const visits = save.eventsLog.filter(e => e.id.startsWith("legend_mentorship_"))
        expect(visits.map(e => e.week)).toEqual([pity])
        expect(save.acknowledgedEventIds).toContain(LEGEND_MENTOR_ONCE)
        const mentee = save.players.find(p => p.id === (visits[0].data as { playerId: string }).playerId)!
        expect(mentee.availableSkillPoints).toBe(1)
        expect(mentee.morale).toBe(75)
    })

    test("a natural visit before the window means no forced one", () => {
        const save = world()
        // Week 3: a seed whose first draw hits the mentorship roll.
        let hit = 1
        while (new SeededRNG(hit).next() >= 0.02) hit++
        save.currentWeek = 3
        LegendEventsManager.processWeeklyLegendEvents(save, "us", new SeededRNG(hit))
        expect(hadLegendMentorship(save)).toBe(true)
        const seeds = missSeeds(20)
        for (let week = 4; week <= 14; week++) {
            save.currentWeek = week
            LegendEventsManager.processWeeklyLegendEvents(save, "us", new SeededRNG(seeds[week]))
        }
        expect(save.eventsLog.filter(e => e.id.startsWith("legend_mentorship_"))).toHaveLength(1)
    })

    test("no natural visit within LEGEND_MENTOR_COOLDOWN_WEEKS of the pity one; the roll is still drawn (SMOKE-09)", () => {
        const save = world()
        const pity = legendPityWeek(save)
        save.currentWeek = pity
        LegendEventsManager.processWeeklyLegendEvents(save, "us", new SeededRNG(missSeeds(1)[0]))
        expect(lastLegendMentorshipWeek(save)).toBe(pity)
        let hit = 1
        while (new SeededRNG(hit).next() >= 0.02) hit++
        for (let week = pity + 1; week < pity + FIRST_HOURS_SCHEDULE.LEGEND_MENTOR_COOLDOWN_WEEKS; week++) {
            save.currentWeek = week
            const a = new SeededRNG(hit), b = new SeededRNG(hit)
            LegendEventsManager.processWeeklyLegendEvents(save, "us", a)
            // The same draws as a visit (the roll, the legend, the player, the coach roll).
            b.next(); b.next(); b.next(); b.next()
            expect(nextOf(a)).toBe(nextOf(b))
        }
        expect(save.eventsLog.filter(e => e.id.startsWith("legend_mentorship_")).map(e => e.week)).toEqual([pity])
        // After the cooldown a natural visit comes again; the record survives the compactor.
        save.eventsLog = []
        compactPersistentState(save)
        expect(lastLegendMentorshipWeek(save)).toBe(pity)
        save.currentWeek = pity + FIRST_HOURS_SCHEDULE.LEGEND_MENTOR_COOLDOWN_WEEKS
        LegendEventsManager.processWeeklyLegendEvents(save, "us", new SeededRNG(hit))
        expect(save.eventsLog.filter(e => e.id.startsWith("legend_mentorship_"))).toHaveLength(1)
        expect(save.acknowledgedEventIds.filter(id => id.startsWith("once:legend:mentor-week:"))).toEqual([`once:legend:mentor-week:${save.currentWeek}`])
        expect(String(save.eventsLog[0].data.message)).not.toContain("!")
    })

    test("remembered after the events log is trimmed (once id)", () => {
        const save = world()
        save.currentWeek = legendPityWeek(save)
        LegendEventsManager.processWeeklyLegendEvents(save, "us", new SeededRNG(missSeeds(1)[0]))
        expect(save.eventsLog).toHaveLength(1)
        save.eventsLog = []
        compactPersistentState(save)
        expect(legendPityDue(save)).toBe(false)
    })

    test("not after week 12, not in a pro career, not in a Draft Cup run", () => {
        const late = world({ week: T.LEGEND_PITY_LAST_WEEK + 1 })
        expect(legendPityDue(late)).toBe(false)
        const pro = world(); pro.currentWeek = legendPityWeek(pro); pro.proCareer = { playerId: "p0", startWeek: 1, clubs: [] } as never
        expect(legendPityDue(pro)).toBe(false)
        const cup = world(); cup.currentWeek = legendPityWeek(cup); cup.draftCup = {} as never
        expect(legendPityDue(cup)).toBe(false)
        const due = world(); due.currentWeek = legendPityWeek(due)
        expect(legendPityDue(due)).toBe(true)
    })

    test("the hashed roll depends on the save, label and week only", () => {
        const s = { saveId: "x", currentWeek: 4 }
        expect(earlyRoll(s, "a")).toBe(earlyRoll({ saveId: "x", currentWeek: 4 }, "a"))
        expect(earlyRoll(s, "a")).not.toBe(earlyRoll(s, "b"))
        expect(earlyRoll(s, "a")).not.toBe(earlyRoll({ saveId: "x", currentWeek: 5 }, "a"))
    })
})
