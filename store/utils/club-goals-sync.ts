"use client"

/**
 * Club goals in the store (engine/club-goals.ts): record what the career has
 * completed, pay the XP and say it once. Called after the week tick (next to
 * milestones and legacy goals) and right after the actions that complete a
 * goal (sponsor signed, staff hired, a match recorded), so the card ticks at
 * the moment of the action. The first check of a career is silent.
 */

import type { GameSave } from "@/engine/save-types"
import { applyClubGoals, checkClubGoals, clubChapterTitleRef, clubGoalTitleRef, CLUB_GOAL_CHAPTERS, CLUB_GOALS, type ClubGoalsApplied } from "@/engine/club-goals"
import { JOIN_REF, liveText, type TextRef } from "@/lib/i18n"
import { logger } from "@/lib/logger"
import { restoreFirstSession } from "@/lib/first-session"
import { levelUpEventIds, toastNewLevelUps } from "@/store/utils/level-up-toasts"

type ToastType = "achievement" | "info"
interface ClubGoalsHost {
    addToast?: (toast: { message: string; type: ToastType | "level_up"; duration?: number }) => void
    eventsLog?: Array<{ id: string; type: string; acknowledged?: boolean; data?: unknown }>
    acknowledgeEvent?: (eventId: string) => void
    firstSession?: unknown
}

/**
 * The toasts for one check: one per finished chapter, then one for the other
 * goals it completed. Chapters can finish out of order (a later chapter's
 * goals are recorded early), so "next" is the first chapter the record does
 * not hold as finished, the one the Home card shows, and "all done" needs
 * every chapter finished. Several chapters finished in one check that end the
 * table give the one "all done" line.
 */
export function clubGoalToastRefs(applied: Pick<ClubGoalsApplied, "silent" | "goals" | "chapters" | "xp" | "state">, goalChapter: (id: string) => number): Array<{ ref: TextRef; type: ToastType }> {
    if (applied.silent) return []
    const out: Array<{ ref: TextRef; type: ToastType }> = []
    const finished = applied.state.chapters ?? {}
    let next = 0
    for (let c = 1; c <= CLUB_GOAL_CHAPTERS; c++) {
        if (finished[String(c)] === undefined) { next = c; break }
    }
    if (applied.chapters.length && next === 0) out.push({ type: "achievement", ref: { key: "goals.toast.allDone" } })
    else {
        for (const c of applied.chapters) {
            out.push({ type: "achievement", ref: { key: "goals.toast.chapter", params: { n: c, name: clubChapterTitleRef(c), next, nextName: clubChapterTitleRef(next) } } })
        }
    }
    // A goal that finished a chapter is said by the chapter's toast.
    const rest = applied.goals.filter(id => !applied.chapters.includes(goalChapter(id)))
    if (rest.length === 1) out.push({ type: "info", ref: { key: "goals.toast.one", params: { goal: clubGoalTitleRef(rest[0]) } } })
    else if (rest.length > 1) out.push({ type: "info", ref: { key: "goals.toast.many", count: rest.length } })
    return out
}

/**
 * Check the career's club goals and record what is new. Returns what this
 * check did (null when nothing changed or club goals do not apply here).
 * Never throws: a failed check must not undo the action that called it.
 *
 * The XP a goal pays can raise the manager's level: that level-up is toasted
 * here (lib/level-unlock-text.ts wording, then marked read), unless the
 * caller passes `toastLevelUps: false` because it toasts every level-up of
 * the same moment itself, as one (the match result, the week tick).
 */
export function syncClubGoals<S extends ClubGoalsHost>(get: () => S, set: (recipe: (draft: S) => void) => void, opts: { toastLevelUps?: boolean } = {}): ClubGoalsApplied | null {
    try {
        const before = opts.toastLevelUps === false ? null : levelUpEventIds(get())
        const applied = runCheck(get, set)
        if (before && applied && !applied.silent) toastNewLevelUps(get, before)
        return applied
    } catch (err) {
        logger.error("[clubGoals] check failed", err)
        return null
    }
}

function runCheck<S extends ClubGoalsHost>(get: () => S, set: (recipe: (draft: S) => void) => void): ClubGoalsApplied | null {
    // A pure look first, so a check that finds nothing never touches the store.
    if (!checkClubGoals(get() as unknown as GameSave)) return null
    let applied: ClubGoalsApplied | null = null
    set(draft => { applied = applyClubGoals(draft as unknown as GameSave) })
    const done = applied as ClubGoalsApplied | null
    if (!done || done.silent) return done
    // While the first-session guide runs, the Club goals card is not on Home yet: the goal is
    // recorded and paid, but not toasted (the card shows it ticked once the guide ends). A
    // level-up it pays is still toasted (syncClubGoals). SMOKEA-06.
    if (restoreFirstSession(get().firstSession).status === "active") return done
    const toasts = clubGoalToastRefs(done, goalChapter)
    toasts.forEach((toast, i) => {
        // The XP of the whole check rides on its last line: one ref, so the toast translates as a whole.
        const withXp = i === toasts.length - 1 && done.xp > 0
        const ref: TextRef = withXp ? { key: JOIN_REF, params: { a: toast.ref, b: { key: "goals.toast.xp", params: { xp: done.xp } }, sep: " " } } : toast.ref
        get().addToast?.({ message: liveText(ref), type: toast.type })
    })
    return done
}

function goalChapter(id: string): number {
    return CLUB_GOALS.find(g => g.id === id)?.chapter ?? 0
}
