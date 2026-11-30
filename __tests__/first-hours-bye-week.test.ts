/**
 * First-hours beats (2026-11-29), item 6b: a week with no match asks what to do with it.
 */
import { byeWeekChoices, byeWeekEventId, byeWeekFans, byeWeekOffer, generateByeWeekOffer, isByeWeek } from "@/engine/content/bye-week"
import { applyChoiceEffects } from "@/engine/event-choice"
import { decisionRuleFor, expireDecisions, normalizeDecisions } from "@/engine/decision-deadlines"
import { describeChoice, getDecisionKind, homeDecisions } from "@/components/inbox/inbox-model"
import { FIRST_HOURS_BEATS, FIRST_HOURS_SCHEDULE } from "@/lib/balance-tuning"
import { tRefEn } from "@/lib/i18n"
import type { GameSave, TournamentSaveData } from "@/engine/save-types"
import { makeWorld } from "./league-fixtures"

const ME = "t_EU_35"
const T = FIRST_HOURS_BEATS.BYE_WEEK

function world(): GameSave {
    const save = makeWorld({ EU: 40 }, ME)
    save.currentWeek = 6
    const me = save.teams.find(t => t.id === ME)!
    me.followers = 23_400
    me.budget = 50_000
    save.players.find(p => p.id === `${ME}_p2`)!.role = "IGL"
    return save
}
const match = (week: number, home: string, away: string, extra: Record<string, unknown> = {}) =>
    ({ id: `m_${week}_${home}_${away}`, homeTeamId: home, awayTeamId: away, tournamentId: "league_x", week, day: 1, format: "BO1", ...extra }) as unknown as GameSave["scheduledMatches"][number]
const ctx = (save: GameSave) => ({ currentWeek: save.currentWeek, playerTeamId: ME, rosterIds: new Set(save.teams.find(t => t.id === ME)!.rosterIds), playerName: () => undefined })

describe("bye week detection", () => {
    test("a week with an official match is not a bye week; a scrim does not count", () => {
        const save = world()
        expect(isByeWeek(save, ME)).toBe(true)
        save.scheduledMatches.push(match(6, "t_EU_36", ME, { isScrim: true }))
        expect(isByeWeek(save, ME)).toBe(true)
        save.scheduledMatches.push(match(6, ME, "t_EU_37"))
        expect(isByeWeek(save, ME)).toBe(false)
    })

    test("a running event the club is still in blocks it; a knock-out frees the week", () => {
        const save = world()
        const cup = { id: "cup", name: "Cup", teamIds: [ME, "t_EU_36"], startWeek: 5, endWeek: 7, isCompleted: false, playoffBracket: [] } as unknown as TournamentSaveData
        save.tournaments = [cup]
        expect(isByeWeek(save, ME)).toBe(false)
        cup.playoffBracket = [{ id: "b1", tournamentId: "cup", stage: "QF", homeTeamId: ME, awayTeamId: "t_EU_36", winnerId: "t_EU_36", loserId: ME, isCompleted: true, week: 5, format: "BO3", seed: 1 }]
        expect(isByeWeek(save, ME)).toBe(true)
        cup.isCompleted = true
        expect(isByeWeek(save, ME)).toBe(true)
    })
})

