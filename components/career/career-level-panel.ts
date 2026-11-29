/**
 * Which manager level panel the Career page shows (app/career/page.tsx):
 * an active pro career shows the pro's panel instead; a Draft Cup or Weekly
 * Challenge run shows none (the run has no manager level to grow); a sandbox
 * career shows the level and its ladder without the XP bar, with a note that
 * it earns no XP; every other career shows the full panel.
 */
import { managerXpBlocked } from "@/engine/manager-progression"

export type CareerLevelPanel = "pro" | "none" | "noXp" | "full"

export function careerLevelPanel(s: { draftCup?: unknown; sandbox?: unknown; proCareer?: { retiredWeek?: number | null } | null }): CareerLevelPanel {
    if (s.proCareer && s.proCareer.retiredWeek == null) return "pro"
    if (s.draftCup) return "none"
    return managerXpBlocked(s) ? "noXp" : "full"
}
