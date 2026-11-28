"use client"

/**
 * The scene's social timeline (Inbox → News → Social): posts with real
 * handles, followings and engagement, a composer for the club's own account,
 * and a side column with the club's following, the squad's reach and what is
 * trending. Numbers come from lib/social-reach.ts; this file only draws them.
 *
 * Motion is small and optional: posts fade up once, this week's counts tick
 * up as the drawer opens, a like pops, replies unfold. Reduced motion (the
 * game setting or the system's) shows everything at rest.
 */

import { useMemo, useState, type FormEvent } from "react"
import { AnimatePresence, motion } from "framer-motion"
import { useShallow } from "zustand/react/shallow"
import { BadgeCheck, BarChart2, Heart, MessageCircle, Newspaper, Repeat2, TrendingUp } from "lucide-react"
import type { PlayerSaveData, SocialPost, TeamSaveData } from "@/engine/save-types"
import { useGameStore } from "@/store/game-store"
import { AnimatedNumber } from "@/components/ui/animated-number"
import { Button } from "@/components/ui/button"
import { PlayerPortrait } from "@/components/ui/asset-images"
import { TeamLogoDisplay } from "@/components/ui/TeamLogoDisplay"
import { EmptyState } from "@/src/components/ui/EmptyState"
import { quickEase, shortEase } from "@/lib/motion"
import { useAppReducedMotion } from "@/lib/reduced-motion"
import { cn } from "@/lib/utils"
import { t, tn } from "@/lib/i18n"
import { compactCount, ageLabel, postText, postTime } from "@/lib/social-text"
import {
    initials, playerFollowers, playerHandle, postSegments, stampHours, teamFollowers,
    teamHandle, topReplies, trendingTags, viewsOf, type ReplyTone,
} from "@/lib/social-reach"

const MAX_POST = 280

type Lookup = { teams: Map<string, TeamSaveData>; players: Map<string, PlayerSaveData> }

/** Newest first: by week, then by the post's age inside the week. */
function sortPosts(posts: readonly SocialPost[]): SocialPost[] {
    return posts.map((p, i) => ({ p, i }))
        .sort((a, b) => b.p.week - a.p.week || stampHours(a.p.timestamp) - stampHours(b.p.timestamp) || a.i - b.i)
        .map(x => x.p)
}

function toneOf(post: SocialPost): ReplyTone {
    return post.tone ?? "neutral"
}

// ─── Pieces ──────────────────────────────────────────────────────────────

function Avatar({ post, lookup, size = 40 }: { post: SocialPost; lookup: Lookup; size?: number }) {
    const kind = post.author?.kind ?? (post.teamId ? "team" : undefined)
    const team = kind === "team" ? lookup.teams.get(post.author?.id ?? post.teamId ?? "") : undefined
    if (team) {
        return (
            <span className="flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-line bg-raised" style={{ width: size, height: size }}>
                <TeamLogoDisplay team={team} size={Math.round(size * 0.72)} />
            </span>
        )
    }
    const player = kind === "player" ? lookup.players.get(post.author?.id ?? "") : undefined
    if (player) {
        return <PlayerPortrait src={player.portraitPath} seed={player.id} alt={player.nickname} size={size} className="shrink-0 overflow-hidden rounded-full" />
    }
    return <InitialsAvatar text={post.user.avatar || initials(post.user.name)} size={size} />
}

function InitialsAvatar({ text, size }: { text: string; size: number }) {
    return (
        <span
            aria-hidden="true"
            className="flex shrink-0 items-center justify-center rounded-full border border-line bg-raised font-semibold text-ink-2"
            style={{ width: size, height: size, fontSize: Math.round(size * 0.34) }}
        >
            {text.slice(0, 2)}
        </span>
    )
}

function PostBody({ text, className }: { text: string; className?: string }) {
    const segments = useMemo(() => postSegments(text), [text])
    return (
        <p className={cn("whitespace-pre-wrap break-words text-ink-1", className)}>
            {segments.map((s, i) => s.kind === "text"
                ? <span key={i}>{s.text}</span>
                : <span key={i} className="text-gold">{s.text}</span>)}
        </p>
    )
}

/** A count that ticks up to its value when this week's posts first show. */
function Count({ value, live }: { value: number; live: boolean }) {
    if (value <= 0) return <span className="tabular-nums" />
    return (
        <AnimatedNumber
            value={value}
            animateOnMount={live}
            startValue={Math.floor(value * 0.86)}
            duration={900}
            format={n => compactCount(n)}
            className="tabular-nums"
        />
    )
}

