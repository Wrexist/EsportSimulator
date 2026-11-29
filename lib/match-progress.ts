/**
 * The result screen's two progress rows (progression update A2): the manager
 * XP this match was worth, and the regional league place after it.
 *
 * Both read the save as it is now, so they only claim what is still true:
 * the "to level" part and the league place show only for the club's latest
 * match (after it, nothing else has moved the bar or the table yet). An older
 * result shows the XP amount alone and no league line.
 */

import type { CompletedMatchSaveData, GameSave } from "@/engine/save-types"
import { managerXpProgress } from "@/engine/manager-progression"
import { isScrimMatch, matchManagerXpAmount } from "@/engine/processors/match-manager-xp"
import { divisionWithPendingResults } from "@/engine/season/regional-league"
import { bottomLevelOf, clubFixtures, isLeagueFixture, leagueTableRows, tableSituation, type TableSituation } from "@/components/league/league-view"

/** Mode flags as the store holds them (null or absent when off). */
interface ModeFlags {
    playerTeamId?: string | null
    draftCup?: unknown
    proCareer?: { retiredWeek?: number | null } | null
    sandbox?: unknown
}

export type ResultLeagueSource = Pick<GameSave, "league" | "completedMatches"> & ModeFlags
export type ResultXpSource = Pick<GameSave, "managerDetails" | "staff" | "completedMatches" | "currentWeek"> & ModeFlags

/** No manager rows in a Draft Cup or Weekly Challenge, in an active pro career, or in a sandbox (it gives no manager XP). */
function managerRowsOff(s: ModeFlags): boolean {
    return !!s.draftCup || (!!s.proCareer && s.proCareer.retiredWeek == null) || !!s.sandbox
}

const involves = (m: Pick<CompletedMatchSaveData, "homeTeamId" | "awayTeamId">, teamId: string) => m.homeTeamId === teamId || m.awayTeamId === teamId

/** True when this is the managed club's most recent played match and its week is still running. */
export function isLatestClubMatch(s: Pick<GameSave, "completedMatches" | "currentWeek">, match: CompletedMatchSaveData, teamId: string): boolean {
    if (match.week !== s.currentWeek) return false
    for (let i = s.completedMatches.length - 1; i >= 0; i--) {
        const m = s.completedMatches[i]
        if (involves(m, teamId)) return m.id === match.id
    }
    return false
}

export interface ResultManagerXp {
    amount: number
    /**
     * toNext: "+100 · 340 to level 4"; reached: this match raised the level;
     * amount: the amount alone (an older match, or the level cap).
     */
    kind: "toNext" | "reached" | "amount"
    /** Level now. */
    level: number
    xpToNext: number
    /** 0-100 through the current level. */
    pct: number
}

/**
 * The manager XP row for a result, or null where the row does not belong.
 * A match records what its own gain did (`managerXp`: amount, level before
 * and after), so a club goal paid right after it cannot make the row claim or
 * miss a level. Older matches without that record fall back to the amount
 * the rules give and a guess from the bar.
 */
export function resultManagerXp(s: ResultXpSource, match: CompletedMatchSaveData | null | undefined): ResultManagerXp | null {
    const teamId = s.playerTeamId
    if (!match || !teamId || !s.managerDetails || managerRowsOff(s) || !involves(match, teamId)) return null
    // A forfeit is not played: no maps, and no manager XP.
    if (!match.result?.maps?.length) return null
    const stored = storedManagerXp(match.managerXp)
    const own = match.homeTeamId === teamId ? match.result.homeScore : match.result.awayScore
    const other = match.homeTeamId === teamId ? match.result.awayScore : match.result.homeScore
    const amount = stored ? stored.amount : matchManagerXpAmount(s as unknown as GameSave, teamId, own > other, isScrimMatch(match))
    if (!(amount > 0)) return null
    const prog = managerXpProgress(s.managerDetails)
    const base = { amount, level: prog.level, xpToNext: prog.xpToNext, pct: prog.pct }
    if (!isLatestClubMatch(s, match, teamId)) return { ...base, kind: "amount" }
    if (stored) {
        if (stored.toLevel > stored.fromLevel) {
            // The level this match reached; a later gain may have gone past it since.
            const past = prog.level > stored.toLevel
            return { amount, kind: "reached", level: stored.toLevel, xpToNext: past ? 0 : prog.xpToNext, pct: past ? 100 : prog.pct }
        }
        return { ...base, kind: prog.atCap ? "amount" : "toNext" }
    }
    // Older match: XP inside the level smaller than this match's gain means the
    // gain crossed a level line (nothing else has added XP since, see isLatestClubMatch).
    if (prog.level > 1 && s.managerDetails.xp < amount) return { ...base, kind: "reached" }
    return { ...base, kind: prog.atCap ? "amount" : "toNext" }
}

/** The match's own XP record when it is well formed (saves are read defensively). */
function storedManagerXp(v: CompletedMatchSaveData["managerXp"] | unknown): { amount: number; fromLevel: number; toLevel: number } | null {
    const r = v as { amount?: unknown; fromLevel?: unknown; toLevel?: unknown } | null | undefined
    if (!r || typeof r !== "object") return null
    const ok = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n)
    return ok(r.amount) && ok(r.fromLevel) && ok(r.toLevel) ? { amount: r.amount, fromLevel: r.fromLevel, toLevel: r.toLevel } : null
}

export interface ResultLeagueLine {
    position: number
    size: number
    situation: TableSituation | null
}

/** "2nd of 10 · in the promotion places" for the club's latest league match of the current split; null otherwise. */
export function resultLeagueLine(s: ResultLeagueSource, match: CompletedMatchSaveData | null | undefined): ResultLeagueLine | null {
    const teamId = s.playerTeamId
    if (!match || !teamId || s.draftCup || (s.proCareer && s.proCareer.retiredWeek == null) || !isLeagueFixture(match) || !involves(match, teamId)) return null
    const split = s.league?.current
    const raw = split?.divisions.find(d => d.id === match.tournamentId && d.teamIds.includes(teamId))
    if (!split || !raw) return null
    const division = divisionWithPendingResults(raw, s.completedMatches)
    // The table speaks for this match only while it is the club's latest league result.
    const latest = clubFixtures(division, teamId).played.sort((a, b) => b.fixture.round - a.fixture.round || b.fixture.week - a.fixture.week)[0]
    if (!latest || latest.fixture.id !== match.id) return null
    const rows = leagueTableRows(division, bottomLevelOf(split, division.region), teamId)
    const me = rows.find(r => r.isPlayer)
    if (!me) return null
    return { position: me.position, size: rows.length, situation: tableSituation(rows, teamId, division.level) }
}
