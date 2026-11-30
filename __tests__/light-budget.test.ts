/**
 * The weekly budget of light prompts (engine/content/light-budget.ts and the
 * tick step engine/content/light-week.ts): one light prompt a week, the pool
 * absent longest takes it, a first-month beat on its last chance goes first,
 * and over a first season the life events get their share.
 */
import { createLaunchFixture } from "@/scripts/launch/fixtures"
import type { GameEventSaveData, GameSave } from "@/engine/save-types"
import { lastLightWeek, lightPoolOf, lightPromptsThisWeek, lightSlotFor, rankLightClaims, type LightClaim } from "@/engine/content/light-budget"
import { settleLightPrompts } from "@/engine/content/light-week"
import { firstMonthApplies, firstMonthLog, processFirstMonth } from "@/engine/content/first-month"
import { LIFE_TEMPLATES, lifeRecords, processPlayerLife } from "@/engine/content/player-life"
import { expireDecisions, isOpenDecision, normalizeDecisions } from "@/engine/decision-deadlines"
import { FIRST_HOURS_SCHEDULE, FIRST_HOURS_TUNING } from "@/lib/balance-tuning"

const decision = (id: string, week: number, extra: Partial<GameEventSaveData> = {}): GameEventSaveData =>
    ({ id, type: "X", week, acknowledged: false, data: {}, choices: [{ id: "a", text: "A", effects: { morale: 1 } }], ...extra })

function bare(week: number): GameSave {
    return { currentWeek: week, eventsLog: [], acknowledgedEventIds: [] } as unknown as GameSave
}

describe("which prompts are light", () => {
    test("life events, bye weeks, fan meetups, interviews, equipment deals and the first-month beats other than the board and the raise", () => {
        for (const [id, pool] of [
            ["life_gen_lan_p1_5", "life"], ["bye_week_6", "bye"], ["fan_meet_3", "fanMeet"], ["media_interview_4", "media"], ["equipment_deal_4", "media"],
            ["fm_sponsors_2", "firstMonth"], ["fm_agent_3", "firstMonth"], ["fm_chance_5", "firstMonth"], ["fm_streamer_6", "firstMonth"], ["fm_fanClub_7", "firstMonth"], ["fm_scrimPartner_9", "firstMonth"],
        ] as const) expect(lightPoolOf(decision(id, 1))).toBe(pool)
        for (const id of ["fm_board1_4", "fm_board2_8", "fm_agentRaise_9", "fm_agent_fu_7", "life_fu_gen_lan_p1_5", "streak_loss_5", "press_x_1", "story_slump_1", "birthday_p1_0", "sponsor_review_3"]) {
            expect(lightPoolOf(decision(id, 1))).toBeNull()
        }
        // A message (no answers) is never a prompt.
        expect(lightPoolOf({ id: "fan_meet_3", choices: undefined })).toBeNull()
    })
})

describe("who gets the slot", () => {
    test("a first-month beat first (on its last chance, then the one that slipped most); then absent longest; ties to the life event", () => {
        const save = bare(10)
        save.eventsLog.push(decision("bye_week_4", 4), decision("fan_meet_8", 8), decision("life_x_p_7", 7))
        save.acknowledgedEventIds.push("once:fm:chance|w=9|d=earn", "once:fm:board2|w=8|d=patience", "once:life:s1:w6:x:p")
        expect(lastLightWeek(save, "bye")).toBe(4)
        expect(lastLightWeek(save, "life")).toBe(7)
        // The board check-in is outside the budget: the story last raised a light beat in week 9.
        expect(lastLightWeek(save, "firstMonth")).toBe(9)
        expect(lastLightWeek(save, "media")).toBe(0)
        const order = (claims: Parameters<typeof rankLightClaims>[1]) => rankLightClaims(save, claims).map(c => c.pool)
        expect(order([{ pool: "life" }, { pool: "bye" }, { pool: "firstMonth" }])).toEqual(["firstMonth", "bye", "life"])
        expect(order([{ pool: "life" }, { pool: "media" }, { pool: "fanMeet" }])).toEqual(["media", "life", "fanMeet"])
        const tie = bare(10)
        expect(rankLightClaims(tie, [{ pool: "media" }, { pool: "bye" }, { pool: "life" }]).map(c => c.pool)).toEqual(["life", "bye", "media"])
        const a: LightClaim = { pool: "firstMonth", slipped: 1 }, b: LightClaim = { pool: "firstMonth", slipped: 2 }, c: LightClaim = { pool: "firstMonth", slipped: 3, lastChance: true }
        expect(rankLightClaims(save, [a, b, c, { pool: "bye" }])).toEqual([c, b, a, { pool: "bye" }])
    })

    test("one light prompt a week: the slot is gone once one arrived", () => {
        const save = bare(5)
        expect(lightSlotFor(save, { pool: "life" })).toBe(true)
        save.eventsLog.push(decision("streak_loss_5", 5))
        expect(lightSlotFor(save, { pool: "life" })).toBe(true)
        save.eventsLog.push(decision("fan_meet_5", 5, { selectedChoiceId: "a" }))
        expect(lightPromptsThisWeek(save).map(e => e.id)).toEqual(["fan_meet_5"])
        expect(lightSlotFor(save, { pool: "life" })).toBe(false)
    })
})

