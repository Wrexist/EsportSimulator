/**
 * First-month story (2026-11-29, first two hours): hand-written beats for the
 * managed club in the first weeks of a new career, each an inbox decision
 * with two or three answers, and follow-ups a few weeks later that remember
 * the answer.
 *
 *   week 2  two sponsors want a meeting (the week's real sponsor offers)
 *   week 3  the best player's agent calls (a bigger club of the region asked)
 *   week 4  the chair checks in (the board's real objectives, the cash pace)
 *   week 5  a bench player asks for a chance (or the weakest starter asks if his place is safe)
 *   week 6, 7, 9  a streamer, a fan club, a scrim partner (order per career)
 *   week 8  the chair checks in again (remembers week 4)
 *   later   the agent comes back for the raise you promised
 *
 * Week 1 has no beat: the welcome mail and the first-session guide own it,
 * and the first week tick opens week 2.
 *
 * Rules:
 *  - Only a new career at its first club: not in a Draft Cup or Weekly
 *    Challenge run, not in a pro career, not after a job change or dismissal.
 *    Sandbox saves get the story too (it pays no manager XP).
 *  - One beat a week at most, never while MAX_OPEN_DECISIONS answers wait.
 *    The board check-ins and the agent's return for a promised raise keep
 *    their week next to any other decision. The other beats are light
 *    prompts: they share one slot a week with the life events, the bye-week
 *    offer, the fan meetup and the small-club interviews
 *    (engine/content/light-budget.ts), and a beat that waits moves to the
 *    next week. A beat on its last chance (MAX_DRIFT_WEEKS after its nominal
 *    week) goes first, past a full desk and the slot, and may share the week
 *    with another beat, so a normal season drops none.
 *  - Deterministic: reads the save only, no RNG draws. Variety (the order of
 *    the streamer, fan club and scrim partner, names) comes from a hash of
 *    the save id.
 *  - Once only: what fired, the answer and the follow-up are recorded under
 *    "once:fm:" ids in acknowledgedEventIds, which the save compactor keeps,
 *    so nothing fires twice after the events log is trimmed or the game is
 *    reloaded. No new save field.
 *  - Answers go through the shared effect code (engine/event-choice.ts); a
 *    follow-up states its effect in the message and applies it the same way.
 *
 * Engine safe: no store, no React.
 */

import type { CompletedMatchSaveData, GameEventSaveData, GameSave, PlayerSaveData, SponsorSaveData, TeamSaveData } from "../save-types"
import { applyChoiceEffects, type ChoiceEffects } from "../event-choice"
import { MAX_OPEN_DECISIONS, decisionRuleFor, isOpenDecision, unansweredNote, unansweredNoteRef } from "../decision-deadlines"
import { buildContext, formOver, joined, said, usd, weeksRef, type Said, type StoryContext } from "../storylines/common"
import { demand, standing } from "../storylines/arcs/board-pressure"
import { divisionOfTeam, nextLeagueFixture, tablePosition } from "../season/regional-league"
import { forecastFinances } from "../finance-forecast"
import { EconomyEngine } from "../economy-engine"
import { sponsorSignBlock } from "./sponsor-meeting"
import { LIGHT_FIRST_MONTH_BEATS, lightSlotFor, type LightClaim } from "./light-budget"
import { lifeWantsWeek } from "./player-life"
import { sideScore, type ChangeCause } from "@/lib/week-changes"
import { FIRST_HOURS_SCHEDULE, FIRST_HOURS_TUNING } from "@/lib/balance-tuning"
import { JOIN_REF, LIST_REF, NUMBER_REF, ORDINAL_REF, type TextRef } from "@/lib/i18n"

const T = FIRST_HOURS_TUNING.FIRST_MONTH

export type FirstMonthBeat = "agent" | "sponsors" | "chance" | "board1" | "streamer" | "fanClub" | "scrimPartner" | "board2" | "agentRaise"

/** Inbox event type of every first-month item. */
export const FIRST_MONTH_TYPE = "FIRST_MONTH"
/** Event ids: `fm_<beat>_<week>` (decision) and `fm_<beat>_fu_<week>` (follow-up). */
export const FIRST_MONTH_PREFIX = "fm_"
const ONCE = "once:fm:"

/** Beats in their fixed order (the tie-break when two are due in one week). */
const ORDER: readonly FirstMonthBeat[] = ["sponsors", "agent", "board1", "chance", "streamer", "fanClub", "board2", "scrimPartner", "agentRaise"]
const SHUFFLED: readonly FirstMonthBeat[] = ["streamer", "fanClub", "scrimPartner"]
const PERMUTATIONS = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]] as const

// ---------------------------------------------------------------- record (once ids)

/** What fired: `once:fm:<beat>|w=<week>|p=<player>|...`, or `once:fm:<beat>|dropped`. */
export interface FiredBeat { beat: FirstMonthBeat; week: number; facts: Record<string, string> }

const firedPrefix = (beat: FirstMonthBeat) => `${ONCE}${beat}|`
const answerPrefix = (beat: FirstMonthBeat) => `${ONCE}${beat}=`
const doneId = (beat: FirstMonthBeat) => `${ONCE}${beat}:done`

function mark(save: GameSave, id: string): void {
    if (!save.acknowledgedEventIds) save.acknowledgedEventIds = []
    if (!save.acknowledgedEventIds.includes(id)) save.acknowledgedEventIds.push(id)
}

function firedRecord(save: Pick<GameSave, "acknowledgedEventIds">, beat: FirstMonthBeat): FiredBeat | "dropped" | null {
    const id = (save.acknowledgedEventIds ?? []).find(x => x.startsWith(firedPrefix(beat)))
    if (!id) return null
    const parts = id.slice(firedPrefix(beat).length).split("|")
    if (parts[0] === "dropped") return "dropped"
    const facts: Record<string, string> = {}
    for (const part of parts) {
        const eq = part.indexOf("=")
        if (eq > 0) facts[part.slice(0, eq)] = decodeURIComponent(part.slice(eq + 1))
    }
    const week = Number(facts.w)
    return Number.isFinite(week) ? { beat, week, facts } : null
}

function answerRecord(save: Pick<GameSave, "acknowledgedEventIds">, beat: FirstMonthBeat): string | null {
    const id = (save.acknowledgedEventIds ?? []).find(x => x.startsWith(answerPrefix(beat)))
    return id ? id.slice(answerPrefix(beat).length) : null
}

const isDone = (save: Pick<GameSave, "acknowledgedEventIds">, beat: FirstMonthBeat) => (save.acknowledgedEventIds ?? []).includes(doneId(beat))

const encodeFacts = (facts: Record<string, string | number>) =>
    Object.entries(facts).map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join("|")

