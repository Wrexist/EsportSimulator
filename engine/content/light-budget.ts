/**
 * The weekly budget of light prompts (first hours, fixer "schedule", 2026-11-29).
 *
 * After the first-hours merge every week of a first season already had a
 * decision, and the player life events (which only filled empty weeks) never
 * showed. The light prompts now share one slot a week:
 *
 *   life       a player's life event (engine/content/player-life.ts)
 *   firstMonth a first-month beat other than the board check-ins and the
 *              agent's return for a promised raise (engine/content/first-month.ts)
 *   bye        the bye-week offer (engine/content/bye-week.ts)
 *   fanMeet    the fan meetup (engine/processors/event-processor.ts)
 *   media      a media interview or an equipment deal (engine/events-manager.ts)
 *
 * At most one of them arrives in a week. When several want the same week a
 * first-month beat goes first (the hand-written story of weeks 2-12 has a
 * week for each beat and is lost once it slips MAX_DRIFT_WEEKS; the one that
 * slipped most leads). Among the others the pool that has been absent longest
 * takes it, the life event first on a tie. Reactive story decisions (slump,
 * standoff, streaks, the board, press conferences, offers) are outside the
 * budget and never wait for it.
 *
 * Deterministic: reads the save only (the events log and the `once:` records
 * the compactor keeps). No RNG draw, no Date.now.
 */

import type { GameEventSaveData, GameSave } from "../save-types"

export type LightPool = "life" | "firstMonth" | "bye" | "fanMeet" | "media"

/** The first-month beats inside the budget (the board check-ins and the raise are pinned outside it). */
export const LIGHT_FIRST_MONTH_BEATS: ReadonlySet<string> = new Set(["sponsors", "agent", "chance", "streamer", "fanClub", "scrimPartner"])

/** Tie-break when two pools have been absent equally long. */
const TIE_ORDER: readonly LightPool[] = ["life", "bye", "fanMeet", "media", "firstMonth"]

/** The pool of a light prompt (a decision event), or null for anything else. */
export function lightPoolOf(e: Pick<GameEventSaveData, "id" | "choices">): LightPool | null {
    if (!Array.isArray(e.choices) || e.choices.length === 0) return null
    const id = e.id
    if (id.startsWith("life_")) return id.startsWith("life_fu_") ? null : "life"
    if (id.startsWith("bye_week_")) return "bye"
    if (id.startsWith("fan_meet_")) return "fanMeet"
    if (id.startsWith("media_interview_") || id.startsWith("equipment_deal_")) return "media"
    // First-month decisions: fm_<beat>_<week> (follow-ups, fm_<beat>_fu_<week>, are messages).
    const beat = /^fm_([A-Za-z]+)_\d+$/.exec(id)?.[1]
    return beat && LIGHT_FIRST_MONTH_BEATS.has(beat) ? "firstMonth" : null
}

/** The light prompts that arrived this week (answered or not). */
export function lightPromptsThisWeek(save: Pick<GameSave, "eventsLog" | "currentWeek">): GameEventSaveData[] {
    return save.eventsLog.filter(e => e.week === save.currentWeek && lightPoolOf(e) !== null)
}

const FM_RECORD = /^once:fm:([A-Za-z]+)\|w=(\d+)/
const LIFE_RECORD = /^once:life:s\d+:w(\d+):/

/** The last week the pool raised a prompt before this week, or 0 when it never did. */
export function lastLightWeek(save: Pick<GameSave, "eventsLog" | "acknowledgedEventIds" | "currentWeek">, pool: LightPool): number {
    let last = 0
    for (const e of save.eventsLog) {
        if (e.week < save.currentWeek && e.week > last && lightPoolOf(e) === pool) last = e.week
    }
    // The events log is trimmed; the once records are kept.
    if (pool === "firstMonth" || pool === "life") {
        for (const id of save.acknowledgedEventIds ?? []) {
            const m = pool === "life" ? LIFE_RECORD.exec(id) : FM_RECORD.exec(id)
            if (!m) continue
            if (pool === "firstMonth" && !LIGHT_FIRST_MONTH_BEATS.has(m[1])) continue
            const week = Number(pool === "life" ? m[1] : m[2])
            if (week < save.currentWeek && week > last) last = week
        }
    }
    return last
}

/** A pool that wants this week's slot. `slipped`: weeks a first-month beat already waited; `lastChance`: it is dropped if it does not go now. */
export interface LightClaim { pool: LightPool; slipped?: number; lastChance?: boolean }

/** The claims in the order they get the slot: a first-month beat (the one that slipped most), then absent longest, then TIE_ORDER. */
export function rankLightClaims(save: Pick<GameSave, "eventsLog" | "acknowledgedEventIds" | "currentWeek">, claims: readonly LightClaim[]): LightClaim[] {
    const story = (c: LightClaim) => (c.pool === "firstMonth" ? 1 + (c.slipped ?? 0) + (c.lastChance ? 100 : 0) : 0)
    const absent = (c: LightClaim) => save.currentWeek - lastLightWeek(save, c.pool)
    return [...claims].sort((a, b) => story(b) - story(a) || absent(b) - absent(a) || TIE_ORDER.indexOf(a.pool) - TIE_ORDER.indexOf(b.pool))
}

/**
 * May `claim` raise its prompt now? Only while no light prompt arrived this
 * week, and only when no other pool that wants the week (`rivals`) ranks first.
 */
export function lightSlotFor(save: Pick<GameSave, "eventsLog" | "acknowledgedEventIds" | "currentWeek">, claim: LightClaim, rivals: readonly LightClaim[] = []): boolean {
    if (lightPromptsThisWeek(save).length > 0) return false
    return rankLightClaims(save, [claim, ...rivals])[0] === claim
}