function Action({ icon: Icon, label, value, live, active, onClick, pressed, reduced }: {
    icon: typeof Heart
    label: string
    value: number
    live: boolean
    active?: boolean
    onClick?: () => void
    pressed?: boolean
    reduced: boolean
}) {
    const body = (
        <>
            <motion.span
                className="flex"
                animate={active && !reduced ? { scale: [1, 1.28, 1] } : { scale: 1 }}
                transition={{ duration: 0.32, ease: [0.16, 1, 0.3, 1] }}
            >
                <Icon size={15} className={cn(active && "fill-gold text-gold")} />
            </motion.span>
            <Count value={value} live={live} />
        </>
    )
    const cls = cn(
        "group flex min-w-14 items-center gap-1.5 rounded-full py-1 pr-2 text-xs transition-colors",
        active ? "text-gold" : "text-ink-3",
        onClick && "hover:text-ink-1",
    )
    if (!onClick) return <span className={cls} title={label}><span className="sr-only">{label}</span>{body}</span>
    return (
        <button type="button" onClick={onClick} aria-pressed={pressed} aria-label={label} className={cls}>
            {body}
        </button>
    )
}

function Replies({ post, reduced }: { post: SocialPost; reduced: boolean }) {
    const replies = useMemo(() => topReplies(post, toneOf(post)), [post])
    const more = Math.max(0, post.replies - replies.length)
    const baseHours = stampHours(post.timestamp)
    return (
        <motion.div
            initial={reduced ? false : { opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, height: 0 }}
            transition={quickEase}
            className="overflow-hidden"
        >
            <div className="mt-3 space-y-3 border-l border-line pl-3">
                <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-3">{t("soc.topReplies")}</p>
                {replies.map(r => (
                    <div key={r.id} className="flex gap-2.5">
                        <InitialsAvatar text={r.handle.slice(1, 3).toUpperCase()} size={26} />
                        <div className="min-w-0 flex-1">
                            <p className="flex min-w-0 items-center gap-1 text-xs">
                                <span className="truncate font-semibold text-ink-2">{r.handle}</span>
                                <span className="text-ink-3">·</span>
                                <span className="shrink-0 tabular-nums text-ink-3">{ageLabel(baseHours > 0 ? Math.max(1 / 60, baseHours * r.ageShare) : 0)}</span>
                            </p>
                            <p className="text-sm text-ink-1">{t(r.key)}</p>
                        </div>
                        {r.likes > 0 && (
                            <span className="flex shrink-0 items-center gap-1 self-start pt-0.5 text-[11px] tabular-nums text-ink-3">
                                <Heart size={12} /> {compactCount(r.likes)}
                            </span>
                        )}
                    </div>
                ))}
                {more > 0 && <p className="text-xs text-ink-3">{tn("soc.repliesMore", more, { count: compactCount(more) })}</p>}
            </div>
        </motion.div>
    )
}

function Post({ post, index, lookup, currentWeek, gameStartDate, liked, onLike, reduced }: {
    post: SocialPost
    index: number
    lookup: Lookup
    currentWeek: number
    gameStartDate?: string | null
    liked: boolean
    onLike: () => void
    reduced: boolean
}) {
    const [open, setOpen] = useState(false)
    const live = post.week === currentWeek
    const time = postTime(post, currentWeek, gameStartDate)
    return (
        <motion.li
            layout={reduced ? false : "position"}
            initial={reduced ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0, transition: { ...quickEase, delay: Math.min(index * 0.035, 0.24) } }}
            exit={{ opacity: 0, transition: shortEase }}
            className="border-b border-line"
        >
            <article className="flex gap-3 px-5 py-4 transition-colors hover:bg-raised/40" aria-label={`${post.user.name} ${post.user.handle}`}>
                <Avatar post={post} lookup={lookup} />
                <div className="min-w-0 flex-1">
                    <header className="flex min-w-0 items-center gap-1 text-sm">
                        <span className="truncate font-semibold text-ink-1">{post.user.name}</span>
                        {post.user.isVerified && (
                            <BadgeCheck size={15} className="shrink-0 fill-gold text-background" aria-label={t("soc.verified")} role="img" />
                        )}
                        <span className="min-w-0 truncate text-ink-3">{post.user.handle}</span>
                        <span className="text-ink-3" aria-hidden="true">·</span>
                        <time className="shrink-0 tabular-nums text-ink-3">{time}</time>
                    </header>
                    <PostBody text={postText(post)} className="mt-0.5 text-[15px] leading-snug" />
                    <footer className="mt-2.5 flex max-w-[440px] items-center justify-between">
                        <Action
                            icon={MessageCircle}
                            label={open ? t("soc.hideReplies") : t("soc.showReplies")}
                            value={post.replies}
                            live={live}
                            onClick={post.replies > 0 ? () => setOpen(o => !o) : undefined}
                            pressed={open}
                            reduced={reduced}
                        />
                        <Action icon={Repeat2} label={t("soc.reposts")} value={post.retweets} live={live} reduced={reduced} />
                        <Action
                            icon={Heart}
                            label={liked ? t("soc.liked") : t("soc.like")}
                            value={post.likes + (liked ? 1 : 0)}
                            live={live}
                            active={liked}
                            onClick={onLike}
                            pressed={liked}
                            reduced={reduced}
                        />
                        <Action icon={BarChart2} label={t("soc.views")} value={viewsOf(post)} live={live} reduced={reduced} />
                    </footer>
                    <AnimatePresence initial={false}>
                        {open && <Replies key="replies" post={post} reduced={reduced} />}
                    </AnimatePresence>
                </div>
            </article>
        </motion.li>
    )
}

