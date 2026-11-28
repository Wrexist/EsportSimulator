/**
 * One-to-one talks (engine/player-talks.ts): deserved or not, personality,
 * memory (repeats, doubts after a broken promise), cooldown, and the
 * starting-place promise the dressing room then checks.
 *
 * Audit 2026-11-28: "in form" is judged against the squad (SQUAD-65), talk
 * morale gains go through the headroom rule (ENGINE-01) and the outcome is
 * what was applied (SQUAD-70); the promise is only for a fit, unlisted player
 * outside the starting five who is not a regular starter (SQUAD-66, ENGINE-02,
 * ENGINE-03, CODE-05), and is only kept if he started an official match.
 *
 * The helper player sits at morale 50, where the headroom rule gives a lift
 * in full, so the tuning values can be compared directly (it was 70 before
 * the headroom rule applied to talks).
 */
import { formStanding, holdTalk, nextTalkWeek, squadFormMedian, talkBlock, talkOutcome, TALK_TUNING as T } from "@/engine/player-talks"
import { recordAppearances, recordPromise, promiseVerdict } from "@/engine/personality"
import { processDressingRoom } from "@/engine/processors/dressing-room"
import { applyMoraleResult } from "@/engine/player-lifecycle"
import { PERSONALITY_TUNING as PT } from "@/lib/balance-tuning"
import { createDressingRoomSlice } from "@/store/slices/dressing-room-slice"
import { TALKS } from "@/locales/en/talks"
import type { GameSave, PersonalityArchetype, PlayerSaveData, TeamSaveData } from "@/engine/save-types"

function player(archetype: PersonalityArchetype, over: Partial<PlayerSaveData> = {}): PlayerSaveData {
    return { id: `p_${archetype}`, nickname: "Tester", morale: 50, form: 50, loyalty: 60, personality: { archetype }, ...over } as PlayerSaveData
}
/** Five starters ahead of him: he is on the bench unless a test moves him. */
const STARTERS = ["s1", "s2", "s3", "s4", "s5"]
function world(p: PlayerSaveData, week = 10): Pick<GameSave, "currentWeek" | "teams"> {
    return { currentWeek: week, teams: [{ id: "own", rosterIds: [...STARTERS, p.id], worldRanking: 50, trophies: [] } as unknown as TeamSaveData] }
}

describe("talk outcomes", () => {
    test("praise lifts a player in form, rings hollow when he is not", () => {
        expect(talkOutcome(player("LOYAL", { form: 70 }), "PRAISE", "own", 10)).toMatchObject({ reaction: "GOOD", why: "deserved", moraleChange: T.PRAISE_MORALE })
        expect(talkOutcome(player("LOYAL", { form: 30 }), "PRAISE", "own", 10)).toMatchObject({ reaction: "NEUTRAL", why: "hollow", moraleChange: T.PRAISE_HOLLOW_MORALE })
        // A showman loves it, a professional shrugs.
        expect(talkOutcome(player("SHOWMAN", { form: 70 }), "PRAISE", "own", 10).moraleChange).toBeGreaterThan(T.PRAISE_MORALE)
        expect(talkOutcome(player("PROFESSIONAL", { form: 70 }), "PRAISE", "own", 10).moraleChange).toBeLessThan(T.PRAISE_MORALE)
    })

    test("a push: motivates the driven, stings a hothead, is unfair to a player in form", () => {
        expect(talkOutcome(player("AMBITIOUS", { form: 40 }), "PUSH", "own", 10)).toMatchObject({ reaction: "GOOD", formChange: T.PUSH_FORM })
        expect(talkOutcome(player("HOTHEAD", { form: 40 }), "PUSH", "own", 10)).toMatchObject({ reaction: "BAD", why: "stung" })
        expect(talkOutcome(player("LEADER", { form: 75 }), "PUSH", "own", 10)).toMatchObject({ reaction: "BAD", why: "unfair", loyaltyChange: T.PUSH_UNFAIR_LOYALTY })
        // The same unfair push again within a few weeks counts for half, like every repeat.
        const pushedBefore = player("LEADER", { form: 75, personality: { archetype: "LEADER", talks: [{ kind: "PUSH", week: 7, reaction: "BAD" }] } as PlayerSaveData["personality"] })
        expect(talkOutcome(pushedBefore, "PUSH", "own", 10)).toMatchObject({
            why: "unfair", moraleChange: Math.round(T.PUSH_UNFAIR_MORALE / 2), loyaltyChange: Math.round(T.PUSH_UNFAIR_LOYALTY / 2),
        })
    })

    test("a check-in brings up what is on his mind", () => {
        const benched = player("AMBITIOUS", { personality: { archetype: "AMBITIOUS", apps: { teamId: "own", starts: 0, benched: 5, regular: true } } })
        expect(talkOutcome(benched, "CHECK_IN", "own", 10).topic).toBe("BENCH")
        expect(talkOutcome(player("LOYAL", { morale: 20 }), "CHECK_IN", "own", 10)).toMatchObject({ topic: "LOW", moraleChange: T.CHECK_IN_LOW_MORALE })
        expect(talkOutcome(player("LOYAL", { form: 65 }), "CHECK_IN", "own", 10)).toMatchObject({ topic: "HAPPY", reaction: "GOOD" })
    })

    test("after a broken promise he doubts praise and new promises", () => {
        const burnt = player("LOYAL", { form: 70, personality: { archetype: "LOYAL", lastPromise: { kind: "START", outcome: "BROKEN", week: 5 } } })
        expect(talkOutcome(burnt, "PRAISE", "own", 10)).toMatchObject({ why: "doubt", reaction: "NEUTRAL" })
        expect(talkOutcome(burnt, "PROMISE_START", "own", 10)).toMatchObject({ why: "doubt", moraleChange: T.PROMISE_DOUBTED_MORALE })
        // Long enough ago, the doubt is gone.
        expect(talkOutcome(burnt, "PROMISE_START", "own", 5 + T.DOUBT_WEEKS)).toMatchObject({ why: "promise", moraleChange: T.PROMISE_MORALE })
    })
})