describe("the tick step", () => {
    function season(week: number): GameSave {
        const save = createLaunchFixture("first-week")
        save.currentWeek = week
        save.scheduledMatches = []
        save.eventsLog = []
        save.acknowledgedEventIds = []
        return save
    }

    test("keeps one of the event step's light prompts: the pool absent longest; reactive decisions stay", () => {
        const save = season(9)
        // No first-month story (a manager who changed jobs) and no life event left to tell this season.
        save.managerDetails!.lastJobChangeWeek = 1
        const roster = save.teams.find(t => t.id === save.playerTeamId)!.rosterIds
        save.acknowledgedEventIds.push(...LIFE_TEMPLATES.flatMap(t => roster.map(pid => `once:life:s1:w0:${t.id}:${pid}`)))
        save.eventsLog.push(decision("bye_week_2", 2, { selectedChoiceId: "a" }), decision("fan_meet_6", 6, { selectedChoiceId: "a" }))
        save.eventsLog.push(decision("fan_meet_9", 9), decision("bye_week_9", 9), decision("streak_loss_9", 9))
        expect(settleLightPrompts(save)).toEqual(["fan_meet_9"])
        expect(save.eventsLog.map(e => e.id)).toEqual(["bye_week_2", "fan_meet_6", "bye_week_9", "streak_loss_9"])
        // Idempotent.
        expect(settleLightPrompts(save)).toEqual([])
    })

    test("a life event absent longest holds the event step's prompt for the later step", () => {
        const save = season(9)
        save.managerDetails!.lastJobChangeWeek = 1
        save.eventsLog.push(decision("fan_meet_6", 6, { selectedChoiceId: "a" }), decision("fan_meet_9", 9))
        expect(settleLightPrompts(save)).toEqual(["fan_meet_9"])
        expect(processPlayerLife(save).created).not.toBeNull()
        expect(lightPromptsThisWeek(save).map(e => lightPoolOf(e))).toEqual(["life"])
    })

    test("a first-month beat on its last chance holds the bye-week offer", () => {
        const save = season(2 + FIRST_HOURS_TUNING.FIRST_MONTH.MAX_DRIFT_WEEKS)
        expect(firstMonthApplies(save)).toBe(true)
        // The sponsors (nominal week 2) are on their last chance; nothing else of the story is due.
        save.acknowledgedEventIds.push("once:fm:agent|dropped", "once:fm:board1|dropped", "once:fm:chance|dropped")
        save.sponsorOffers = [{ id: "o1", name: "Visto", tier: "STANDARD", weeklyPayout: 1500, remainingWeeks: 20, requirements: "" }]
        const team = save.teams.find(t => t.id === save.playerTeamId)!
        team.sponsors = []
        save.eventsLog.push(decision(`bye_week_${save.currentWeek}`, save.currentWeek))
        expect(settleLightPrompts(save)).toEqual([`bye_week_${save.currentWeek}`])
        expect(processFirstMonth(save).raised).toBe("sponsors")
    })

    test("a first season, weeks 2-16: one light prompt a week at most, four to six life events, no first-month beat dropped", () => {
        const save = season(1)
        expect(firstMonthApplies(save)).toBe(true)
        for (let w = 2; w <= 16; w++) {
            save.currentWeek = w
            expireDecisions(save)
            // The event step's light prompts: a bye week every fourth week, a fan meetup now and then.
            if (w % 4 === 2) save.eventsLog.push({ ...decision(`bye_week_${w}`, w), type: "BYE_WEEK" })
            if (w % 5 === 3) save.eventsLog.push({ ...decision(`fan_meet_${w}`, w), type: "FAN" })
            settleLightPrompts(save)
            processFirstMonth(save)
            normalizeDecisions(save)
            processPlayerLife(save)
            expect(lightPromptsThisWeek(save).length).toBeLessThanOrEqual(1)
            // Answer everything with the first answer, as a player who reads the inbox.
            for (const e of save.eventsLog) if (isOpenDecision(e)) e.selectedChoiceId = e.choices![0].id
        }
        const lives = lifeRecords(save, 1).filter(r => r.week >= 2 && r.week <= 16)
        expect(lives.length).toBeGreaterThanOrEqual(4)
        expect(lives.length).toBeLessThanOrEqual(6)
        const weeks = lives.map(r => r.week).sort((a, b) => a - b)
        for (let i = 1; i < weeks.length; i++) expect(weeks[i] - weeks[i - 1]).toBeGreaterThanOrEqual(FIRST_HOURS_SCHEDULE.LIFE_MIN_GAP_WEEKS)
        // The launch fixture has no sponsor offers, no board and no bigger club of the region: those beats do not fit it
        // (dropped the week they come up). Every beat that fits it arrived (none lost for want of a week).
        const log = firstMonthLog(save)
        expect(log.filter(x => x.dropped).map(x => x.beat).sort()).toEqual(["agent", "board1", "board2", "scrimPartner", "sponsors"])
        expect(log.filter(x => !x.dropped).map(x => x.beat).sort()).toEqual(["chance", "fanClub", "streamer"])
    })
})
