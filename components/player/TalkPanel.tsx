"use client"
import { t } from "@/lib/i18n"

/**
 * One-to-one talk on the player page (engine/player-talks.ts): praise, a
 * push, a check-in or a starting-place promise. Shows his reply and what it
 * actually did, the last talk he remembers, and when he can be talked to
 * again. The cooldown is said once, in the header; each button keeps its own
 * hint, and a reason that only one talk has (an open promise, an injury) is
 * shown under that button, as is the warning that a push would be unfair.
 */

import { useEffect, useRef, useState } from "react"
import { useGameStore } from "@/store/game-store"
import { Panel } from "@/src/components/ui/Panel"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { weekNumberText } from "@/lib/season-week"
import { PERSONALITY_TUNING } from "@/lib/balance-tuning"
import { PROMISE_LABEL } from "@/engine/personality"
import { nextTalkWeek, squadFormMedian, talkBlock, talkMemory, talkOutcome, TALK_KINDS, type TalkKind, type TalkOutcome } from "@/engine/player-talks"
import type { PlayerSaveData } from "@/engine/save-types"

const REACTION_CLASS = { GOOD: "text-positive", NEUTRAL: "text-ink-2", BAD: "text-negative" } as const

const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : "±"}${Math.abs(n)}`

export function TalkPanel({ player }: { player: PlayerSaveData }) {
    const talkToPlayer = useGameStore(s => s.talkToPlayer)
    const currentWeek = useGameStore(s => s.currentWeek)
    const team = useGameStore(s => s.teams.find(tm => tm.id === s.playerTeamId))
    // His teammates' median form: the yardstick for "in form" (a number, so the panel only re-renders when it moves).
    const squadMedian = useGameStore(s => {
        const own = s.teams.find(tm => tm.id === s.playerTeamId)
        return own ? squadFormMedian(player.id, own.rosterIds, id => s.players.find(p => p.id === id)) : undefined
    })
    const [last, setLast] = useState<TalkOutcome | null>(null)
    const resultRef = useRef<HTMLDivElement>(null)
    // CROSSCUT-05: the buttons disable after a talk; keep keyboard focus on his reply instead of losing it to the page.
    useEffect(() => { if (last) resultRef.current?.focus() }, [last])
    // SQUAD-74 (audit 28): the Squad page's dressing room links here (#talk).
    const anchorRef = useRef<HTMLDivElement>(null)
    const hasTeam = !!team
    useEffect(() => {
        if (hasTeam && typeof window !== "undefined" && window.location.hash === "#talk") anchorRef.current?.scrollIntoView({ block: "start" })
    }, [hasTeam])
    if (!team) return null

    const memory = talkMemory(player)
    const remembered = memory[memory.length - 1]
    const next = nextTalkWeek(player)
    const waiting = currentWeek < next
    /** Weeks as the calendar shows them (HOME-22): the season's week, the season named when it differs. */
    const nextText = weekNumberText(next, currentWeek)

    const talk = (kind: TalkKind) => {
        const result = talkToPlayer(player.id, kind)
        if (result.success && result.outcome) setLast(result.outcome)
    }

    const effects = (o: TalkOutcome) => [
        o.moraleChange ? t("talk.effect.morale", { n: signed(o.moraleChange) }) : o.moraleCapped ? t("talk.effect.moraleFull") : null,
        o.formChange ? t("talk.effect.form", { n: signed(o.formChange) }) : null,
        o.loyaltyChange ? t("talk.effect.loyalty", { n: signed(o.loyaltyChange) }) : null,
    ].filter(Boolean).join(" · ")

    /** A check-in is not "taken" well or badly: its headline is what he brought up. */
    const headline = (o: TalkOutcome) => o.kind === "CHECK_IN" && o.topic ? t(`talk.topic.${o.topic}`) : t(`talk.reaction.${o.reaction}`)

    const rememberedText = () => {
        if (!remembered) return null
        let outcome = remembered.kind === "CHECK_IN" && remembered.topic ? t(`talk.topic.${remembered.topic}`) : t(`talk.reaction.${remembered.reaction}`)
        // SQUAD-73: a promise that has since been kept or broken says so, not "He took it well".
        const settled = player.personality?.lastPromise
        if (remembered.kind === "PROMISE_START" && !player.personality?.promise && settled?.kind === "START" && settled.week >= remembered.week) {
            outcome = t("player.personality.lastPromise", {
                outcome: settled.outcome === "KEPT" ? PROMISE_LABEL.START.kept : PROMISE_LABEL.START.broken,
                week: weekNumberText(settled.week, currentWeek),
            }).replace(/\.$/, "")
        }
        return t("talk.remembers", { talk: t(`talk.kind.${remembered.kind}`), week: weekNumberText(remembered.week, currentWeek), reaction: outcome })
    }

    const hint = (kind: TalkKind) => t(`talk.kind.${kind}.hint`, { limit: PERSONALITY_TUNING.PROMISE_START_BENCH_LIMIT })

    return (
        <div id="talk" ref={anchorRef} className="scroll-mt-20">
        <Panel title={t("talk.title")} actions={<span className="text-xs text-ink-3">{waiting ? t("talk.nextWeek", { week: nextText }) : t("talk.ready")}</span>}>
            <p className="text-sm text-ink-2">{t("talk.intro", { name: player.nickname })}</p>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
                {TALK_KINDS.map(kind => {
                    const block = talkBlock(player, kind, team.id, team.rosterIds, currentWeek)
                    // The cooldown is the same for every talk and already in the header; other reasons belong to one talk.
                    const reason = block && block !== "COOLDOWN" ? t(`talk.block.${block}`) : null
                    const unfair = !block && kind === "PUSH" && talkOutcome(player, kind, team.id, currentWeek, squadMedian).why === "unfair"
                    const note = reason ?? (unfair ? t("talk.warn.PUSH.unfair") : null)
                    return (
                        <div key={kind} className="flex flex-col gap-1">
                            <Button variant="outline" disabled={!!block} onClick={() => talk(kind)}
                                title={block ? t(`talk.block.${block}`, { week: nextText }) : hint(kind)}
                                className="h-auto flex-1 flex-col items-start gap-0.5 px-3 py-2.5 text-left">
                                <span className="text-sm font-semibold text-ink-1">{t(`talk.kind.${kind}`)}</span>
                                <span className="whitespace-normal text-xs font-normal text-ink-3">{hint(kind)}</span>
                            </Button>
                            {note && <p className={cn("px-1 text-xs", unfair ? "text-caution" : "text-ink-3")}>{note}</p>}
                        </div>
                    )
                })}
            </div>
            {last && (
                <div ref={resultRef} tabIndex={-1} className="mt-4 rounded-md border border-line bg-raised p-3 outline-none" role="status">
                    <p className={cn("text-xs font-semibold uppercase tracking-[0.08em]", REACTION_CLASS[last.reaction])}>{headline(last)}</p>
                    <p className="mt-1 text-sm italic text-ink-1">{t("talk.quote", { text: t(`talk.reply.${last.kind}.${last.why}`) })}</p>
                    {effects(last) && <p className="mt-1.5 text-xs tabular-nums text-ink-3">{effects(last)}</p>}
                </div>
            )}
            {!last && remembered && (
                <p className="mt-4 border-t border-line pt-3 text-xs text-ink-3">{rememberedText()}</p>
            )}
            <p className="mt-3 text-xs leading-relaxed text-ink-3">{t("talk.rules")}</p>
        </Panel>
        </div>
    )
}
