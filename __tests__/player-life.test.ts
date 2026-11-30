/**
 * First hours: player life events, the week agenda and the cooldowns of the
 * repeated prompts (engine/content/player-life.ts, engine/decision-deadlines.ts).
 */
import { createLaunchFixture } from "@/scripts/launch/fixtures"
import type { GameEventSaveData, GameSave, PersonalityArchetype } from "@/engine/save-types"
import {
    LIFE_TEMPLATES, agendaWantsDecision, buildLifeEvent, fanMeetText, lifeRecords, pickLifeEvent, processPlayerLife, templatesFor, weekHasDecision,
} from "@/engine/content/player-life"
import { decisionRuleFor, expireDecisions, isOpenDecision, normalizeDecisions } from "@/engine/decision-deadlines"
import { applyChoiceEffects } from "@/engine/event-choice"
import { compactPersistentState } from "@/engine/processors/save-compactor"
import { buildSaveSnapshot, type SaveSnapshotState } from "@/store/utils/build-save-snapshot"
import { runMigrationLadder } from "@/engine/save-migrations"
import { CURRENT_SAVE_VERSION } from "@/engine/save-types"
import { describeChoice } from "@/components/inbox/inbox-model"
import { EN } from "@/locales/en"
import { FIRST_HOURS_PERSONAL as T, FIRST_HOURS_SCHEDULE } from "@/lib/balance-tuning"
import { tRefEn, isTextRef, type TextRef } from "@/lib/i18n"

const ARCHS: PersonalityArchetype[] = ["PROFESSIONAL", "AMBITIOUS", "LOYAL", "MERCENARY", "HOTHEAD", "LEADER", "SHOWMAN", "QUIET"]

function fixture(week = 2, archetypes: PersonalityArchetype[] = ["AMBITIOUS", "QUIET", "LEADER", "HOTHEAD", "MERCENARY"]): GameSave {
    const save = createLaunchFixture("first-week")
    save.currentWeek = week
    save.scheduledMatches = []
    save.eventsLog = []
    save.acknowledgedEventIds = []
    const team = save.teams.find(t => t.id === save.playerTeamId)!
    team.rosterIds.forEach((id, i) => {
        const p = save.players.find(x => x.id === id)!
        p.personality = { archetype: archetypes[i % archetypes.length] }
        p.age = 22
    })
    return save
}
const roster = (save: GameSave) => save.teams.find(t => t.id === save.playerTeamId)!.rosterIds
const lifeEvents = (save: GameSave) => save.eventsLog.filter(e => e.id.startsWith("life_") && !e.id.startsWith("life_fu_"))
/** Answer every open decision with its stated default, as an unanswered week would. */
function settleAll(save: GameSave) {
    save.currentWeek++
    for (const e of save.eventsLog) if (isOpenDecision(e)) (e.data as Record<string, unknown>).deadlineWeek = save.currentWeek - 1
    expireDecisions(save)
}

const keysOf = (ref: TextRef, out: string[] = []): string[] => {
    if (!ref.key.startsWith("@")) out.push(ref.key)
    for (const v of Object.values(ref.params ?? {})) if (isTextRef(v)) keysOf(v, out)
    return out
}

describe("the pool", () => {
    test("about 20 templates, 3 per archetype, 3 answers each, every text in English", () => {
        expect(LIFE_TEMPLATES.length).toBeGreaterThanOrEqual(20)
        for (const a of ARCHS) expect(LIFE_TEMPLATES.filter(t => t.archetypes?.includes(a)).length).toBeGreaterThanOrEqual(3)
        const en = EN as Record<string, string>
        for (const t of LIFE_TEMPLATES) {
            expect(t.choices.length).toBeGreaterThanOrEqual(2)
            expect(t.choices.length).toBeLessThanOrEqual(3)
            expect(t.choices.map(c => c.id)).toContain(t.defaultChoice)
            for (const k of [`life.${t.id}.t`, `life.${t.id}.m`, ...t.choices.map(c => `life.${t.id}.c.${c.id}`)]) expect(en[k]).toBeTruthy()
            for (const c of t.choices) {
                // Every answer changes something the manager can see under it.
                expect(Object.keys(c.effects).length).toBeGreaterThan(0)
                if (c.followUp) for (const k of [`life.${t.id}.fu.${c.id}.t`, `life.${t.id}.fu.${c.id}.m`]) expect(en[k]).toBeTruthy()
            }
            for (const text of Object.entries(en).filter(([k]) => k.startsWith(`life.${t.id}.`)).map(([, v]) => v)) {
                expect(text).not.toMatch(/!|\bAI\b/)
            }
        }
        expect(LIFE_TEMPLATES.filter(t => t.choices.some(c => c.followUp)).length).toBeGreaterThanOrEqual(10)
    })

    test("templates follow the archetype; exams only for young players", () => {
        const save = fixture()
        const p = save.players.find(x => x.id === roster(save)[0])!
        p.personality = { archetype: "QUIET" }
        p.age = 19
        const ids = templatesFor(p).map(t => t.id)
        expect(ids).toEqual(expect.arrayContaining(["quiet_home", "quiet_room", "quiet_media", "gen_exams", "gen_lan"]))
        expect(ids.some(id => id.startsWith("amb_"))).toBe(false)
        p.age = T.EXAMS_MAX_AGE + 1
        expect(templatesFor(p).map(t => t.id)).not.toContain("gen_exams")
    })
})

