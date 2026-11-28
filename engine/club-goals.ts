/**
 * Club goals: the chain of short goals that takes over from the first-session
 * guide. This file starts as the contract other screens read; the goal table
 * and the checker are filled in here.
 */
import type { GameSave } from "./save-types"
import type { TextRef } from "@/lib/i18n"

/** Goal id → the week it was completed (0 = already met when club goals arrived). */
export interface ClubGoalsState {
    done: Record<string, number>
}

/** Ids of the club goals completed in the given week, in table order. */
export function clubGoalsDoneInWeek(save: Pick<GameSave, "clubGoals">, week: number): string[] {
    const done = save.clubGoals?.done ?? {}
    return Object.keys(done).filter(id => done[id] === week && week > 0)
}

/** The goal's one-line title as a translation key. */
export function clubGoalTitleRef(goalId: string): TextRef {
    return { key: `goal.${goalId}.t` }
}