/** The decision event id of a beat that fired in `week`. */
export const beatEventId = (beat: FirstMonthBeat, week: number) => `${FIRST_MONTH_PREFIX}${beat}_${week}`

// ---------------------------------------------------------------- eligibility and timing

/** FNV-1a: variety from the save id without an RNG draw. */
export function hashText(text: string): number {
    let h = 0x811c9dc5
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i)
        h = Math.imul(h, 0x01000193) >>> 0
    }
    return h >>> 0
}

/** Does this save get the first-month story at all (mode and tenure; not the week)? */
export function firstMonthApplies(save: GameSave): boolean {
    if (save.draftCup || save.proCareer || save.gameOverReason) return false
    if (!save.playerTeamId || !save.teams.some(t => t.id === save.playerTeamId)) return false
    const m = save.managerDetails
    // A new career at its first club: the stint began in week 1 and the manager never changed jobs.
    return (m?.tenureStartWeek ?? 1) <= 1 && m?.lastJobChangeWeek == null
}

/** Nominal career week of each beat for this save (the streamer, fan club and scrim partner in a per-career order). */
export function beatSchedule(save: Pick<GameSave, "saveId">): Record<Exclude<FirstMonthBeat, "agentRaise">, number> {
    const perm = PERMUTATIONS[hashText(`${save.saveId ?? ""}:first-month`) % PERMUTATIONS.length]
    const slots = SHUFFLED.map(b => T.WEEK[b as keyof typeof T.WEEK]).sort((a, b) => a - b)
    const out = { ...T.WEEK } as Record<Exclude<FirstMonthBeat, "agentRaise">, number>
    SHUFFLED.forEach((b, i) => { out[b as Exclude<FirstMonthBeat, "agentRaise">] = slots[perm[i]] })
    return out
}

function nominalWeek(save: GameSave, beat: FirstMonthBeat): number | null {
    if (beat !== "agentRaise") return beatSchedule(save)[beat]
    const agent = firedRecord(save, "agent")
    if (!agent || agent === "dropped" || answerRecord(save, "agent") !== "raise") return null
    return agent.week + T.AGENT.RAISE_FOLLOW_UP_WEEKS
}

/** True when a first-month decision arrived this week (the week-agenda hook leaves such a week alone). */
export function firstMonthBeatDueThisWeek(save: Pick<GameSave, "eventsLog" | "currentWeek">): boolean {
    return save.eventsLog.some(e => e.id.startsWith(FIRST_MONTH_PREFIX) && e.week === save.currentWeek && Array.isArray(e.choices) && e.choices.length > 0)
}

/** The desk is full while MAX_OPEN_DECISIONS answers wait (press conferences not counted). */
function deskFull(save: GameSave): boolean {
    return save.eventsLog.filter(e => isOpenDecision(e) && !e.id.startsWith("press_")).length >= MAX_OPEN_DECISIONS
}

/** The fan club the first-month beat formed (its name), or null before it ran or when it was dropped. */
export function fanClubOf(save: Pick<GameSave, "acknowledgedEventIds">): TextRef | null {
    const fired = firedRecord(save, "fanClub")
    return fired && fired !== "dropped" ? { key: `fm.fan.name${Number(fired.facts.n) || 0}` } : null
}

/**
 * Is the fan-club beat within FAN_CLUB_GAP_WEEKS of this week (the week it
 * ran, or its nominal week while it waits)? The fan meetup stays away from it.
 */
export function fanClubNear(save: GameSave): boolean {
    if (!firstMonthApplies(save)) return false
    const fired = firedRecord(save, "fanClub")
    if (fired === "dropped") return false
    const week = fired ? fired.week : beatSchedule(save).fanClub
    return Math.abs(save.currentWeek - week) <= FIRST_HOURS_SCHEDULE.FAN_CLUB_GAP_WEEKS
}

// ---------------------------------------------------------------- shared reads

interface Ctx extends StoryContext {
    managed: TeamSaveData
}

const ord = (n: number): TextRef => ({ key: ORDINAL_REF, count: n })
const signedUsd = (n: number) => `${n < 0 ? "-" : "+"}${usd(Math.abs(n))}`
/** LANG-12: numbers in saved text follow the active language ("+1.900" in German), not en-US. */
const signedNum = (n: number): TextRef => ({ key: JOIN_REF, params: { sep: "", sign: n > 0 ? "+" : "-", n: { key: NUMBER_REF, count: Math.abs(Math.round(n)) } } })

function roster(ctx: Ctx): PlayerSaveData[] {
    return ctx.managed.rosterIds.map(id => ctx.player(id)).filter((p): p is PlayerSaveData => !!p && !p.isRetired)
}
const byOvrDesc = (ctx: Ctx) => (a: PlayerSaveData, b: PlayerSaveData) => ctx.ovr(b) - ctx.ovr(a) || a.id.localeCompare(b.id)
const atClub = (ctx: Ctx, id: string | undefined) => (id && ctx.managed.rosterIds.includes(id) ? ctx.player(id) : undefined)
const nameOf = (p: PlayerSaveData) => p.nickname || p.name || p.id

/** The managed club's official matches from `fromWeek`, in the order played. */
function officialFrom(ctx: Ctx, fromWeek: number): CompletedMatchSaveData[] {
    const id = ctx.managed.id
    return ctx.save.completedMatches
        .map((m, i) => ({ m, i }))
        .filter(({ m }) => !m.isScrim && m.week >= fromWeek && (m.homeTeamId === id || m.awayTeamId === id) && !!m.result)
        .sort((a, b) => a.m.week - b.m.week || (a.m.day ?? 6) - (b.m.day ?? 6) || a.i - b.i)
        .map(({ m }) => m)
}

function outcome(ctx: Ctx, m: CompletedMatchSaveData): { won: boolean; opp: string; score: string } {
    const home = m.homeTeamId === ctx.managed.id
    const ours = home ? m.result.homeScore : m.result.awayScore
    const theirs = home ? m.result.awayScore : m.result.homeScore
    const won = m.result.winnerId ? m.result.winnerId === ctx.managed.id : ours > theirs
    // Winner's score first, as the news tells it: rounds for a single map, maps for a series ("13–2", "2–1").
    return { won, opp: ctx.team(home ? m.awayTeamId : m.homeTeamId)?.name ?? "", score: sideScore(m.result, won === home) }
}

/** Weekly net at today's costs and income (the Finances page forecast). */
function weeklyNet(ctx: Ctx): number {
    const s = ctx.save
    return Math.round(forecastFinances(ctx.managed, s.players, s.contracts, s.staff ?? [], ctx.week, 1)[0]?.net ?? 0)
}

