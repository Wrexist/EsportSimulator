/**
 * A week with no match (first-hours beats, 2026-11-29; PROPOSAL item 6).
 *
 * The playthrough's week 6 had no fixture and nothing to do: one Continue
 * covered seven days. When the managed club has no match this week and is
 * not waiting on a running event, the club office asks what to do with it:
 * a short bootcamp (form and chemistry up, costs money and some fatigue), a
 * show match on stream for the fans (money and followers, tired legs and a
 * looser squad), a media day (followers and reputation, which sponsors look
 * at, a morale cost) or a normal training week (the default, no effect).
 *
 * An ordinary inbox decision (Home's Decisions panel lists it too): the
 * answer goes through applyChoiceEffects, the chips state each effect, the
 * deadline is this week (engine/decision-deadlines.ts `bye_week_`). At most
 * one offer per FIRST_HOURS_BEATS.BYE_WEEK.COOLDOWN_WEEKS. Not in a Draft
 * Cup and not in an active pro career (the club's business is the staff's).
 *
 * Deterministic: reads the save only, no RNG.
 */

import type { GameEventSaveData, GameSave, TeamSaveData, TournamentSaveData } from "../save-types"
import type { ChoiceEffects } from "../event-choice"
import { FIRST_HOURS_BEATS } from "@/lib/balance-tuning"
import { choiceText, eventText } from "@/lib/news-ref"
import { weekOfSeason } from "@/lib/season-week"
import type { TextRef } from "@/lib/i18n"

const T = FIRST_HOURS_BEATS.BYE_WEEK

export const BYE_WEEK_PREFIX = "bye_week_"
export const BYE_WEEK_TYPE = "BYE_WEEK"
export const byeWeekEventId = (week: number) => `${BYE_WEEK_PREFIX}${week}`

type ByeSave = Pick<GameSave, "currentWeek" | "teams" | "players" | "scheduledMatches" | "tournaments" | "eventsLog" | "league" | "draftCup" | "proCareer" | "gameOverReason">

/** Still in a running event this week: a bracket match to play, or not knocked out yet. */
function stillInEvent(t: TournamentSaveData, teamId: string, week: number): boolean {
    if (t.isCompleted || !t.teamIds?.includes(teamId) || week < t.startWeek || week > t.endWeek) return false
    const bracket = (t.playoffBracket ?? []).filter(m => m.homeTeamId === teamId || m.awayTeamId === teamId)
    if (bracket.some(m => !m.isCompleted)) return true
    return !bracket.some(m => m.isCompleted && m.loserId === teamId)
}

/** True when the managed club has no official match this week and no event waiting on it. */
export function isByeWeek(save: ByeSave, teamId: string): boolean {
    const week = save.currentWeek
    const plays = save.scheduledMatches.some(m => m.week === week && !m.isScrim && (m.homeTeamId === teamId || m.awayTeamId === teamId))
    if (plays) return false
    return !(save.tournaments ?? []).some(t => stillInEvent(t, teamId, week))
}

/** Followers a beat adds: a share of the club's followers, within FANS_MIN..FANS_MAX. */
export function byeWeekFans(team: Pick<TeamSaveData, "followers">, share: number): number {
    const raw = Math.round(((team.followers ?? 0) * share) / 50) * 50
    return Math.max(T.FANS_MIN, Math.min(T.FANS_MAX, raw))
}

/** The answers and their effects for this club (also used by the tests). */
export function byeWeekChoices(team: Pick<TeamSaveData, "followers" | "sponsors">, opponentName: string | null): Array<{ id: string; text: string; ref: TextRef; effects: ChoiceEffects }> {
    const sponsor = (team.sponsors ?? []).find(s => s.remainingWeeks === undefined || s.remainingWeeks > 0)?.name
    return [
        { id: "bootcamp", ...choiceText({ key: "bye.c.bootcamp" }), effects: { money: -T.BOOTCAMP_COST, form: T.BOOTCAMP_FORM, chemistry: T.BOOTCAMP_CHEMISTRY, fatigue: T.BOOTCAMP_FATIGUE } },
        {
            id: "exhibition",
            ...choiceText(opponentName ? { key: "bye.c.exhibitionVs", params: { club: opponentName } } : { key: "bye.c.exhibition" }),
            effects: { money: T.EXHIBITION_MONEY, fans: byeWeekFans(team, T.EXHIBITION_FANS_SHARE), fatigue: T.EXHIBITION_FATIGUE, chemistry: T.EXHIBITION_CHEMISTRY },
        },
        {
            id: "media",
            ...choiceText(sponsor ? { key: "bye.c.mediaSponsor", params: { sponsor } } : { key: "bye.c.media" }),
            effects: { fans: byeWeekFans(team, T.MEDIA_FANS_SHARE), reputation: T.MEDIA_REPUTATION, morale: T.MEDIA_MORALE },
        },
        { id: "normal", ...choiceText({ key: "bye.c.normal" }), effects: {} },
    ]
}

