/**
 * Promotion and relegation zones of a regional league table, with the
 * engine's rules (LEAGUE_TUNING.PROMOTED / RELEGATED). Pure and engine safe:
 * the week tick's report snapshot reads them (lib/week-progress.ts), and the
 * league screens reach them through components/league/league-view.ts.
 */

import type { LeagueRegion, LeagueSplit } from "@/engine/save-types"
import { LEAGUE_TUNING } from "@/lib/balance-tuning"

export type LeagueZone = "promotion" | "relegation" | null

/** Deepest division level of a region in this split (no relegation from it). */
export function bottomLevelOf(split: Pick<LeagueSplit, "divisions"> | undefined, region: LeagueRegion): number {
    const levels = (split?.divisions ?? []).filter(d => d.region === region).map(d => d.level)
    return levels.length ? Math.max(...levels) : 1
}

/**
 * Promotion/relegation zone of a table position, with the engine's rules:
 * the top PROMOTED go up unless this is division 1, the bottom RELEGATED go
 * down unless this is the region's lowest division.
 */
export function zoneFor(position: number, size: number, level: number, bottomLevel: number): LeagueZone {
    if (position < 1 || position > size) return null
    if (level > 1 && position <= LEAGUE_TUNING.PROMOTED) return "promotion"
    if (level < bottomLevel && position > size - LEAGUE_TUNING.RELEGATED) return "relegation"
    return null
}
