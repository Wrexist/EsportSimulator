"use client"

import type { ReactNode } from "react"
import { useShallow } from "zustand/react/shallow"
import { ArrowLeft, Mail, MailOpen, Heart, Repeat2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { tournamentHref } from "@/components/ui/EntityLink"
import { PlayerPortrait } from "@/components/ui/asset-images"
import { RoleTag } from "@/src/components/ui/RoleTag"
import { useGameStore } from "@/store/game-store"
import type { GameEventSaveData } from "@/engine/save-types"
import { isRealAwards } from "@/engine/pro-awards-engine"
import {
    answerByWeek, choiceLabel, getEventBody, parseMessageBody, weekLabel,
    type ChoiceLike, type InboxContext, type InboxItem,
} from "./inbox-model"
import { markEventUnread } from "./inbox-actions"
import { ChoiceDecision, DrawerLink, JobOfferDecision, TransferOfferDecision } from "./InboxDecision"
import { PressConferenceDecision, PressConferenceRecord } from "@/components/storylines/PressConference"
import { StoryContext } from "@/components/storylines/StoryContext"
import { pressDataOf } from "@/engine/storylines/press-view"
import { intlLocale, isTextRef, t, tRef } from "@/lib/i18n"
import { newsContent } from "@/lib/news-text"
import { postText } from "@/lib/social-text"
import { weekNumberText } from "@/lib/season-week"
import { formatCurrency } from "@/lib/utils-extended"

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- event data shape varies by type
type AnyData = Record<string, any>

function MessageBody({ text }: { text: string }) {
    const blocks = parseMessageBody(text)
    return (
        <div className="space-y-3 text-sm leading-relaxed text-ink-2">
            {blocks.map((b, i) =>
                b.kind === "heading" ? <h4 key={i} className="pt-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-1">{b.text}</h4>
                    : b.kind === "list" ? (
                        <ul key={i} className="list-disc space-y-1 pl-5 marker:text-ink-3">
                            {b.items.map((item, j) => <li key={j}>{item}</li>)}
                        </ul>
                    ) : <p key={i}>{b.text}</p>,
            )}
        </div>
    )
}

/** Who the message is about, with the numbers the decision touches. */
function PlayerStrip({ playerId, linkLabel }: { playerId: string; linkLabel: string }) {
    const player = useGameStore(s => s.players.find(p => p.id === playerId))
    if (!player) return null
    return (
        <div className="flex items-center gap-3 rounded-md border border-line bg-raised px-3 py-2.5">
            <PlayerPortrait src={player.portraitPath} seed={player.id} alt={player.nickname} size={40} className="h-10 w-10 shrink-0 overflow-hidden rounded" />
            <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-semibold text-ink-1">{player.nickname}</span>
                    <RoleTag role={player.role} />
                </div>
                <div className="mt-0.5 flex gap-3 text-xs tabular-nums text-ink-3">
                    <span>{t("ib.morale")} <span className="font-semibold text-ink-2">{Math.round(player.morale)}</span></span>
                    <span>{t("ib.fatigue")} <span className="font-semibold text-ink-2">{Math.round(player.fatigue)}</span></span>
                    <span>{t("ib.loyalty")} <span className="font-semibold text-ink-2">{Math.round(player.loyalty ?? 0)}</span></span>
                </div>
            </div>
            <DrawerLink href={`/player/${player.id}`}>{linkLabel}</DrawerLink>
        </div>
    )
}

function ResolvedNote({ event, currentWeek }: { event: GameEventSaveData; currentWeek: number }) {
    const data = (event.data ?? {}) as AnyData
    if (data.isWithdrawn && !event.selectedChoiceId) return <p className="text-xs font-medium text-ink-3">{t("ib.noLongerOpen")}</p>
    if (!event.selectedChoiceId || event.selectedChoiceId === "dismiss") return null
    const choice = ((event as { choices?: ChoiceLike[] }).choices ?? []).find(c => c.id === event.selectedChoiceId)
    // Settled by its stated default when the deadline passed (Phase 4.9).
    const unanswered = data.unanswered as { week?: number } | undefined
    const text = unanswered ? (choice ? t("ib.res.defaulted", { choice: choiceLabel(choice), week: unanswered.week != null ? weekNumberText(unanswered.week, currentWeek) : "" }) : t("ib.res.lapsed", { week: unanswered.week != null ? weekNumberText(unanswered.week, currentWeek) : "" }))
        : event.selectedChoiceId === "expired" ? t("ib.res.expired")
        : event.selectedChoiceId === "sold" ? t("ib.res.soldElsewhere", { club: data.soldToTeamName || t("ib.aClub") })
        : choice ? t("ib.res.chose", { choice: choiceLabel(choice) })
            : event.selectedChoiceId === "reject" ? t("ib.res.rejected")
                : event.selectedChoiceId === "ACCEPT" || event.selectedChoiceId === "accept" ? t("ib.res.accepted")
                    : event.selectedChoiceId === "DECLINE" ? t("ib.res.declined") : t("ib.res.answered")
    // MARKET-14 (2026-11-17): an accepted bid names the amount received, and the sell-on share kept.
    const received = event.type === "TRANSFER_OFFER" && event.selectedChoiceId === "accept" && typeof data.receivedFee === "number"
        ? (typeof data.sellOnPct === "number"
            ? t("ib.res.receivedSellOn", { amount: formatCurrency(data.receivedFee, "$", false), pct: Math.round(data.sellOnPct * 100) })
            : t("ib.res.received", { amount: formatCurrency(data.receivedFee, "$", false) }))
        : null
    return <p className="rounded-md border border-line px-3 py-2 text-xs font-medium text-ink-2">{text}{received && <span className="mt-1 block tabular-nums text-ink-1">{received}</span>}</p>
}

function EventLinks({ event }: { event: GameEventSaveData }) {
    const data = (event.data ?? {}) as AnyData
    const links: [string, string][] = []
    if (data.matchId) links.push([`/match/${data.matchId}/tactics`, t("ib.link.match")])
    else if (data.tournamentId) {
        const href = tournamentHref(String(data.tournamentId))
        links.push([href, href === "/league" ? t("nav.league") : t("ib.link.tournament")])
    }
    if (event.type === "FINANCE" || event.type === "BUDGET_WARNING") links.push(["/finances", t("nav.finances")])
    if (event.type === "SCOUTING_COMPLETE") links.push(["/scouting", t("nav.scouting")])
    if (event.type === "STAFF_REPORT") links.push(["/staff#delegation", t("ib.link.delegation")])
    if (event.type === "MARKET_ALERT") links.push([data.searchId ? `/transfers?search=${encodeURIComponent(String(data.searchId))}` : "/transfers", t("ib.link.market")])
    if (["AI_SIGNING", "AI_TRANSFER", "ROSTER_UPDATE", "TRANSFER_WINDOW"].includes(event.type as string)) links.push(["/transfers", t("ib.link.transfers")])
    // First-month story items name their screen (the Sponsors page for the sponsor meeting).
    if (typeof data.link?.href === "string" && data.link.href.startsWith("/") && isTextRef(data.link.labelRef)) links.push([data.link.href, tRef(data.link.labelRef)])
    // START-81 (audit 28): the welcome mail opens the two first stops.
    if (event.id.startsWith("evt_welcome_")) links.push(["/squad", t("nav.roster")], ["/schedule", t("nav.calendar")])
    if (links.length === 0) return null
    return (
        <div className="flex flex-wrap gap-2">
            {links.map(([href, label]) => <DrawerLink key={href} href={href}>{label}</DrawerLink>)}
        </div>
    )
}

function PaneHeader({ sender, subject, meta, onBack, actions }: {
    sender: string
    subject: string
    meta: string
    onBack?: () => void
    actions?: ReactNode
}) {
    return (
        <header className="flex items-start gap-3 border-b border-line px-6 py-4">
            {onBack && (
                <Button variant="ghost" size="icon-sm" onClick={onBack} aria-label={t("ib.backToList")} className="-ml-2 md:hidden">
                    <ArrowLeft size={16} />
                </Button>
            )}
            <div className="min-w-0 flex-1">
                <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{sender}</p>
                <h3 className="mt-1 text-lg font-semibold leading-snug text-ink-1">{subject}</h3>
                <p className="mt-1 text-xs text-ink-3">{meta}</p>
            </div>
            {actions}
        </header>
    )
}

export function InboxReadingPane({ item, ctx, onBack, onOpenAwards }: {
    item: InboxItem
    ctx: InboxContext
    onBack?: () => void
    /** Opens the season's review at the awards ceremony. */
    onOpenAwards: (season: number) => void
}) {
    const { budget, acknowledgeEvent, recordBook } = useGameStore(useShallow(s => ({
        budget: s.teams.find(tm => tm.id === s.playerTeamId)?.budget ?? 0,
        acknowledgeEvent: s.acknowledgeEvent,
        recordBook: s.recordBook,
    })))

    if (item.source === "news" && item.news) {
        return (
            <article className="flex h-full min-h-0 flex-col">
                <PaneHeader sender={item.sender} subject={item.subject} meta={weekLabel(item.week, ctx.currentWeek)} onBack={onBack} />
                <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5"><MessageBody text={newsContent(item.news)} /></div>
            </article>
        )
    }

    if (item.source === "social" && item.social) {
        const post = item.social
        return (
            <article className="flex h-full min-h-0 flex-col">
                <PaneHeader sender={post.user?.handle ?? t("ib.social")} subject={post.user?.name ?? t("ib.socialPost")} meta={weekLabel(item.week, ctx.currentWeek)} onBack={onBack} />
                <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
                    <p className="text-sm leading-relaxed text-ink-1">{postText(post)}</p>
                    <p className="flex gap-4 text-xs tabular-nums text-ink-3">
                        <span className="flex items-center gap-1"><Heart size={13} /> {post.likes.toLocaleString(intlLocale())}</span>
                        <span className="flex items-center gap-1"><Repeat2 size={13} /> {post.retweets.toLocaleString(intlLocale())}</span>
                    </p>
                </div>
            </article>
        )
    }

    const event = item.event
    if (!event) return null
    const data = (event.data ?? {}) as AnyData
    const deadline = item.decision ? answerByWeek(event) : null
    const meta = [weekLabel(event.week, ctx.currentWeek), deadline != null ? t("ib.answerBy", { week: weekNumberText(deadline, ctx.currentWeek) }) : null].filter(Boolean).join(" · ")
    const playerId = data.playerId != null && ctx.rosterIds.has(String(data.playerId)) ? String(data.playerId) : null
    // The awards replay from the season's stored honours (kept for the last seasons only).
    const awardsSeason = event.type === "MEDIA" && isRealAwards(data.proAwards) && recordBook?.honours.some(h => h.season === data.proAwards.year) ? data.proAwards.year as number : null

    return (
        <article className="flex h-full min-h-0 flex-col">
            <PaneHeader
                sender={item.sender}
                subject={item.subject}
                meta={meta}
                onBack={onBack}
                actions={
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => (event.acknowledged ? markEventUnread(event.id) : acknowledgeEvent(event.id))}
                        className="shrink-0 text-xs"
                    >
                        {event.acknowledged ? <Mail size={14} /> : <MailOpen size={14} />}
                        {event.acknowledged ? t("ib.markUnread") : t("ib.markRead")}
                    </Button>
                }
            />
            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
                <MessageBody text={getEventBody(event, ctx)} />
                {typeof data.storyArcId === "string" && <StoryContext arcId={data.storyArcId} />}
                {playerId && <PlayerStrip playerId={playerId} linkLabel={event.type === "CONTRACT" ? t("ib.openContract") : t("ib.profile")} />}
                {item.decision === "choice" && (pressDataOf(event) ? <PressConferenceDecision event={event} /> : <ChoiceDecision event={event} budget={budget} />)}
                {!item.decision && pressDataOf(event) && <PressConferenceRecord event={event} />}
                {item.decision === "transfer_offer" && <TransferOfferDecision event={event} ctx={ctx} />}
                {item.decision === "job_offer" && <JobOfferDecision event={event} />}
                {!item.decision && !pressDataOf(event) && <ResolvedNote event={event} currentWeek={ctx.currentWeek} />}
                {awardsSeason != null && (
                    <Button variant="outline" onClick={() => onOpenAwards(awardsSeason)}>{t("ib.openAwards")}</Button>
                )}
                {item.decision !== "transfer_offer" && <EventLinks event={event} />}
            </div>
        </article>
    )
}