/** A club for the show match: the division neighbour closest in the table, else the next club by ranking. */
function showMatchOpponent(save: ByeSave, team: TeamSaveData): string | null {
    const div = save.league?.current?.divisions.find(d => d.teamIds.includes(team.id))
    if (div) {
        const i = div.standings.findIndex(s => s.teamId === team.id)
        const id = div.standings[i + 1]?.teamId ?? div.standings[i - 1]?.teamId
        const name = id ? save.teams.find(t => t.id === id)?.name : undefined
        if (name) return name
    }
    const rank = team.worldRanking ?? 999
    const near = save.teams.filter(t => t.id !== team.id && t.region === team.region)
        .sort((a, b) => Math.abs((a.worldRanking ?? 999) - rank) - Math.abs((b.worldRanking ?? 999) - rank) || a.id.localeCompare(b.id))[0]
    return near?.name ?? null
}

/** The club's voice for the question: its in-game leader, else its first player. */
function leaderName(save: ByeSave, team: TeamSaveData): string | null {
    const squad = team.rosterIds.slice(0, 5).map(id => save.players.find(p => p.id === id)).filter((p): p is NonNullable<typeof p> => !!p)
    const igl = squad.find(p => String(p.role).toUpperCase() === "IGL") ?? squad[0]
    return igl?.nickname ?? null
}

/** The offer for this week, or null when the week has a match, the cooldown runs, or the mode has none. */
export function byeWeekOffer(save: ByeSave, teamId: string): GameEventSaveData | null {
    if (save.draftCup || save.gameOverReason) return null
    if (save.proCareer && save.proCareer.retiredWeek == null) return null
    const team = save.teams.find(t => t.id === teamId)
    if (!team || !isByeWeek(save, teamId)) return null
    const week = save.currentWeek
    if (save.eventsLog.some(e => e.id.startsWith(BYE_WEEK_PREFIX) && week - e.week < T.COOLDOWN_WEEKS)) return null
    const next = save.scheduledMatches
        .filter(m => m.week > week && !m.isScrim && (m.homeTeamId === teamId || m.awayTeamId === teamId))
        .sort((a, b) => a.week - b.week || (a.day ?? 0) - (b.day ?? 0))[0]
    const oppName = next ? save.teams.find(t => t.id === (next.homeTeamId === teamId ? next.awayTeamId : next.homeTeamId))?.name : undefined
    const name = leaderName(save, team)
    const message: TextRef = {
        key: name ? "bye.m" : "bye.mNoName",
        params: {
            team: team.name,
            ...(name ? { name } : {}),
            next: oppName && next ? { key: "bye.next", params: { opp: oppName, week: weekOfSeason(next.week) } } : "",
        },
    }
    return {
        id: byeWeekEventId(week),
        type: BYE_WEEK_TYPE,
        week,
        acknowledged: false,
        // The answer is this week's: the next tick applies the default (decision-deadlines would allow one more week).
        data: { ...eventText({ key: "bye.t" }, message), teamId, deadlineWeek: week },
        choices: byeWeekChoices(team, showMatchOpponent(save, team)) as unknown as GameEventSaveData["choices"],
    }
}

/** Week tick hook (event step): add this week's offer. Returns 1 when one was added. */
export function generateByeWeekOffer(save: GameSave, teamId: string): number {
    const offer = byeWeekOffer(save, teamId)
    if (!offer || save.eventsLog.some(e => e.id === offer.id)) return 0
    save.eventsLog.push(offer)
    return 1
}
