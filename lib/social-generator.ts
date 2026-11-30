import { PlayerSaveData, TeamSaveData, CompletedMatchSaveData, StaffSaveData, MatchSaveData } from "@/engine"
import { SeededRNG } from "@/engine/rng"
import type { SocialPost } from "@/engine/save-types"
import { tRefEn, type TextParam, type TextRef } from "@/lib/i18n"
import { sideScore } from "@/lib/week-changes"
import { weekOfSeason } from "@/lib/season-week"
import {
    coachFollowers, coachHandle, engagement, initials, playerFollowers, playerHandle,
    socialSeed, teamFollowers, teamHandle, teamHashtag, type PostHeat,
} from "@/lib/social-reach"

export type { SocialPost } from "@/engine/save-types"

export interface SocialFeedInput {
    playerTeam: TeamSaveData | undefined
    teams: TeamSaveData[]
    players: PlayerSaveData[]
    staff: StaffSaveData[]
    completedMatches: CompletedMatchSaveData[]
    scheduledMatches: MatchSaveData[]
    currentWeek: number
    saveId: string
}

// ============ Personas ============
// Casters/desk talent: fictional but realistic scene voices, each with a
// fixed following. Fan accounts flavor the feed; every post that names a
// player/team uses REAL game data.
interface Persona { name: string; handle: string; avatar: string; verified?: boolean; followers: number }

const CASTERS: Persona[] = [
    { name: "Alex \"Machine\" Carter", handle: "@MachineCasts", avatar: "MC", verified: true, followers: 412_000 },
    { name: "Freya \"Valkyrie\" Lund", handle: "@valkyrie_casts", avatar: "VL", verified: true, followers: 268_000 },
    { name: "Scene Report", handle: "@scene_report", avatar: "SR", verified: true, followers: 655_000 },
    { name: "The Analyst Desk", handle: "@analyst_desk", avatar: "AD", verified: true, followers: 187_000 },
]

const FANS: Persona[] = [
    { name: "FPS Insider", handle: "@fpsinsider", avatar: "FI", verified: true, followers: 324_000 },
    { name: "ClutchOrKick", handle: "@clutch_or_kick", avatar: "CK", followers: 18_400 },
    { name: "Pro Confirmed", handle: "@proConfirmed", avatar: "PC", verified: true, followers: 96_300 },
    { name: "Tilted Ted", handle: "@tilt_lord_", avatar: "TT", followers: 4_870 },
    { name: "Tactical Tina", handle: "@strat_goddess", avatar: "TN", followers: 31_200 },
    { name: "Eco Round Eric", handle: "@eco_warrior", avatar: "EE", followers: 9_650 },
]
const INSIDER = FANS[0]

// ============ Template pools (locales/en/social.ts) ============
// Each pool is a key prefix and its line count; lines are `<prefix>.<n>`.
const POOL = {
    fanWin: 4, fanLoss: 4, fanGeneral: 4,
    preview: 2, rankings: 2,
    coachWin: 2, coachLoss: 2,
    playerWin: 2, playerLoss: 2, rivalWin: 2,
} as const
type PoolName = keyof typeof POOL

const roleRef = (role?: string): TextRef => {
    const r = (role || "RIFLER").toString().toUpperCase()
    if (r === "AWPER") return { key: "soc.role.awper" }
    if (r === "IGL") return { key: "soc.role.igl" }
    if (r === "ENTRY_FRAGGER" || r === "ENTRY") return { key: "soc.role.entry" }
    if (r === "SUPPORT") return { key: "soc.role.support" }
    return { key: "soc.role.rifler" }
}

/** Draw without replacement so one feed never shows the same line twice. */
function drawLine(rng: SeededRNG, pool: PoolName, used: Set<string>, params?: Record<string, TextParam>, unfit: readonly string[] = []): TextRef {
    // A line that does not fit the facts (unfit) is never drawn.
    const keys = Array.from({ length: POOL[pool] }, (_, i) => `soc.${pool}.${i}`).filter(k => !unfit.includes(k))
    const fresh = keys.filter(k => !used.has(k))
    const pick = fresh.length > 0
        ? fresh[Math.floor(rng.next() * fresh.length)]
        : keys[Math.floor(rng.next() * keys.length)]
    used.add(pick)
    return params ? { key: pick, params } : { key: pick }
}

