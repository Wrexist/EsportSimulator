/**
 * A rival from day one (first-hours content, 2026-11-29).
 *
 * At career start the managed club gets one rival: the club in the same
 * league division (so the same region) closest to it in world ranking, ties
 * to the higher-ranked club, then by id. The pick reads the save only. The
 * reason is one line from a small pool, chosen by a hash of the save id and
 * the rival's id (no RNG draw).
 *
 * It reuses the rivalry model (engine/history-tracker.ts): both clubs get a
 * RivalryData record marked `career`, intensity HEATED, so the first meeting
 * already counts as a derby everywhere the game reads one (derby stakes on
 * morale and fans, the match intro, the live banner, the press conference,
 * the rivalry storyline through biggestRival). updateRivalries keeps a
 * career rivalry at HEATED or above.
 *
 * New careers only (initializeNewGame, initializeCustomTeam). Not in a Draft
 * Cup or Weekly Challenge, and a pro career drops it (clearCareerRival).
 * Older saves have no `career` record and nothing changes for them.
 *
 * Engine safe: no store, no React. Deterministic: no RNG.
 */

import type { CareerRivalInfo, GameSave, MatchSaveData, RivalryData, TeamSaveData } from "../save-types"
import { deriveSeed } from "../rng"
import { divisionOfTeam } from "../season/regional-league"
import { eventText, divisionRef } from "@/lib/news-ref"
import { weekRef } from "@/lib/season-week"
import type { TextParam, TextRef } from "@/lib/i18n"

/** The reason pool. "player" needs a player on the rival's roster to name. */
export const RIVAL_REASONS = ["city", "player", "final", "spat", "sponsor", "promotion"] as const
export type RivalReason = (typeof RIVAL_REASONS)[number]
/** The reasons that fit a club founded the day the career starts (no past seasons, no former players). */
export const NEW_CLUB_REASONS: readonly RivalReason[] = ["city", "spat"]

export const CAREER_RIVAL_EVENT_PREFIX = "career_rival_"

const rankOf = (t: Pick<TeamSaveData, "worldRanking"> | undefined) => (t?.worldRanking && t.worldRanking > 0 ? t.worldRanking : 999)
const official = (m: { isScrim?: boolean; tournamentId?: string | null }) => !m.isScrim && !!m.tournamentId && m.tournamentId !== "SCRIM"

/** The club's career rival record, if it has one. */
export function careerRivalOf(team: Pick<TeamSaveData, "rivalries"> | undefined): RivalryData | undefined {
    return team?.rivalries?.find(r => !!r.career)
}

/** True when the two clubs are career rivals (either side's record). */
export function isCareerRivalMatch(a: Pick<TeamSaveData, "id" | "rivalries"> | undefined, b: Pick<TeamSaveData, "id" | "rivalries"> | undefined): boolean {
    if (!a || !b) return false
    return careerRivalOf(a)?.opponentTeamId === b.id || careerRivalOf(b)?.opponentTeamId === a.id
}

export interface CareerRivalPick {
    rival: TeamSaveData
    info: CareerRivalInfo
}

/**
 * The rival for this club: same division, closest world ranking, not itself.
 * Null when the club plays no league or its division has no other club.
 */
export function pickCareerRival(save: Pick<GameSave, "teams" | "players" | "league" | "saveId" | "currentWeek">, teamId: string): CareerRivalPick | null {
    const team = save.teams.find(t => t.id === teamId)
    const division = divisionOfTeam(save, teamId)
    if (!team || !division) return null
    const mine = rankOf(team)
    const candidates = division.teamIds
        .filter(id => id !== teamId)
        .map(id => save.teams.find(t => t.id === id))
        .filter((t): t is TeamSaveData => !!t)
        .sort((a, b) => Math.abs(rankOf(a) - mine) - Math.abs(rankOf(b) - mine) || rankOf(a) - rankOf(b) || a.id.localeCompare(b.id))
    const rival = candidates[0]
    if (!rival) return null
    const roster = rival.rosterIds.map(id => save.players.find(p => p.id === id)).filter(p => !!p)
    // A club founded today (Create your own team) has no history: only the reasons that need none.
    const pool = team.customTeam ? NEW_CLUB_REASONS : RIVAL_REASONS.filter(r => r !== "player" || roster.length > 0)
    const h = deriveSeed(save.saveId, "career-rival", rival.id)
    const reason = pool[h % pool.length]
    const info: CareerRivalInfo = { reason, since: save.currentWeek }
    if (reason === "player") {
        const p = roster[(h >>> 8) % roster.length]!
        info.playerName = p.nickname || p.name
    }
    return { rival, info }
}

function rivalryRecord(opponentTeamId: string, info: CareerRivalInfo, existing: RivalryData | undefined): RivalryData {
    const base: RivalryData = existing ?? { opponentTeamId, matchesPlayed: 0, wins: 0, losses: 0, lastPlayed: info.since, intensity: "HEATED" }
    return { ...base, intensity: base.intensity === "FIERCE" ? "FIERCE" : "HEATED", career: { ...info } }
}

/** The managed club's next official fixture against the club. */
export function nextMeeting(save: Pick<GameSave, "scheduledMatches">, teamId: string, rivalId: string): MatchSaveData | undefined {
    return save.scheduledMatches
        .filter(m => official(m) && ((m.homeTeamId === teamId && m.awayTeamId === rivalId) || (m.homeTeamId === rivalId && m.awayTeamId === teamId)))
        .sort((a, b) => a.week - b.week || (a.day ?? 6) - (b.day ?? 6) || a.id.localeCompare(b.id))[0]
}

