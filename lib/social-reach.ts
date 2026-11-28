/**
 * Social reach model: follower counts and post engagement for the in-game
 * timeline. Pure and deterministic: every number comes from save data and a
 * hash of stable ids, so the same save shows the same counts on every load
 * and nothing new is stored for players (their following is derived).
 *
 * Shape follows real esports accounts: a big org gets a smaller share of its
 * audience on each post than a small one, a loss draws fewer likes but more
 * replies, a title win or an upset spikes everything, and views run far
 * ahead of likes.
 */
import type { PlayerSaveData, TeamSaveData } from "@/engine/save-types"

// ─── Hashing ──────────────────────────────────────────────────────────────

/** FNV-1a over the joined parts; never 0. */
export function socialSeed(...parts: Array<string | number>): number {
    const payload = parts.map(String).join("|")
    let hash = 2166136261
    for (let i = 0; i < payload.length; i++) {
        hash ^= payload.charCodeAt(i)
        hash = Math.imul(hash, 16777619)
    }
    return (hash >>> 0) || 1
}

/** A small seeded stream (mulberry32): the same seed always gives the same draws. */
export function seededStream(seed: number): () => number {
    let a = seed >>> 0
    return () => {
        a = (a + 0x6d2b79f5) >>> 0
        let t = a
        t = Math.imul(t ^ (t >>> 15), t | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

// ─── Handles ──────────────────────────────────────────────────────────────

/** "@natusvincera": the club name without spaces or symbols, at most 15 characters. */
export function teamHandle(name: string): string {
    return `@${name.replace(/[^a-zA-Z0-9]/g, "").toLowerCase().slice(0, 15) || "team"}`
}

/** "#NatusVincera": the club's tag for match-day posts. */
export function teamHashtag(name: string): string {
    return `#${name.replace(/[^a-zA-Z0-9]/g, "").slice(0, 12) || "GG"}`
}

/** "@s1mplee": a player's account is their nickname. */
export function playerHandle(nickname: string): string {
    return `@${nickname.replace(/[^a-zA-Z0-9_]/g, "").toLowerCase().slice(0, 15) || "pro"}`
}

/** "@coach_danny": a coach posts under their first name. */
export function coachHandle(name: string): string {
    const first = (name.split(" ")[0] ?? "").replace(/[^a-zA-Z0-9]/g, "").toLowerCase()
    return `@coach_${first || "hq"}`
}

/** Two-letter avatar text. */
export function initials(name: string): string {
    const clean = name.replace(/["“”]/g, "").trim()
    const words = clean.split(/\s+/).filter(Boolean)
    if (words.length >= 2) return (words[0][0] + words[words.length - 1][0]).toUpperCase()
    return clean.slice(0, 2).toUpperCase() || "??"
}

// ─── Followers ────────────────────────────────────────────────────────────

/** A club's following: the saved count, else an estimate from its fanbase. */
export function teamFollowers(team: Pick<TeamSaveData, "followers" | "fanbase"> | undefined | null): number {
    if (!team) return 0
    if (typeof team.followers === "number" && team.followers > 0) return Math.floor(team.followers)
    return Math.max(0, Math.floor((team.fanbase ?? 0) * 7))
}

type FamePlayer = Pick<PlayerSaveData, "id" | "skill"> & Partial<Pick<PlayerSaveData,
    "majorWins" | "careerTrophies" | "totalMVPs" | "isLegendary" | "honours" | "avgRating" | "mapsPlayed">>

/**
 * A player's following. Stars take a larger share of their club's audience,
 * titles, MVPs and honours multiply it, and a free agent keeps only the
 * personal base. Grows as the club's following and the player's record grow.
 */
export function playerFollowers(player: FamePlayer, team?: Pick<TeamSaveData, "followers" | "fanbase"> | null): number {
    const skill = typeof player.skill === "number" ? player.skill : 55
    const star = clamp((skill - 55) / 40, 0, 1)
    const share = 0.03 + star * 0.12
    const base = 1200 + star * star * 60_000
    const rated = (player.mapsPlayed ?? 0) >= 20 && typeof player.avgRating === "number" ? clamp((player.avgRating - 1) * 1.5, -0.2, 0.45) : 0
    const fame = 1
        + (player.majorWins ?? 0) * 0.5
        + (player.careerTrophies ?? 0) * 0.06
        + (player.totalMVPs ?? 0) * 0.008
        + (player.honours?.length ?? 0) * 0.1
        + (player.isLegendary ? 1.2 : 0)
        + rated
    const jitter = 0.75 + seededStream(socialSeed("pf", player.id))() * 0.55
    return Math.floor(clamp((base + teamFollowers(team) * share) * fame * jitter, 300, 6_000_000))
}

/** A coach's following: a small personal base plus a sliver of the club's. */
export function coachFollowers(coachId: string, team?: Pick<TeamSaveData, "followers" | "fanbase"> | null): number {
    const jitter = 0.8 + seededStream(socialSeed("cf", coachId))() * 0.4
    return Math.floor((2500 + teamFollowers(team) * 0.015) * jitter)
}

// ─── Engagement ───────────────────────────────────────────────────────────

/**
 * How a post lands: `big` a title or an upset, `win` / `loss` a result,
 * `bigLoss` a lost final (the spike, with a loss's share of replies),
 * `rumor` transfer talk (shared a lot), `neutral` everything else.
 */
export type PostHeat = "big" | "win" | "loss" | "bigLoss" | "rumor" | "neutral"

const HEAT: Record<PostHeat, { likes: number; reposts: number; replies: number }> = {
    big: { likes: 3, reposts: 0.2, replies: 0.05 },
    win: { likes: 1.35, reposts: 0.12, replies: 0.045 },
    loss: { likes: 0.7, reposts: 0.06, replies: 0.15 },
    bigLoss: { likes: 1.6, reposts: 0.1, replies: 0.2 },
    rumor: { likes: 1.1, reposts: 0.28, replies: 0.12 },
    neutral: { likes: 0.8, reposts: 0.08, replies: 0.06 },
}

export interface Engagement {
    likes: number
    reposts: number
    replies: number
    views: number
}

/**
 * Likes, reposts, replies and views for a post by an account with this
 * many followers. Big accounts reach a smaller share per post (about 2% of
 * a 100k account, 1.4% of 1M, 4% of 5k).
 */
export function engagement(followers: number, heat: PostHeat, seed: number): Engagement {
    const f = Math.max(200, followers)
    const rate = 0.022 * Math.pow(100_000 / f, 0.18)
    const h = HEAT[heat]
    const next = seededStream(seed)
    const spread = () => 0.7 + next() * 0.6
    const likes = Math.max(1, Math.round(f * rate * h.likes * spread()))
    const reposts = Math.round(likes * h.reposts * spread())
    const replies = Math.round(likes * h.replies * spread())
    const views = Math.round(likes * (22 + next() * 26))
    return { likes, reposts, replies, views }
}

/** Views for an older post saved without them: about 30 per like. */
export function viewsOf(post: { likes: number; views?: number; id: string }): number {
    if (typeof post.views === "number") return post.views
    return Math.round(post.likes * (22 + seededStream(socialSeed("v", post.id))() * 26))
}

// ─── Replies ──────────────────────────────────────────────────────────────

export type ReplyTone = "win" | "loss" | "neutral"

/** Lines per reply pool in locales/en/social.ts (`soc.reply.<tone>.<n>`). */
export const REPLY_POOL_SIZE = 6

const HANDLE_A = ["aim", "eco", "flick", "peek", "rush", "clutch", "smoke", "nade", "boost", "lurk", "spray", "wallbang", "molly", "retake", "entry", "anchor"]
const HANDLE_B = ["god", "lord", "enjoyer", "main", "diff", "andy", "fan", "head", "watcher", "merchant", "goblin", "kid", "gremlin", "wizard"]

/** A fan's handle, built from scene slang: "@peek_enjoyer", "@molly_diff07". */
export function fanHandle(seed: number): string {
    const next = seededStream(seed)
    const a = HANDLE_A[Math.floor(next() * HANDLE_A.length)]
    const b = HANDLE_B[Math.floor(next() * HANDLE_B.length)]
    const n = next()
    const digits = n < 0.45 ? "" : String(Math.floor(next() * 99) + 1).padStart(2, "0")
    const sep = next() < 0.6 ? "_" : ""
    return `@${a}${sep}${b}${digits}`
}

export interface ReplyPreview {
    id: string
    handle: string
    /** Translation key of the reply line. */
    key: string
    likes: number
    /** Its age as a share of the post's age: the top reply came first. */
    ageShare: number
}

/**
 * Up to `max` top replies for a post, from its id: the same post always
 * shows the same replies. Never more than the post's reply count.
 */
export function topReplies(post: { id: string; replies: number; likes: number }, tone: ReplyTone, max = 3): ReplyPreview[] {
    const count = Math.min(max, Math.max(0, Math.floor(post.replies)))
    const next = seededStream(socialSeed("replies", post.id))
    const used = new Set<number>()
    const out: ReplyPreview[] = []
    for (let i = 0; i < count; i++) {
        let line = Math.floor(next() * REPLY_POOL_SIZE)
        for (let guard = 0; used.has(line) && guard < REPLY_POOL_SIZE; guard++) line = (line + 1) % REPLY_POOL_SIZE
        used.add(line)
        // Top replies take a few percent of the post's likes, the first the most.
        const likes = Math.max(0, Math.round(post.likes * (0.04 / (i + 1)) * (0.5 + next())))
        out.push({
            id: `${post.id}_r${i}`,
            handle: fanHandle(socialSeed("reply", post.id, i)),
            key: `soc.reply.${tone}.${line}`,
            likes,
            ageShare: 1,
        })
    }
    // Top first; earlier replies collect more likes, so the top reply is the oldest.
    return out.sort((a, b) => b.likes - a.likes).map((r, i) => ({ ...r, ageShare: 1 - (i + 1) / (out.length + 2) }))
}

// ─── Time ─────────────────────────────────────────────────────────────────

/** Hours since posting from an intra-week stamp ("now", "45m", "2h", "1d"). */
export function stampHours(stamp: string | undefined): number {
    if (!stamp || stamp === "now") return 0
    const n = parseInt(stamp, 10)
    if (!Number.isFinite(n)) return 0
    if (stamp.endsWith("d")) return n * 24
    if (stamp.endsWith("m")) return n / 60
    return n
}

// ─── Text ─────────────────────────────────────────────────────────────────

export type PostSegment = { kind: "text" | "mention" | "tag"; text: string }

/** Splits a post into plain text, @mentions and #hashtags for styling. */
export function postSegments(content: string): PostSegment[] {
    const out: PostSegment[] = []
    // A tag or handle starts with a letter or "_": "#1" and "$5" stay plain.
    const re = /([@#][\p{L}_][\p{L}\p{N}_]*)/gu
    let last = 0
    for (const m of content.matchAll(re)) {
        const at = m.index ?? 0
        // Only at a word start: "e@mail" and "C#" stay plain.
        const prev = at > 0 ? content[at - 1] : " "
        if (/[\p{L}\p{N}_]/u.test(prev)) continue
        if (at > last) out.push({ kind: "text", text: content.slice(last, at) })
        out.push({ kind: m[0][0] === "@" ? "mention" : "tag", text: m[0] })
        last = at + m[0].length
    }
    if (last < content.length) out.push({ kind: "text", text: content.slice(last) })
    return out
}

/**
 * The hashtags these posts use, by volume: each post counts with its
 * reposts and replies (quote posts and replies carry the tag on), so a
 * spiking result trends above a quiet one.
 */
export function trendingTags(posts: ReadonlyArray<{ content: string; reposts: number; replies: number }>, max = 4): { tag: string; volume: number }[] {
    const volume = new Map<string, { tag: string; volume: number }>()
    for (const p of posts) {
        const seen = new Set<string>()
        for (const s of postSegments(p.content)) {
            const key = s.text.toLowerCase()
            if (s.kind !== "tag" || seen.has(key)) continue
            seen.add(key)
            const entry = volume.get(key) ?? { tag: s.text, volume: 0 }
            entry.volume += 1 + Math.round((p.reposts + p.replies) * 3)
            volume.set(key, entry)
        }
    }
    return [...volume.values()].sort((a, b) => b.volume - a.volume || a.tag.localeCompare(b.tag)).slice(0, max)
}