/** A defeat by one map in a series, or by three rounds or fewer on a single map. */
function closeDefeat(result: { homeScore: number; awayScore: number; maps?: Array<{ homeScore?: number; awayScore?: number }> }, isHome: boolean): boolean {
    const maps = result.maps ?? []
    if (maps.length > 1) return Math.abs(result.homeScore - result.awayScore) <= 1
    const m = maps[0]
    const [h, a] = m && typeof m.homeScore === "number" && typeof m.awayScore === "number" ? [m.homeScore, m.awayScore] : [result.homeScore, result.awayScore]
    void isHome
    return Math.abs(h - a) <= 3
}

type Draft = Omit<SocialPost, "week" | "content" | "likes" | "retweets" | "replies" | "views"> & {
    contentRef: TextRef
    heat: PostHeat
    /** The week the post is about (a match's own week); default the sync week. */
    week?: number
}

/** Fills the English copy and the engagement from the author's following. */
function finish(draft: Draft, week: number): SocialPost {
    const { heat, week: own, ...post } = draft
    const e = engagement(post.author?.followers ?? 5000, heat, socialSeed(post.id))
    return {
        ...post,
        // PLAY-06 (smoke 2026-11-30): a match's reactions keep that match's
        // week, so they age on the timeline instead of reading "1h" a week on.
        week: own ?? week,
        content: tRefEn(post.contentRef),
        likes: e.likes,
        retweets: e.reposts,
        replies: e.replies,
        views: e.views,
    }
}

const personaUser = (p: Persona) => ({ name: p.name, handle: p.handle, avatar: p.avatar, isVerified: !!p.verified })

/**
 * Build the weekly social feed from REAL game state: the user's roster and
 * coach post under their own names, rival orgs post their results, casters
 * preview the user's next fixture and tweet world rankings, and fan accounts
 * react to actual scores/MVPs. Each post is a translation key (shown in the
 * active language) with its English copy, and its likes, reposts, replies
 * and views follow the author's following (lib/social-reach.ts).
 * Deterministic per (saveId, week): the feed is stable across re-opens and
 * refreshes each in-game week.
 */
