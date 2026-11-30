/**
 * Weekly division round-up (first-hours content): one short news item after
 * each league week the managed club's division played. Who leads, where the
 * club stands and how far it is from the promotion places, and the next
 * opponent with its best player.
 *
 * Pure and deterministic: reads the save only (no RNG). Called from the week
 * tick's narrative step after the league tables were updated. Once per week
 * and division (stable id).
 */

import type { GameSave, NewsFeedItem } from "@/engine/save-types"
import { ORDINAL_REF, JOIN_REF, type TextRef } from "@/lib/i18n"
import { divisionRef, newsText } from "@/lib/news-ref"
import { FIRST_HOURS_NEWS, LEAGUE_TUNING } from "@/lib/balance-tuning"
import { divisionWithPendingResults, nextLeagueFixture, weekOfSeason } from "@/engine/season/regional-league"
import { playerOvr } from "@/lib/week-progress"

export const ROUNDUP_ID_PREFIX = "news_roundup_"

type RoundupSave = Pick<GameSave, "currentWeek" | "playerTeamId" | "league" | "completedMatches" | "teams" | "players" | "newsFeed"> & { draftCup?: unknown }

/** The round-up item for this week, or null when there is none to write (no league week, Draft Cup, already written). */
export function divisionRoundup(save: RoundupSave): NewsFeedItem | null {
    if (save.draftCup) return null
    const split = save.league?.current
    const own = save.playerTeamId
    const raw = split && !split.completed ? split.divisions.find(d => d.teamIds.includes(own)) : undefined
    if (!raw || raw.completed) return null
    // A league week: the division had fixtures in the week just played.
    const lastWeek = save.currentWeek - 1
    if (!raw.fixtures.some(f => f.week === lastWeek)) return null
    const id = `${ROUNDUP_ID_PREFIX}${raw.id}_w${save.currentWeek}`
    if (save.newsFeed.some(n => n.id === id)) return null

    const div = divisionWithPendingResults(raw, save.completedMatches)
    const table = div.standings
    const i = table.findIndex(s => s.teamId === own)
    if (i < 0 || table[i].played === 0) return null
    const me = table[i]
    const name = (teamId: string) => save.teams.find(t => t.id === teamId)?.name ?? teamId
    const ownName = name(own)
    const division = divisionRef(div.name)
    const pos = { key: ORDINAL_REF, count: i + 1 }
    const leader = table[0]

    const parts: TextRef[] = []
    if (i === 0) {
        const gap = me.points - (table[1]?.points ?? me.points)
        parts.push(gap > 0 ? { key: "nw.roundup.leading", count: gap, params: { own: ownName } } : { key: "nw.roundup.leadingTied", params: { own: ownName } })
    } else {
        parts.push({ key: "nw.roundup.leader", count: leader.points, params: { leader: name(leader.teamId) } })
        const promoted = div.level > 1 ? LEAGUE_TUNING.PROMOTED : 0
        if (promoted > 0 && i < promoted) parts.push({ key: "nw.roundup.promo", count: me.points, params: { own: ownName, pos } })
        else {
            // Division 1 has no promotion: the gap is to the leader.
            const target = promoted > 0 ? table[promoted - 1] : leader
            const gap = target.points - me.points
            parts.push(gap > 0
                ? { key: promoted > 0 ? "nw.roundup.chase" : "nw.roundup.behind", count: gap, params: { own: ownName, pos } }
                : { key: promoted > 0 ? "nw.roundup.level" : "nw.roundup.levelTop", params: { own: ownName, pos } })
        }
    }

    const next = nextLeagueFixture(save, own)
    if (next) {
        const oppId = next.fixture.home === own ? next.fixture.away : next.fixture.home
        const oppIndex = table.findIndex(s => s.teamId === oppId)
        const oppPos = { key: ORDINAL_REF, count: oppIndex + 1 }
        parts.push(next.fixture.week === save.currentWeek
            ? { key: "nw.roundup.nextThisWeek", params: { opp: name(oppId), pos: oppPos } }
            : { key: "nw.roundup.next", params: { opp: name(oppId), pos: oppPos, week: weekOfSeason(next.fixture.week) } })
        const star = bestPlayer(save, oppId)
        if (star) parts.push(star)
    }

    const title: TextRef = { key: "nw.roundup.t", params: { division, leader: name(leader.teamId) } }
    const content: TextRef = { key: JOIN_REF, params: { ...Object.fromEntries(parts.map((p, k) => [`p${k}`, p])), sep: " " } }
    return {
        id,
        ...newsText(title, content),
        category: "TOURNAMENT",
        teamId: own,
        week: save.currentWeek,
    }
}

/** The opponent's best player: by this season's rating once he has played enough maps for the club, else by OVR. */
function bestPlayer(save: RoundupSave, teamId: string): TextRef | null {
    const team = save.teams.find(t => t.id === teamId)
    const roster = (team?.rosterIds ?? []).map(id => save.players.find(p => p.id === id)).filter((p): p is NonNullable<typeof p> => !!p)
    if (!roster.length) return null
    const rated = roster
        .map(p => ({ p, t: p.seasonTally }))
        .filter(x => x.t && x.t.clubId === teamId && x.t.maps >= FIRST_HOURS_NEWS.ROUNDUP_STAR_MIN_MAPS && x.t.rounds > 0)
        .map(x => ({ p: x.p, rating: x.t!.ratingSum / x.t!.rounds }))
        .sort((a, b) => b.rating - a.rating || a.p.id.localeCompare(b.p.id))
    if (rated.length) return { key: "nw.roundup.starRating", params: { star: rated[0].p.nickname, rating: rated[0].rating.toFixed(2) } }
    const byOvr = roster.map(p => ({ p, ovr: playerOvr(p) })).sort((a, b) => b.ovr - a.ovr || a.p.id.localeCompare(b.p.id))[0]
    return { key: "nw.roundup.starOvr", params: { star: byOvr.p.nickname, ovr: byOvr.ovr } }
}

/** Week-tick hook: add this week's round-up to the feed (newest first, feed capped like the other news). */
export function pushDivisionRoundup(save: RoundupSave, cap = 50): void {
    const item = divisionRoundup(save)
    if (!item) return
    save.newsFeed.unshift(item)
    if (save.newsFeed.length > cap) save.newsFeed.pop()
}