describe("selection", () => {
    test("is deterministic: the same save gives the same pick, and never draws from the tick RNG", () => {
        const a = fixture(5), b = fixture(5)
        const seed = a.lastRngSeed
        const pa = pickLifeEvent(a)!, pb = pickLifeEvent(b)!
        expect(pa.template.id).toBe(pb.template.id)
        expect(pa.player.id).toBe(pb.player.id)
        processPlayerLife(a)
        expect(a.lastRngSeed).toBe(seed)
        // Another career (RNG state) can pick differently.
        const picks = new Set<string>()
        for (const seed of [11, 22, 33, 44, 55, 66]) { const s = fixture(5); s.lastRngSeed = seed; const p = pickLifeEvent(s)!; picks.add(`${p.template.id}|${p.player.id}`) }
        expect(picks.size).toBeGreaterThan(1)
    })

    test("the event: the player's own decision, a deadline, the template's default, effects under every answer", () => {
        const save = fixture(3)
        const r = processPlayerLife(save)
        const e = save.eventsLog.find(x => x.id === r.created)!
        expect(e.type).toBe("MORALE")
        const data = e.data as Record<string, unknown>
        expect(roster(save)).toContain(data.playerId)
        expect(data.deadlineWeek).toBe(3 + T.LIFE_WINDOW_WEEKS)
        expect(data.defaultChoiceId).toBe(data.lifeDefault)
        expect(String(data.ifUnanswered)).toContain("If you don't answer by week 4")
        const rule = decisionRuleFor(e)!
        expect(rule.family).toBe("life")
        expect(rule.deferrable).toBe(true)
        expect(isTextRef(data.titleRef) && isTextRef(data.messageRef)).toBe(true)
        for (const c of e.choices!) {
            expect(isTextRef(c.ref)).toBe(true)
            expect(describeChoice(e, c, 1_000_000).chips[0].label).not.toBe("No effect")
        }
    })

    test("no template repeats for a player in a season, and the squad shares them out", () => {
        const save = fixture(2)
        // The first season asks at most once in LIFE_MIN_GAP_WEEKS: every such week of the season gets one.
        let weeks = 0
        for (let w = 2; w <= 52; w++) {
            save.currentWeek = w
            if (processPlayerLife(save).created) weeks++
            settleAll(save)
            save.currentWeek = w
        }
        const recs = lifeRecords(save, 1)
        expect(recs.length).toBe(weeks)
        // Every template each player qualifies for, once: the pool runs out only after that.
        const capacity = roster(save).reduce((n, id) => n + templatesFor(save.players.find(p => p.id === id)!).length, 0)
        expect(capacity).toBeGreaterThanOrEqual(20)
        expect(recs.length).toBe(Math.min(capacity, Math.floor((52 - 2) / FIRST_HOURS_SCHEDULE.LIFE_MIN_GAP_WEEKS) + 1))
        const pairs = recs.map(r => `${r.template}|${r.playerId}`)
        expect(new Set(pairs).size).toBe(pairs.length)
        const per = roster(save).map(id => recs.filter(r => r.playerId === id).length)
        expect(Math.max(...per) - Math.min(...per)).toBeLessThanOrEqual(2)
        // Nobody gets two in a row while someone else qualifies, and the same story never runs twice within the template gap early on.
        const sorted = [...recs].sort((a, b) => a.week - b.week)
        for (let i = 1; i < Math.min(sorted.length, 5); i++) expect(sorted[i].playerId).not.toBe(sorted[i - 1].playerId)
        const early = sorted.filter(r => r.week <= 2 + T.TEMPLATE_GAP_WEEKS).map(r => r.template)
        expect(new Set(early).size).toBe(early.length)
    })

    test("a new season opens the pool again", () => {
        const save = fixture(2)
        save.acknowledgedEventIds.push(...LIFE_TEMPLATES.flatMap(t => roster(save).map(pid => `once:life:s1:w2:${t.id}:${pid}`)))
        expect(pickLifeEvent(save)).toBeNull()
        save.currentWeek = 54
        expect(pickLifeEvent(save)).not.toBeNull()
    })
})

