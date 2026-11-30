/**
 * Narrative news generator.
 *
 * Builds flavor news items each tick covering:
 *   1. Monthly power rankings (every 4 weeks, week > 1)
 *   2. Big-match preview for player-team finals this week
 *   3. Post-match headlines for completed matches from last week (max 2)
 *   4. Transfer rumors (15% per week, week > 4, expiring contracts)
 *   5. Rivalry storylines for Top-10 vs Top-10 matchups (50% chance)
 *   6. Player milestone celebrations (10% chance per week, 500/1000/2500 official kill marks, once each)
 *   7. The weekly division round-up of the managed club's league (engine/content/division-roundup.ts)
 *
 * The season recap is the season review moment, queued when the week tick
 * closes the season (atomic-week-processor, Phase 5.4b).
 *
 * All randomness is fed through the supplied SeededRNG so the news stream
 * is deterministic and replayable.
 *
 * Every item is written with translation keys (lib/news-ref newsText): the
 * save keeps the English and the feed shows the active language.
 *
 * Extracted from atomic-week-processor.ts. Surface area unchanged.
 */

import type { GameSave } from "../save-types"
import type { SeededRNG } from "../rng"
import type { SaveIndexes } from "@/store/indexes"
import { getMatchTone } from "@/lib/match-stakes"
import { finalPreview } from "../storylines/narrative"
import { LIST_REF, type TextParam, type TextRef } from "@/lib/i18n"
import { cupRunRef, divisionRef, newsText } from "@/lib/news-ref"
import { sideScore } from "@/lib/week-changes"
import { weekOfSeason } from "@/lib/season-week"
import { isOfficialMatch } from "../personality"
import { ownResultStory } from "../content/own-result-news"
import { pushDivisionRoundup } from "../content/division-roundup"

/** Round margin on a single map that a headline may call domination (HOME-10). */
export const DOMINANT_ROUND_MARGIN = 7
/**
 * HOME-10 (2026-11-28): the most an Elo gap adds to a result's notability. An
 * upset counts as one (the headline's own test is a 100-point gap), so the
 * wide gaps of open C-tier events no longer take both weekly slots.
 */
export const UPSET_NOTABILITY_CAP = 100
/** Body variants of a post-match headline, picked with the title's draw (no extra RNG call). */
const UPSET_BODIES = ["nw.head.cUpset", "nw.head.cUpset1", "nw.head.cUpset2"]
const WIN_BODIES = ["nw.head.cWon", "nw.head.cWon1", "nw.head.cWon2"]

