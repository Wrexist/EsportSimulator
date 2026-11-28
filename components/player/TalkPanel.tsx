"use client"
import { t } from "@/lib/i18n"

/**
 * One-to-one talk on the player page (engine/player-talks.ts): praise, a
 * push, a check-in or a starting-place promise. Shows his reply and what it
 * did, the last talk he remembers, and when he can be talked to again.
 */

import { useState } from "react"
import { useGameStore } from "@/store/game-store"
import { Panel } from "@/src/components/ui/Panel"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { weekNumberText } from "@/lib/season-week"
import { nextTalkWeek, talkBlock, talkMemory, TALK_KINDS, type TalkKind, type TalkOutcome } from "@/engine/player-talks"
import type { PlayerSaveData } from "@/engine/save-types"

const REACTION_CLASS = { GOOD: "text-positive", NEUTRAL: "text-ink-2", BAD: "text-negative" } as const

const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : "±"}${Math.abs(n)}`

export function TalkPanel({ player }: { player: PlayerSaveData }) {
    const talkToPlayer = useGameStore(s => s.talkToPlayer)
    const currentWeek = useGameStore(s => s.currentWeek)
    const team = useGameStore(s => s.teams.find(tm => tm.id === s.playerTeamId))
    const [last, setLast] = useState<TalkOutcome | null>(null)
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
        o.moraleChange ? t("talk.effect.morale", { n: signed(o.moraleChange) }) : null,
        o.formChange ? t("talk.effect.form", { n: signed(o.formChange) }) : null,
        o.loyaltyChange ? t("talk.effect.loyalty", { n: signed(o.loyaltyChange) }) : null,
    ].filter(Boolean).join(" · ")

    return (
        <Panel title={t("talk.title")} actions={<span className="text-xs text-ink-3">{waiting ? t("talk.nextWeek", { week: nextText }) : t("talk.ready")}</span>}>
            <p className="text-sm text-ink-2">{t("talk.intro", { name: player.nickname })}</p>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
                {TALK_KINDS.map(kind => {
                    const block = talkBlock(player, kind, team.id, team.rosterIds, currentWeek)
                    return (
                        <Button key={kind} variant="outline" disabled={!!block} onClick={() => talk(kind)}
                            title={block ? t(`talk.block.${block}`, { week: nextText }) : t(`talk.kind.${kind}.hint`)}
                            className="h-auto flex-col items-start gap-0.5 px-3 py-2.5 text-left">
                            <span className="text-sm font-semibold text-ink-1">{t(`talk.kind.${kind}`)}</span>
                            <span className="whitespace-normal text-xs font-normal text-ink-3">{block ? t(`talk.block.${block}`, { week: nextText }) : t(`talk.kind.${kind}.hint`)}</span>
                        </Button>
                    )
                })}
            </div>
            {last && (
                <div className="mt-4 rounded-md border border-line bg-raised p-3" role="status">
                    <p className={cn("text-xs font-semibold uppercase tracking-[0.08em]", REACTION_CLASS[last.reaction])}>{t(`talk.reaction.${last.reaction}`)}</p>
                    <p className="mt-1 text-sm italic text-ink-1">“{t(`talk.reply.${last.kind}.${last.why}`)}”</p>
                    {effects(last) && <p className="mt-1.5 text-xs tabular-nums text-ink-3">{effects(last)}</p>}
                </div>
            )}
            {!last && remembered && (
                <p className="mt-4 border-t border-line pt-3 text-xs text-ink-3">
                    {t("talk.remembers", { talk: t(`talk.kind.${remembered.kind}`), week: weekNumberText(remembered.week, currentWeek), reaction: t(`talk.reaction.${remembered.reaction}`) })}
                </p>
            )}
            <p className="mt-3 text-xs leading-relaxed text-ink-3">{t("talk.rules")}</p>
        </Panel>
    )
}
