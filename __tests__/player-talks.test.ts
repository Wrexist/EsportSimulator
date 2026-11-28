/**
 * One-to-one talks (engine/player-talks.ts): deserved or not, personality,
 * memory (repeats, doubts after a broken promise), cooldown, and the
 * starting-place promise the dressing room then checks.
 */
import { holdTalk, nextTalkWeek, talkBlock, talkOutcome, TALK_TUNING as T } from "@/engine/player-talks"
import type { GameSave, PersonalityArchetype, PlayerSaveData, TeamSaveData } from "@/engine/save-types"

function player(archetype: PersonalityArchetype, over: Partial<PlayerSaveData> = {}): PlayerSaveData {
    return { id: `p_${archetype}`, nickname: "Tester", morale: 70, form: 50, loyalty: 60, personality: { archetype }, ...over } as PlayerSaveData
}
function world(p: PlayerSaveData, week = 10): Pick<GameSave, "currentWeek" | "teams"> {
    return { currentWeek: week, teams: [{ id: "own", rosterIds: [p.id], worldRanking: 50, trophies: [] } as unknown as TeamSaveData] }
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
        const p = player("SHOWMAN", { form: 70, morale: 60 })
        const save = world(p)
        const outcome = holdTalk(save, p, "PRAISE", "own")
        expect(p.morale).toBe(60 + outcome.moraleChange)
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
        expect(talkBlock(regular, "PROMISE_START", "own", [regular.id], 10)).toBe("ALREADY_STARTER")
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