/** A club of the region, ranked above the managed club, outside its division, nearest to `targetRank`. */
function regionClubAbove(ctx: Ctx, targetRank: number, minGap: number): TeamSaveData | undefined {
    const own = ctx.managed
    const ownRank = own.worldRanking && own.worldRanking > 0 ? own.worldRanking : 999
    const division = divisionOfTeam(ctx.save, own.id)
    return ctx.save.teams
        .filter(t => t.id !== own.id && t.region === own.region && (t.worldRanking ?? 0) > 0 && (t.worldRanking ?? 999) <= ownRank - minGap && !division?.teamIds.includes(t.id))
        .sort((a, b) => Math.abs((a.worldRanking ?? 999) - targetRank) - Math.abs((b.worldRanking ?? 999) - targetRank) || (a.worldRanking ?? 999) - (b.worldRanking ?? 999) || a.id.localeCompare(b.id))[0]
}

function leagueObjective(save: GameSave) {
    const b = save.boardState
    return b && b.teamId === save.playerTeamId ? (b.objectives ?? []).find(o => o.id === "league") : undefined
}

// ---------------------------------------------------------------- effects as text

/** "Effect: +4 morale (xaxaza), +3 loyalty (xaxaza)." for a follow-up message. */
function effectLine(fx: ChoiceEffects, who?: string): Said | null {
    const items: TextRef[] = []
    const n = (v: number) => (v > 0 ? `+${v}` : `${v}`)
    const scoped = (key: string, v: number): TextRef => (who ? { key: `ib.fx.${key}Who`, params: { n: n(v), name: who } } : { key: `ib.fx.${key}Squad`, params: { n: n(v) } })
    if (fx.morale) items.push(scoped("morale", fx.morale))
    if (fx.loyalty) items.push(scoped("loyalty", fx.loyalty))
    if (fx.chemistry) items.push({ key: "ib.fx.chemistry", params: { n: n(fx.chemistry) } })
    if (fx.fans) items.push({ key: "ib.fx.fans", params: { n: signedNum(fx.fans) } })
    if (fx.board) items.push({ key: "ib.fx.board", params: { n: n(fx.board) } })
    if (items.length === 0) return null
    return said("fm.fx", { list: { key: LIST_REF, params: Object.fromEntries(items.map((r, i) => [i, r])) } })
}

// ---------------------------------------------------------------- building events

interface ChoiceSpec { id: string; text: Said; effects: ChoiceEffects }
interface BeatSpec {
    title: Said
    message: Said
    from: TextRef
    choices: ChoiceSpec[]
    defaultChoiceId: string
    consequence: Said
    label: Said
    playerId?: string
    link?: { href: string; label: TextRef }
    facts: Record<string, string | number>
}

function pushDecision(ctx: Ctx, beat: FirstMonthBeat, spec: BeatSpec): GameEventSaveData {
    const week = ctx.week
    const event = {
        id: beatEventId(beat, week),
        type: FIRST_MONTH_TYPE,
        week,
        acknowledged: false,
        data: {
            title: spec.title.text, titleRef: spec.title.ref,
            message: spec.message.text, messageRef: spec.message.ref,
            fromRef: spec.from,
            teamId: ctx.managed.id,
            ...(spec.playerId ? { playerId: spec.playerId } : {}),
            firstMonth: beat,
            // engine/decision-deadlines.ts reads these like a storyline decision's.
            storyArcId: `fm:${beat}`,
            deadlineWeek: week + T.DECISION_WINDOW,
            storyDefault: { choiceId: spec.defaultChoiceId, consequence: spec.consequence.text, consequenceRef: spec.consequence.ref, label: spec.label.text, labelRef: spec.label.ref },
            ...(spec.link ? { link: { href: spec.link.href, labelRef: spec.link.label } } : {}),
        },
        choices: spec.choices.map(c => ({ id: c.id, text: c.text.text, ref: c.text.ref, effects: c.effects as Record<string, unknown> })),
    } as unknown as GameEventSaveData
    // The deadline note is there from the start, the same text normalizeDecisions would write.
    const rule = decisionRuleFor(event)
    if (rule) {
        const data = event.data as Record<string, unknown>
        const name = spec.playerId ? ctx.player(spec.playerId)?.nickname ?? null : null
        data.defaultChoiceId = spec.defaultChoiceId
        data.ifUnanswered = unansweredNote(rule, week + T.DECISION_WINDOW, name)
        const noteRef = unansweredNoteRef(rule, week + T.DECISION_WINDOW, name)
        if (noteRef) data.ifUnansweredRef = noteRef
    }
    ctx.save.eventsLog.push(event)
    return event
}

interface FollowUp { title: Said; message: Said; from: TextRef; effects?: ChoiceEffects; playerId?: string; who?: string; link?: { href: string; label: TextRef } }

/** Post a follow-up message and apply its stated effect. Returns the weekly-report cause (English and its key). */
function pushFollowUp(ctx: Ctx, beat: FirstMonthBeat, f: FollowUp): Said {
    const fx = f.effects ?? {}
    const line = effectLine(fx, f.who)
    const message = line ? joined(" ", f.message, line) : f.message
    const event = {
        id: `${FIRST_MONTH_PREFIX}${beat}_fu_${ctx.week}`,
        type: FIRST_MONTH_TYPE,
        week: ctx.week,
        acknowledged: false,
        data: {
            title: f.title.text, titleRef: f.title.ref, message: message.text, messageRef: message.ref,
            fromRef: f.from, teamId: ctx.managed.id, firstMonth: beat, followUp: true,
            ...(f.playerId ? { playerId: f.playerId } : {}),
            ...(f.link ? { link: { href: f.link.href, labelRef: f.link.label } } : {}),
        },
    } as unknown as GameEventSaveData
    if (line) applyChoiceEffects(ctx.save, event, fx, { id: () => `fin_${event.id}`, description: f.title.text })
    ctx.save.eventsLog.push(event)
    return f.title
}

// ---------------------------------------------------------------- beats

const BOARD_FROM: TextRef = { key: "ib.from.board" }

function agentBeat(ctx: Ctx): BeatSpec | null {
    const star = [...roster(ctx)].sort(byOvrDesc(ctx))[0]
    const rank = ctx.managed.worldRanking && ctx.managed.worldRanking > 0 ? ctx.managed.worldRanking : 999
    const big = regionClubAbove(ctx, 1, Math.min(T.SCRIM_PARTNER.MIN_RANK_GAP, Math.max(1, rank - 1)))
    if (!star || !big) return null
    const name = nameOf(star), club = big.name
    const A = T.AGENT
    return {
        title: said("fm.agent.t", { name }),
        message: said("fm.agent.m", { name, big: club, rank: big.worldRanking ?? "", club: ctx.managed.name }),
        from: { key: "ib.from.agent", params: { name } },
        playerId: star.id,
        choices: [
            { id: "reassure", text: said("fm.agent.c.reassure"), effects: { ...A.REASSURE, follows: said("fm.agent.f.reassure", { weeks: weeksRef(A.REASSURE_FOLLOW_UP_WEEKS) }).ref } },
            { id: "raise", text: said("fm.agent.c.raise"), effects: { ...A.RAISE_LATER, follows: said("fm.agent.f.raise", { weeks: weeksRef(A.RAISE_FOLLOW_UP_WEEKS) }).ref } },
            { id: "listen", text: said("fm.agent.c.listen", { big: club }), effects: { ...A.LISTEN, follows: said("fm.agent.f.listen", { big: club }).ref } },
        ],
        defaultChoiceId: "listen",
        consequence: said("fm.agent.dflt", { name, big: club }),
        label: said("fm.agent.label", { name }),
        facts: { p: star.id, c: big.id },
    }
}