export function generateNarrativeNews(save: GameSave, rng: SeededRNG, idx?: SaveIndexes): void {
    // 1. Monthly Power Rankings
    if (save.currentWeek > 1 && (save.currentWeek - 1) % 4 === 0) {
        const topTeams = [...save.teams].sort((a, b) => b.elo - a.elo).slice(0, 5)
        if (topTeams.length > 0) {
            const topTeam = topTeams[0]
            save.newsFeed.unshift({
                id: `monthly_ranking_${save.currentWeek}_${Math.floor(rng.next() * 1_000_000_000).toString(36)}`,
                ...newsText(
                    { key: "nw.power.t", params: { team: topTeam.name } },
                    { key: "nw.power.c", params: { team: topTeam.name, list: { key: LIST_REF, params: Object.fromEntries(topTeams.map((t, i) => [`t${i}`, t.name])) } } },
                ),
                // HOME-15: a ranking table is not an achievement of the club on top.
                category: "TOURNAMENT",
                teamId: topTeam.id,
                week: save.currentWeek,
                engagement: { likes: 1200 + Math.floor(rng.next() * 800), views: 15000 + Math.floor(rng.next() * 5000) },
            })
        }
    }

    // 2. Big Match Preview (Finals)
    const playerTeam = idx?.teamIndex.get(save.playerTeamId) ?? save.teams.find(t => t.id === save.playerTeamId)
    if (playerTeam) {
        // A final (not a semi- or quarter-final) of the managed club this week.
        const finalsMatch = save.scheduledMatches.find(m =>
            (m.homeTeamId === save.playerTeamId || m.awayTeamId === save.playerTeamId) &&
            m.week === save.currentWeek &&
            m.tournamentId && !m.isScrim && !m.tournamentId.startsWith("league_") &&
            getMatchTone(m.stage ?? undefined, true) === "championship"
        )

        if (finalsMatch && !save.newsFeed.some(n => n.id === `match_preview_${finalsMatch.id}`)) {
            const tournament = idx?.tournamentIndex.get(finalsMatch.tournamentId!)
                ?? save.tournaments.find(t => t.id === finalsMatch.tournamentId)
            // Phase 5.3: the line comes from the club's active storyline (or
            // its real form), not a canned quote.
            const preview = finalPreview(save, playerTeam, finalsMatch, cupRunRef(tournament) ?? (tournament?.name || { key: "nw.final.anEvent" }))
            save.newsFeed.unshift({
                id: `match_preview_${finalsMatch.id}`,
                ...preview,
                category: "MATCH",
                teamId: playerTeam.id,
                week: save.currentWeek,
                engagement: { likes: 2500, views: 50000 },
            })
        }
    }

    // 3. Post-Match Headlines: last week's two most notable results (the
    //    manager's own match first, then the biggest upsets and the biggest
    //    clubs), not simply the first two played.
    const recentMatches = save.completedMatches.filter(m => m.week === save.currentWeek - 1 && m.tournamentId && isOfficialMatch(m) && m.result?.winnerId)
    const eloOf = (id: string) => (idx?.teamIndex.get(id) ?? save.teams.find(t => t.id === id))?.elo ?? 0
    const notability = (m: (typeof recentMatches)[number]) => {
        const own = m.homeTeamId === save.playerTeamId || m.awayTeamId === save.playerTeamId ? 1000 : 0
        const winner = m.result.winnerId!, loser = winner === m.homeTeamId ? m.awayTeamId : m.homeTeamId
        const upset = Math.min(UPSET_NOTABILITY_CAP, Math.max(0, eloOf(loser) - eloOf(winner)))
        const stature = (eloOf(m.homeTeamId) + eloOf(m.awayTeamId)) / 20
        const league = m.tournamentId!.startsWith("league_") ? 0 : 40
        return own + upset + stature + league
    }
    // The managed club's own match already got its news item when it was
    // played (match-simulation-slice, tagged with matchId): no second one (HOME-10).
    const alreadyReported = new Set<string>()
    for (const n of save.newsFeed) if (n.matchId) alreadyReported.add(n.matchId)
    const headlined = recentMatches.filter(m => !alreadyReported.has(m.id)).map(m => ({ m, score: notability(m) })).sort((a, b) => b.score - a.score || a.m.id.localeCompare(b.m.id)).slice(0, 2).map(x => x.m)
    for (const match of headlined) {
        const homeTeam = idx?.teamIndex.get(match.homeTeamId) ?? save.teams.find(t => t.id === match.homeTeamId)
        const awayTeam = idx?.teamIndex.get(match.awayTeamId) ?? save.teams.find(t => t.id === match.awayTeamId)
        const winner = match.result.winnerId
            ? (idx?.teamIndex.get(match.result.winnerId) ?? save.teams.find(t => t.id === match.result.winnerId))
            : undefined
        const loser = match.result.winnerId === match.homeTeamId ? awayTeam : homeTeam

        if (winner && loser && match.tournamentId) {
            const tournament = idx?.tournamentIndex.get(match.tournamentId)
                ?? save.tournaments.find(t => t.id === match.tournamentId)
            let homeScore = match.result.homeScore
            let awayScore = match.result.awayScore

            // Defensive: if score is 0-0 but maps were played, derive from maps.
            if (homeScore === 0 && awayScore === 0 && match.result.maps && match.result.maps.length > 0) {
                match.result.maps.forEach(m => {
                    const hScore = m.homeScore || 0
                    const aScore = m.awayScore || 0
                    if (hScore > aScore) homeScore++
                    else if (aScore > hScore) awayScore++
                })
            }

            // Winner's score first: the sentence reads "winner defeats loser" (HOME-03).
            // A single map reads in rounds (13–8), as on the result screen (HOME-07).
            const winnerIsHome = winner.id === match.homeTeamId
            const scoreLine = match.result.maps?.length === 1
                ? sideScore(match.result, winnerIsHome)
                : winnerIsHome ? `${homeScore}–${awayScore}` : `${awayScore}–${homeScore}`
            const division = match.stage?.split(" · ")[0]?.trim()
            // SMOKEB-01: a cup run's own cup is named in the reader's language.
            const competition: TextParam = cupRunRef(tournament) ?? (tournament?.name
                || (match.tournamentId.startsWith("league_") ? (division ? divisionRef(division) : { key: "nw.head.regionalLeague" }) : { key: "nw.head.tournamentPlay" }))
            const isUpset = (loser?.elo || 0) > (winner?.elo || 0) + 100

            const names = { winner: winner.name, loser: loser.name }
            // HOME-10: "dominate" only for a one-sided result (7+ rounds on one
            // map, or a series without a map lost); a close win is "clinical".
            const lopsided = match.result.maps?.length === 1
                ? Math.abs((match.result.maps[0].homeScore || 0) - (match.result.maps[0].awayScore || 0)) >= DOMINANT_ROUND_MARGIN
                : Math.min(homeScore, awayScore) === 0 && Math.max(homeScore, awayScore) >= 2
            const headlines: TextRef[] = isUpset
                ? [{ key: "nw.head.upset", params: names }, { key: "nw.head.miracle", params: names }]
                : lopsided
                    ? [{ key: "nw.head.dominates", params: names }, { key: "nw.head.clinical", params: names }]
                    : [{ key: "nw.head.clinical", params: names }]

            const id = `headline_${match.id}_${Math.floor(rng.next() * 1_000_000_000).toString(36)}`
            const roll = rng.next()
            const title = headlines[Math.floor(roll * headlines.length)]
            const bodies = isUpset ? UPSET_BODIES : WIN_BODIES
            const body = bodies[Math.floor(roll * headlines.length * bodies.length) % bodies.length]
            // The managed club's own match the tick auto-played: told as its own
            // story (first-hours G9). Same RNG draws as before, so nothing later shifts.
            const own = !save.draftCup && (match.homeTeamId === save.playerTeamId || match.awayTeamId === save.playerTeamId) && playerTeam
                ? ownResultStory(save, { match, own: playerTeam, opp: playerTeam.id === winner.id ? loser : winner, event: competition })
                : null
            save.newsFeed.unshift({
                id,
                ...(own ? newsText(own.title, own.content) : newsText(title, { key: body, params: { ...names, score: scoreLine, event: competition } })),
                category: "MATCH",
                teamId: winner.id,
                matchId: match.id,
                // Dated to the match's week and day, not the tick that wrote it (HOME-03, HOME-07).
                week: match.week,
                ...(typeof match.day === "number" ? { day: match.day } : {}),
                engagement: { likes: 500 + Math.floor(rng.next() * 1500), views: 8000 + Math.floor(rng.next() * 12000) },
            })
        }
    }

    // 4. Transfer Rumors (15% per week, week > 4, expiring contracts)
    if (rng.next() < 0.15 && save.currentWeek > 4) {
        const allPlayers = save.players.filter(p => {
            const contract = idx?.contractIndex.get(p.id) ?? save.contracts.find(c => c.playerId === p.id)
            return contract && contract.endWeek - save.currentWeek < 12
        })

        if (allPlayers.length > 0) {
            const player = allPlayers[Math.floor(rng.next() * allPlayers.length)]
            // No index for roster membership — fall back to linear scan.
            const currentTeam = save.teams.find(t => t.rosterIds.includes(player.id))
            // Suitors: clubs that can pay, weighted by fit (a club near or a
            // step above his current one is likelier than one far away).
            const pool = save.teams.filter(t => t.id !== currentTeam?.id && t.budget > 100000)
            const targetElo = (currentTeam?.elo ?? 1500) + 50
            const weights = pool.map(t => 1 / (1 + Math.abs((t.elo ?? 1500) - targetElo) / 100))
            const interestedTeams: typeof pool = []
            while (interestedTeams.length < 3 && pool.length) {
                const total = weights.reduce((a, b) => a + b, 0)
                let roll = rng.next() * total
                let i = 0
                while (i < weights.length - 1 && roll >= weights[i]) { roll -= weights[i]; i++ }
                interestedTeams.push(pool[i])
                pool.splice(i, 1)
                weights.splice(i, 1)
            }

            if (currentTeam && interestedTeams.length > 0) {
                const rumoredTeam = interestedTeams[Math.floor(rng.next() * interestedTeams.length)]

                // Title pool expanded from 3 → 12. Each branches on the
                // player's profile (form, role, age) so the headline
                // matches the story instead of always reading the same.
                // Hot form = this season's official rating (Phase 5.1), over enough maps to mean something.
                const season = player.seasonTally
                const seasonRating = season && season.rounds > 0 && season.maps >= 10 ? season.ratingSum / season.rounds : 0
                const isHotForm = seasonRating >= 1.15
                const isVeteran = player.age >= 28
                const isStar = (player.totalMVPs ?? 0) >= 5 || (player.majorWins ?? 0) >= 1

                const who = { team: rumoredTeam.name, name: player.nickname }
                const titlePool: TextRef[] = ["nw.rumor.t0", "nw.rumor.t1", "nw.rumor.t2", "nw.rumor.t3", "nw.rumor.t4"].map(key => ({ key, params: who }))
                if (isHotForm) titlePool.push({ key: "nw.rumor.hot0", params: who }, { key: "nw.rumor.hot1", params: who })
                if (isVeteran) titlePool.push({ key: "nw.rumor.vet0", params: who }, { key: "nw.rumor.vet1", params: who })
                if (isStar) titlePool.push({ key: "nw.rumor.star0", params: who }, { key: "nw.rumor.star1", params: who })

                // Content pool — 4 archetypes, picked based on player profile.
                const contentTemplates: TextRef[] = [
                    { key: "nw.rumor.c0", params: { ...who, club: currentTeam.name, age: player.age } },
                    { key: "nw.rumor.c1", params: { ...who, club: currentTeam.name } },
                    { key: "nw.rumor.c2", params: who },
                ]
                if (isHotForm) contentTemplates.push({ key: "nw.rumor.cHot", count: season?.maps ?? 0, params: { ...who, rating: seasonRating.toFixed(2) } })
                if (isStar) contentTemplates.push({ key: "nw.rumor.cStar", params: { ...who, majors: player.majorWins ?? 0, mvps: player.totalMVPs ?? 0 } })

                const id = `rumor_${player.id}_${Math.floor(rng.next() * 1_000_000_000).toString(36)}`
                const title = titlePool[Math.floor(rng.next() * titlePool.length)]
                save.newsFeed.unshift({
                    id,
                    ...newsText(title, contentTemplates[Math.floor(rng.next() * contentTemplates.length)]),
                    category: "TRANSFER",
                    playerId: player.id,
                    teamId: rumoredTeam.id,
                    week: save.currentWeek,
                    engagement: {
                        // Star + hot-form rumors get higher engagement signal.
                        likes: (isStar ? 2400 : 800) + Math.floor(rng.next() * 1200),
                        views: (isStar ? 60000 : 20000) + Math.floor(rng.next() * 30000),
                    },
                })
            }
        }
    }

    // 5. Rivalry Storylines (Top-10 vs Top-10, 50% chance)
    const topTeamIds = new Set([...save.teams].sort((a, b) => b.elo - a.elo).slice(0, 10).map(t => t.id))
    const upcomingRivalry = save.scheduledMatches.find(m => {
        if (m.week !== save.currentWeek || m.isScrim) return false
        return topTeamIds.has(m.homeTeamId) && topTeamIds.has(m.awayTeamId)
    })

    if (upcomingRivalry && rng.next() < 0.5) {
        const home = idx?.teamIndex.get(upcomingRivalry.homeTeamId)
            ?? save.teams.find(t => t.id === upcomingRivalry.homeTeamId)
        const away = idx?.teamIndex.get(upcomingRivalry.awayTeamId)
            ?? save.teams.find(t => t.id === upcomingRivalry.awayTeamId)

        if (home && away) {
            const h2hMatches = save.completedMatches.filter(m =>
                (m.homeTeamId === home.id && m.awayTeamId === away.id) ||
                (m.homeTeamId === away.id && m.awayTeamId === home.id)
            )
            const homeWins = h2hMatches.filter(m => m.result.winnerId === home.id).length
            const awayWins = h2hMatches.filter(m => m.result.winnerId === away.id).length

            // No meetings yet: say so instead of a "0 - 0" record (HOME-08).
            save.newsFeed.unshift({
                id: `rivalry_${upcomingRivalry.id}_${Math.floor(rng.next() * 1_000_000_000).toString(36)}`,
                ...newsText(
                    { key: "nw.rivalry.t", params: { home: home.name, away: away.name } },
                    // HOME-15: worded for the week it is read in, not "this week".
                    h2hMatches.length === 0
                        ? { key: "nw.rivalry.first", params: { home: home.name, away: away.name, week: weekOfSeason(upcomingRivalry.week) } }
                        : { key: "nw.rivalry.c", params: { home: home.name, away: away.name, homeWins, awayWins, week: weekOfSeason(upcomingRivalry.week) } },
                ),
                category: "MATCH",
                teamId: home.id,
                week: save.currentWeek,
                engagement: { likes: 3000 + Math.floor(rng.next() * 2000), views: 75000 + Math.floor(rng.next() * 25000) },
            })
        }
    }

    // 6. Player Milestones (10% per week). MODES-11: once per player and
    //    mark. The id is stable (older saves carry a random suffix after it),
    //    and the official-kill window alone let it repeat every week the roll
    //    passed.
    if (playerTeam && rng.next() < 0.1) {
        const roster = save.players.filter(p => playerTeam.rosterIds.includes(p.id))
        const announced = (id: string) => save.newsFeed.some(n => n.id === id || n.id.startsWith(`${id}_`))
        for (const player of roster) {
            const totalKills = player.totalKills || 0
            for (const threshold of [500, 1000, 2500]) {
                // Window is 100 kills wide: an old mark is not announced late.
                if (totalKills >= threshold && totalKills < threshold + 100) {
                    const id = `milestone_${player.id}_${threshold}`
                    if (announced(id)) break
                    save.newsFeed.unshift({
                        id,
                        ...newsText(
                            { key: "nw.milestone.t", params: { name: player.nickname, kills: threshold } },
                            { key: "nw.milestone.c", params: { name: player.nickname, kills: threshold } },
                        ),
                        category: "ACHIEVEMENT",
                        playerId: player.id,
                        teamId: playerTeam.id,
                        week: save.currentWeek,
                        engagement: { likes: 1500, views: 25000 },
                    })
                    break
                }
            }
        }
    }

    // 7. Weekly division round-up (first-hours content): no RNG.
    pushDivisionRoundup(save)
}
