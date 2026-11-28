/**
 * What a manager level opens, in words (progression update, A1).
 *
 * The rules live in engine/manager-unlocks.ts; this module only names them.
 * Every text is built as a TextRef (keys and numbers, no English), so a
 * level-up saved in the inbox is shown in whatever language is active when it
 * is read, and the Career ladder, the Home strip and the weekly report say
 * exactly what the level-up message says. Engine safe: no store, no React.
 */
import { JOIN_REF, LIST_REF, liveText, tRef, type TextRef } from "./i18n"
import type { LevelStep, LevelUnlock } from "@/engine/manager-unlocks"

/** One unlock as a short noun phrase: "11 training slots a week", "Regional scouting", "clubs with reputation 40+". */
export function unlockRef(u: LevelUnlock): TextRef {
    switch (u.kind) {
        case "trainingSlots": return { key: "lvu.slots", params: { slots: u.slots } }
        case "scouting": return { key: "lvu.scouting", params: { tier: { key: `ac.tier.${u.tier}` } } }
        case "clubs": return { key: "lvu.clubs", params: { rep: u.minReputation } }
    }
}

/** Several unlocks as one list: "Regional scouting and clubs with reputation 40+". */
export function unlocksListRef(unlocks: readonly LevelUnlock[]): TextRef {
    const params: Record<string, TextRef> = {}
    unlocks.forEach((u, i) => { params[`u${i}`] = unlockRef(u) })
    return { key: LIST_REF, params }
}

/** "Next: level 5 opens Regional scouting and clubs with reputation 40+." */
export function nextUnlockRef(step: LevelStep): TextRef {
    return { key: "evn.mgrLevel.next", params: { level: step.level, list: unlocksListRef(step.unlocks) } }
}

/** One unlock in the active language. */
export function unlockLabel(u: LevelUnlock): string {
    return tRef(unlockRef(u))
}

/** Several unlocks in the active language, joined as a list ("A, B and C"). */
export function unlocksSentence(unlocks: readonly LevelUnlock[]): string {
    return tRef(unlocksListRef(unlocks))
}

/** "Next: level 5 opens …." in the active language, or "" when nothing is left to open. */
export function nextUnlockSentence(step: LevelStep | null | undefined): string {
    return step && step.unlocks.length ? tRef(nextUnlockRef(step)) : ""
}

/** What a level-up message is built from (kept in the event's data). */
export interface LevelUpInfo {
    /** The level reached. */
    level: number
    /** The level before (one below `level`, or lower when several came at once). */
    fromLevel: number
    /** Everything the levels from fromLevel + 1 to level opened. */
    unlocks: LevelUnlock[]
    /** The next level that opens something. */
    next: LevelStep | null
}

/** The level-up message's title: "Manager level 3". */
export function levelUpTitleRef(level: number): TextRef {
    return { key: "evn.mgrLevel.title", params: { level } }
}

/**
 * The level-up message: "Manager level 3. You can now book 11 training slots
 * a week. Next: level 5 opens Regional scouting and clubs with reputation
 * 40+." Several levels at once read "Manager level 5, up from 3." and list
 * everything they opened.
 */
export function levelUpMessageRef(info: LevelUpInfo): TextRef {
    const parts: Record<string, TextRef | string> = {
        head: info.level - info.fromLevel > 1
            ? { key: "evn.mgrLevel.headFrom", params: { level: info.level, from: info.fromLevel } }
            : { key: "evn.mgrLevel.head", params: { level: info.level } },
    }
    const slots = info.unlocks.find(u => u.kind === "trainingSlots")
    if (slots?.kind === "trainingSlots") parts.slots = { key: "evn.mgrLevel.slotsNow", params: { slots: slots.slots } }
    const others = info.unlocks.filter(u => u.kind !== "trainingSlots")
    if (others.length) parts.open = { key: "evn.mgrLevel.open", params: { list: unlocksListRef(others) } }
    if (info.next?.unlocks.length) parts.next = nextUnlockRef(info.next)
    return { key: JOIN_REF, params: { ...parts, sep: " " } }
}

/** The short toast for a level-up: "Manager level 3. Now open: 11 training slots a week." */
export function levelUpToastRef(level: number, unlocks: readonly LevelUnlock[]): TextRef {
    return unlocks.length
        ? { key: "evn.mgrLevel.toast", params: { level, list: unlocksListRef(unlocks) } }
        : { key: "evn.mgrLevel.head", params: { level } }
}

const UNLOCK_KINDS = new Set(["trainingSlots", "scouting", "clubs"])

/**
 * The toast text (English, remembered for the active language through
 * liveText) for a saved MANAGER_LEVEL_UP event, or null for an event saved
 * before level-ups listed what they opened.
 */
export function levelUpToastText(data: unknown): string | null {
    const d = (data ?? {}) as { newLevel?: unknown; unlocks?: unknown }
    if (typeof d.newLevel !== "number" || !Array.isArray(d.unlocks)) return null
    const unlocks = d.unlocks.filter((u): u is LevelUnlock => !!u && typeof u === "object" && UNLOCK_KINDS.has((u as LevelUnlock).kind))
    return liveText(levelUpToastRef(d.newLevel, unlocks))
}