function agentRaiseBeat(ctx: Ctx, agent: FiredBeat): BeatSpec | null {
    const star = atClub(ctx, agent.facts.p)
    const contract = star ? ctx.contract(star.id, ctx.managed.id) : undefined
    if (!star || !contract) return null
    const name = nameOf(star)
    const salary = Math.max(contract.salaryPerWeek + 10, Math.ceil(contract.salaryPerWeek * (1 + T.AGENT.RAISE_SHARE) / 10) * 10)
    return {
        title: said("fm.raise.t", { name }),
        message: said("fm.raise.m", { name, weeks: weeksRef(ctx.week - agent.week), wage: usd(salary), current: usd(contract.salaryPerWeek), add: weeksRef(T.AGENT.RAISE_WEEKS) }),
        from: { key: "ib.from.agent", params: { name } },
        playerId: star.id,
        choices: [
            { id: "pay", text: said("fm.raise.c.pay", { wage: usd(salary) }), effects: { renew: { salary, weeks: T.AGENT.RAISE_WEEKS, current: contract.salaryPerWeek } } },
            { id: "refuse", text: said("fm.raise.c.refuse"), effects: { ...T.AGENT.BROKEN } },
        ],
        defaultChoiceId: "refuse",
        consequence: said("fm.raise.dflt", { name }),
        label: said("fm.raise.label", { name }),
        facts: { p: star.id },
    }
}

const SIGNABLE_TIERS = new Set(["STANDARD", "PREMIUM"])

function brandNote(o: SponsorSaveData): Said | null {
    const fx = o.brandEffect
    if (!fx) return null
    if ((fx.reputationPerWeek ?? 0) < 0) return said("fm.sp.note.betting", { brand: o.name })
    if ((fx.followerGrowthPerWeek ?? 0) > 0) return said("fm.sp.note.fans", { brand: o.name, n: Math.round(fx.followerGrowthPerWeek ?? 0) })
    return null
}

function sponsorsBeat(ctx: Ctx): BeatSpec | null {
    const offers = (ctx.save.sponsorOffers ?? [])
        .filter(o => SIGNABLE_TIERS.has(o.tier) && !sponsorSignBlock(ctx.managed, o, ctx.week))
        .sort((a, b) => b.weeklyPayout - a.weeklyPayout || a.id.localeCompare(b.id))
        .slice(0, 2)
    if (offers.length === 0) return null
    const [a, b] = offers
    const club = ctx.managed.name
    const net = weeklyNet(ctx)
    // What the club is paid: the offer at the club's reputation (EconomyEngine.calculateSponsorIncome).
    const weekly = (o: SponsorSaveData) => Math.floor(o.weeklyPayout * EconomyEngine.sponsorReputationFactor(ctx.managed.reputation))
    const terms = (o: SponsorSaveData) => said("fm.sp.terms", { brand: o.name, pay: usd(weekly(o)), weeks: weeksRef(o.remainingWeeks) })
    const message = joined(" ",
        b ? said("fm.sp.m2", { a: a.name, b: b.name, club }) : said("fm.sp.m1", { a: a.name, club }),
        terms(a), b && terms(b), brandNote(a), b && brandNote(b),
        net < 0 ? said("fm.sp.loss", { net: usd(-net) }) : null,
        b && a.tier === b.tier ? said("fm.sp.oneSlot") : null)
    const sign = (id: string, o: SponsorSaveData): ChoiceSpec => ({ id, text: said("fm.sp.c.sign", { brand: o.name }), effects: { sponsor: JSON.parse(JSON.stringify(o)) as SponsorSaveData, sponsorWeekly: weekly(o) } })
    return {
        title: b ? said("fm.sp.t2") : said("fm.sp.t1", { brand: a.name }),
        message,
        from: { key: "ib.from.commercial" },
        choices: [sign("signA", a), ...(b ? [sign("signB", b)] : []), { id: "wait", text: said("fm.sp.c.wait"), effects: { follows: said("fm.sp.f.wait").ref } }],
        defaultChoiceId: "wait",
        consequence: said("fm.sp.dflt"),
        label: said("fm.sp.label"),
        link: { href: "/sponsorships", label: { key: "fm.link.sponsors" } },
        facts: { a: a.name, ...(b ? { b: b.name } : {}) },
    }
}

function opponentRef(ctx: Ctx): { opp: string } | null {
    const next = nextLeagueFixture(ctx.save, ctx.managed.id)
    if (!next) return null
    const id = next.fixture.home === ctx.managed.id ? next.fixture.away : next.fixture.home
    const name = ctx.team(id)?.name
    return name ? { opp: name } : null
}

/** Players in an open story of the managed club (a slump, a standoff, a rift...): the chance talk leaves them out. */
function inOpenStory(ctx: Ctx): Set<string> {
    const ids = new Set<string>()
    for (const arc of ctx.save.storylines ?? []) {
        if (arc.state === "ACTIVE" && arc.managed && arc.teamId === ctx.managed.id) for (const id of arc.playerIds) ids.add(id)
    }
    return ids
}

/**
 * A bench player asks to start (in place of the weakest starter), or with no
 * bench the weakest starter asks if his place is safe. Players in an open
 * story are left out (the slump already asks about his place): the next one
 * asks instead, and when nobody is left the talk waits a week.
 */
