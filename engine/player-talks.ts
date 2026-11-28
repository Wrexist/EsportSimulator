/**
 * One-to-one talks: the manager takes a player aside.
 *
 * Four talks: praise, a push to do better, a check-in, and a promise of a
 * starting place. What a talk does depends on whether it is deserved (his
 * form), who he is (archetype) and what he remembers: the same words twice
 * in a short spell count for less, and after a broken promise praise and new
 * promises are worth less until the manager keeps one. Every talk is kept in
 * his memory (the last TALK_MEMORY), and a player can be talked to once
 * every TALK_COOLDOWN_WEEKS.
 *
 * Pure apart from the player record it is handed: no store, no RNG.
 */

import type { GameSave, PersonalityArchetype, PlayerSaveData } from "./save-types"
import { activePromise, ensurePersonality, getArchetype, recordPromise } from "./personality"
import { PERSONALITY_TUNING } from "@/lib/balance-tuning"

export type TalkKind = "PRAISE" | "PUSH" | "CHECK_IN" | "PROMISE_START"
export const TALK_KINDS: readonly TalkKind[] = ["PRAISE", "PUSH", "CHECK_IN", "PROMISE_START"]

/** How he took it: shown with his reply and kept in his memory. */
export type TalkReaction = "GOOD" | "NEUTRAL" | "BAD"

export interface TalkMemory {
    kind: TalkKind
    week: number
    reaction: TalkReaction
}

export const TALK_TUNING = {
    /** Weeks between two talks with the same player. */
    COOLDOWN_WEEKS: 2,
    /** Talks he remembers. */
    MEMORY: 6,
    /** A talk of the same kind this recently counts for half. */
    REPEAT_WEEKS: 6,
    /** Form at or above this: praise is deserved, a push is not. */
    GOOD_FORM: 60,
    /** Form at or below this: a push is deserved, praise rings hollow. */
    POOR_FORM: 45,
    /** Weeks a broken promise makes him doubt the manager's words. */
    DOUBT_WEEKS: 26,
    PRAISE_MORALE: 6,
    PRAISE_HOLLOW_MORALE: 1,
    PUSH_FORM: 6,
    PUSH_TAKEN_MORALE: -2,
    PUSH_STUNG_MORALE: -7,
    PUSH_UNFAIR_MORALE: -9,
    PUSH_UNFAIR_LOYALTY: -3,
    CHECK_IN_MORALE: 2,
    /** A check-in when he is low lifts more. */
    CHECK_IN_LOW_MORALE: 5,
    PROMISE_MORALE: 5,
    PROMISE_DOUBTED_MORALE: 1,
} as const

const T = TALK_TUNING

/** Archetypes that take a push as motivation; the rest feel it more. */
const TAKES_A_PUSH: ReadonlySet<PersonalityArchetype> = new Set(["PROFESSIONAL", "AMBITIOUS", "LEADER"])
/** Archetypes a push hurts most. */
const STUNG_BY_A_PUSH: ReadonlySet<PersonalityArchetype> = new Set(["HOTHEAD", "SHOWMAN"])

/** What a check-in brings up: the thing most on his mind. */
export type CheckInTopic = "BENCH" | "PROMISE_OPEN" | "PROMISE_BROKEN" | "LOW" | "FORM" | "HAPPY"

export interface TalkOutcome {
    kind: TalkKind
    reaction: TalkReaction
    /** Why it went that way, a key under talk.why.* (deserved, hollow, repeat, doubt, ...). */
    why: string
    moraleChange: number
    formChange: number
    loyaltyChange: number
    /** CHECK_IN: what he brought up. */
    topic?: CheckInTopic
}

export type TalkBlock = "COOLDOWN" | "NOT_OWN" | "RETIRED" | "PROMISE_OPEN" | "ALREADY_STARTER"

const clamp = (v: number) => Math.max(0, Math.min(100, v))

export function talkMemory(p: Partial<PlayerSaveData>): TalkMemory[] {
    const talks: unknown = p.personality?.talks
    return Array.isArray(talks) ? talks.filter((x): x is TalkMemory => !!x && typeof x.week === "number" && TALK_KINDS.includes(x.kind)) : []
}

/** Week he can next be talked to (at or before `week`: now). */
export function nextTalkWeek(p: Partial<PlayerSaveData>): number {
    const last = talkMemory(p).reduce((w, m) => Math.max(w, m.week), -Infinity)
    return last === -Infinity ? 0 : last + T.COOLDOWN_WEEKS
}

/** A regular starter at this club (no starting-place promise needed). */
function isRegular(p: Partial<PlayerSaveData>, teamId: string): boolean {
    const apps = p.personality?.apps
    return !!apps && apps.teamId === teamId && apps.regular && apps.benched === 0
}

/** Why this talk cannot happen now, or null. */
export function talkBlock(p: Partial<PlayerSaveData> & Pick<PlayerSaveData, "id">, kind: TalkKind, teamId: string, rosterIds: readonly string[], week: number): TalkBlock | null {
    if (p.isRetired) return "RETIRED"
    if (!rosterIds.includes(p.id)) return "NOT_OWN"
    if (week < nextTalkWeek(p)) return "COOLDOWN"
    if (kind === "PROMISE_START") {
        if (activePromise(p)) return "PROMISE_OPEN"
        if (isRegular(p, teamId)) return "ALREADY_STARTER"
    }
    return null
}