describe("the week agenda", () => {
    test("fills an empty week of the first season from week 2", () => {
        expect(agendaWantsDecision(fixture(1))).toBe(false)
        for (const w of [2, 8, 11, 12, 13, 30]) expect(agendaWantsDecision(fixture(w))).toBe(true)
    })

    test("first season: at most once in LIFE_MIN_GAP_WEEKS, next to a decision outside the light budget", () => {
        const save = fixture(5)
        const created = processPlayerLife(save).created
        expect(created).not.toBeNull()
        settleAll(save)
        for (let w = 6; w < 5 + FIRST_HOURS_SCHEDULE.LIFE_MIN_GAP_WEEKS; w++) {
            save.currentWeek = w
            expect(processPlayerLife(save).created).toBeNull()
        }
        save.currentWeek = 5 + FIRST_HOURS_SCHEDULE.LIFE_MIN_GAP_WEEKS
        // A losing run (a reactive decision) does not hold it; a light prompt in the week does.
        save.eventsLog.push({ id: `streak_loss_${save.currentWeek}`, type: "loss_streak", week: save.currentWeek, acknowledged: false, data: {}, choices: [{ id: "shakeup", text: "S", effects: { morale: -2 } }] })
        expect(weekHasDecision(save)).toBe(true)
        expect(agendaWantsDecision(save)).toBe(true)
        save.eventsLog.push({ id: `bye_week_${save.currentWeek}`, type: "BYE_WEEK", week: save.currentWeek, acknowledged: false, data: {}, choices: [{ id: "normal", text: "N", effects: {} }] })
        expect(processPlayerLife(save).created).toBeNull()
    })

    test("never adds to a week that already asked something, or while a request is open", () => {
        const save = fixture(8)
        const fan: GameEventSaveData = { id: "fan_meet_8", type: "FAN", week: 8, acknowledged: false, data: {}, choices: [{ id: "a", text: "A", effects: { morale: 1 } }] }
        save.eventsLog.push(fan)
        expect(weekHasDecision(save)).toBe(true)
        expect(processPlayerLife(save).created).toBeNull()
        // Answered this week: still this week's decision.
        fan.selectedChoiceId = "a"
        expect(processPlayerLife(save).created).toBeNull()
        // Open from last week: one older request does not block a light question, two do.
        fan.week = 7
        fan.selectedChoiceId = undefined
        const other: GameEventSaveData = { ...structuredClone(fan), id: "sponsor_review_7" }
        save.eventsLog.push(other)
        expect(processPlayerLife(save).created).toBeNull()
        other.selectedChoiceId = "a"
        expect(processPlayerLife(save).created).not.toBeNull()
        // One per week, never a second.
        expect(processPlayerLife(save).created).toBeNull()
        expect(lifeEvents(save)).toHaveLength(1)
    })

    test("a first-month beat (story) counts as the week's decision", () => {
        const save = fixture(3)
        // A first-month follow-up is a message: the week still gets a life event.
        save.eventsLog.push({ id: "fm_agent_fu_3", type: "STORYLINE", week: 3, acknowledged: true, data: {} })
        expect(agendaWantsDecision(save)).toBe(true)
        save.eventsLog.push({ id: "fm_agent_3", type: "STORYLINE", week: 3, acknowledged: true, data: {}, selectedChoiceId: "a", choices: [{ id: "a", text: "A", effects: { morale: 1 } }] })
        expect(processPlayerLife(save).created).toBeNull()
    })

    test("not in a Draft Cup, a Weekly Challenge or a pro career", () => {
        const cup = fixture(4)
        cup.draftCup = { difficulty: "normal" } as unknown as GameSave["draftCup"]
        expect(processPlayerLife(cup)).toEqual({ created: null, followUps: [] })
        const pro = fixture(4)
        pro.proCareer = { playerId: roster(pro)[0] } as unknown as GameSave["proCareer"]
        expect(processPlayerLife(pro)).toEqual({ created: null, followUps: [] })
    })

    test("later seasons: a share of the empty weeks, by hash", () => {
        const save = fixture(53)
        let n = 0
        for (let w = 53; w <= 104; w++) { save.currentWeek = w; if (agendaWantsDecision(save)) n++ }
        expect(n).toBeGreaterThan(4)
        expect(n).toBeLessThan(30)
    })
})

