/**
 * The qualification path between calendar events (Open -> Closed -> Main,
 * RMR -> Major) and who may enter which step of it.
 *
 * One set of rules for every entry route: the managed club's automatic entry,
 * the Register button, computer clubs' registrations and the field fill when
 * an event starts. A club invited to (or projected to be invited to) an event
 * never plays that event's qualifiers, a club plays at most one qualifier per
 * target, and regional qualifiers (EU / Americas / Asia) take clubs of their
 * region only.
 */
import { FULL_TOURNAMENT_CALENDAR, type TournamentDefinition } from "@/data/tournament-calendar"
import type { GameSave, QualificationStatus, TeamSaveData } from "../save-types"
import { buildInstanceId, getSeasonFromTournamentId, getSeriesIdFromTournamentId, isQualificationForTournament } from "../circuit-engine"

/** Club region -> regional qualifier region (RMRs exist for EU, NA and ASIA). */
export const QUALIFIER_REGION: Record<string, string> = { CIS: "EU", MENA: "EU", BR: "NA", SA: "NA", OCE: "ASIA", OCEANIA: "ASIA" }

const ENTERED: ReadonlySet<QualificationStatus["status"]> = new Set(["QUALIFIED", "REGISTERED", "INVITED"])

/** `qualifiedVia` of an invite the managed club turned down (owner decision 3); its status is ELIMINATED. */
export const DECLINED_INVITE = "Declined invite"

/**
 * `qualifiedVia` of a sign-up the managed club took back (COMP-03); its
 * status is ELIMINATED, so automatic entry does not sign it up again. The
 * Register button may still sign it up again.
 */
export const WITHDRAWN = "Withdrawn"

function definition(id: string): TournamentDefinition | undefined {
    return FULL_TOURNAMENT_CALENDAR.find(d => d.id === id)
}

/** Events this one feeds, nearest first (Kato Open -> Kato Closed -> Winter Open Katova). */
export function downstreamEvents(def: TournamentDefinition): TournamentDefinition[] {
    const chain: TournamentDefinition[] = []
    let cursor = def.qualifierFor ? definition(def.qualifierFor) : undefined
    while (cursor && !chain.includes(cursor)) {
        chain.push(cursor)
        cursor = cursor.qualifierFor ? definition(cursor.qualifierFor) : undefined
    }
    return chain
}

/** Every qualifier that feeds this event, directly or through another qualifier. */
export function feederEvents(defId: string): TournamentDefinition[] {
    const out: TournamentDefinition[] = []
    const visit = (id: string) => {
        for (const d of FULL_TOURNAMENT_CALENDAR) {
            if (d.qualifierFor === id && !out.includes(d)) { out.push(d); visit(d.id) }
        }
    }
    visit(defId)
    return out
}

/** Places the direct feeder qualifiers hand out for this event. */
export function feederSlots(defId: string): number {
    return FULL_TOURNAMENT_CALENDAR.filter(d => d.qualifierFor === defId).reduce((sum, d) => sum + Math.max(0, d.qualifierSlots || 0), 0)
}

/** Does this event hand out invites by world ranking (top `inviteSlots`)? */
export function hasRankedInvites(def: TournamentDefinition): boolean {
    return (def.entryType === "INVITE" || def.entryType === "QUALIFIER") && (def.inviteSlots ?? 0) > 0
}

/**
 * Weeks before the start that invites go out: four, or earlier when the
 * event's qualifier path starts earlier, so invited clubs are known before
 * the first qualifier is filled.
 */
export function inviteLeadWeeks(def: TournamentDefinition): number {
    let lead = 4
    for (const f of feederEvents(def.id)) {
        const weeks = def.startWeek - f.startWeek
        if (weeks > lead) lead = weeks
    }
    return lead
}

/** Clubs that get (or would get, at today's ranking) a ranked invite. */
export function rankedInvitees(def: TournamentDefinition, teams: Pick<TeamSaveData, "id" | "worldRanking">[]): string[] {
    if (!hasRankedInvites(def)) return []
    return [...teams]
        .filter(t => !def.requiredRanking || (t.worldRanking ?? 999) <= def.requiredRanking)
        .sort((a, b) => (a.worldRanking ?? 999) - (b.worldRanking ?? 999) || a.id.localeCompare(b.id))
        .slice(0, def.inviteSlots)
        .map(t => t.id)
}