/** He doubts the manager: a promise broken within DOUBT_WEEKS. */
export function doubtsManager(p: Partial<PlayerSaveData>, week: number): boolean {
    const last = p.personality?.lastPromise
    return !!last && last.outcome === "BROKEN" && week - last.week < T.DOUBT_WEEKS
}

/** What a check-in brings up, most pressing first. */
export function checkInTopic(p: Partial<PlayerSaveData>, teamId: string, week: number): CheckInTopic {
    const apps = p.personality?.apps
    if (apps && apps.teamId === teamId && apps.regular && apps.benched >= PERSONALITY_TUNING.BENCH_MATCHES && !p.injury) return "BENCH"
    if (doubtsManager(p, week)) return "PROMISE_BROKEN"
    if (activePromise(p)) return "PROMISE_OPEN"
    if ((p.morale ?? 70) < PERSONALITY_TUNING.UNHAPPY_MORALE) return "LOW"
    if ((p.form ?? 50) <= T.POOR_FORM) return "FORM"
    return "HAPPY"
}

/** What the talk would do, without doing it (the screen's preview and the action share it). */
export function talkOutcome(p: Partial<PlayerSaveData> & Pick<PlayerSaveData, "id">, kind: TalkKind, teamId: string, week: number): TalkOutcome {
    const archetype = getArchetype(p)
    const form = p.form ?? 50
    const repeat = talkMemory(p).some(m => m.kind === kind && week - m.week < T.REPEAT_WEEKS)
    const doubt = doubtsManager(p, week)
    const scale = (v: number) => Math.round(repeat ? v / 2 : v)
    const out = (reaction: TalkReaction, why: string, moraleChange: number, formChange = 0, loyaltyChange = 0, topic?: CheckInTopic): TalkOutcome =>
        ({ kind, reaction, why, moraleChange, formChange, loyaltyChange, ...(topic ? { topic } : {}) })

    switch (kind) {
        case "PRAISE": {
            if (form <= T.POOR_FORM) return out("NEUTRAL", "hollow", T.PRAISE_HOLLOW_MORALE)
            let m: number = T.PRAISE_MORALE
            if (archetype === "SHOWMAN") m *= 1.5
            if (archetype === "QUIET" || archetype === "PROFESSIONAL") m *= 0.6
            if (form < T.GOOD_FORM) m *= 0.6
            if (doubt) m /= 2
            return out(repeat || doubt ? "NEUTRAL" : "GOOD", doubt ? "doubt" : repeat ? "repeat" : form >= T.GOOD_FORM ? "deserved" : "fair", scale(m))
        }
        case "PUSH": {
            if (form >= T.GOOD_FORM) return out("BAD", "unfair", scale(T.PUSH_UNFAIR_MORALE), 0, scale(T.PUSH_UNFAIR_LOYALTY))
            if (STUNG_BY_A_PUSH.has(archetype)) return out("BAD", "stung", scale(T.PUSH_STUNG_MORALE), scale(T.PUSH_FORM / 2))
            if (TAKES_A_PUSH.has(archetype)) return out(repeat ? "NEUTRAL" : "GOOD", repeat ? "repeat" : "motivated", T.PUSH_TAKEN_MORALE, scale(T.PUSH_FORM))
            return out("NEUTRAL", "quiet", scale(T.PUSH_TAKEN_MORALE * 2), scale(T.PUSH_FORM * 0.6))
        }
        case "CHECK_IN": {
            const topic = checkInTopic(p, teamId, week)
            const low = (p.morale ?? 70) < PERSONALITY_TUNING.UNHAPPY_MORALE
            return out(topic === "HAPPY" ? "GOOD" : "NEUTRAL", topic.toLowerCase(), scale(low ? T.CHECK_IN_LOW_MORALE : T.CHECK_IN_MORALE), 0, 0, topic)
        }
        case "PROMISE_START":
            return doubt ? out("NEUTRAL", "doubt", T.PROMISE_DOUBTED_MORALE) : out("GOOD", "promise", T.PROMISE_MORALE)
    }
}

/**
 * Hold the talk: apply its outcome to the player, record a starting-place
 * promise (the dressing room checks it every week) and remember the talk.
 * Throws when the talk is blocked (the action checks talkBlock first).
 */
export function holdTalk(save: Pick<GameSave, "currentWeek" | "teams">, player: PlayerSaveData, kind: TalkKind, teamId: string): TalkOutcome {
    const team = save.teams.find(t => t.id === teamId)
    const block = talkBlock(player, kind, teamId, team?.rosterIds ?? [], save.currentWeek)
    if (block) throw new Error(`Talk blocked: ${block}`)
    const outcome = talkOutcome(player, kind, teamId, save.currentWeek)
    ensurePersonality(player)
    player.morale = clamp((player.morale ?? 70) + outcome.moraleChange)
    if (outcome.formChange) player.form = clamp((player.form ?? 50) + outcome.formChange)
    if (outcome.loyaltyChange) player.loyalty = clamp((player.loyalty ?? 50) + outcome.loyaltyChange)
    if (kind === "PROMISE_START") recordPromise(save, player, "START", teamId)
    const memory = [...talkMemory(player), { kind, week: save.currentWeek, reaction: outcome.reaction }]
    player.personality!.talks = memory.slice(-T.MEMORY)
    return outcome
}