function chanceBeat(ctx: Ctx): BeatSpec | "wait" | null {
    const busy = inOpenStory(ctx)
    const five = ctx.managed.rosterIds.slice(0, 5).map(id => ctx.player(id)).filter((p): p is PlayerSaveData => !!p && !p.isRetired)
    const bench = ctx.managed.rosterIds.slice(5).map(id => ctx.player(id)).filter((p): p is PlayerSaveData => !!p && !p.isRetired && !p.injury && !busy.has(p.id))
    const weakest = [...five].sort(byOvrDesc(ctx)).pop()
    if (!weakest) return null
    const C = T.CHANCE
    const next = opponentRef(ctx)
    const club = ctx.managed.name
    if (bench.length > 0) {
        const asker = [...bench].sort(byOvrDesc(ctx))[0]
        const name = nameOf(asker), out = nameOf(weakest)
        return {
            title: said("fm.ch.bench.t", { name }),
            message: said(next ? "fm.ch.bench.m" : "fm.ch.bench.mNoOpp", { name, club, out, ovrIn: ctx.ovr(asker), ovrOut: ctx.ovr(weakest), ...(next ?? {}) }),
            from: { key: "fm.from.name", params: { name } },
            playerId: asker.id,
            choices: [
                { id: "start", text: said("fm.ch.c.start", { out }), effects: { morale: C.START_MORALE, start: { outId: weakest.id, name: out }, players: [{ id: weakest.id, name: out, morale: C.DROPPED_MORALE }] } },
                { id: "explain", text: said("fm.ch.c.explain"), effects: { ...C.EXPLAIN } },
                { id: "promise", text: said("fm.ch.c.promise"), effects: { promise: "START" } },
            ],
            defaultChoiceId: "explain",
            consequence: said("fm.ch.dflt.bench", { name }),
            label: said("fm.ch.label", { name }),
            facts: { p: asker.id, o: weakest.id, x: "bench" },
        }
    }
    // The weakest starter outside an open story, among the bottom two (the text says "one of the lowest").
    const asker = [...five].sort(byOvrDesc(ctx)).slice(-2).reverse().find(p => !busy.has(p.id))
    if (!asker) return "wait"
    const name = nameOf(asker)
    return {
        title: said("fm.ch.starter.t", { name }),
        message: said(next ? "fm.ch.starter.m" : "fm.ch.starter.mNoOpp", { name, club, ovr: ctx.ovr(asker), ...(next ?? {}) }),
        from: { key: "fm.from.name", params: { name } },
        playerId: asker.id,
        choices: [
            { id: "back", text: said("fm.ch.c.back"), effects: { ...C.BACK } },
            { id: "earn", text: said("fm.ch.c.earn"), effects: { ...C.EARN } },
            { id: "replace", text: said("fm.ch.c.replace"), effects: { ...C.REPLACE, follows: said("fm.ch.f.replace").ref } },
        ],
        defaultChoiceId: "earn",
        consequence: said("fm.ch.dflt.starter", { name }),
        label: said("fm.ch.label", { name }),
        facts: { p: asker.id, x: "starter" },
    }
}

function boardBeat(ctx: Ctx, which: "board1" | "board2"): BeatSpec | null {
    const board = ctx.save.boardState
    if (!board || board.teamId !== ctx.managed.id) return null
    const B = T.BOARD
    const club = ctx.managed.name
    const objectives = board.objectives ?? []
    const aim = objectives.find(o => o.id === "league") ?? objectives.find(o => o.id === "ranking")
    const finance = objectives.find(o => o.id === "finance")
    const net = weeklyNet(ctx)
    const weeksLeft = Math.max(0, 52 - (((ctx.week - 1) % 52) + 1))
    const pace = Math.round(ctx.managed.budget + net * weeksLeft)
    let recall: Said | null = null
    let asked = false
    if (which === "board2") {
        const first = answerRecord(ctx.save, "board1")
        asked = first === "budget"
        recall = first === "promise" ? said("fm.bd.recall.promise")
            : first === "budget" ? said("fm.bd.recall.budget", { amount: usd(B.BUDGET_AMOUNT) })
                : first === "patience" ? said("fm.bd.recall.patience") : null
    }
    const message = joined(" ",
        said(which === "board1" ? "fm.bd.m1" : "fm.bd.m2", { club }),
        recall,
        aim && said("fm.bd.aim", { demand: demand(aim), standing: standing(aim) }),
        finance && said(pace < finance.target ? "fm.bd.cashBehind" : "fm.bd.cash", { cash: usd(ctx.managed.budget), net: signedUsd(net), pace: pace < 0 ? `-${usd(-pace)}` : usd(pace), target: usd(finance.target) }),
        said("fm.bd.ask"))
    const budgetBoard = asked ? B.BUDGET_AGAIN_BOARD : B.BUDGET_BOARD
    return {
        title: said(which === "board1" ? "fm.bd.t1" : "fm.bd.t2", { club }),
        message,
        from: BOARD_FROM,
        choices: [
            { id: "promise", text: said("fm.bd.c.promise"), effects: { board: B.PROMISE_BOARD, follows: said("fm.bd.f.promise", { weeks: weeksRef(B.PROMISE_CHECK_WEEKS) }).ref } },
            { id: "patience", text: said("fm.bd.c.patience"), effects: { board: B.PATIENCE_BOARD } },
            { id: "budget", text: said("fm.bd.c.budget", { amount: usd(B.BUDGET_AMOUNT) }), effects: { money: B.BUDGET_AMOUNT, board: budgetBoard } },
        ],
        defaultChoiceId: "patience",
        consequence: said("fm.bd.dflt"),
        label: said("fm.bd.label"),
        facts: {},
    }
}

const STREAMERS = ["sunfl0wer_tv", "dustline", "mirage_mornings", "two_taps_tv", "ecoround_eddie", "lurk_and_learn"] as const

function streamerBeat(ctx: Ctx): BeatSpec | null {
    const h = hashText(`${ctx.save.saveId ?? ""}:streamer`)
    const handle = STREAMERS[h % STREAMERS.length]
    const viewers = 600 + (h % 15) * 100
    const S = T.STREAMER
    return {
        title: said("fm.st.t", { handle }),
        message: said("fm.st.m", { handle, viewers: { key: NUMBER_REF, count: viewers }, money: usd(S.STREAM.money), club: ctx.managed.name }),
        from: { key: "fm.from.name", params: { name: handle } },
        choices: [
            { id: "stream", text: said("fm.st.c.stream"), effects: { ...S.STREAM, follows: said("fm.st.f.stream").ref } },
            { id: "warmups", text: said("fm.st.c.warmups"), effects: { ...S.WARMUPS } },
            { id: "decline", text: said("fm.st.c.decline"), effects: { ...S.DECLINE } },
        ],
        defaultChoiceId: "decline",
        consequence: said("fm.st.dflt", { handle }),
        label: said("fm.st.label"),
        facts: { h: handle },
    }
}

const FAN_CLUB_NAMES = 4

function nextHomeLeagueOpponent(ctx: Ctx): string | null {
    const division = divisionOfTeam(ctx.save, ctx.managed.id)
    const f = division?.fixtures.filter(x => !x.result && x.home === ctx.managed.id && x.week >= ctx.week).sort((a, b) => a.week - b.week || a.round - b.round)[0]
    return f ? ctx.team(f.away)?.name ?? null : null
}