/**
 * An event no qualifier feeds whose places past its invites go by world
 * ranking ("Invites + ranking" / "World ranking": the Showdowns, CCX Online
 * Finals). There is no sign-up: the managed club gets its place as an invite.
 */
export function hasRankingPlaces(def: TournamentDefinition): boolean {
    return def.entryType === "QUALIFIER" && !def.qualifierFor && def.slots > (def.inviteSlots ?? 0)
        && !FULL_TOURNAMENT_CALENDAR.some(d => d.qualifierFor === def.id)
}

/** `qualifiedVia` of the managed club's ranking place in such an event (COMP-01). */
export const RANKING_PLACE = "Ranking place"

/** Has this event instance handed out its ranked invites yet? */
export function invitesIssued(rows: QualificationStatus[], instanceId: string): boolean {
    return rows.some(q => q.qualifiedVia === "Direct Invite" && q.status !== "REGISTERED" && isQualificationForTournament(q, instanceId))
}

export function isEnteredIn(rows: QualificationStatus[], teamId: string, instanceId: string, week?: number): boolean {
    return rows.some(q => q.teamId === teamId && ENTERED.has(q.status) && isQualificationForTournament(q, instanceId, week))
}

/** May a club of this region play this regional qualifier? International events take everyone. */
export function regionAllows(def: TournamentDefinition, team: Pick<TeamSaveData, "region">): boolean {
    if (def.tier !== "QUALIFIER" || !def.region || def.region === "INTERNATIONAL") return true
    const region = String(team.region ?? "")
    return (QUALIFIER_REGION[region] ?? region) === def.region
}

/**
 * Why a club may not enter this qualifier (null when it may). Applies to the
 * managed club's automatic entry and to every computer club; the Register
 * button checks the same main-event and sibling rules.
 */
export function qualifierEntryBlock(
    save: Pick<GameSave, "tournamentQualifications" | "teams" | "tournaments">,
    teamId: string,
    def: TournamentDefinition,
    season: number,
): "in_main" | "invited" | "declined" | "sibling" | null {
    if (!def.qualifierFor) return null
    const rows = save.tournamentQualifications ?? []
    for (const target of downstreamEvents(def)) {
        const instanceId = buildInstanceId(target.id, season)
        if (isEnteredIn(rows, teamId, instanceId)) return "in_main"
        if (rows.some(q => q.teamId === teamId && q.qualifiedVia === DECLINED_INVITE && isQualificationForTournament(q, instanceId))) return "declined"
        if (hasRankedInvites(target) && !invitesIssued(rows, instanceId) && rankedInvitees(target, save.teams).includes(teamId)) return "invited"
    }
    for (const sibling of FULL_TOURNAMENT_CALENDAR) {
        if (sibling.qualifierFor !== def.qualifierFor || sibling.id === def.id) continue
        const instanceId = buildInstanceId(sibling.id, season)
        if (isEnteredIn(rows, teamId, instanceId)) return "sibling"
        const started = save.tournaments.find(t => t.id === instanceId)
        if (started && started.currentStage !== "Registration" && started.teamIds.includes(teamId)) return "sibling"
    }
    return null
}

/**
 * A club just got its invite: it leaves the event's qualifiers that have not
 * started (its registration row and its place in the sign-up list).
 */
export function withdrawFromQualifiers(save: GameSave, mainDef: TournamentDefinition, season: number, teamIds: string[]): void {
    if (teamIds.length === 0) return
    const leaving = new Set(teamIds)
    for (const feeder of feederEvents(mainDef.id)) {
        const instanceId = buildInstanceId(feeder.id, season)
        const instance = save.tournaments.find(t => t.id === instanceId)
        if (instance && instance.currentStage !== "Registration") continue
        save.tournamentQualifications = save.tournamentQualifications.filter(q =>
            !(leaving.has(q.teamId) && q.status === "REGISTERED" && isQualificationForTournament(q, instanceId)))
        if (instance) instance.teamIds = instance.teamIds.filter(id => !leaving.has(id))
    }
}