describe("holding a talk", () => {
    test("applies the outcome, remembers it, and waits out the cooldown", () => {
        // Morale 30: both lifts below the headroom line, so the repeat is exactly half.
        const p = player("SHOWMAN", { form: 70, morale: 30 })
        const save = world(p)
        const outcome = holdTalk(save, p, "PRAISE", "own")
        expect(p.morale).toBe(30 + outcome.moraleChange)
        expect(p.personality!.talks).toEqual([{ kind: "PRAISE", week: 10, reaction: "GOOD" }])
        expect(nextTalkWeek(p)).toBe(10 + T.COOLDOWN_WEEKS)
        expect(talkBlock(p, "CHECK_IN", "own", ["own", p.id], 11)).toBe("COOLDOWN")
        expect(() => holdTalk(save, p, "PRAISE", "own")).toThrow()
        // The same words again soon count for half.
        save.currentWeek = 12
        const again = holdTalk(save, p, "PRAISE", "own")
        expect(again).toMatchObject({ why: "repeat", reaction: "NEUTRAL" })
        expect(again.moraleChange).toBe(Math.round(outcome.moraleChange / 2))
    })

    test("a starting-place promise is recorded for the dressing room to check", () => {
        const p = player("AMBITIOUS")
        const save = world(p)
        holdTalk(save, p, "PROMISE_START", "own")
        expect(p.personality!.promise).toMatchObject({ kind: "START", teamId: "own", madeWeek: 10 })
        save.currentWeek = 20
        expect(talkBlock(p, "PROMISE_START", "own", [p.id], 20)).toBe("PROMISE_OPEN")
    })

    test("a regular starter needs no promise; another club's player cannot be talked to", () => {
        const regular = player("LOYAL", { personality: { archetype: "LOYAL", apps: { teamId: "own", starts: 6, benched: 0, regular: true } } })
        expect(talkBlock(regular, "PROMISE_START", "own", [...STARTERS, regular.id], 10)).toBe("ALREADY_STARTER")
        expect(talkBlock(regular, "PRAISE", "own", [], 10)).toBe("NOT_OWN")
    })

    test("memory keeps the last talks only", () => {
        const p = player("QUIET")
        const save = world(p, 0)
        for (let i = 0; i < T.MEMORY + 3; i++) {
            save.currentWeek = i * T.COOLDOWN_WEEKS
            holdTalk(save, p, "CHECK_IN", "own")
        }
        expect(p.personality!.talks).toHaveLength(T.MEMORY)
    })
})

// ---------------------------------------------------------------- audit 2026-11-28

/** A squad whose other players have these forms; `form` is his. */
function squadOf(form: number, mates: number[], archetype: PersonalityArchetype = "LEADER") {
    const p = player(archetype, { form })
    const others = mates.map((f, i) => ({ id: `m${i}`, form: f } as PlayerSaveData))
    const rosterIds = [...others.map(o => o.id), p.id]
    const byId = new Map<string, PlayerSaveData>([...others, p].map(x => [x.id, x]))
    return { p, rosterIds, median: squadFormMedian(p.id, rosterIds, id => byId.get(id)), players: [...others, p] }
}