describe("bye week offer", () => {
    test("names the club, its IGL and the next opponent; four answers with stated effects", () => {
        const save = world()
        save.scheduledMatches.push(match(7, "t_EU_38", ME))
        const offer = byeWeekOffer(save, ME)!
        expect(offer.id).toBe(byeWeekEventId(6))
        const data = offer.data as { title: string; message: string; titleRef: unknown; messageRef: unknown }
        expect(data.titleRef).toEqual({ key: "bye.t" })
        expect(data.message).toBe(`Team EU 35 has no fixture this week. ${ME}_p2 asks what the plan is. Next up: Team EU 38 in week 7.`)
        expect(offer.choices!.map(c => c.id)).toEqual(["bootcamp", "exhibition", "media", "normal"])
        const fx = Object.fromEntries(offer.choices!.map(c => [c.id, c.effects as Record<string, number>]))
        expect(fx.bootcamp).toEqual({ money: -T.BOOTCAMP_COST, form: T.BOOTCAMP_FORM, chemistry: T.BOOTCAMP_CHEMISTRY, fatigue: T.BOOTCAMP_FATIGUE })
        expect(fx.exhibition).toEqual({ money: T.EXHIBITION_MONEY, fans: 450, fatigue: T.EXHIBITION_FATIGUE, chemistry: T.EXHIBITION_CHEMISTRY })
        expect(fx.media).toEqual({ fans: 950, reputation: T.MEDIA_REPUTATION, morale: T.MEDIA_MORALE })
        expect(fx.normal).toEqual({})
        // The show match names a club from the division (here: the next club by ranking, before any table).
        expect(tRefEn(offer.choices![1].ref!)).toMatch(/^Show match on stream against Team EU \d+$/)
    })

    test("a repeat reads differently: the text turns through BYE_VARIANTS versions", () => {
        const save = world()
        const seen: string[] = []
        for (let i = 0; i < FIRST_HOURS_SCHEDULE.BYE_VARIANTS; i++) {
            const offer = byeWeekOffer(save, ME)!
            const data = offer.data as { title: string; message: string; titleRef: { key: string }; messageRef: { key: string } }
            seen.push(`${data.titleRef.key}|${data.messageRef.key}`)
            expect(data.title).not.toMatch(/^bye\./)
            expect(data.message).toContain(`${ME}_p2`)
            expect(data.message).not.toMatch(/\{\{|bye\./)
            save.eventsLog.push(offer)
            save.currentWeek += FIRST_HOURS_SCHEDULE.BYE_SEASON1_COOLDOWN_WEEKS
        }
        expect(new Set(seen).size).toBe(FIRST_HOURS_SCHEDULE.BYE_VARIANTS)
        expect(FIRST_HOURS_SCHEDULE.BYE_VARIANTS).toBeGreaterThanOrEqual(2)
    })

    test("a running sponsor deal is named on the media day", () => {
        const choices = byeWeekChoices({ followers: 1000, sponsors: [{ id: "s", name: "Nordvolt", tier: "STANDARD", weeklyPayout: 1, remainingWeeks: 10, requirements: "" }] }, null)
        expect(tRefEn(choices[2].ref)).toBe("Media day with Nordvolt: interviews and photos")
        expect(tRefEn(choices[1].ref)).toBe("Show match on stream for the fans")
    })

    test("follower gains are bounded", () => {
        expect(byeWeekFans({ followers: 0 }, 0.04)).toBe(T.FANS_MIN)
        expect(byeWeekFans({ followers: 10_000_000 }, 0.04)).toBe(T.FANS_MAX)
    })

    test("once per cooldown (longer in the first season), never in a Draft Cup, a pro career or a match week", () => {
        const save = world()
        expect(generateByeWeekOffer(save, ME)).toBe(1)
        expect(generateByeWeekOffer(save, ME)).toBe(0)
        save.currentWeek = 6 + FIRST_HOURS_SCHEDULE.BYE_SEASON1_COOLDOWN_WEEKS - 1
        expect(byeWeekOffer(save, ME)).toBeNull()
        save.currentWeek = 6 + FIRST_HOURS_SCHEDULE.BYE_SEASON1_COOLDOWN_WEEKS
        expect(byeWeekOffer(save, ME)).not.toBeNull()
        // Later seasons keep the short cooldown.
        const later = world()
        later.currentWeek = 60
        expect(generateByeWeekOffer(later, ME)).toBe(1)
        later.currentWeek = 60 + T.COOLDOWN_WEEKS - 1
        expect(byeWeekOffer(later, ME)).toBeNull()
        later.currentWeek = 60 + T.COOLDOWN_WEEKS
        expect(byeWeekOffer(later, ME)).not.toBeNull()
        expect(byeWeekOffer({ ...save, draftCup: {} } as unknown as GameSave, ME)).toBeNull()
        expect(byeWeekOffer({ ...save, proCareer: { retiredWeek: null } } as unknown as GameSave, ME)).toBeNull()
        expect(byeWeekOffer({ ...save, proCareer: { retiredWeek: 3 } } as unknown as GameSave, ME)).not.toBeNull()
        save.scheduledMatches.push(match(save.currentWeek, ME, "t_EU_30"))
        expect(byeWeekOffer(save, ME)).toBeNull()
    })
})

describe("bye week as a decision", () => {
    test("is an open choice on Home's Decisions panel with this week's deadline and the no-effect default", () => {
        const save = world()
        generateByeWeekOffer(save, ME)
        const e = save.eventsLog.find(x => x.id === byeWeekEventId(6))!
        expect(decisionRuleFor(e)).toMatchObject({ family: "bye_week", window: 0, defaultChoiceId: "normal", deferrable: true })
        normalizeDecisions(save)
        expect((e.data as { deadlineWeek?: number }).deadlineWeek).toBe(6)
        expect(getDecisionKind(e, ctx(save))).toBe("choice")
        expect(homeDecisions(save.eventsLog, ctx(save)).choices.map(c => c.id)).toContain(e.id)
        // Unanswered by the next tick: the normal week, no effect.
        const budget = save.teams.find(t => t.id === ME)!.budget
        save.currentWeek = 7
        expireDecisions(save)
        expect(e.selectedChoiceId).toBe("normal")
        expect(save.teams.find(t => t.id === ME)!.budget).toBe(budget)
    })

    test("the bootcamp applies money, form, chemistry and fatigue to the squad, and the chips say so", () => {
        const save = world()
        const offer = byeWeekOffer(save, ME)!
        const boot = offer.choices!.find(c => c.id === "bootcamp")!
        const me = save.teams.find(t => t.id === ME)!
        const before = { budget: me.budget, chem: me.chemistry, form: save.players.find(p => p.id === `${ME}_p1`)!.form, fatigue: save.players.find(p => p.id === `${ME}_p1`)!.fatigue }
        expect(applyChoiceEffects(save, offer, boot.effects, { id: () => "fin_bye", description: "Bootcamp" })).toBe(true)
        const p1 = save.players.find(p => p.id === `${ME}_p1`)!
        expect(me.budget).toBe(before.budget - T.BOOTCAMP_COST)
        expect(me.chemistry).toBe(before.chem + T.BOOTCAMP_CHEMISTRY)
        expect(p1.form).toBe(before.form + T.BOOTCAMP_FORM)
        expect(p1.fatigue).toBe(before.fatigue + T.BOOTCAMP_FATIGUE)
        const chips = describeChoice(offer, boot, me.budget).chips.map(c => c.label)
        expect(chips).toEqual(["-$3,000", `+${T.BOOTCAMP_FATIGUE} fatigue (squad)`, `+${T.BOOTCAMP_FORM} form (squad)`, `+${T.BOOTCAMP_CHEMISTRY} chemistry`])
        // A club that cannot pay sees the reason and the engine refuses it.
        expect(describeChoice(offer, boot, 1000).blockedReason).toBe("Not enough funds")
        me.budget = 1000
        expect(applyChoiceEffects(save, offer, boot.effects, { id: () => "fin_bye2", description: "Bootcamp" })).toBe(false)
    })

    test("form is clamped per answer", () => {
        const save = world()
        const offer = byeWeekOffer(save, ME)!
        const p1 = save.players.find(p => p.id === `${ME}_p1`)!
        const before = p1.form
        applyChoiceEffects(save, offer, { form: 40 }, { id: () => "x", description: "x" })
        expect(p1.form).toBe(before + T.FORM_CAP)
    })
})
