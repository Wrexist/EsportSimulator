/**
 * First hours (2026-11-29, PROPOSAL item 4): existing content reaches a new,
 * small club inside the first 14 weeks.
 *
 *  - Media interviews and equipment deals: below the old reputation gates
 *    (50 and 40) the chance rises from 0 at SMALL_CLUB_MIN_REP, with wording
 *    for a small club (a local show, a small brand). Above the old gates the
 *    old seeded roll runs unchanged.
 *  - One short opening deal: a new career's best Ambitious or Mercenary
 *    starter gets a deal that ends in weeks 20-30, so the contract standoff
 *    arc can open after its grace weeks instead of in season two.
 *  - Legend mentorship pity timer: if no mentorship came by then, one comes
 *    in a seeded week between LEGEND_PITY_FIRST_WEEK and LEGEND_PITY_LAST_WEEK.
 *
 * Determinism: every roll here hashes the save id, a label and the week. None
 * draws from the week tick's RNG, so no other roll of the season moves.
 * Numbers: FIRST_HOURS_EARLIER (lib/balance-tuning.ts).
 */
import type { GameEventSaveData, GameSave, TeamSaveData } from "../save-types"
import { EventType } from "@/types"
import { eventText } from "@/lib/news-ref"
import type { TextRef } from "@/lib/i18n"
import { FIRST_HOURS_EARLIER as T, FIRST_HOURS_SCHEDULE, STORY_TUNING } from "@/lib/balance-tuning"
import { hash01, getArchetype } from "../personality"
import { evaluatePlayer } from "../player-evaluation"

type Save = Pick<GameSave, "saveId" | "currentWeek">

/** Seeded [0, 1) roll from the save, a label and the week. Never touches the tick RNG. */
export function earlyRoll(save: Save, label: string, week: number = save.currentWeek): number {
    return hash01(`${save.saveId ?? ""}|${label}|${week}`)
}

/** An index in [0, length) from a seeded roll. */
function pick(save: Save, label: string, length: number): number {
    return Math.min(length - 1, Math.floor(earlyRoll(save, label) * length))
}

/**
 * Weekly chance below an old hard gate: 0 at SMALL_CLUB_MIN_REP, rising in a
 * straight line to `fullChance` at `fullRep` (where the old roll takes over).
 */
export function smallClubChance(reputation: number, fullRep: number, fullChance: number): number {
    const span = fullRep - T.SMALL_CLUB_MIN_REP
    if (!(span > 0) || !(reputation > T.SMALL_CLUB_MIN_REP)) return 0
    return fullChance * Math.min(1, (reputation - T.SMALL_CLUB_MIN_REP) / span)
}

/** Not in a Draft Cup / Weekly Challenge run, and not while a pro career runs (the club is the staff's). */
function managerCareer(save: Pick<GameSave, "draftCup" | "proCareer">): boolean {
    return !save.draftCup && !(save.proCareer && save.proCareer.retiredWeek == null)
}

// ───────────────────────────────────────────── interviews and equipment deals

/** Small shows and newsletters that follow the lower divisions. */
export const SMALL_OUTLETS: ReadonlyArray<{ outlet: string; journalist: string }> = [
    { outlet: "Lower Bracket Radio", journalist: "Tomas Reyes" },
    { outlet: "The Open Qualifier", journalist: "Lena Fischer" },
    { outlet: "Grassroots Frags", journalist: "Kofi Mensah" },
    { outlet: "The Underdog Report", journalist: "Ines Duarte" },
]
export const SMALL_INTERVIEW_TOPICS = 4
export const SMALL_INTERVIEW_FRAMES = 3
/** Small peripheral makers looking for their first club. */
export const SMALL_BRANDS: readonly string[] = ["Pixelgrip", "Northpad", "Brightkey", "Tactile Lab"]

/** Followers and fatigue are ChoiceEffects (engine/event-choice.ts) the save's choice type does not list (as in storylines/common.ts). */
const smallInterviewAccept = { reputation: T.SMALL_INTERVIEW_REPUTATION, fans: T.SMALL_INTERVIEW_FANS, fatigue: T.SMALL_INTERVIEW_FATIGUE } as Record<string, unknown>

