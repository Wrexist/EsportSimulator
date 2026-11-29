"use client"
import { Trans } from "@/lib/trans"
import { formatPercent, t, tn } from "@/lib/i18n"

import { useMemo, useState } from "react"
import Link from "next/link"
import { useShallow } from "zustand/react/shallow"
import { useGameStore } from "@/store/game-store"
import { Panel } from "@/src/components/ui/Panel"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { toast } from "@/lib/toast"
import {
    ARCHETYPE_INFO, PROMISE_LABEL,
    canBeMentored, canMentor, captainDefeatShield, captainId, defaultCaptainId, getArchetype,
} from "@/engine/personality"
import { PERSONALITY_TUNING } from "@/lib/balance-tuning"
import type { PlayerSaveData, TeamSaveData } from "@/engine/save-types"
import { storedText } from "@/lib/stored-text"
import { weekNumberText } from "@/lib/season-week"
import { nextTalkWeek } from "@/engine/player-talks"

const AUTO = "__auto__"

/** A loss with a real minus sign ("−20"), as the talk panel prints it. */
const minus = (v: number) => (v < 0 ? `−${Math.abs(v)}` : String(v))

/**
 * SQUAD-74 (audit 28): who can be talked to now (engine/player-talks.ts
 * cooldown) and the one with the lowest morale among them, so the Squad page
 * says it without opening every profile; with nobody ready, the first week
 * anyone is.
 */
export function talkLine(roster: readonly PlayerSaveData[], currentWeek: number): { ready: PlayerSaveData[]; lowest?: PlayerSaveData; nextWeek: number | null } {
    const ready = roster.filter(p => currentWeek >= nextTalkWeek(p))
    const lowest = ready.reduce<PlayerSaveData | undefined>((low, p) => (!low || (p.morale ?? 0) < (low.morale ?? 0) ? p : low), undefined)
    return { ready, lowest, nextWeek: roster.length ? Math.min(...roster.map(p => nextTalkWeek(p))) : null }
}

/**
 * Captain, mentors and open promises for the managed club. Every line states
 * the effect the engine applies (engine/personality.ts).
 */
