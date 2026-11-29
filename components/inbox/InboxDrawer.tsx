"use client"

/**
 * Inbox drawer (Phase 4.3) — replaces the fake desktop OS. A right-side sheet
 * over any screen: All · Decisions · Messages · News, a message list and a
 * reading pane. `I` toggles it, Esc closes it, `?inbox=<tab>` opens it.
 */

import dynamic from "next/dynamic"
import { useEffect, useMemo, useState, type KeyboardEvent } from "react"
import { useShallow } from "zustand/react/shallow"
import { CheckCheck, Inbox, ListChecks, Newspaper } from "lucide-react"
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Button } from "@/components/ui/button"
import { useGameStore } from "@/store/game-store"
import { INBOX_TABS, type InboxTab } from "@/lib/navigation"
import { INBOX_OPEN_KEY, INBOX_TOGGLE_KEY } from "@/lib/keyboard-shortcuts"
import { cn } from "@/lib/utils"
import { buildInboxItems, countInbox, itemsForTab, type InboxItem } from "./inbox-model"
import { selectInboxContext } from "./inbox-store-bindings"
import { useInboxDrawer } from "./inbox-drawer-store"
import { InboxList } from "./InboxList"
import { InboxReadingPane } from "./InboxReadingPane"
import { SocialTimeline } from "./SocialTimeline"
import { t, tn } from "@/lib/i18n"

// The awards message reopens its season's review at the ceremony.
const SeasonReviewReplay = dynamic(() => import("@/components/moments/season-review/SeasonReviewReplay").then(m => m.SeasonReviewReplay), { ssr: false })

const tabLabel = (tab: InboxTab) => t(`ib.tab.${tab}`)

const EMPTY_ICON: Record<InboxTab, typeof Inbox> = { all: Inbox, decisions: ListChecks, messages: Inbox, news: Newspaper }
const emptyFor = (tab: InboxTab) => ({ icon: EMPTY_ICON[tab], title: t(`ib.empty.${tab}`), description: t(`ib.empty.${tab}Body`) })

type NewsFilter = "headlines" | "social"

