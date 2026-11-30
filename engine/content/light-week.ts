/**
 * The week tick's light-prompt step (fixer "schedule", 2026-11-29): one call
 * after the event step, which raised the bye-week offer, the fan meetup and
 * the small-club interview or equipment deal. The first-month beats and the
 * life events come later in the tick (after the storylines), so they claim
 * the week here first. At most one light prompt stays: the one whose pool
 * has been absent longest (engine/content/light-budget.ts); the others are
 * taken back before anyone sees them. A first-month beat on its last chance
 * always keeps the slot, so the bye-week offer holds back for it.
 *
 * Deterministic: reads the save only. The fan meetup's roll was drawn
 * before (removing it moves no other roll).
 */

import type { GameSave } from "../save-types"
import { firstMonthLightClaim } from "./first-month"
import { lifeWantsWeek } from "./player-life"
import { lightPoolOf, rankLightClaims, type LightClaim } from "./light-budget"

/** Keep at most one of this week's light prompts. Returns the ids taken back. */
export function settleLightPrompts(save: GameSave): string[] {
    const week = save.currentWeek
    const raised = save.eventsLog.filter(e => e.week === week && e.selectedChoiceId === undefined && lightPoolOf(e) !== null)
    const claims: Array<LightClaim & { id?: string }> = raised.map(e => ({ pool: lightPoolOf(e)!, id: e.id }))
    // The later pools ask as if this week's light prompts were not there (they would fill the desk otherwise).
    const without: GameSave = { ...save, eventsLog: save.eventsLog.filter(e => !raised.includes(e)) }
    const firstMonth = firstMonthLightClaim(without)
    if (firstMonth) claims.push(firstMonth)
    if (lifeWantsWeek(without)) claims.push({ pool: "life" })
    if (claims.length <= 1) return []
    const winner = rankLightClaims(save, claims)[0] as LightClaim & { id?: string }
    const drop = new Set(raised.filter(e => e.id !== winner.id).map(e => e.id))
    if (drop.size > 0) save.eventsLog = save.eventsLog.filter(e => !drop.has(e.id))
    return [...drop]
}
