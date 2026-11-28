/**
 * Mid-round coach calls (roadmap R2, "coach the round").
 *
 * While the live radar plays a round, the manager may make a call for their
 * team: the round is played again from the same seed with the call taking
 * effect at that second (round-sim/sight.ts), so everything before the call
 * stays exactly as it was shown and only what follows changes. The round
 * played without the call is kept as the comparison: the result screen says
 * whether the call won or lost the round.
 */

import { t } from "@/lib/i18n"
import type { RoundResult } from "@/types"
import type { RoundMap, RoundScript } from "./round-script-types"
import { navGraphFor } from "./round-script-nav"
import { expandLegs, type RoundMoves } from "./round-sim/moves"
import { COACH_HOLD_REACH } from "./round-sim/sight"

export type CoachCallKind = "go" | "swing" | "rotateA" | "rotateB" | "hold" | "save"

export interface CoachCall {
    /** Round seconds (engine clock) when the call is made. */
    t: number
    kind: CoachCallKind
}

/** A call as recorded on the round: what the round would have been without it. */
export interface CoachCallRecord extends CoachCall {
    /** The managed team's result in the same round played with the earlier calls but without this one. */
    without: "won" | "lost"
}

export const COACH_CALLS_PER_ROUND = 2
/** Round seconds between two calls in the same round. */
export const COACH_CALL_COOLDOWN = 10
/** No call in the first seconds of the round (the plan is still being set). */
export const COACH_CALL_FIRST = 3

export const T_CALLS: readonly CoachCallKind[] = ["go", "swing", "save"]
export const CT_CALLS: readonly CoachCallKind[] = ["rotateA", "rotateB", "hold", "save"]

/** The call's button label in the active language. */
export const coachCallLabel = (kind: CoachCallKind): string => t(`coach.${kind}`)

/** What the call does, in the active language. */
export const coachCallHint = (kind: CoachCallKind): string => t(`coach.hint.${kind}`)

export function coachCallsFor(ct: boolean): readonly CoachCallKind[] {
    return ct ? CT_CALLS : T_CALLS
}

export interface CoachCallState {
    /** Round seconds on the engine clock. */
    t: number
    ct: boolean
    calls: readonly CoachCall[]
    planted: boolean
    over: boolean
    /** No T is within reach of a site yet: "Hold for retake" has nothing to give up (MATCHENGINE-05). */
    noSite?: boolean
}

/** Why a call cannot be made now, or null when it can. */
export function coachCallBlocked(kind: CoachCallKind, s: CoachCallState): string | null {
    if (s.over) return t("coach.blocked.over")
    if (!coachCallsFor(s.ct).includes(kind)) return t("coach.blocked.side")
    if (s.calls.length >= COACH_CALLS_PER_ROUND) return t("coach.blocked.limit", { n: COACH_CALLS_PER_ROUND })
    if (s.t < COACH_CALL_FIRST) return t("coach.blocked.start")
    const wait = coachCallWait(s)
    if (wait !== null) return t("coach.blocked.wait", { s: wait })
    // After the plant only the CTs can still save; the Ts play it out.
    if (s.planted && (kind !== "save" || !s.ct)) return t("coach.blocked.planted")
    if (kind === "hold" && s.noSite) return t("coach.blocked.noSite")
    return null
}

type SeriesSides = { home: { team: { id: string }; players: readonly { id: string }[] }; away: { team: { id: string }; players: readonly { id: string }[] } }

/** Ids of the players on T in a recorded round. */
export function roundTIds(ctx: SeriesSides, round: Pick<RoundResult, "tTeam">): Set<string> {
    return new Set((round.tTeam === ctx.home.team.id ? ctx.home : ctx.away).players.map(p => p.id))
}

/**
 * MATCHENGINE-05: "Hold for retake" gives up the site the Ts are on, so it
 * waits until a T alive is within reach of a site, by the rule the engine's
 * hold uses (round-sim/sight.ts coachHold), read from the round's recorded
 * walks. Returns the check for a round second, or null when the round has no
 * walks to read (the call is then not held back).
 */
export function holdSiteCheck(round: Pick<RoundResult, "moves" | "events">, map: RoundMap, tIds: ReadonlySet<string>): ((t: number) => boolean) | null {
    const moves = round.moves as RoundMoves | undefined
    if (!moves || moves.v !== 1 || moves.ids.length !== moves.legs.length) return null
    let g: ReturnType<typeof navGraphFor>
    try { g = navGraphFor(map) } catch { return null }
    const sites = [g.siteNodes.A, g.siteNodes.B]
    const deathAt = new Map<string, number>()
    for (const e of round.events ?? []) if (e.type === "KILL" && e.victimId && !deathAt.has(e.victimId)) deathAt.set(e.victimId, e.time)
    const tracks: { track: ReturnType<typeof expandLegs>; diesAt: number }[] = []
    for (let i = 0; i < moves.ids.length; i++) {
        if (!tIds.has(moves.ids[i])) continue
        const track = expandLegs(g, moves.legs[i])
        if (track.some(p => p.node < 0 || p.node >= g.size)) return null
        tracks.push({ track, diesAt: deathAt.get(moves.ids[i]) ?? Infinity })
    }
    if (!tracks.length) return null
    return (at: number) => tracks.some(({ track, diesAt }) => {
        if (diesAt <= at) return false
        // The node last reached by `at` (the engine's body.node).
        let node = track[0].node
        for (const p of track) { if (p.t > at) break; node = p.node }
        return sites.some(s => g.dist(node, s) <= COACH_HOLD_REACH)
    })
}

/**
 * SMOKEA-02: the round second the round is decided on the radar: the bomb
 * defused or exploded, the CTs all dead, or the Ts all dead before a plant.
 * Undefined while it runs to time. From then on every call reads "The round
 * is over", not "No site under attack yet".
 */
export function roundDecidedAt(script: Pick<RoundScript, "bomb" | "deaths" | "sides">): number | undefined {
    const at: number[] = []
    if (script.bomb.defuse?.success) at.push(script.bomb.defuse.tEnd)
    if (script.bomb.explodeAt !== undefined) at.push(script.bomb.explodeAt)
    const plantT = script.bomb.plant?.t
    for (const side of ["CT", "T"] as const) {
        const ids = Object.keys(script.sides).filter(id => script.sides[id] === side)
        const deaths = ids.map(id => script.deaths.find(d => d.victimId === id)?.t)
        if (!ids.length || deaths.some(d => d === undefined)) continue
        const wiped = Math.max(...(deaths as number[]))
        if (side === "CT" || plantT === undefined || wiped < plantT) at.push(wiped)
    }
    return at.length ? Math.min(...at) : undefined
}

/** Whole seconds until the next call is allowed after the last one, or null when there is no wait. */
export function coachCallWait(s: CoachCallState): number | null {
    const last = s.calls[s.calls.length - 1]
    return last && s.t - last.t < COACH_CALL_COOLDOWN ? Math.ceil(COACH_CALL_COOLDOWN - (s.t - last.t)) : null
}
