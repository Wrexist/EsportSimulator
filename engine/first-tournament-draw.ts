/**
 * FIXES-06: the first tournament draw of a career gets its own inbox line.
 *
 * Match-day reminders of tournament matches fold into the weekly round-up
 * (lib/inbox-digest.ts), which is right from the second one on. The first one
 * is the biggest fixture of the first hour (first hours playthrough: "Your team
 * faces 3DMaxx (world #13) on Fri" was only inside "Round-up: 4 smaller
 * updates"). So the career's first one keeps its own row, with a short title
 * that names the opponent, and the long line stays its body.
 *
 * Once per career: a `once:` id in acknowledgedEventIds (kept by the save
 * compactor). Not in a Draft Cup or Weekly Challenge run (every match there is
 * the cup). Reads the save only; no RNG.
 */
import type { GameEventSaveData, GameSave } from "./save-types"
import type { TextRef } from "@/lib/i18n"
import { tRefEn } from "@/lib/i18n"
import { isLeagueMatchId } from "./season/regional-league"

export const FIRST_DRAW_ONCE_ID = "once:first_tournament_draw"

/**
 * Called right after a tournament match-day reminder is added. When it is the
 * career's first, it gets the short title and the flag that keeps it out of
 * the round-up. Returns true when it was marked.
 */
export function markFirstTournamentDraw(
    save: Pick<GameSave, "draftCup" | "acknowledgedEventIds" | "completedMatches" | "playerTeamId">,
    event: GameEventSaveData,
    facts: { opponent: string; rank?: number | null; when: TextRef },
): boolean {
    if (save.draftCup) return false
    if (!event.id.startsWith("upcoming_match_")) return false
    const once = save.acknowledgedEventIds ?? (save.acknowledgedEventIds = [])
    if (once.includes(FIRST_DRAW_ONCE_ID)) return false
    once.push(FIRST_DRAW_ONCE_ID)
    // A career that has already played a tournament match (an older save) has had its first draw.
    const mine = (m: { homeTeamId: string; awayTeamId: string }) => m.homeTeamId === save.playerTeamId || m.awayTeamId === save.playerTeamId
    if ((save.completedMatches ?? []).some(m => mine(m) && !!m.tournamentId && !m.isScrim && !isLeagueMatchId(m.id))) return false
    const titleRef: TextRef = facts.rank
        ? { key: "evn.firstDraw.t", params: { opp: facts.opponent, rank: facts.rank, when: facts.when } }
        : { key: "evn.firstDraw.tNoRank", params: { opp: facts.opponent, when: facts.when } }
    event.data = { ...(event.data ?? {}), title: tRefEn(titleRef), titleRef, firstDraw: true }
    return true
}