function fanClubBeat(ctx: Ctx): BeatSpec | null {
    const h = hashText(`${ctx.save.saveId ?? ""}:fan-club`)
    const fanName: TextRef = { key: `fm.fan.name${h % FAN_CLUB_NAMES}` }
    const count = 20 + (h % 9) * 5
    const opp = nextHomeLeagueOpponent(ctx)
    const F = T.FAN_CLUB
    const club = ctx.managed.name
    return {
        title: said("fm.fan.t", { fanName }),
        message: said(opp ? "fm.fan.m" : "fm.fan.mNoOpp", { count, club, fanName, ...(opp ? { opp } : {}) }),
        from: { key: "ib.from.fanClub" },
        choices: [
            { id: "meet", text: said("fm.fan.c.meet"), effects: { ...F.MEET } },
            { id: "merch", text: said("fm.fan.c.merch"), effects: { ...F.MERCH } },
            { id: "ignore", text: said("fm.fan.c.ignore"), effects: { ...F.IGNORE } },
        ],
        defaultChoiceId: "ignore",
        consequence: said("fm.fan.dflt", { fanName }),
        label: said("fm.fan.label"),
        facts: { n: h % FAN_CLUB_NAMES },
    }
}

function scrimPartnerBeat(ctx: Ctx): BeatSpec | null {
    const P = T.SCRIM_PARTNER
    const rank = ctx.managed.worldRanking && ctx.managed.worldRanking > 0 ? ctx.managed.worldRanking : 999
    const partner = regionClubAbove(ctx, Math.max(1, Math.round(rank / P.RANK_DIVISOR)), P.MIN_RANK_GAP)
    if (!partner) return null
    return {
        title: said("fm.sc.t", { partner: partner.name }),
        message: said("fm.sc.m", { partner: partner.name, rank: partner.worldRanking ?? "", club: ctx.managed.name }),
        from: { key: "fm.from.name", params: { name: partner.name } },
        choices: [
            { id: "accept", text: said("fm.sc.c.accept"), effects: { ...P.ACCEPT, follows: said("fm.sc.f.accept").ref } },
            { id: "terms", text: said("fm.sc.c.terms"), effects: { ...P.TERMS } },
            { id: "decline", text: said("fm.sc.c.decline"), effects: { follows: said("fm.sc.f.decline").ref } },
        ],
        defaultChoiceId: "decline",
        consequence: said("fm.sc.dflt", { partner: partner.name }),
        label: said("fm.sc.label"),
        facts: { c: partner.id },
    }
}

/** The beat's decision for this club; null when it does not fit (dropped), "wait" when it should come a later week. */
function buildBeat(ctx: Ctx, beat: FirstMonthBeat): BeatSpec | "wait" | null {
    switch (beat) {
        case "agent": return agentBeat(ctx)
        case "agentRaise": {
            const agent = firedRecord(ctx.save, "agent")
            return agent && agent !== "dropped" ? agentRaiseBeat(ctx, agent) : null
        }
        case "sponsors": return sponsorsBeat(ctx)
        case "chance": return chanceBeat(ctx)
        case "board1": return boardBeat(ctx, "board1")
        case "board2": return boardBeat(ctx, "board2")
        case "streamer": return streamerBeat(ctx)
        case "fanClub": return fanClubBeat(ctx)
        case "scrimPartner": return scrimPartnerBeat(ctx)
    }
}

// ---------------------------------------------------------------- follow-ups

type FollowResult = "wait" | "none" | FollowUp

function formBand(r: number): "good" | "mid" | "poor" {
    return r >= T.GOOD_FORM ? "good" : r < T.POOR_FORM ? "poor" : "mid"
}