/** A media interview for a club under the old reputation gate, or null when this week's roll misses. */
export function smallClubInterview(save: GameSave, team: TeamSaveData): GameEventSaveData | null {
    if (!managerCareer(save) || team.reputation > T.INTERVIEW_FULL_REP) return null
    if (earlyRoll(save, "interview") >= smallClubChance(team.reputation, T.INTERVIEW_FULL_REP, T.INTERVIEW_CHANCE)) return null
    const week = save.currentWeek
    const { outlet, journalist } = SMALL_OUTLETS[pick(save, "interview-outlet", SMALL_OUTLETS.length)]
    const topic: TextRef = { key: `rnd.interview.small.topic${pick(save, "interview-topic", SMALL_INTERVIEW_TOPICS)}` }
    const framing: TextRef = { key: `rnd.interview.small.frame${pick(save, "interview-frame", SMALL_INTERVIEW_FRAMES)}`, params: { journalist, outlet, topic, club: team.name } }
    return {
        id: `media_interview_${week}`,
        type: EventType.MEDIA,
        week,
        acknowledged: false,
        data: {
            ...eventText({ key: "rnd.interview.t", params: { outlet } }, { key: "rnd.interview.small.m", params: { framing } }),
            severity: "info",
            outlet,
            journalist,
            smallClub: true,
        },
        choices: [
            { id: "accept", text: "Accept the interview", ref: { key: "rnd.c.acceptInterview" }, effects: { ...smallInterviewAccept } },
            { id: "decline", text: "Decline politely", ref: { key: "rnd.c.declinePolitely" }, effects: {} },
        ],
    }
}

/** An equipment deal for a club under the old reputation gate, or null when this week's roll misses. */
export function smallClubEquipmentDeal(save: GameSave, team: TeamSaveData): GameEventSaveData | null {
    if (!managerCareer(save) || team.reputation > T.EQUIPMENT_FULL_REP) return null
    if (earlyRoll(save, "equipment") >= smallClubChance(team.reputation, T.EQUIPMENT_FULL_REP, T.EQUIPMENT_CHANCE)) return null
    const week = save.currentWeek
    const brand = SMALL_BRANDS[pick(save, "equipment-brand", SMALL_BRANDS.length)]
    const discount = T.SMALL_GEAR_DISCOUNT_MIN + pick(save, "equipment-discount", T.SMALL_GEAR_DISCOUNT_MAX - T.SMALL_GEAR_DISCOUNT_MIN + 1)
    return {
        id: `equipment_deal_${week}`,
        type: EventType.SPONSOR,
        week,
        acknowledged: false,
        data: {
            ...eventText({ key: "rnd.gear.t", params: { brand } }, { key: "rnd.gear.small.m", params: { brand, discount, club: team.name } }),
            severity: "info",
            brand,
            discount,
            smallClub: true,
        },
        choices: [
            { id: "accept_deal", text: "Accept the deal", ref: { key: "rnd.c.acceptDeal" }, effects: { money: -T.SMALL_GEAR_COST, morale: T.SMALL_GEAR_MORALE } },
            { id: "negotiate", text: "Make a counter-offer", ref: { key: "rnd.c.counter" }, effects: { money: -T.SMALL_GEAR_COUNTER_COST, morale: T.SMALL_GEAR_COUNTER_MORALE } },
            { id: "decline_deal", text: "Decline", ref: { key: "rnd.c.decline" }, effects: {} },
        ],
    }
}

// ───────────────────────────────────────────── one short opening deal

/** Marker of the shortened deal: `once:fh:short-deal:<playerId>:<original end week>` (kept by the save compactor). */
export const SHORT_DEAL_ONCE_PREFIX = "once:fh:short-deal:"

/**
 * At a new career's start (before any week is played): the highest-rated
 * Ambitious or Mercenary player of the managed club's top STANDOFF_TOP_N gets
 * a deal that ends OPENING_SHORT_DEAL_MIN_WEEKS-MAX_WEEKS from now (seeded by
 * the save id). Wage and buyout stay as they were, so the wage bill, the
 * starting cash and his market value do not change. Skipped when such a deal
 * already ends that soon, for a player the club signed in the pre-season
 * window (the standoff skips him) and in a Draft Cup run.
 * Returns the player's id, or null when nothing changed.
 */
export function shortenOpeningContract(save: GameSave, teamId: string): string | null {
    if (save.draftCup || save.proCareer) return null
    if ((save.acknowledgedEventIds ?? []).some(id => id.startsWith(SHORT_DEAL_ONCE_PREFIX))) return null
    const team = save.teams.find(t => t.id === teamId)
    if (!team) return null
    const week = save.currentWeek
    const contractOf = (id: string) => save.contracts.find(c => c.playerId === id && c.teamId === teamId && c.endWeek > week)
    const ovr = new Map<string, number>()
    const players = team.rosterIds
        .map(id => save.players.find(p => p.id === id))
        .filter((p): p is NonNullable<typeof p> => !!p && !p.isRetired)
    for (const p of players) ovr.set(p.id, evaluatePlayer(p, undefined, undefined, week).overallRating)
    const top = players.sort((a, b) => ovr.get(b.id)! - ovr.get(a.id)! || a.id.localeCompare(b.id)).slice(0, STORY_TUNING.STANDOFF_TOP_N)
    const latest = week + T.OPENING_SHORT_DEAL_MAX_WEEKS
    const eligible = top.filter(p => {
        const a = getArchetype(p)
        return (a === "AMBITIOUS" || a === "MERCENARY") && !!contractOf(p.id)
    })
    // One already ends inside the window: the standoff can open as it is.
    if (eligible.some(p => contractOf(p.id)!.endWeek <= latest)) return null
    const signed = new Set((save.transferHistory ?? []).filter(r => r.toTeamId === teamId).map(r => r.playerId))
    const star = eligible.find(p => !signed.has(p.id) && !p.forSale)
    if (!star) return null
    const contract = contractOf(star.id)!
    const span = T.OPENING_SHORT_DEAL_MAX_WEEKS - T.OPENING_SHORT_DEAL_MIN_WEEKS + 1
    const original = contract.endWeek
    contract.endWeek = week + T.OPENING_SHORT_DEAL_MIN_WEEKS + Math.min(span - 1, Math.floor(earlyRoll(save, "short-deal", 0) * span))
    ;(save.acknowledgedEventIds ??= []).push(`${SHORT_DEAL_ONCE_PREFIX}${star.id}:${original}`)
    return star.id
}