/** Where a fixture is played, as a translatable value. */
function whereRef(save: Pick<GameSave, "tournaments">, m: Pick<MatchSaveData, "tournamentId" | "stage">): TextParam {
    if (m.tournamentId?.startsWith("league_")) {
        const division = String(m.stage ?? "").split(" · ")[0]
        return division ? divisionRef(division) : { key: "sl.theLeague" }
    }
    return save.tournaments.find(t => t.id === m.tournamentId)?.name ?? { key: "sl.theEvent" }
}

/** The reason as one full sentence ("IC BANGA play in the same city..."). */
export function rivalReasonRef(info: CareerRivalInfo, club: string, rival: string): TextRef {
    return { key: `rival.why.${info.reason}`, params: { club, rival, player: info.playerName ?? "" } }
}

/** The reason in two to four words ("Same city"), for the match screens. */
export function rivalShortRef(info: CareerRivalInfo): TextRef {
    return { key: `rival.short.${info.reason}`, params: { player: info.playerName ?? "" } }
}

/**
 * New career: pick the rival, record it on both clubs and tell the manager
 * in the inbox. Does nothing when the club already has a career rival, in a
 * Draft Cup or pro career, or when no rival can be chosen. Returns the pick.
 */
export function seedCareerRival(save: GameSave, teamId: string): CareerRivalPick | null {
    if (save.draftCup || save.proCareer) return null
    const team = save.teams.find(t => t.id === teamId)
    if (!team || careerRivalOf(team)) return null
    const pick = pickCareerRival(save, teamId)
    if (!pick) return null
    const { rival, info } = pick
    team.rivalries = [...(team.rivalries ?? []).filter(r => r.opponentTeamId !== rival.id), rivalryRecord(rival.id, info, team.rivalries?.find(r => r.opponentTeamId === rival.id))]
    rival.rivalries = [...(rival.rivalries ?? []).filter(r => r.opponentTeamId !== team.id), rivalryRecord(team.id, info, rival.rivalries?.find(r => r.opponentTeamId === team.id))]

    const id = `${CAREER_RIVAL_EVENT_PREFIX}${team.id}`
    if (!save.eventsLog.some(e => e.id === id)) {
        const first = nextMeeting(save, team.id, rival.id)
        const reason = rivalReasonRef(info, team.name, rival.name)
        const message: TextRef = first
            ? { key: "rival.inbox.m", params: { reason, rival: rival.name, week: weekRef(first.week), where: whereRef(save, first) } }
            : { key: "rival.inbox.mLater", params: { reason, rival: rival.name } }
        save.eventsLog.push({
            id,
            type: "MEDIA",
            week: save.currentWeek,
            acknowledged: false,
            data: { ...eventText({ key: "rival.inbox.t", params: { rival: rival.name } }, message), severity: "info", teamId: team.id, rivalTeamId: rival.id },
        } as GameSave["eventsLog"][number])
    }
    return pick
}

/** A pro career has its own story: the manager's rival goes (both records and the inbox note). */
export function clearCareerRival(save: GameSave): void {
    for (const t of save.teams) {
        if (t.rivalries?.some(r => r.career)) {
            // A record that only existed for the rival (no meeting yet) goes; a played one keeps its history.
            t.rivalries = t.rivalries.filter(r => !r.career || r.matchesPlayed > 0).map(r => {
                if (!r.career) return r
                const { career: _career, ...rest } = r
                return rest
            })
        }
    }
    save.eventsLog = save.eventsLog.filter(e => !e.id.startsWith(CAREER_RIVAL_EVENT_PREFIX))
}

/**
 * True when the opponent is the managed club's career rival. For the own-result
 * news story (engine/content/own-result-news.ts ownResultStory) to give a
 * derby its own angle; this module writes no result news of its own.
 */
export function isCareerRival(save: Pick<GameSave, "teams" | "playerTeamId">, opponentId: string): boolean {
    return careerRivalOf(save.teams.find(t => t.id === save.playerTeamId))?.opponentTeamId === opponentId
}

/** The career rival's reason (full sentence) as a translatable value, or null when the opponent is not the rival. */
export function careerRivalReasonRef(save: Pick<GameSave, "teams" | "playerTeamId">, opponentId: string): TextRef | null {
    const team = save.teams.find(t => t.id === save.playerTeamId)
    const r = careerRivalOf(team)
    const rival = save.teams.find(t => t.id === opponentId)
    return team && rival && r?.career && r.opponentTeamId === opponentId ? rivalReasonRef(r.career, team.name, rival.name) : null
}

/** The career rival info between two clubs (either side's record), for the match screens. */
export function careerRivalInfoBetween(a: Pick<TeamSaveData, "id" | "rivalries"> | undefined, b: Pick<TeamSaveData, "id" | "rivalries"> | undefined): CareerRivalInfo | undefined {
    if (!a || !b) return undefined
    const ra = careerRivalOf(a)
    if (ra?.opponentTeamId === b.id) return ra.career
    const rb = careerRivalOf(b)
    return rb?.opponentTeamId === a.id ? rb.career : undefined
}

/** "leads 1–0" from the club's side of its record against the opponent, as a translatable value. */
export function rivalryHeadToHeadRef(team: Pick<TeamSaveData, "rivalries"> | undefined, opponentId: string): TextRef | null {
    const r = team?.rivalries?.find(x => x.opponentTeamId === opponentId)
    if (!r) return null
    return { key: r.wins > r.losses ? "press.h2h.lead" : r.wins < r.losses ? "press.h2h.trail" : "press.h2h.level", params: { w: r.wins, l: r.losses } }
}