describe("SQUAD-65: in form means in form compared with his teammates", () => {
    // A week-1 squad: starting form is 70–89 for everyone.
    const WEEK1 = [72, 78, 81, 85, 89]

    test("the teammates' median is the yardstick; fewer than two teammates fall back to the fixed lines", () => {
        expect(squadOf(70, WEEK1).median).toBe(81)
        expect(squadOf(70, [72, 78]).median).toBe(75)
        expect(squadOf(70, [72]).median).toBeUndefined()
        expect(formStanding(65)).toBe("IN_FORM")
        expect(formStanding(77, 80)).toBe("AVERAGE")
        expect(formStanding(74, 80)).toBe("POOR")
        expect(formStanding(86, 80)).toBe("IN_FORM")
        // Form at or below POOR_FORM is poor whatever the squad does.
        expect(formStanding(T.POOR_FORM, 30)).toBe("POOR")
    })

    test("week 1: pushing the weakest or an average starter is not unfair; only the one clearly ahead of the squad takes it badly", () => {
        const weakest = squadOf(70, WEEK1)
        expect(talkOutcome(weakest.p, "PUSH", "own", 1, weakest.median)).toMatchObject({ why: "motivated", reaction: "GOOD" })
        const average = squadOf(80, WEEK1)
        expect(talkOutcome(average.p, "PUSH", "own", 1, average.median).why).not.toBe("unfair")
        const best = squadOf(88, [70, 72, 78, 81, 84])
        expect(talkOutcome(best.p, "PUSH", "own", 1, best.median)).toMatchObject({ why: "unfair", reaction: "BAD" })
        // Before the fix every one of them (form ≥ 60) was "unfair": that is still the rule only without teammates.
        expect(talkOutcome(weakest.p, "PUSH", "own", 1).why).toBe("unfair")
    })

    test("praise is deserved for the player ahead of the squad, fair for the rest, hollow when he is behind", () => {
        const best = squadOf(88, [70, 72, 78, 81, 84], "LOYAL")
        expect(talkOutcome(best.p, "PRAISE", "own", 1, best.median)).toMatchObject({ why: "deserved", moraleChange: T.PRAISE_MORALE })
        const average = squadOf(80, [70, 72, 78, 81, 84], "LOYAL")
        expect(talkOutcome(average.p, "PRAISE", "own", 1, average.median)).toMatchObject({ why: "fair", moraleChange: Math.round(T.PRAISE_MORALE * 0.6) })
        const behind = squadOf(60, [70, 72, 78, 81, 84], "LOYAL")
        expect(talkOutcome(behind.p, "PRAISE", "own", 1, behind.median)).toMatchObject({ why: "hollow" })
    })

    test("holdTalk reads the squad from the save, so the action and the screen agree", () => {
        const { p, rosterIds, players } = squadOf(70, WEEK1)
        const save = { currentWeek: 1, teams: [{ id: "own", rosterIds } as unknown as TeamSaveData], players }
        expect(holdTalk(save, p, "PUSH", "own").why).toBe("motivated")
    })
})

describe("ENGINE-01 / SQUAD-70: a talk's lift follows the morale headroom rule, and the outcome is what was applied", () => {
    test("praise at morale 95 adds what a result would add, not the full lift", () => {
        const p = player("SHOWMAN", { form: 70, morale: 95 })
        const nominal = T.PRAISE_MORALE * 1.5
        const o = talkOutcome(p, "PRAISE", "own", 10)
        expect(o.moraleChange).toBe(applyMoraleResult(95, nominal) - 95)
        expect(o.moraleChange).toBeLessThan(nominal)
        expect(o.moraleCapped).toBe(true)
        holdTalk(world(p), p, "PRAISE", "own")
        expect(p.morale).toBe(applyMoraleResult(95, nominal))
    })

    test("at morale 100 a check-in shows no lift (capped), and a push at morale 5 costs only what is left", () => {
        expect(talkOutcome(player("LOYAL", { morale: 100, form: 65 }), "CHECK_IN", "own", 10)).toMatchObject({ moraleChange: 0, moraleCapped: true })
        const low = talkOutcome(player("LEADER", { morale: 5, form: 75 }), "PUSH", "own", 10)
        expect(low.why).toBe("unfair")
        expect(low.moraleChange).toBe(-5)
        // Form and loyalty stay within 0–100 too.
        expect(talkOutcome(player("AMBITIOUS", { form: 98 }), "PUSH", "own", 10, 99).formChange).toBe(2)
        // At or below morale 50 the lift is in full.
        expect(talkOutcome(player("LOYAL", { form: 65 }), "CHECK_IN", "own", 10)).toMatchObject({ moraleChange: T.CHECK_IN_MORALE })
        expect(talkOutcome(player("LOYAL", { form: 65 }), "CHECK_IN", "own", 10).moraleCapped).toBeUndefined()
    })
})