/**
 * A pro career starts from a new career's world (app/new-game/pro): the club
 * is the staff's, so the short deal goes back to its original length. Only
 * before the first week is played (a pro career started later keeps the deal).
 */
export function restoreOpeningContract(save: GameSave): void {
    const marker = (save.acknowledgedEventIds ?? []).find(id => id.startsWith(SHORT_DEAL_ONCE_PREFIX))
    if (!marker || save.currentWeek > 1 || (save.completedMatches ?? []).length > 0) return
    const rest = marker.slice(SHORT_DEAL_ONCE_PREFIX.length)
    const cut = rest.lastIndexOf(":")
    const playerId = rest.slice(0, cut)
    const original = Number(rest.slice(cut + 1))
    const contract = save.contracts.find(c => c.playerId === playerId && c.teamId === save.playerTeamId && c.startWeek <= save.currentWeek)
    if (contract && Number.isFinite(original) && original > contract.endWeek) contract.endWeek = original
}

// ───────────────────────────────────────────── legend mentorship pity timer

/** Recorded with the first legend mentorship of a career (natural or forced). */
export const LEGEND_MENTOR_ONCE = "once:legend:mentorship"

/** The seeded week (LEGEND_PITY_FIRST_WEEK-LAST_WEEK) a first-season mentorship is forced if none came. */
export function legendPityWeek(save: Save): number {
    const span = T.LEGEND_PITY_LAST_WEEK - T.LEGEND_PITY_FIRST_WEEK + 1
    return T.LEGEND_PITY_FIRST_WEEK + Math.min(span - 1, Math.floor(earlyRoll(save, "legend-pity", 0) * span))
}

/** Has this career had a legend mentorship? */
export function hadLegendMentorship(save: Pick<GameSave, "acknowledgedEventIds" | "eventsLog">): boolean {
    return (save.acknowledgedEventIds ?? []).includes(LEGEND_MENTOR_ONCE)
        || (save.eventsLog ?? []).some(e => e.id.startsWith("legend_mentorship_"))
}

/** The week of the latest mentorship (`once:legend:mentor-week:<week>`, kept by the compactor), else from the events log; null when none. */
export const LEGEND_MENTOR_WEEK_PREFIX = "once:legend:mentor-week:"

export function lastLegendMentorshipWeek(save: Pick<GameSave, "acknowledgedEventIds" | "eventsLog">): number | null {
    let last: number | null = null
    const seen = (w: number) => { if (Number.isFinite(w) && (last === null || w > last)) last = w }
    for (const id of save.acknowledgedEventIds ?? []) if (id.startsWith(LEGEND_MENTOR_WEEK_PREFIX)) seen(Number(id.slice(LEGEND_MENTOR_WEEK_PREFIX.length)))
    for (const e of save.eventsLog ?? []) {
        const m = /^legend_mentorship_(\d+)_/.exec(e.id)
        if (m) seen(Number(m[1]))
    }
    return last
}

/**
 * Does a natural mentorship roll pay out this week? Not within
 * LEGEND_MENTOR_COOLDOWN_WEEKS of the last mentorship (the pity visit or a
 * natural one), so two legends do not come six weeks apart.
 */
export function legendMentorshipCooling(save: Pick<GameSave, "acknowledgedEventIds" | "eventsLog" | "currentWeek">): boolean {
    const last = lastLegendMentorshipWeek(save)
    return last !== null && save.currentWeek - last < FIRST_HOURS_SCHEDULE.LEGEND_MENTOR_COOLDOWN_WEEKS
}

/** Force a mentorship this week? Weeks pity..LAST_WEEK of the first season, none so far, a manager career. */
export function legendPityDue(save: GameSave): boolean {
    const week = save.currentWeek
    if (!managerCareer(save) || week > T.LEGEND_PITY_LAST_WEEK || week < legendPityWeek(save)) return false
    return !hadLegendMentorship(save)
}

/** Seeded picks for a forced mentorship: [legend index, roster index]. */
export function legendPityPicks(save: Save, legends: number, roster: number): [number, number] {
    return [pick(save, "legend-pity-legend", legends), pick(save, "legend-pity-player", roster)]
}