describe("follow-ups", () => {
    test("remember the answer, arrive once, apply what they say", () => {
        const save = fixture(5)
        const player = save.players.find(p => p.id === roster(save)[0])!
        player.age = 19
        const template = LIFE_TEMPLATES.find(t => t.id === "gen_exams")!
        const e = buildLifeEvent(save, { player, template })
        save.eventsLog.push(e)
        e.selectedChoiceId = "light"
        player.morale = 50
        save.currentWeek = 6
        expect(processPlayerLife(save).followUps).toEqual([])
        save.currentWeek = 7
        const r = processPlayerLife(save)
        expect(r.followUps).toHaveLength(1)
        expect(player.morale).toBe(55)
        const fu = save.eventsLog.find(x => x.id === r.followUps[0])!
        expect(fu.choices).toBeUndefined()
        expect(String(fu.data.title)).toBe(`${player.nickname} passed his exams`)
        expect(String(fu.data.message)).toContain("Change: +5 morale and +2 loyalty.")
        for (const k of keysOf(fu.data.messageRef as TextRef)) expect((EN as Record<string, string>)[k]).toBeTruthy()
        save.currentWeek = 8
        expect(processPlayerLife(save).followUps).toEqual([])
        expect(player.morale).toBe(55)
    })

    test("a different answer gets a different follow-up; none for a player who left", () => {
        const save = fixture(5)
        const player = save.players.find(p => p.id === roster(save)[0])!
        player.age = 19
        const template = LIFE_TEMPLATES.find(t => t.id === "gen_exams")!
        const e = buildLifeEvent(save, { player, template })
        save.eventsLog.push(e)
        e.selectedChoiceId = "game"
        save.currentWeek = 7
        const sent = processPlayerLife(save).followUps
        const fu = save.eventsLog.find(x => x.id === sent[0])!
        expect(String(fu.data.title)).toBe(`${player.nickname} failed an exam`)

        const gone = fixture(5)
        const p2 = gone.players.find(p => p.id === roster(gone)[0])!
        const e2 = buildLifeEvent(gone, { player: p2, template: LIFE_TEMPLATES.find(t => t.id === "gen_lan")! })
        gone.eventsLog.push(e2)
        e2.selectedChoiceId = "club"
        const team = gone.teams.find(t => t.id === gone.playerTeamId)!
        team.rosterIds = team.rosterIds.filter(id => id !== p2.id)
        gone.currentWeek = 6
        expect(processPlayerLife(gone).followUps).toEqual([])
    })

    test("the unanswered default also gets its follow-up", () => {
        const save = fixture(5)
        const player = save.players.find(p => p.id === roster(save)[0])!
        player.personality = { archetype: "QUIET" }
        save.eventsLog.push(buildLifeEvent(save, { player, template: LIFE_TEMPLATES.find(t => t.id === "quiet_home")! }))
        normalizeDecisions(save)
        save.currentWeek = 7
        expireDecisions(save)
        expect(lifeEvents(save)[0].selectedChoiceId).toBe("talk")
        save.currentWeek = 8
        const r = processPlayerLife(save)
        expect(r.followUps).toHaveLength(1)
        expect(String(save.eventsLog.find(x => x.id === r.followUps[0])!.data.title)).toBe(`${player.nickname} still looks homesick`)
    })

    test("a team-mate answer moves the named team-mate", () => {
        const save = fixture(5)
        const [a, b] = roster(save).map(id => save.players.find(p => p.id === id)!)
        const e = buildLifeEvent(save, { player: a, template: LIFE_TEMPLATES.find(t => t.id === "hot_mate")!, mate: b })
        expect(String(e.data.title)).toBe(`${a.nickname} and ${b.nickname} clash`)
        a.morale = 50; b.morale = 50
        const choice = e.choices!.find(c => c.id === "him")!
        expect(applyChoiceEffects(save, e, choice.effects, { id: () => "x", description: "x" })).toBe(true)
        expect(a.morale).toBe(54)
        expect(b.morale).toBe(44)
    })
})

describe("form effect", () => {
    test("moves the event player's form, clamped to ±10", () => {
        const save = fixture(5)
        const p = save.players.find(x => x.id === roster(save)[0])!
        p.form = 50
        const e: GameEventSaveData = { id: "life_x", type: "MORALE", week: 5, acknowledged: false, data: { playerId: p.id } }
        applyChoiceEffects(save, e, { form: 25 }, { id: () => "x", description: "x" })
        expect(p.form).toBe(60)
        expect(describeChoice(e, { id: "c", text: "c", effects: { form: -2 } }, 0).chips.map(c => c.label)).toEqual(["-2 form"])
    })
})