describe("starting-place promise: who can get one (SQUAD-66, ENGINE-02, ENGINE-03, CODE-05, SQUAD-72)", () => {
    const rosterWith = (id: string, slot: number) => { const r = ["a", "b", "c", "d", "e", "f"]; r.splice(slot, 0, id); return r }

    test("not for a player in the starting five, even with no official starts yet (week 1, a new signing)", () => {
        const p = player("AMBITIOUS")
        for (let slot = 0; slot < 5; slot++) expect(talkBlock(p, "PROMISE_START", "own", rosterWith(p.id, slot), 1)).toBe("ALREADY_STARTER")
        expect(talkBlock(p, "PROMISE_START", "own", rosterWith(p.id, 5), 1)).toBeNull()
    })

    test("a regular who sat out one or two matches is still a starter; once his bench complaint starts he can be promised", () => {
        const at = (benched: number) => player("AMBITIOUS", { personality: { archetype: "AMBITIOUS", apps: { teamId: "own", starts: 0, benched, regular: true } } })
        const bench = rosterWith("p_AMBITIOUS", 6)
        for (let b = 0; b < PT.BENCH_MATCHES; b++) expect(talkBlock(at(b), "PROMISE_START", "own", bench, 10)).toBe("ALREADY_STARTER")
        expect(talkBlock(at(PT.BENCH_MATCHES), "PROMISE_START", "own", bench, 10)).toBeNull()
    })

    test("not for an injured or transfer-listed player; other talks still are", () => {
        const bench = rosterWith("p_LOYAL", 6)
        const hurt = player("LOYAL", { injury: { name: "Wrist", weeksRemaining: 4 } as PlayerSaveData["injury"] })
        expect(talkBlock(hurt, "PROMISE_START", "own", bench, 10)).toBe("INJURED")
        expect(talkBlock(hurt, "CHECK_IN", "own", bench, 10)).toBeNull()
        const healed = player("LOYAL", { injury: { name: "Wrist", weeksRemaining: 0 } as PlayerSaveData["injury"] })
        expect(talkBlock(healed, "PROMISE_START", "own", bench, 10)).toBeNull()
        const listed = player("LOYAL", { forSale: true } as Partial<PlayerSaveData>)
        expect(talkBlock(listed, "PROMISE_START", "own", bench, 10)).toBe("LISTED")
        // SQUAD-72: a listed player's check-in is about the list, not "all good".
        expect(talkOutcome({ ...listed, form: 65 }, "CHECK_IN", "own", 10)).toMatchObject({ topic: "LISTED", why: "listed", reaction: "NEUTRAL" })
    })
})