function Composer({ team, onPost }: { team: TeamSaveData; onPost: (text: string) => void }) {
    const [text, setText] = useState("")
    const left = MAX_POST - text.length
    const submit = (e: FormEvent) => {
        e.preventDefault()
        if (!text.trim()) return
        onPost(text)
        setText("")
    }
    return (
        <form onSubmit={submit} className="flex gap-3 border-b border-line px-5 py-4">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full border border-line bg-raised">
                <TeamLogoDisplay team={team} size={29} />
            </span>
            <div className="min-w-0 flex-1">
                <div className="flex items-start gap-3">
                    <label className="sr-only" htmlFor="social-compose">{t("soc.compose.placeholder", { club: team.name })}</label>
                    <textarea
                        id="social-compose"
                        value={text}
                        maxLength={MAX_POST}
                        rows={text.length > 60 ? 3 : 1}
                        onChange={e => setText(e.target.value)}
                        onKeyDown={e => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) submit(e) }}
                        placeholder={t("soc.compose.placeholder", { club: team.name })}
                        className="min-w-0 flex-1 resize-none bg-transparent py-2 text-[15px] text-ink-1 outline-hidden placeholder:text-ink-3"
                    />
                    <Button type="submit" size="sm" disabled={!text.trim()} className="mt-0.5 shrink-0 rounded-full px-4">{t("soc.compose.post")}</Button>
                </div>
                {left <= 40 && (
                    <p className={cn("text-right text-xs tabular-nums", left <= 10 ? "text-caution" : "text-ink-3")} aria-live="polite">
                        {t("soc.compose.left", { n: left })}
                    </p>
                )}
            </div>
        </form>
    )
}