describe("cooldowns of repeated prompts", () => {
    const streak = (week: number): GameEventSaveData => ({ id: `streak_win_${week}`, type: "win_streak", week, acknowledged: false, data: { streak: 3 }, choices: [{ id: "focus", text: "Stay focused", effects: { reputation: 1 } }] })
    const fan = (week: number): GameEventSaveData => ({ id: `fan_meet_${week}`, type: "FAN", week, acknowledged: false, data: {}, choices: [{ id: "ignore_fans", text: "Practice", effects: { morale: 2 } }] })

    test.each([["win streak", streak, T.WIN_STREAK_COOLDOWN_WEEKS], ["fan meetup", fan, T.FAN_MEET_COOLDOWN_WEEKS]])("%s stays quiet for its cooldown after one was settled", (_name, make, cooldown) => {
        expect(cooldown).toBe(8)
        const save = fixture(4)
        const first = make(4)
        first.selectedChoiceId = first.choices![0].id
        ;(first.data as Record<string, unknown>).resolvedWeek = 4
        save.eventsLog.push(first)
        save.currentWeek = 4 + cooldown - 1
        save.eventsLog.push(make(save.currentWeek))
        expect(normalizeDecisions(save).cooledDown).toBe(1)
        save.currentWeek = 4 + cooldown
        save.eventsLog.push(make(save.currentWeek))
        expect(normalizeDecisions(save).cooledDown).toBe(0)
        expect(save.eventsLog.filter(isOpenDecision)).toHaveLength(1)
    })

    test("the fan meetup turns through its text variants", () => {
        const save = fixture(4)
        const seen: string[] = []
        for (let i = 0; i < T.FAN_MEET_VARIANTS; i++) {
            const text = fanMeetText(save, "QA Aurora")
            expect(text.title).not.toMatch(/^rnd\./)
            expect(text.message).toContain("QA Aurora")
            seen.push(text.titleRef.key)
            save.eventsLog.push({ id: `fan_meet_${i}`, type: "FAN", week: i, acknowledged: true, data: {} })
        }
        expect(new Set(seen).size).toBe(T.FAN_MEET_VARIANTS)
    })
})

describe("save and load", () => {
    test("records, open request and follow-up survive the snapshot, migration and the compactor", () => {
        const save = fixture(2)
        for (let w = 2; w <= 6; w++) { save.currentWeek = w; processPlayerLife(save); settleAll(save); save.currentWeek = w }
        // The last one came in week 6 or earlier: LIFE_MIN_GAP_WEEKS after week 6 the next one is due.
        save.currentWeek = 6 + FIRST_HOURS_SCHEDULE.LIFE_MIN_GAP_WEEKS
        expect(processPlayerLife(save).created).not.toBeNull()
        const before = { ids: [...save.acknowledgedEventIds], log: save.eventsLog.map(e => e.id) }
        compactPersistentState(save)
        const snap = JSON.parse(JSON.stringify(buildSaveSnapshot(save as unknown as SaveSnapshotState)))
        const loaded = runMigrationLadder({ ...snap, saveVersion: CURRENT_SAVE_VERSION }) as GameSave
        expect(loaded.saveVersion).toBe(CURRENT_SAVE_VERSION)
        expect(loaded.acknowledgedEventIds.filter(id => id.startsWith("once:life"))).toEqual(before.ids.filter(id => id.startsWith("once:life")))
        expect(loaded.eventsLog.map(e => e.id).sort()).toEqual(before.log.sort())
        const open = loaded.eventsLog.find(e => e.id.startsWith("life_") && isOpenDecision(e))!
        expect(open.data.lifeDefault).toBeTruthy()
        expect(open.choices!.every(c => c.ref)).toBe(true)
        // The same week after a reload picks the same as without it, and nothing repeats.
        settleAll(save); settleAll(loaded)
        const a = processPlayerLife(save), b = processPlayerLife(loaded)
        expect(b).toEqual(a)
        const recs = lifeRecords(loaded, 1).map(r => `${r.template}|${r.playerId}`)
        expect(new Set(recs).size).toBe(recs.length)
        // The compactor keeps once-ids even after the events are gone.
        loaded.eventsLog = []
        compactPersistentState(loaded)
        expect(lifeRecords(loaded, 1).length).toBe(recs.length)
        expect(tRefEn(open.data.titleRef as TextRef)).toBe(open.data.title)
    })
})