describe("starting-place promise: kept only if he started (ENGINE-02, CODE-05)", () => {
    function setup() {
        const ids = ["s1", "s2", "s3", "s4", "s5", "b1"]
        const players = ids.map(id => ({ id, nickname: id, morale: 50, form: 50, loyalty: 50, personality: { archetype: "LOYAL" } } as PlayerSaveData))
        const team = { id: "own", rosterIds: ids, worldRanking: 50, trophies: [], dressingRoom: {} } as unknown as TeamSaveData
        const save = { currentWeek: 10, teams: [team], players, eventsLog: [], contracts: [] } as unknown as GameSave
        const lookup = (id: string) => players.find(p => p.id === id)
        return { save, team, lookup, b1: players[5] }
    }

    test("no official start in the window (no matches, or injured throughout): it lapses with no effect and no message", () => {
        const { save, b1 } = setup()
        holdTalk(save, b1, "PROMISE_START", "own")
        const morale = b1.morale, loyalty = b1.loyalty
        save.currentWeek += PT.PROMISE_START_WEEKS
        expect(promiseVerdict(b1.personality!.promise!, save.teams[0], save.currentWeek)).toBe("LAPSED")
        const out = processDressingRoom(save, "own")
        expect(out.promisesKept + out.promisesBroken).toBe(0)
        expect(b1.personality!.promise).toBeUndefined()
        expect(b1.personality!.lastPromise).toBeUndefined()
        expect([b1.morale, b1.loyalty]).toEqual([morale, loyalty])
        expect(save.eventsLog).toHaveLength(0)
    })

    test("an injured player is not counted as benched, and without a start the promise still lapses", () => {
        const { save, team, lookup, b1 } = setup()
        recordPromise(save, b1, "START", "own")
        b1.injury = { name: "Wrist", weeksRemaining: 10 } as PlayerSaveData["injury"]
        for (let i = 0; i < 4; i++) recordAppearances(team, ["s1", "s2", "s3", "s4", "s5"], lookup)
        save.currentWeek += PT.PROMISE_START_WEEKS
        expect(promiseVerdict(b1.personality!.promise!, team, save.currentWeek)).toBe("LAPSED")
    })

    test("one official start and no two benched in a row: kept at the deadline; two benched in a row: broken", () => {
        const { save, team, lookup, b1 } = setup()
        recordPromise(save, b1, "START", "own")
        recordAppearances(team, ["b1", "s2", "s3", "s4", "s5"], lookup)
        recordAppearances(team, ["s1", "s2", "s3", "s4", "s5"], lookup)
        expect(b1.personality!.promise).toMatchObject({ starts: 1, benchedRun: 1 })
        save.currentWeek += PT.PROMISE_START_WEEKS
        expect(promiseVerdict(b1.personality!.promise!, team, save.currentWeek)).toBe("KEPT")
        recordPromise(save, b1, "START", "own")
        recordAppearances(team, ["b1", "s2", "s3", "s4", "s5"], lookup)
        for (let i = 0; i < PT.PROMISE_START_BENCH_LIMIT; i++) recordAppearances(team, ["s1", "s2", "s3", "s4", "s5"], lookup)
        expect(promiseVerdict(b1.personality!.promise!, team, save.currentWeek)).toBe("BROKEN")
    })

    test("a promise saved before starts were counted keeps the old rule (kept at the deadline)", () => {
        const old = { kind: "START" as const, teamId: "own", madeWeek: 1, deadlineWeek: 9, benchedRun: 0 }
        expect(promiseVerdict(old, undefined, 9)).toBe("KEPT")
    })
})

describe("talk memory and replies", () => {
    test("a check-in remembers what he brought up", () => {
        const p = player("AMBITIOUS", { personality: { archetype: "AMBITIOUS", apps: { teamId: "own", starts: 0, benched: 5, regular: true } } })
        holdTalk(world(p), p, "CHECK_IN", "own")
        expect(p.personality!.talks).toEqual([{ kind: "CHECK_IN", week: 10, reaction: "NEUTRAL", topic: "BENCH" }])
    })

    test("ENGINE-05: doubt after any broken promise uses the one reply that fits both kinds", () => {
        const compete = player("LOYAL", { form: 70, personality: { archetype: "LOYAL", lastPromise: { kind: "COMPETE", outcome: "BROKEN", week: 5 } } })
        expect(talkOutcome(compete, "PRAISE", "own", 10).why).toBe("doubt")
        // The English line no longer claims he was benched; an unfair push no longer claims a rank (SQUAD-65).
        expect(TALKS["talk.reply.PRAISE.doubt"]).not.toMatch(/bench/i)
        expect(TALKS["talk.reply.PUSH.unfair"]).not.toMatch(/best/i)
    })
})

describe("ENGINE-06: the store action itself only talks for a manager", () => {
    function state(over: Record<string, unknown> = {}) {
        const p = player("LOYAL", { form: 65 })
        return { p, s: { currentWeek: 10, playerTeamId: "own", teams: world(p).teams, players: [p], ...over } as Record<string, unknown> }
    }
    const run = (s: Record<string, unknown>, id: string) => {
        const set = (fn: (st: Record<string, unknown>) => void) => fn(s)
        return createDressingRoomSlice(set as never, (() => s) as never).talkToPlayer(id, "CHECK_IN")
    }

    test("a manager's talk goes through", () => {
        const { p, s } = state()
        expect(run(s, p.id).success).toBe(true)
    })

    test.each([["proCareer", { teamId: "own" }], ["draftCup", { round: 1 }], ["gameOverReason", "FIRED"], ["isLoading", true]])("refused with %s set", (field, value) => {
        const { p, s } = state({ [field]: value })
        expect(run(s, p.id)).toEqual({ success: false, block: "NO_CLUB" })
        expect(p.personality!.talks).toBeUndefined()
    })
})