const TIER_WEIGHT: Record<string, number> = { S_TIER: 4, A_TIER: 3, B_TIER: 2, C_TIER: 1 }

/** What an event weighs when a club's events clash: a qualifier weighs what the event it leads to does. */
export function eventWeight(def: TournamentDefinition): number {
    const chain = downstreamEvents(def)
    return TIER_WEIGHT[(chain[chain.length - 1] ?? def).tier] ?? 0
}

/** An unfinished event a club plays or is entered in, with its first and last week. */
export interface ClubEvent { id: string; def: TournamentDefinition; from: number; to: number }

/**
 * Every unfinished event each club plays (started events: their field) or is
 * entered in (events still to start: invites, places, sign-ups), by club.
 * League-format events run alongside everything and are left out.
 */
export function clubEventWindows(save: Pick<GameSave, "tournaments" | "tournamentQualifications">): Map<string, ClubEvent[]> {
    const out = new Map<string, ClubEvent[]>()
    const add = (teamId: string, event: ClubEvent) => {
        const list = out.get(teamId) ?? []
        if (!list.some(e => e.id === event.id)) list.push(event)
        out.set(teamId, list)
    }
    const byId = new Map(save.tournaments.map(t => [t.id, t]))
    for (const t of save.tournaments) {
        if (t.isCompleted || t.currentStage === "Registration" || t.format === "league") continue
        const def = definition(getSeriesIdFromTournamentId(t.id))
        if (!def) continue
        const event = { id: t.id, def, from: t.startWeek, to: Math.max(t.startWeek, (t.endWeek || t.startWeek + def.duration) - 1) }
        for (const teamId of t.teamIds) add(teamId, event)
    }
    for (const q of save.tournamentQualifications ?? []) {
        if (!ENTERED.has(q.status)) continue
        const id = q.instanceId || q.tournamentId
        const instance = byId.get(id)
        if (instance && (instance.isCompleted || instance.currentStage !== "Registration")) continue
        const def = definition(getSeriesIdFromTournamentId(id))
        if (!def || def.format === "league") continue
        const season = getSeasonFromTournamentId(id) ?? q.seasonNumber ?? 1
        const from = instance?.startWeek ?? (season - 1) * 52 + def.startWeek
        add(q.teamId, { id, def, from, to: from + Math.max(1, def.duration) - 1 })
    }
    return out
}

/** Does one of these events (other than `instanceId`) overlap the weeks and weigh at least `minWeight`? */
export function clashes(events: ClubEvent[] | undefined, instanceId: string, from: number, to: number, minWeight = 0): boolean {
    return !!events?.some(e => e.id !== instanceId && e.from <= to && from <= e.to && eventWeight(e.def) >= minWeight)
}

/**
 * Why the managed club may not sign up for this qualifier, as text to show,
 * or null when it may (COMP-07). The same rules as automatic entry and the
 * computer clubs: its region's qualifiers only, none for an event it is in or
 * about to be invited to, one qualifier per event.
 */
export function registerBlockText(
    save: Pick<GameSave, "tournamentQualifications" | "teams" | "tournaments">,
    team: Pick<TeamSaveData, "id" | "region">,
    def: TournamentDefinition,
    season: number,
    eventName: (def: TournamentDefinition) => string,
): { key: string; params: Record<string, string> } | null {
    if (!def.qualifierFor) return null
    if (!regionAllows(def, team)) return { key: "tm.block.region", params: { region: def.region ?? "" } }
    const block = qualifierEntryBlock(save, team.id, def, season)
    if (!block) return null
    const chain = downstreamEvents(def)
    const target = block === "sibling" ? chain[0] : chain[chain.length - 1]
    return { key: `tm.block.${block}`, params: { event: target ? eventName(target) : "" } }
}

/**
 * SMOKEC-09: the week an invite not sent yet arrives. The week tick into a
 * week sends that week's invites, so one already due comes with the next tick.
 */
function inviteWeek(def: TournamentDefinition, weekInSeason: number): number {
    return Math.max(weekInSeason + 1, def.startWeek - inviteLeadWeeks(def))
}