export function generateSocialPosts(input: SocialFeedInput): SocialPost[] {
    const { playerTeam, teams, players, staff, completedMatches, scheduledMatches, currentWeek, saveId } = input
    if (!playerTeam) return []

    const rng = new SeededRNG(socialSeed(saveId || "local", currentWeek, playerTeam.id))
    const posts: Draft[] = []
    const used = new Set<string>()

    const clubFollowers = teamFollowers(playerTeam) || 5000
    const hashtag = teamHashtag(playerTeam.name)
    // Hours ago, varied a little per week so the timeline does not repeat its clock.
    const hoursAgo = (lo: number, hi: number) => `${lo + Math.floor(rng.next() * (hi - lo + 1))}h`

    const roster = playerTeam.rosterIds
        .map(id => players.find(p => p.id === id))
        .filter((p): p is PlayerSaveData => !!p)

    const playerById = new Map(players.map(p => [p.id, p]))
    const teamById = new Map(teams.map(t => [t.id, t]))

    // ---- 1. The user's last match: official post + player post + fan takes ----
    // completedMatches is oldest first: the newest official match, and only
    // while it is recent, so the feed never posts about week 1's scrim again (HOME-12).
    const lastMatch = [...completedMatches].reverse().find(m => !m.isScrim && (m.homeTeamId === playerTeam.id || m.awayTeamId === playerTeam.id))
    if (lastMatch && lastMatch.week >= currentWeek - 1) {
        const isHome = lastMatch.homeTeamId === playerTeam.id
        const oppTeam = teamById.get(isHome ? lastMatch.awayTeamId : lastMatch.homeTeamId)
        const playerWon = (isHome && lastMatch.result.homeScore > lastMatch.result.awayScore) ||
            (!isHome && lastMatch.result.awayScore > lastMatch.result.homeScore)
        // Rounds for a single map (13–8), maps for a series.
        const score = sideScore(lastMatch.result, isHome)
        const mvp = playerById.get(lastMatch.result.mvpPlayerId || "")
        const opp: TextParam = oppTeam?.name || { key: "soc.theOpponents" }
        // A final (won or lost) or an upset win spikes the timeline.
        const bigStage = !!lastMatch.isHighPressure || /final/i.test(lastMatch.stage ?? "")
        const heat: PostHeat = playerWon ? (bigStage || lastMatch._underdogWin ? "big" : "win") : (bigStage ? "bigLoss" : "loss")
        const tone = playerWon ? "win" as const : "loss" as const

        posts.push({
            id: `sp_official_${lastMatch.id}`,
            week: lastMatch.week,
            teamId: playerTeam.id,
            author: { kind: "team", id: playerTeam.id, followers: clubFollowers },
            user: { name: playerTeam.name, handle: teamHandle(playerTeam.name), avatar: initials(playerTeam.name), isVerified: true },
            contentRef: playerWon
                ? (mvp
                    ? { key: "soc.official.winMvp", params: { score, opp, mvp: playerHandle(mvp.nickname), hashtag } }
                    : { key: "soc.official.win", params: { score, opp, hashtag } })
                : { key: "soc.official.loss", params: { score, opp } },
            timestamp: hoursAgo(2, 3),
            heat, tone,
        })

        // The MVP (or a roster leader) posts from their own account.
        const voicePlayer = (playerWon && mvp && roster.some(r => r.id === mvp.id)) ? mvp : roster[0]
        if (voicePlayer) {
            posts.push({
                id: `sp_player_${lastMatch.id}_${voicePlayer.id}`,
                week: lastMatch.week,
                author: { kind: "player", id: voicePlayer.id, followers: playerFollowers(voicePlayer, playerTeam) },
                user: { name: voicePlayer.nickname, handle: playerHandle(voicePlayer.nickname), avatar: initials(voicePlayer.nickname), isVerified: true },
                contentRef: drawLine(rng, playerWon ? "playerWin" : "playerLoss", used, { opp, hashtag }),
                timestamp: "1h",
                heat, tone,
            })
        }

        // The team's coach reflects on the result.
        const coach = staff.find(s => s.teamId === playerTeam.id && s.role === "coach")
        if (coach) {
            posts.push({
                id: `sp_coach_${lastMatch.id}`,
                week: lastMatch.week,
                author: { kind: "coach", id: coach.id, followers: coachFollowers(coach.id, playerTeam) },
                user: { name: `${coach.name} (Coach)`, handle: coachHandle(coach.name), avatar: initials(coach.name), isVerified: true },
                contentRef: drawLine(rng, playerWon ? "coachWin" : "coachLoss", used),
                timestamp: hoursAgo(4, 6),
                heat: playerWon ? "win" : "neutral", tone,
            })
        }

        // Two distinct fan takes on the result (no duplicate lines).
        const fanPool = [...FANS]
        // LANG-02 (smoke 2026-11-30): fans name one of their own. On a loss
        // the match MVP is usually the winner's player, so the carry is the
        // club's best rated player of the match instead.
        const ownIds = new Set(roster.map(r => r.id))
        const stats = lastMatch.result.playerStats ?? {}
        const bestOwn = roster
            .filter(r => typeof stats[r.id]?.rating === "number")
            .sort((a, b) => (stats[b.id]!.rating as number) - (stats[a.id]!.rating as number))[0]
        const carryPlayer = mvp && ownIds.has(mvp.id) ? mvp : bestOwn ?? roster[0]
        const carry: TextParam = carryPlayer?.nickname || { key: "soc.theirCarry" }
        // "had the lead and threw it" only after a close defeat.
        const close = closeDefeat(lastMatch.result, isHome)
        for (let i = 0; i < 2 && fanPool.length > 0; i++) {
            const fan = fanPool.splice(Math.floor(rng.next() * fanPool.length), 1)[0]
            posts.push({
                id: `sp_match_${lastMatch.id}_${i}`,
                week: lastMatch.week,
                author: { kind: "fan", followers: fan.followers },
                user: personaUser(fan),
                contentRef: drawLine(rng, playerWon ? "fanWin" : "fanLoss", used, { team: playerTeam.name, mvp: carry, hashtag }, close ? [] : ["soc.fanLoss.1"]),
                timestamp: i === 0 ? "1h" : hoursAgo(3, 5),
                heat, tone,
            })
        }
    }

    // ---- 2. A rival org posts its own recent result ----
    const rivalMatch = [...completedMatches].reverse().find(m =>
        !m.isScrim && m.week >= currentWeek - 1 &&
        m.homeTeamId !== playerTeam.id && m.awayTeamId !== playerTeam.id &&
        teamById.has(m.homeTeamId) && teamById.has(m.awayTeamId))
    if (rivalMatch) {
        const homeWon = rivalMatch.result.homeScore > rivalMatch.result.awayScore
        const winner = teamById.get(homeWon ? rivalMatch.homeTeamId : rivalMatch.awayTeamId)!
        const loser = teamById.get(homeWon ? rivalMatch.awayTeamId : rivalMatch.homeTeamId)!
        posts.push({
            id: `sp_rival_${rivalMatch.id}`,
            week: rivalMatch.week,
            teamId: winner.id,
            author: { kind: "team", id: winner.id, followers: teamFollowers(winner) || 5000 },
            user: { name: winner.name, handle: teamHandle(winner.name), avatar: initials(winner.name), isVerified: true },
            contentRef: drawLine(rng, "rivalWin", used, { score: sideScore(rivalMatch.result, homeWon), opp: loser.name }),
            timestamp: hoursAgo(6, 9),
            heat: "win", tone: "win",
        })
    }

    // ---- 3. Caster previews the user's next fixture ----
    const nextMatch = scheduledMatches
        // PLAY-02: casters preview official fixtures, never practice scrims.
        .filter(m => !m.isScrim && (m.homeTeamId === playerTeam.id || m.awayTeamId === playerTeam.id) && m.week >= currentWeek)
        .sort((a, b) => a.week - b.week || (a.day ?? 6) - (b.day ?? 6))[0]
    if (nextMatch) {
        const home = teamById.get(nextMatch.homeTeamId)
        const away = teamById.get(nextMatch.awayTeamId)
        if (home && away) {
            const caster = CASTERS[Math.floor(rng.next() * 2)] // the two play-by-play casters
            posts.push({
                id: `sp_preview_${nextMatch.id}`,
                author: { kind: "caster", followers: caster.followers },
                user: personaUser(caster),
                // The season's week, as the calendar shows it (HOME-22).
                contentRef: drawLine(rng, "preview", used, { week: weekOfSeason(nextMatch.week), home: home.name, away: away.name }),
                timestamp: hoursAgo(8, 11),
                heat: "neutral", tone: "neutral",
            })
        }
    }

    // ---- 4. Analyst desk posts the live world top-3 ----
    const ranked = [...teams]
        .filter(t => typeof t.worldRanking === "number" && (t.worldRanking as number) > 0)
        .sort((a, b) => (a.worldRanking || 99) - (b.worldRanking || 99))
    if (ranked.length >= 3) {
        const desk = CASTERS[2 + Math.floor(rng.next() * 2)] // scene report / analyst desk
        posts.push({
            id: `sp_rankings_${currentWeek}`,
            author: { kind: "caster", followers: desk.followers },
            user: personaUser(desk),
            contentRef: drawLine(rng, "rankings", used, { top1: ranked[0].name, top2: ranked[1].name, top3: ranked[2].name }),
            timestamp: hoursAgo(12, 18),
            heat: "neutral", tone: "neutral",
        })
    }

    // ---- 5. General fan chatter about a real roster player ----
    if (roster.length > 0) {
        const subject = roster[Math.floor(rng.next() * roster.length)]
        const fan = FANS[Math.floor(rng.next() * FANS.length)]
        posts.push({
            id: `sp_gen_${currentWeek}_${subject.id}`,
            author: { kind: "fan", followers: fan.followers },
            user: personaUser(fan),
            // "If X keeps this form up …" never about a player out of form.
            contentRef: drawLine(rng, "fanGeneral", used, { player: subject.nickname, role: roleRef(subject.role as string | undefined), team: playerTeam.name }, (subject.form ?? 70) < 70 ? ["soc.fanGeneral.3"] : []),
            timestamp: "1d",
            heat: "neutral", tone: "neutral",
        })
    }

    // ---- 6. Transfer-market buzz about a real listed player ----
    const listed = players.find(p => p.forSale && !playerTeam.rosterIds.includes(p.id))
    if (listed) {
        const owner = teams.find(t => t.rosterIds.includes(listed.id))
        posts.push({
            id: `sp_rumor_${currentWeek}_${listed.id}`,
            author: { kind: "fan", followers: INSIDER.followers },
            user: personaUser(INSIDER),
            contentRef: owner
                ? { key: "soc.rumor.listed", params: { club: owner.name, player: listed.nickname } }
                : { key: "soc.rumor.free", params: { player: listed.nickname } },
            timestamp: "1d",
            heat: "rumor", tone: "neutral",
        })
    }

    // Sort newest first (timestamps are "Nh" / "Nd"), then stamp the week.
    const toHours = (t: string) => t.includes("d") ? parseInt(t) * 24 : parseInt(t)
    return posts
        .sort((a, b) => toHours(a.timestamp) - toHours(b.timestamp))
        .map(p => finish(p, currentWeek))
}