function followUp(ctx: Ctx, fired: FiredBeat, choice: string): FollowResult {
    const since = ctx.week - fired.week
    const lapsed = since > T.FOLLOW_UP_MAX_WEEKS
    const club = ctx.managed.name
    switch (fired.beat) {
        case "agent": {
            const star = atClub(ctx, fired.facts.p)
            if (!star || choice === "raise") return "none" // the raise is its own beat
            const name = nameOf(star), big = ctx.team(fired.facts.c)?.name ?? ""
            const from: TextRef = { key: "ib.from.agent", params: { name } }
            if (choice === "listen") {
                if (since < T.AGENT.LISTEN_FOLLOW_UP_WEEKS) return "wait"
                return { title: said("fm.agent.fu.passed.t", { big, name }), message: said("fm.agent.fu.passed", { big, name }), from, effects: { ...T.AGENT.LISTEN_BACK }, playerId: star.id, who: name }
            }
            if (since < T.AGENT.REASSURE_FOLLOW_UP_WEEKS) return "wait"
            const division = divisionOfTeam(ctx.save, ctx.managed.id)
            const pos = tablePosition(division, ctx.managed.id)
            const target = leagueObjective(ctx.save)?.target
            if (pos === undefined || target === undefined) return "none"
            return pos <= target
                ? { title: said("fm.agent.fu.settled.t", { name }), message: said("fm.agent.fu.settled", { name, pos: ord(pos) }), from, effects: { loyalty: T.AGENT.SETTLED_LOYALTY }, playerId: star.id, who: name }
                : { title: said("fm.agent.fu.unsettled.t", { name }), message: said("fm.agent.fu.unsettled", { name, big, club, pos: ord(pos) }), from, effects: { morale: T.AGENT.UNSETTLED_MORALE }, playerId: star.id, who: name }
        }
        case "sponsors": {
            if (since < T.SPONSORS.FOLLOW_UP_WEEKS) return "wait"
            const from: TextRef = { key: "ib.from.commercial" }
            if (choice === "wait") {
                return { title: said("fm.sp.fu.moved.t"), message: said(fired.facts.b ? "fm.sp.fu.moved2" : "fm.sp.fu.moved1", { a: fired.facts.a ?? "", b: fired.facts.b ?? "" }), from, link: { href: "/sponsorships", label: { key: "fm.link.sponsors" } } }
            }
            const brand = choice === "signB" ? fired.facts.b : fired.facts.a
            if (!brand || !(ctx.managed.sponsors ?? []).some(s => s.name === brand)) return "none"
            return { title: said("fm.sp.fu.report.t", { brand }), message: said("fm.sp.fu.report", { brand, club }), from: { key: "fm.from.name", params: { name: brand } }, effects: { fans: T.SPONSORS.REPORT_FANS } }
        }
        case "chance": {
            const p = atClub(ctx, fired.facts.p)
            if (!p) return "none"
            if (since < T.CHANCE.FOLLOW_UP_WEEKS) return "wait"
            const rating = formOver(p, ctx.managed.id, T.FORM_MAPS)
            if (rating === null) return lapsed ? "none" : "wait"
            const name = nameOf(p)
            const group = choice === "replace" ? "doubted" : choice === "explain" || choice === "earn" ? "pushed" : "backed"
            const band = formBand(rating)
            const params = { name, rating: rating.toFixed(2), maps: T.FORM_MAPS }
            const C = T.CHANCE
            const fx: ChoiceEffects | undefined = band === "mid" ? undefined
                : group === "backed" ? (band === "good" ? C.BACKED_GOOD : C.BACKED_POOR)
                    : group === "pushed" ? (band === "good" ? C.PUSHED_GOOD : C.PUSHED_POOR)
                        : (band === "good" ? C.DOUBTED_GOOD : C.DOUBTED_POOR)
            return {
                title: said(`fm.ch.fu.${band}.t`, { name }),
                message: said(band === "mid" ? "fm.ch.fu.mid" : `fm.ch.fu.${group}.${band}`, params),
                from: { key: "ib.from.assistantManager" }, effects: fx ? { ...fx } : undefined, playerId: p.id, who: name,
            }
        }
        case "board1":
        case "board2": {
            if (choice !== "promise") return "none"
            if (since < T.BOARD.PROMISE_CHECK_WEEKS) return "wait"
            const o = leagueObjective(ctx.save)
            if (!o || o.current === undefined) return "none"
            const kept = o.status === "ON_TRACK" || o.status === "MET" || o.current <= o.target
            return kept
                ? { title: said("fm.bd.fu.kept.t"), message: said("fm.bd.fu.kept", { club, standing: standing(o) }), from: BOARD_FROM, effects: { board: T.BOARD.PROMISE_KEPT_BOARD } }
                : { title: said("fm.bd.fu.broken.t"), message: said("fm.bd.fu.broken", { club, standing: standing(o) }), from: BOARD_FROM, effects: { board: T.BOARD.PROMISE_BROKEN_BOARD } }
        }
        case "streamer": {
            if (choice === "decline") return "none"
            const m = officialFrom(ctx, fired.week)[0]
            if (!m) return lapsed ? "none" : "wait"
            const r = outcome(ctx, m)
            const handle = fired.facts.h ?? ""
            const from: TextRef = { key: "fm.from.name", params: { name: handle } }
            if (choice === "stream") {
                return r.won
                    ? { title: said("fm.st.fu.clip.t", { club }), message: said("fm.st.fu.clip", { handle, club, opp: r.opp, score: r.score }), from, effects: { fans: T.STREAMER.CLIP_FANS } }
                    : { title: said("fm.st.fu.leak.t"), message: said("fm.st.fu.leak", { opp: r.opp, score: r.score, handle }), from: { key: "ib.from.assistantManager" }, effects: { morale: T.STREAMER.LEAK_MORALE } }
            }
            return r.won ? { title: said("fm.st.fu.clip.t", { club }), message: said("fm.st.fu.warmups", { handle, opp: r.opp }), from, effects: { fans: T.STREAMER.WARMUP_CLIP_FANS } } : "none"
        }
        case "fanClub": {
            const division = divisionOfTeam(ctx.save, ctx.managed.id)
            const f = division?.fixtures.filter(x => x.result && x.home === ctx.managed.id && x.week >= fired.week).sort((a, b) => a.week - b.week || a.round - b.round)[0]
            if (!f || !f.result) return lapsed ? "none" : "wait"
            const won = f.result.winnerId === ctx.managed.id
            const opp = ctx.team(f.away)?.name ?? ""
            const fanName: TextRef = { key: `fm.fan.name${Number(fired.facts.n) || 0}` }
            const F = T.FAN_CLUB
            const fx = won ? (choice === "meet" ? F.MET_WIN : choice === "merch" ? F.MERCH_WIN : F.IGNORED_WIN)
                : choice === "meet" ? F.MET_LOSS : choice === "ignore" ? F.IGNORED_LOSS : null
            const key = `fm.fan.fu.${choice}.${won ? "win" : "loss"}`
            return { title: said(won ? "fm.fan.fu.win.t" : "fm.fan.fu.loss.t", { fanName }), message: said(key, { fanName, opp, club }), from: { key: "ib.from.fanClub" }, effects: fx ? { ...fx } : undefined }
        }
        case "scrimPartner": {
            if (choice === "decline") return "none"
            if (since < T.SCRIM_PARTNER.FOLLOW_UP_WEEKS) return "wait"
            const played = officialFrom(ctx, fired.week)
            const last = played[played.length - 1]
            if (!last) return lapsed ? "none" : "wait"
            const r = outcome(ctx, last)
            const partner = ctx.team(fired.facts.c)?.name ?? ""
            const from: TextRef = { key: "ib.from.assistantManager" }
            if (choice === "accept") {
                return r.won
                    ? { title: said("fm.sc.fu.paid.t", { partner }), message: said("fm.sc.fu.paid", { partner }), from, effects: { chemistry: T.SCRIM_PARTNER.PAID_OFF_CHEMISTRY } }
                    : { title: said("fm.sc.fu.read.t", { partner }), message: said("fm.sc.fu.read", { partner, opp: r.opp, score: r.score }), from, effects: { ...T.SCRIM_PARTNER.READ_SETUPS } }
            }
            return r.won ? { title: said("fm.sc.fu.paid.t", { partner }), message: said("fm.sc.fu.terms", { partner }), from, effects: { chemistry: T.SCRIM_PARTNER.TERMS_PAID_OFF_CHEMISTRY } } : "none"
        }
        case "agentRaise": return "none"
    }
}

// ---------------------------------------------------------------- the weekly step

export interface FirstMonthWeekResult {
    /** The decision raised this week, if any. */
    raised?: FirstMonthBeat
    /** Follow-ups posted this week. */
    followUps: FirstMonthBeat[]
    /** Labels of effects applied this week (weekly report causes). */
    applied: string[]
    /** The same causes as translation keys, in the same order. */
    appliedRefs: TextRef[]
}

/** The weekly report's cause for what the step changed: the follow-up's title in the active language. */
export function firstMonthCause(result: FirstMonthWeekResult): ChangeCause {
    const ref = result.appliedRefs[0]
    // Nothing applied: nothing moved, and "Storylines" is a stored label every language has.
    return { type: "event", label: result.applied[0] ?? "Storylines", ...(ref ? { ref } : {}) }
}

interface DueBeat { beat: FirstMonthBeat; week: number; drift: number; lastChance: boolean }