function SideColumn({ team, roster, posts, currentWeek }: { team: TeamSaveData; roster: PlayerSaveData[]; posts: SocialPost[]; currentWeek: number }) {
    const followers = teamFollowers(team)
    // Growth since last week: the club's following saved on its post that week. No post then, no line.
    const before = posts.find(p => p.author?.kind === "team" && p.author.id === team.id && p.week === currentWeek - 1 && typeof p.author.followers === "number")
    const delta = before ? followers - (before.author!.followers as number) : 0
    const squad = roster.map(p => ({ p, n: playerFollowers(p, team) })).sort((a, b) => b.n - a.n)
    const trending = trendingTags(posts.filter(p => p.week >= currentWeek - 1).map(p => ({ content: postText(p), reposts: p.retweets, replies: p.replies })))

    return (
        <aside className="hidden min-h-0 space-y-6 overflow-y-auto border-l border-line px-5 py-5 lg:block" aria-label={t("soc.yourClub")}>
            <section>
                <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-3">{t("soc.yourClub")}</p>
                <div className="mt-3 flex items-center gap-3">
                    <span className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-full border border-line bg-raised">
                        <TeamLogoDisplay team={team} size={34} />
                    </span>
                    <div className="min-w-0">
                        <p className="flex items-center gap-1 truncate text-sm font-semibold text-ink-1">
                            {team.name}
                            <BadgeCheck size={14} className="shrink-0 fill-gold text-background" aria-label={t("soc.verified")} role="img" />
                        </p>
                        <p className="truncate text-xs text-ink-3">{teamHandle(team.name)}</p>
                    </div>
                </div>
                <p className="mt-4 font-display text-[28px] font-bold leading-none tabular-nums text-ink-1">
                    <AnimatedNumber value={followers} format={n => compactCount(n)} />
                </p>
                <p className="mt-1 text-xs text-ink-3">{t("soc.followers")}</p>
                {delta !== 0 && (
                    <p className={cn("mt-2 flex items-center gap-1 text-xs tabular-nums", delta > 0 ? "text-gold" : "text-ink-3")}>
                        {delta > 0 && <TrendingUp size={13} />}
                        {t("soc.followersSince", { n: `${delta > 0 ? "+" : "−"}${compactCount(Math.abs(delta))}` })}
                    </p>
                )}
            </section>

            {squad.length > 0 && (
                <section>
                    <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-3">{t("soc.squadReach")}</p>
                    <ul className="mt-2 space-y-2.5">
                        {squad.map(({ p, n }) => (
                            <li key={p.id} className="flex items-center gap-2.5">
                                <PlayerPortrait src={p.portraitPath} seed={p.id} alt={p.nickname} size={28} className="shrink-0 overflow-hidden rounded-full" />
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate text-sm text-ink-1">{p.nickname}</span>
                                    <span className="block truncate text-[11px] text-ink-3">{playerHandle(p.nickname)}</span>
                                </span>
                                <span className="shrink-0 text-xs tabular-nums text-ink-2">{compactCount(n)}</span>
                            </li>
                        ))}
                    </ul>
                </section>
            )}

            {trending.length > 0 && (
                <section>
                    <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-3">{t("soc.trending")}</p>
                    <ul className="mt-2 space-y-2.5">
                        {trending.map(tr => (
                            <li key={tr.tag}>
                                <span className="block text-sm font-semibold text-ink-1">{tr.tag}</span>
                                <span className="block text-[11px] tabular-nums text-ink-3">{t("soc.trendingPosts", { n: compactCount(tr.volume) })}</span>
                            </li>
                        ))}
                    </ul>
                </section>
            )}
        </aside>
    )
}

// ─── Timeline ─────────────────────────────────────────────────────────────

export function SocialTimeline({ posts, currentWeek }: { posts: readonly SocialPost[]; currentWeek: number }) {
    const { teams, players, playerTeamId, gameStartDate, publishSocialPost } = useGameStore(useShallow(s => ({
        teams: s.teams,
        players: s.players,
        playerTeamId: s.playerTeamId,
        gameStartDate: s.gameStartDate,
        publishSocialPost: s.publishSocialPost,
    })))
    const reduced = useAppReducedMotion()
    // Likes are the manager's own taps: shown, not saved.
    const [liked, setLiked] = useState<ReadonlySet<string>>(() => new Set())

    const lookup = useMemo<Lookup>(() => ({
        teams: new Map(teams.map(tm => [tm.id, tm])),
        players: new Map(players.map(p => [p.id, p])),
    }), [teams, players])
    const team = playerTeamId ? lookup.teams.get(playerTeamId) : undefined
    const roster = useMemo(() => (team?.rosterIds ?? []).map(id => lookup.players.get(id)).filter((p): p is PlayerSaveData => !!p), [team, lookup])
    const sorted = useMemo(() => sortPosts(posts), [posts])

    const toggleLike = (id: string) => setLiked(prev => {
        const next = new Set(prev)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
    })

    return (
        <div className="grid min-h-0 flex-1 lg:grid-cols-[minmax(0,1fr)_260px]">
            <div className="flex min-h-0 flex-col">
                {team && <Composer team={team} onPost={publishSocialPost} />}
                {sorted.length === 0 ? (
                    <EmptyState icon={Newspaper} title={t("ib.empty.social")} description={t("ib.empty.socialBody")} framed={false} className="h-full px-6" />
                ) : (
                    <ul aria-label={t("soc.timeline")} className="min-h-0 overflow-y-auto">
                        <AnimatePresence>
                            {sorted.map((post, i) => (
                                <Post
                                    key={post.id}
                                    post={post}
                                    index={i}
                                    lookup={lookup}
                                    currentWeek={currentWeek}
                                    gameStartDate={gameStartDate}
                                    liked={liked.has(post.id)}
                                    onLike={() => toggleLike(post.id)}
                                    reduced={reduced}
                                />
                            ))}
                        </AnimatePresence>
                    </ul>
                )}
            </div>
            {team && <SideColumn team={team} roster={roster} posts={sorted} currentWeek={currentWeek} />}
        </div>
    )
}