/**
 * What the club still has to do to get into this event, as text to show, or
 * null when there is nothing to say (COMP-22): wait for the invite its
 * ranking earns, play the first qualifier still open to it, or climb into
 * the ranking's invite places (once they are sent, the line says where
 * they went). `weekInSeason` is today's week of the season;
 * weeks in the text are weeks of the season, like the list's Start column.
 */
export function entryPathText(
    save: Pick<GameSave, "tournamentQualifications" | "teams" | "tournaments">,
    team: Pick<TeamSaveData, "id" | "region" | "worldRanking">,
    def: TournamentDefinition,
    season: number,
    weekInSeason: number,
    eventName: (def: TournamentDefinition) => string,
): { key: string; params: Record<string, string | number> } | null {
    const rows = save.tournamentQualifications ?? []
    const instanceId = buildInstanceId(def.id, season)
    if (isEnteredIn(rows, team.id, instanceId)) return null
    // SMOKEC-04: an invite the club turned down (Withdraw) says so, not how to get in.
    if (rows.some(q => q.teamId === team.id && q.qualifiedVia === DECLINED_INVITE && isQualificationForTournament(q, instanceId))) {
        return { key: "tm.block.declined", params: { event: eventName(def) } }
    }
    if (hasRankedInvites(def) && !invitesIssued(rows, instanceId) && rankedInvitees(def, save.teams).includes(team.id)) {
        return { key: "tm.path.invite", params: { week: inviteWeek(def, weekInSeason), n: def.inviteSlots ?? 0 } }
    }
    const feeders = feederEvents(def.id)
    // A qualifier the club already plays or is entered in leads the way.
    const entered = feeders.find(f => isEnteredIn(rows, team.id, buildInstanceId(f.id, season)))
    if (entered) return { key: "tm.path.qualify", params: { event: eventName(entered), week: entered.startWeek } }
    const open = feeders
        .filter(f => {
            if (f.startWeek < weekInSeason || !regionAllows(f, team)) return false
            const instance = save.tournaments.find(t => t.id === buildInstanceId(f.id, season))
            if (instance && instance.currentStage !== "Registration") return false
            return qualifierEntryBlock(save, team.id, f, season) === null
        })
        .sort((a, b) => a.startWeek - b.startWeek || a.id.localeCompare(b.id))[0]
    if (open) return { key: "tm.path.qualify", params: { event: eventName(open), week: open.startWeek } }
    // The places past the invites go by ranking, as an invite (COMP-01).
    if (hasRankingPlaces(def)) {
        return weekInSeason < def.startWeek && earnsRankingPlace(save, def, season, team.id)
            ? { key: "tm.path.invite", params: { week: inviteWeek(def, weekInSeason), n: def.slots } }
            : { key: "tm.path.rank", params: { n: def.slots, rank: team.worldRanking ?? 999 } }
    }
    if (hasRankedInvites(def)) {
        return invitesIssued(rows, instanceId)
            ? { key: "tm.path.invited", params: { n: def.inviteSlots ?? 0 } }
            : { key: "tm.path.rank", params: { n: def.inviteSlots ?? 0, rank: team.worldRanking ?? 999 } }
    }
    return null
}

/**
 * Does the club's world ranking earn it one of this event's ranking places
 * (COMP-01)? A club in the world top `slots` always does; otherwise the same
 * order the field fill uses for computer clubs when the event starts
 * (event-field.ts): clubs with no other event in its weeks first, each group
 * by ranking, for the places the invites and entries leave. False once the
 * club has any entry for the instance (in, invited or declined).
 */