/** Beats due this week and not past MAX_DRIFT_WEEKS, in the order they get it, plus the ones past it. */
function dueBeats(save: GameSave): { due: DueBeat[]; expired: FirstMonthBeat[] } {
    // A beat on its last week goes first (else it is lost); then the board
    // check-ins and the agent's return for a promised raise, which keep their
    // week; then the rest in order of their nominal week.
    const pinned = (beat: FirstMonthBeat) => !LIGHT_FIRST_MONTH_BEATS.has(beat)
    const rank = (x: DueBeat) => (x.lastChance ? 0 : pinned(x.beat) && x.week === save.currentWeek ? 1 : 2)
    const all = ORDER
        .map(beat => ({ beat, week: firedRecord(save, beat) === null ? nominalWeek(save, beat) : null }))
        .filter((x): x is { beat: FirstMonthBeat; week: number } => x.week !== null && x.week <= save.currentWeek)
        .map(x => ({ ...x, drift: save.currentWeek - x.week, lastChance: save.currentWeek - x.week === T.MAX_DRIFT_WEEKS }))
    return {
        due: all.filter(x => x.drift <= T.MAX_DRIFT_WEEKS).sort((a, b) => rank(a) - rank(b) || a.week - b.week || ORDER.indexOf(a.beat) - ORDER.indexOf(b.beat)),
        expired: all.filter(x => x.drift > T.MAX_DRIFT_WEEKS).map(x => x.beat),
    }
}

const claimOf = (d: DueBeat): LightClaim => ({ pool: "firstMonth", slipped: d.drift, ...(d.lastChance ? { lastChance: true } : {}) })

/**
 * The beats to raise this week (pure). One a week; a second only when it is
 * on its last chance. A full desk holds every beat but one on its last
 * chance; a light beat also needs the week's light slot (`slot`).
 */
function planBeats(ctx: Ctx, due: readonly DueBeat[], slot: (d: DueBeat) => boolean): { raise: Array<{ due: DueBeat; spec: BeatSpec }>; unfit: FirstMonthBeat[] } {
    const raise: Array<{ due: DueBeat; spec: BeatSpec }> = []
    const unfit: FirstMonthBeat[] = []
    const full = deskFull(ctx.save)
    for (const d of due) {
        if (!d.lastChance && (raise.length > 0 || full)) continue
        if (!d.lastChance && LIGHT_FIRST_MONTH_BEATS.has(d.beat) && !slot(d)) continue
        const spec = buildBeat(ctx, d.beat)
        if (spec === "wait") continue
        if (!spec) { unfit.push(d.beat); continue }
        raise.push({ due: d, spec })
    }
    return { raise, unfit }
}

const raisedThisWeek = (save: GameSave) => save.eventsLog.some(e => e.id.startsWith(FIRST_MONTH_PREFIX) && e.week === save.currentWeek && !e.id.includes("_fu_"))

/**
 * Does a light first-month beat want this week's slot? For the week tick's
 * light-prompt step before the beats run (engine/content/light-week.ts), so a
 * bye-week offer or a fan meetup holds back for it. Reads the save only.
 */
export function firstMonthLightClaim(save: GameSave): LightClaim | null {
    if (!firstMonthApplies(save) || save.currentWeek > T.LAST_WEEK || raisedThisWeek(save)) return null
    const base = buildContext(save)
    if (!base.managed) return null
    const first = planBeats(base as Ctx, dueBeats(save).due, () => true).raise[0]
    return first && LIGHT_FIRST_MONTH_BEATS.has(first.due.beat) ? claimOf(first.due) : null
}

/**
 * The first-month step: record answers, post due follow-ups, then raise at
 * most one beat. Runs in the week tick after storylines and the press
 * conference (before decisions get their deadlines). Idempotent within a week.
 */
export function processFirstMonth(save: GameSave): FirstMonthWeekResult {
    const out: FirstMonthWeekResult = { followUps: [], applied: [], appliedRefs: [] }
    if (!firstMonthApplies(save) || save.currentWeek > T.LAST_WEEK) return out
    const base = buildContext(save)
    if (!base.managed) return out
    const ctx = base as Ctx

    // 1. Answers, once given (or settled at the deadline).
    for (const beat of ORDER) {
        const fired = firedRecord(save, beat)
        if (!fired || fired === "dropped" || answerRecord(save, beat) !== null) continue
        const event = save.eventsLog.find(e => e.id === beatEventId(beat, fired.week))
        // The stated default (also kept in the record, for a decision the log no longer holds).
        const dflt = String((event?.data as { defaultChoiceId?: unknown } | undefined)?.defaultChoiceId ?? fired.facts.d ?? "")
        let choice: string | null
        if (!event) choice = dflt || "lapsed"
        else if (event.selectedChoiceId === undefined) choice = (event.data as { isWithdrawn?: boolean } | undefined)?.isWithdrawn ? "lapsed" : null
        else choice = event.selectedChoiceId === "expired" ? (dflt || "lapsed") : event.selectedChoiceId
        if (choice !== null) mark(save, `${answerPrefix(beat)}${choice}`)
    }

    // 2. One follow-up a week, oldest beat first.
    const thisWeek = `_fu_${save.currentWeek}`
    if (!save.eventsLog.some(e => e.id.startsWith(FIRST_MONTH_PREFIX) && e.id.endsWith(thisWeek))) {
        for (const beat of ORDER) {
            const fired = firedRecord(save, beat)
            const choice = answerRecord(save, beat)
            if (!fired || fired === "dropped" || choice === null || isDone(save, beat)) continue
            const result = choice === "lapsed" ? "none" : followUp(ctx, fired, choice)
            if (result === "wait") continue
            mark(save, doneId(beat))
            if (result === "none") continue
            const cause = pushFollowUp(ctx, beat, result)
            out.applied.push(cause.text)
            out.appliedRefs.push(cause.ref)
            out.followUps.push(beat)
            break
        }
    }

    // 3. At most one beat this week (a second only on its last chance).
    if (raisedThisWeek(save)) return out
    const { due, expired } = dueBeats(save)
    // Past MAX_DRIFT_WEEKS: dropped for good.
    for (const beat of expired) mark(save, `${firedPrefix(beat)}dropped`)
    // A light beat takes the week's light slot unless a life event that has been absent longer wants it.
    const life: LightClaim[] = lifeWantsWeek(save) ? [{ pool: "life" }] : []
    const { raise, unfit } = planBeats(ctx, due, d => lightSlotFor(save, claimOf(d), life))
    for (const beat of unfit) mark(save, `${firedPrefix(beat)}dropped`)
    for (const { due: d, spec } of raise) {
        pushDecision(ctx, d.beat, spec)
        mark(save, `${firedPrefix(d.beat)}${encodeFacts({ w: save.currentWeek, d: spec.defaultChoiceId, ...spec.facts })}`)
        out.raised ??= d.beat
    }
    return out
}

/** For tests and the report: what fired, what was answered, what is done. */
export function firstMonthLog(save: Pick<GameSave, "acknowledgedEventIds">): Array<{ beat: FirstMonthBeat; week: number | null; dropped: boolean; answer: string | null; done: boolean }> {
    return ORDER.flatMap(beat => {
        const fired = firedRecord(save, beat)
        if (!fired) return []
        return [{ beat, week: fired === "dropped" ? null : fired.week, dropped: fired === "dropped", answer: answerRecord(save, beat), done: isDone(save, beat) }]
    })
}

