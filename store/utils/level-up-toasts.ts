"use client"

/**
 * The toast for a manager level-up reached outside the week tick's own toast
 * pass (a live match, a club goal completed at an action), and inside it.
 * Every MANAGER_LEVEL_UP event that is new since `before` and not yet read is
 * toasted, then marked read, so no later pass toasts it again. Several new
 * level-ups at once (a match and a club goal in one go) are one climb: one
 * toast names the highest level and everything the climb opened.
 */

import { levelUpUnlocks } from "@/engine/manager-unlocks"
import { levelUpToastText } from "@/lib/level-unlock-text"

interface LevelUpEventLike {
    id: string
    type: string
    acknowledged?: boolean
    data?: unknown
}

interface LevelUpToastHost {
    eventsLog?: LevelUpEventLike[]
    addToast?: (toast: { message: string; type: "level_up" }) => void
    acknowledgeEvent?: (eventId: string) => void
}

/** Ids of the level-up events the state holds now (pass to toastNewLevelUps later). */
export function levelUpEventIds(state: Pick<LevelUpToastHost, "eventsLog">): Set<string> {
    return new Set((state.eventsLog ?? []).filter(e => e.type === "MANAGER_LEVEL_UP").map(e => e.id))
}

/** Toast (once, merged) and mark read every unread level-up event added since `before`. */
export function toastNewLevelUps(get: () => LevelUpToastHost, before: ReadonlySet<string>): void {
    const fresh = (get().eventsLog ?? []).filter(e => e.type === "MANAGER_LEVEL_UP" && !e.acknowledged && !before.has(e.id))
    if (!fresh.length) return
    const info = fresh.map(e => {
        const d = (e.data ?? {}) as { newLevel?: unknown; fromLevel?: unknown }
        return { e, level: typeof d.newLevel === "number" ? d.newLevel : 0, from: typeof d.fromLevel === "number" ? d.fromLevel : null }
    })
    const top = info.reduce((a, b) => (b.level > a.level ? b : a))
    const froms = info.map(i => i.from)
    // One climb from the lowest level before it to the highest reached: the same list one big award gives.
    const message = info.length === 1 || froms.some(f => f === null)
        ? levelUpToastText(top.e.data)
        : levelUpToastText({ newLevel: top.level, unlocks: levelUpUnlocks(Math.min(...(froms as number[])), top.level) })
    if (message) get().addToast?.({ message, type: "level_up" })
    for (const { e } of info) get().acknowledgeEvent?.(e.id)
}