export function earnsRankingPlace(
    save: Pick<GameSave, "tournamentQualifications" | "teams" | "tournaments">,
    def: TournamentDefinition,
    season: number,
    teamId: string,
): boolean {
    if (!hasRankingPlaces(def)) return false
    const team = save.teams.find(t => t.id === teamId)
    if (!team) return false
    const instanceId = buildInstanceId(def.id, season)
    const rows = save.tournamentQualifications ?? []
    if (rows.some(q => q.teamId === teamId && isQualificationForTournament(q, instanceId))) return false
    const rank = (t: Pick<TeamSaveData, "worldRanking">) => t.worldRanking ?? 999
    if (rank(team) <= def.slots) return true
    const taken = new Set(rows.filter(q => ENTERED.has(q.status) && isQualificationForTournament(q, instanceId)).map(q => q.teamId))
    if (hasRankedInvites(def) && !invitesIssued(rows, instanceId)) for (const id of rankedInvitees(def, save.teams)) taken.add(id)
    const places = def.slots - taken.size
    if (places <= 0) return false
    const instance = save.tournaments.find(t => t.id === instanceId)
    const from = instance?.startWeek ?? (season - 1) * 52 + def.startWeek, to = from + Math.max(1, def.duration) - 1
    const windows = clubEventWindows(save)
    const busy = (id: string) => Number(clashes(windows.get(id), instanceId, from, to))
    return save.teams
        .filter(t => !taken.has(t.id))
        .sort((a, b) => busy(a.id) - busy(b.id) || rank(a) - rank(b) || a.id.localeCompare(b.id))
        .slice(0, places)
        .some(t => t.id === teamId)
}

/** May the club still pull out of this event: entered, not through a qualifier, and not started? */
export function canWithdraw(save: Pick<GameSave, "tournamentQualifications" | "tournaments">, teamId: string, instanceId: string): boolean {
    const instance = save.tournaments.find(t => t.id === instanceId)
    if (instance && (instance.isCompleted || instance.currentStage !== "Registration")) return false
    const rows = (save.tournamentQualifications ?? []).filter(q => q.teamId === teamId && ENTERED.has(q.status) && isQualificationForTournament(q, instanceId))
    return rows.length > 0 && rows.every(q => !q.qualifiedVia?.startsWith("Via "))
}

/**
 * The managed club was just invited to `instanceId`: does it run in the same
 * weeks as another event of the club that weighs more or less (owner
 * decision 3)? Computer clubs pass up the lighter one by themselves; the
 * manager is asked instead. `light` is the event the club could skip; it is
 * only offered while the club can still pull out of it. Equal weights are
 * not a clash here (owner decision 2).
 */
export function inviteClash(
    save: Pick<GameSave, "tournaments" | "tournamentQualifications">,
    teamId: string,
    instanceId: string,
): { light: ClubEvent; heavy: ClubEvent } | null {
    const events = clubEventWindows(save).get(teamId) ?? []
    const invited = events.find(e => e.id === instanceId)
    if (!invited) return null
    const weight = eventWeight(invited.def)
    let best: { light: ClubEvent; heavy: ClubEvent } | null = null
    for (const e of events) {
        if (e.id === instanceId || e.to < invited.from || invited.to < e.from) continue
        const w = eventWeight(e.def)
        const pair = w > weight ? { light: invited, heavy: e } : w < weight && canWithdraw(save, teamId, e.id) ? { light: e, heavy: invited } : null
        if (!pair) continue
        if (!best || eventWeight(pair.heavy.def) - eventWeight(pair.light.def) > eventWeight(best.heavy.def) - eventWeight(best.light.def)) best = pair
    }
    return best
}

/**
 * The manager skips an event it was invited or signed up to (owner decision
 * 3, COMP-03): an invite is marked declined (its place goes to the next club
 * in the ranking, and the club stays out of the event's qualifiers), a
 * sign-up is marked withdrawn. False, with nothing changed, once the club can
 * no longer pull out.
 */
export function withdrawFromEvent(save: GameSave, teamId: string, instanceId: string): boolean {
    if (!canWithdraw(save, teamId, instanceId)) return false
    save.tournamentQualifications = save.tournamentQualifications.flatMap(q => {
        if (q.teamId !== teamId || !ENTERED.has(q.status) || !isQualificationForTournament(q, instanceId)) return [q]
        const invite = q.qualifiedVia === "Direct Invite" || q.qualifiedVia === RANKING_PLACE
        return [{ ...q, status: "ELIMINATED" as const, qualifiedVia: invite ? DECLINED_INVITE : WITHDRAWN }]
    })
    const instance = save.tournaments.find(t => t.id === instanceId)
    if (instance) instance.teamIds = instance.teamIds.filter(id => id !== teamId)
    return true
}