export function InboxDrawer() {
    const { open, tab, selectedKey, close, setTab, select } = useInboxDrawer(useShallow(s => ({
        open: s.open, tab: s.tab, selectedKey: s.selectedKey, close: s.close, setTab: s.setTab, select: s.select,
    })))
    const { eventsLog, newsFeed, socialFeed, hasCareer, ctx, acknowledgeEvent, markAllEventsAsRead, syncSocialFeed } = useGameStore(useShallow(s => ({
        eventsLog: s.eventsLog,
        newsFeed: s.newsFeed,
        socialFeed: s.socialFeed,
        hasCareer: !!s.saveId && !!s.playerTeamId,
        ctx: selectInboxContext(s),
        acknowledgeEvent: s.acknowledgeEvent,
        markAllEventsAsRead: s.markAllEventsAsRead,
        syncSocialFeed: s.syncSocialFeed,
    })))
    const [newsFilter, setNewsFilter] = useState<NewsFilter>("headlines")
    const [showPaneOnNarrow, setShowPaneOnNarrow] = useState(false)
    const [awardsSeason, setAwardsSeason] = useState<number | null>(null)
    // Row index of the last explicit pick: when that item leaves the tab
    // (a decision gets answered) the pane moves on to its neighbour.
    const [anchorIndex, setAnchorIndex] = useState(0)

    // The social timeline is generated lazily (per save + week); merge this
    // week's posts when the drawer opens.
    useEffect(() => { if (open && hasCareer) syncSocialFeed() }, [open, hasCareer, ctx.currentWeek, syncSocialFeed])

    const items = useMemo(
        () => (open && hasCareer ? buildInboxItems({ eventsLog: eventsLog ?? [], newsFeed, socialFeed }, ctx) : []),
        [open, hasCareer, eventsLog, newsFeed, socialFeed, ctx],
    )
    const counts = useMemo(() => countInbox(eventsLog ?? [], ctx), [eventsLog, ctx])
    const anyUnread = useMemo(() => (eventsLog ?? []).some(e => !e.acknowledged), [eventsLog])
    const tabItems = useMemo(() => {
        const list = itemsForTab(items, tab)
        if (tab !== "news") return list.filter(i => i.source !== "social")
        return list.filter(i => (newsFilter === "social") === (i.source === "social"))
    }, [items, tab, newsFilter])

    // Show the selected item, else whatever now sits in its row. An answered
    // decision leaves the Decisions tab but stays in the pane with what was
    // chosen, until another row is picked (HOME-13).
    const selected = tabItems.find(i => i.key === selectedKey) ?? items.find(i => i.key === selectedKey) ?? tabItems[Math.min(anchorIndex, tabItems.length - 1)] ?? null
    // The item shown without an explicit pick becomes the pick, so answering it keeps it on screen.
    useEffect(() => { if (open && selectedKey === null && selected) select(selected.key) }, [open, selectedKey, selected, select])

    const onSelect = (item: InboxItem) => {
        select(item.key)
        setAnchorIndex(Math.max(0, tabItems.findIndex(i => i.key === item.key)))
        setShowPaneOnNarrow(true)
        if (item.event && !item.event.acknowledged) acknowledgeEvent(item.event.id)
    }

    // `I` or `2` closes from inside (the shell's shortcut handler stands down while a dialog is open).
    const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
        if ((e.key.toLowerCase() !== INBOX_TOGGLE_KEY && (e.key !== INBOX_OPEN_KEY || e.shiftKey)) || e.ctrlKey || e.metaKey || e.altKey) return
        const target = e.target as HTMLElement
        if (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return
        e.preventDefault()
        close()
    }

    const summary = !hasCareer
        ? t("ib.noCareer")
        : [
            counts.decisions > 0 ? tn("ib.decisionsWaiting", counts.decisions) : t("ib.noDecisions"),
            // HOME-19: messages and news, the unread the tab badges add up to.
            t("ib.unread", { n: counts.unreadMessages + counts.unreadNews }),
        ].join(" · ")

    const tabCount: Record<InboxTab, number> = {
        all: counts.decisions + counts.unreadMessages + counts.unreadNews,
        decisions: counts.decisions,
        messages: counts.unreadMessages,
        news: counts.unreadNews,
    }

    const newsFilterRow = (
        <div role="group" aria-label={t("ib.newsSource")} className="flex gap-1 border-b border-line px-4 py-2">
            {(["headlines", "social"] as NewsFilter[]).map(f => (
                <button
                    key={f}
                    type="button"
                    aria-pressed={newsFilter === f}
                    onClick={() => { setNewsFilter(f); select(null); setAnchorIndex(0) }}
                    className={cn(
                        "rounded px-2.5 py-1 text-xs font-semibold transition-colors",
                        newsFilter === f ? "bg-raised text-ink-1" : "text-ink-3 hover:text-ink-1",
                    )}
                >
                    {t(`ib.news.${f}`)}
                </button>
            ))}
        </div>
    )

    const body = (
        <div className="grid min-h-0 flex-1 md:grid-cols-[minmax(300px,360px)_minmax(0,1fr)]">
            <div className={cn("flex min-h-0 flex-col border-line md:border-r", showPaneOnNarrow && "max-md:hidden")}>
                {tab === "news" && newsFilterRow}
                <InboxList
                    items={tabItems}
                    selectedKey={selected?.key ?? null}
                    currentWeek={ctx.currentWeek}
                    onSelect={onSelect}
                    empty={tab === "news" && newsFilter === "social"
                        ? { icon: Newspaper, title: t("ib.empty.social"), description: t("ib.empty.socialBody") }
                        : emptyFor(tab)}
                />
            </div>
            <div className={cn("min-h-0", !showPaneOnNarrow && "max-md:hidden")}>
                {selected ? (
                    <InboxReadingPane
                        key={selected.key}
                        item={selected}
                        ctx={ctx}
                        onBack={() => setShowPaneOnNarrow(false)}
                        onOpenAwards={season => { close(); setAwardsSeason(season) }}
                    />
                ) : (() => {
                    // HOME-19: an empty tab (the list says why) no longer leaves two thirds of the sheet blank.
                    const Icon = EMPTY_ICON[tab]
                    return (
                        <div className="flex h-full min-h-40 items-center justify-center text-ink-3" aria-hidden>
                            <Icon size={40} strokeWidth={1.25} className="opacity-30" />
                        </div>
                    )
                })()}
            </div>
        </div>
    )

    // Social reads as a timeline, not as mail: one column of posts with the club's reach beside it.
    const socialBody = (
        <div className="flex min-h-0 flex-1 flex-col">
            {newsFilterRow}
            <SocialTimeline posts={socialFeed ?? []} currentWeek={ctx.currentWeek} />
        </div>
    )

    return (
        <>
            <Sheet open={open} onOpenChange={o => { if (!o) close() }}>
                <SheetContent
                    side="right"
                    onKeyDown={onKeyDown}
                    onOpenAutoFocus={e => {
                        // Land on the open item (arrow keys then walk the list),
                        // not on the first header button.
                        e.preventDefault()
                        const root = e.currentTarget as HTMLElement
                        const row = root.querySelector<HTMLElement>('[data-inbox-key][aria-current="true"]')
                        ;(row ?? root).focus()
                    }}
                    className="w-full max-w-full gap-0 p-0 sm:max-w-[960px] rounded-none! border-y-0! border-r-0!"
                >
                    <header className="flex items-start justify-between gap-4 px-6 pt-5 pb-3">
                        <div className="min-w-0">
                            <SheetTitle className="font-display text-[26px] font-bold uppercase leading-none tracking-[0.01em] text-ink-1">{t("nav.inbox")}</SheetTitle>
                            <SheetDescription className="mt-1.5 text-xs text-ink-3">{summary}</SheetDescription>
                        </div>
                        <Button
                            variant="ghost"
                            size="sm"
                            onClick={markAllEventsAsRead}
                            disabled={!hasCareer || !anyUnread}
                            className="mr-8 text-xs"
                        >
                            <CheckCheck size={14} /> {t("ib.markAllRead")}
                        </Button>
                    </header>
                    <Tabs value={tab} onValueChange={v => { setTab(v as InboxTab); setAnchorIndex(0); setShowPaneOnNarrow(false) }} className="min-h-0 flex-1 gap-0">
                        <TabsList className="w-full px-4">
                            {INBOX_TABS.map(tb => (
                                <TabsTrigger key={tb} value={tb} className="gap-2">
                                    {tabLabel(tb)}
                                    {tabCount[tb] > 0 && (
                                        <span className={cn(
                                            "rounded-sm px-1.5 py-px text-[11px] font-bold tabular-nums",
                                            tb === "decisions" ? "bg-caution/15 text-caution" : "bg-raised text-ink-2",
                                        )}>
                                            {tabCount[tb]}
                                        </span>
                                    )}
                                </TabsTrigger>
                            ))}
                        </TabsList>
                        {INBOX_TABS.map(tb => (
                            <TabsContent key={tb} value={tb} className="flex min-h-0 flex-col data-[state=inactive]:hidden">
                                {tb === tab && (tb === "news" && newsFilter === "social" ? socialBody : body)}
                            </TabsContent>
                        ))}
                    </Tabs>
                </SheetContent>
            </Sheet>
            {awardsSeason != null && <SeasonReviewReplay season={awardsSeason} startAt="mvp" onClose={() => setAwardsSeason(null)} />}
        </>
    )
}