export function DressingRoomPanel({ team }: { team: TeamSaveData }) {
    const { players, currentWeek, setCaptain, assignMentor, endMentorship, proActive, talksOffered } = useGameStore(useShallow(s => ({
        players: s.players,
        currentWeek: s.currentWeek,
        setCaptain: s.setCaptain,
        assignMentor: s.assignMentor,
        endMentorship: s.endMentorship,
        // Audit 28 MODES-11: in a pro career the staff pick the captain and the mentors.
        proActive: !!s.proCareer && s.proCareer.retiredWeek == null,
        // SQUAD-74: talks are the manager's (the profile offers none in a pro career or a cup run).
        talksOffered: !s.proCareer && !s.draftCup,
    })))
    const roster = useMemo(() => {
        const byId = new Map(players.map(p => [p.id, p]))
        return team.rosterIds.map(id => byId.get(id)).filter((p): p is PlayerSaveData => !!p && !p.isRetired)
    }, [players, team.rosterIds])
    const lookup = (id: string) => roster.find(p => p.id === id)

    const captain = captainId(team, lookup)
    const captainPlayer = captain ? lookup(captain) : undefined
    const autoCaptain = defaultCaptainId(team, lookup)
    const picked = team.dressingRoom?.captainId && team.rosterIds.includes(team.dressingRoom.captainId) ? team.dressingRoom.captainId : AUTO
    const shield = captainPlayer ? Math.round(captainDefeatShield(captainPlayer) * 100) : 0

    const pairs = team.dressingRoom?.mentorships ?? []
    const mentors = roster.filter(p => canMentor(p) && !pairs.some(m => m.mentorId === p.id))
    const mentees = roster.filter(p => canBeMentored(p) && !pairs.some(m => m.menteeId === p.id))
    const [mentorId, setMentorId] = useState<string>("")
    const [menteeId, setMenteeId] = useState<string>("")
    const promises = roster.filter(p => p.personality?.promise)
    const mentorBonus = Math.round((PERSONALITY_TUNING.MENTOR_TRAINING - 1) * 100)
    const { ready: talkReady, lowest, nextWeek: nextTalk } = talkLine(roster, currentWeek)

    return (
        <Panel title={t("dressing.title")} padded={false}>
            <section className="space-y-2 px-4 py-3">
                <div className="flex items-center justify-between gap-3">
                    <h3 className="text-xs font-semibold uppercase tracking-[0.08em] text-ink-3">{t("dressing.captain")}</h3>
                    {!proActive && <Select value={picked} onValueChange={v => {
                        const r = setCaptain(v === AUTO ? null : v)
                        if (r.success) toast.success(storedText(r.message))
                        else toast.error(storedText(r.message))
                    }}>
                        <SelectTrigger className="h-8 w-[190px] text-sm" aria-label={t("dressing.captain")}>
                            <SelectValue>{picked === AUTO ? t("dressing.auto", { name: lookup(autoCaptain ?? "")?.nickname ?? "—" }) : lookup(picked)?.nickname}</SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value={AUTO}>{t("dressing.autoOption")}</SelectItem>
                            {roster.map(p => (
                                <SelectItem key={p.id} value={p.id}>{t("dressing.option", { name: p.nickname, leader: Math.round(p.leader ?? 0), archetype: ARCHETYPE_INFO[getArchetype(p)].label })}</SelectItem>
                            ))}
                        </SelectContent>
                    </Select>}
                </div>
                <p className="text-xs leading-relaxed text-ink-3">
                    {captainPlayer
                        ? <Trans k="dressing.captainEffect" params={{ name: captainPlayer.nickname, pct: formatPercent(shield), divisor: PERSONALITY_TUNING.CAPTAIN_LEADER_DIVISOR, leaderBonus: getArchetype(captainPlayer) === "LEADER" ? t("dressing.leaderBonus", { pct: formatPercent(Math.round(PERSONALITY_TUNING.CAPTAIN_LEADER_BONUS * 100)) }) : "", max: formatPercent(Math.round(PERSONALITY_TUNING.CAPTAIN_MAX_SHIELD * 100)) }} tags={{ b: s => <span className="font-semibold text-ink-1">{s}</span> }} />
                        : t("dressing.noCaptain")}
                </p>
            </section>

            {talksOffered && roster.length > 0 && (
                <section className="space-y-1 border-t border-line px-4 py-3" data-testid="dressing-talks">
                    <h3 className="text-xs font-semibold uppercase tracking-[0.08em] text-ink-3">{t("dressing.talks")}</h3>
                    {lowest ? (
                        <div className="flex items-center justify-between gap-3">
                            <p className="min-w-0 text-sm text-ink-2">
                                {tn("dressing.talksReady", talkReady.length)}
                                <span className="block text-xs text-ink-3">{t("dressing.talksLowest", { name: lowest.nickname, morale: Math.round(lowest.morale ?? 0) })}</span>
                            </p>
                            <Button asChild size="sm" variant="outline" className="h-8 shrink-0 px-3 text-xs">
                                <Link href={`/player/${lowest.id}#talk`}>{t("talk.title")}</Link>
                            </Button>
                        </div>
                    ) : nextTalk !== null && <p className="text-xs text-ink-3">{t("talk.nextWeek", { week: weekNumberText(nextTalk, currentWeek) })}</p>}
                </section>
            )}

            {!proActive && <section className="space-y-2 border-t border-line px-4 py-3">
                <h3 className="text-xs font-semibold uppercase tracking-[0.08em] text-ink-3">{t("dressing.mentors")}</h3>
                <p className="text-xs leading-relaxed text-ink-3">
                    {t("dressing.mentorsBody", { minAge: PERSONALITY_TUNING.MENTOR_MIN_AGE, maxAge: PERSONALITY_TUNING.MENTEE_MAX_AGE, bonus: formatPercent(mentorBonus), endAge: PERSONALITY_TUNING.MENTEE_MAX_AGE + 1 })}
                </p>
                {pairs.length > 0 && (
                    <ul className="divide-y divide-line rounded-md border border-line">
                        {pairs.map(m => (
                            <li key={m.menteeId} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                                <span className="min-w-0 truncate text-ink-1">{lookup(m.mentorId)?.nickname ?? "?"} <span className="text-ink-3">→</span> {lookup(m.menteeId)?.nickname ?? "?"}</span>
                                <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => endMentorship(m.menteeId)}>{t("dressing.end")}</Button>
                            </li>
                        ))}
                    </ul>
                )}
                {mentors.length > 0 && mentees.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-2">
                        <Select value={mentorId} onValueChange={setMentorId}>
                            <SelectTrigger className="h-8 w-[130px] text-sm" aria-label={t("dressing.mentor")}><SelectValue placeholder={t("dressing.mentor")} /></SelectTrigger>
                            <SelectContent>{mentors.map(p => <SelectItem key={p.id} value={p.id}>{p.nickname} ({p.age})</SelectItem>)}</SelectContent>
                        </Select>
                        <Select value={menteeId} onValueChange={setMenteeId}>
                            <SelectTrigger className="h-8 w-[130px] text-sm" aria-label={t("dressing.mentee")}><SelectValue placeholder={t("dressing.youngster")} /></SelectTrigger>
                            <SelectContent>{mentees.map(p => <SelectItem key={p.id} value={p.id}>{p.nickname} ({p.age})</SelectItem>)}</SelectContent>
                        </Select>
                        <Button size="sm" className="h-8 px-3 text-xs" disabled={!mentorId || !menteeId} onClick={() => {
                            const r = assignMentor(mentorId, menteeId)
                            if (!r.success) toast.error(storedText(r.message))
                            setMentorId(""); setMenteeId("")
                        }}>{t("dressing.assign")}</Button>
                    </div>
                ) : (
                    <p className="text-xs text-ink-3">{mentors.length === 0 ? t("dressing.noMentor") : t("dressing.noMentee")}</p>
                )}
            </section>}

            {promises.length > 0 && (
                <section className="space-y-1.5 border-t border-line px-4 py-3">
                    <h3 className="text-xs font-semibold uppercase tracking-[0.08em] text-ink-3">{t("dressing.promises")}</h3>
                    <ul className="space-y-1 text-sm">
                        {promises.map(p => {
                            const pr = p.personality!.promise!
                            return (
                                <li key={p.id} className="flex items-center justify-between gap-2">
                                    <span className="min-w-0 truncate text-ink-1">{p.nickname}: “{PROMISE_LABEL[pr.kind].promise}”</span>
                                    <span className="shrink-0 text-xs tabular-nums text-ink-3">{t("dressing.promiseDue", { week: weekNumberText(pr.deadlineWeek, currentWeek), left: t("common.weeksShort", { count: Math.max(0, pr.deadlineWeek - currentWeek) }) })}</span>
                                </li>
                            )
                        })}
                    </ul>
                    <p className="text-xs leading-relaxed text-ink-3">
                        {/* SQUAD-68: the rule that settles each kind of promise, then what keeping or breaking it does. */}
                        {promises.some(p => p.personality!.promise!.kind === "START") && <>{t("tr.req.ruleStart", { limit: PERSONALITY_TUNING.PROMISE_START_BENCH_LIMIT, weeks: PERSONALITY_TUNING.PROMISE_START_WEEKS })} </>}
                        {promises.some(p => p.personality!.promise!.kind === "COMPETE") && <>{t("tr.req.ruleCompete", { gain: PERSONALITY_TUNING.PROMISE_COMPETE_RANK_GAIN, weeks: PERSONALITY_TUNING.PROMISE_COMPETE_WEEKS })} </>}
                        {t("dressing.promiseRules", { keptMorale: PERSONALITY_TUNING.PROMISE_KEPT_MORALE, keptLoyalty: PERSONALITY_TUNING.PROMISE_KEPT_LOYALTY, brokenMorale: minus(PERSONALITY_TUNING.PROMISE_BROKEN_MORALE), brokenLoyalty: minus(PERSONALITY_TUNING.PROMISE_BROKEN_LOYALTY) })}
                    </p>
                </section>
            )}
        </Panel>
    )
}
