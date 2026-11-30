"use client"

/**
 * Events slice.
 *
 * Holds the seven event-driven store actions:
 *   - acknowledgeEvent / markAllEventsAsRead — read state bookkeeping
 *   - resolveEventChoice — applies a choice's effects (morale, money,
 *     loyalty, reputation) plus special-case Legend-Coach hire path
 *   - addNewsItem — push to newsFeed with capped length
 *   - acceptJobOffer / declineJobOffer / negotiateJobOffer — career-move
 *     handlers (last two delegate to JobOfferGenerator)
 *
 * All entity lookups inside set() go through state.teams.find() /
 * state.players.find() — see ARCHITECTURE.md on why _teamIndex.get()
 * mutations don't propagate to state.teams[i] under Immer.
 */

import { liveText, t } from "@/lib/i18n"
import type { EventsActions, SliceCreator } from "@/store/types"
import type { GameSave } from "@/engine/save-types"
import { JobOfferGenerator } from "@/engine/job-offer-generator"
import { seedPreseasonFriendlies } from "@/engine/preseason-friendlies"
import { queueMoment } from "@/engine/moments"
import { applyChoiceEffects, type ChoiceEffects, type ChoiceTarget } from "@/engine/event-choice"
import { answerPressConference, type PressTarget } from "@/engine/storylines/press"
import { getArchetype } from "@/engine/personality"
import { PERSONALITY_TUNING } from "@/lib/balance-tuning"
import { generateSocialPosts } from "@/lib/social-generator"
import { engagement, initials, socialSeed, teamFollowers, teamHandle } from "@/lib/social-reach"
import { nextDeterministicId } from "@/store/utils/helpers"
import { moveProPlayer, retirePro } from "@/engine/pro-career"
import { withdrawFromEvent } from "@/engine/tournament/qualification-path"

import { formatCurrency } from "@/lib/utils-extended"
const NEWS_FEED_CAP = 50
// ~7-8 in-game weeks of timeline at ~8 posts/week; bounds multi-season saves.
const SOCIAL_FEED_CAP = 60

/** Answered decisions are written to disk this long after the last answer (one write for a burst). */
export const DECISION_SAVE_DEBOUNCE_MS = 1500
let decisionSaveTimer: ReturnType<typeof setTimeout> | null = null

export const createEventsSlice: SliceCreator<EventsActions> = (set, get) => {
    // HOME-07: an answered decision was only persisted by the periodic or
    // on-close save, so a crash or force-quit brought it back unanswered.
    const saveSoon = () => {
        if (decisionSaveTimer) clearTimeout(decisionSaveTimer)
        decisionSaveTimer = setTimeout(() => {
            decisionSaveTimer = null
            const s = get()
            if (!s.saveId || !s.isInitialized || s.isLoading) return
            void s.saveGame().catch(() => { /* surfaced by saveGame */ })
        }, DECISION_SAVE_DEBOUNCE_MS)
    }
    return {
    acknowledgeEvent: (eventId) => {
        set((state) => {
            const event = state.eventsLog.find(e => e.id === eventId)
            if (event) event.acknowledged = true
            if (!state.acknowledgedEventIds.includes(eventId)) {
                state.acknowledgedEventIds.push(eventId)
            }
        })
    },

    markAllEventsAsRead: () => {
        set((state) => {
            // O(1) membership via a Set rather than `.includes` inside the
            // loop (was O(events × acknowledged) on long campaigns).
            const acked = new Set(state.acknowledgedEventIds)
            state.eventsLog.forEach(e => {
                e.acknowledged = true
                if (!acked.has(e.id)) {
                    acked.add(e.id)
                    state.acknowledgedEventIds.push(e.id)
                }
            })
        })
    },

    resolveEventChoice: (eventId, choiceId) => {
        const before = get().eventsLog.find(e => e.id === eventId)?.selectedChoiceId
        set((state) => {
            const event = state.eventsLog.find(e => e.id === eventId)
            if (!event || event.selectedChoiceId || event.data.isWithdrawn || state.gameOverReason) return
            if (event.type === "JOB_OFFER") return
            if (typeof event.data.deadlineWeek === 'number' && state.currentWeek > event.data.deadlineWeek) return
            if (event.data.playerId && !state.teams.find(tm => tm.id === state.playerTeamId)?.rosterIds.includes(String(event.data.playerId))) return
            if (event.type === "TRANSFER_OFFER") {
                // Accepting a bid goes through acceptTransferOffer (fee, contract,
                // roster move); only the effect-free "reject" resolves here. The
                // own-club guard below would block it: a bid's teamId is the
                // bidding club, which made Reject a dead button.
                if (choiceId !== "reject") return
            } else if (event.data.teamId && event.data.teamId !== state.playerTeamId) return

            // Apply the standard effect bundle (engine/event-choice.ts — the
            // same code applies an unanswered decision's default). A team
            // event (no playerId) moves the whole roster; an unaffordable
            // answer is refused and the event stays open.
            if (event.choices) {
                const choice = event.choices.find(c => c.id === choiceId)
                if (!choice || !choice.effects) return
                const applied = applyChoiceEffects(state as unknown as ChoiceTarget, event, choice.effects as ChoiceEffects, {
                    id: () => nextDeterministicId(state, "fin_event", eventId),
                    description: choice.text || "Event resolution",
                })
                if (!applied) return
            }

            // C10: the pro's own answers move him or end the pro career.
            if (eventId.startsWith("pro_offer_") && choiceId === "accept") {
                if (state.activeMatchId || state.activeMatchState) return
                if (!moveProPlayer(state as unknown as GameSave, String(event.data.offeringTeamId ?? ""))) return
            }
            if (eventId.startsWith("pro_retire_") && choiceId === "retire") retirePro(state as unknown as GameSave)
            // Owner decision 3: skip the lighter of two clashing events; refused
            // (the question stays open) once the club can no longer pull out.
            if (eventId.startsWith("invite_notif_") && choiceId === "skip") {
                if (!state.playerTeamId || !withdrawFromEvent(state as unknown as GameSave, state.playerTeamId, String(event.data.skipInstanceId ?? ""))) return
            }

            // Legend-Coach Hire — special-case event handler that replaces
            // (or appends) the team's coach with a max-level legend.
            if (eventId.startsWith("legend_coach_opportunity_") && choiceId === "hire") {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                const legendData = event.data as any
                const team = state.teams.find(tm => tm.id === state.playerTeamId)
                if (team && legendData) {
                    const salaryCost = legendData.salaryCost || 15000
                    // Refuse without consuming the choice — the event stays
                    // answerable once the team can actually pay. This was the
                    // one player-facing debit with no affordability guard
                    // (budget went straight negative on a $15k hire).
                    if (team.budget < salaryCost) {
                        state.toasts.push({
                            id: nextDeterministicId(state, "toast_legend_coach_funds"),
                            message: liveText({ key: "lv.hireFunds", params: { amount: formatCurrency(salaryCost, "$", false) } }),
                            type: "warning",
                        })
                        return
                    }
                    const existingCoachIdx = state.staff.findIndex(s => s.teamId === team.id && s.role === "coach")
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                    const legendCoach: any = {
                        id: `legend_coach_${legendData.legendId}_${state.currentWeek}`,
                        name: legendData.legendName || "Legend Coach",
                        role: "coach" as const,
                        level: 5,
                        specialization: "legendary",
                        salaryPerWeek: salaryCost,
                        teamId: team.id,
                        yearsRemaining: 2,
                        portraitPath: legendData.legendPortrait,
                        description: `Legendary coach ${legendData.legendName}`,
                        nationality: "",
                        rarity: "LEGENDARY",
                        contractEndWeek: state.currentWeek + 104,
                        xp: 0,
                        xpToNextLevel: 1000,
                        talentPoints: 0,
                        unlockedTalentIds: [],
                    }
                    if (existingCoachIdx >= 0) {
                        const replacedId = state.staff[existingCoachIdx].id
                        team.staffIds = team.staffIds.filter(id => id !== replacedId)
                        state.staff[existingCoachIdx] = legendCoach
                    } else {
                        state.staff.push(legendCoach)
                    }
                    // Weekly wages are paid from team.staffIds (EconomyEngine);
                    // without this the legend's salary was never charged.
                    if (!team.staffIds.includes(legendCoach.id)) team.staffIds.push(legendCoach.id)
                    // Deduct first week's salary up-front and boost team buffs.
                    team.budget -= salaryCost
                    state.financeLedger.push({
                        id: nextDeterministicId(state, "fin_legend_coach", team.id),
                        week: state.currentWeek,
                        teamId: team.id,
                        type: "EXPENSE",
                        category: "WAGES_STAFF",
                        amount: salaryCost,
                        description: `Legend coach signing — ${legendData.legendName || "Legend Coach"}`,
                        balance: team.budget,
                    })
                    team.chemistry = Math.min(100, (team.chemistry ?? 50) + 10)
                    team.reputation = Math.min(100, team.reputation + 5)
                }
            }

            // Phase 5.2: a Mercenary follows the money — turning a bid down costs him morale.
            if (event.type === "TRANSFER_OFFER" && choiceId === "reject") {
                const bidFor = state.players.find(p => p.id === String(event.data.playerId ?? ""))
                if (bidFor && getArchetype(bidFor) === "MERCENARY") {
                    bidFor.morale = Math.max(0, Math.min(100, bidFor.morale + PERSONALITY_TUNING.MERCENARY_BID_REJECT_MORALE))
                }
            }

            event.selectedChoiceId = choiceId
            // When it was settled: a settled family stays quiet for a few
            // weeks (engine/decision-deadlines.ts cooldowns).
            event.data.resolvedWeek = state.currentWeek
            event.acknowledged = true
            if (!state.acknowledgedEventIds.includes(eventId)) {
                state.acknowledgedEventIds.push(eventId)
            }
        })
        const after = get().eventsLog.find(e => e.id === eventId)?.selectedChoiceId
        if (after !== undefined && after !== before) saveSoon()
    },

    // Phase 5.3: every chosen answer applies through the shared effect code
    // (engine/event-choice.ts); refused once the match has been played.
    answerPressConference: (eventId, answers) => {
        let result = { ok: false, message: "Press conference not found." }
        set((state) => {
            const r = answerPressConference(state as unknown as PressTarget, eventId, answers)
            result = { ok: r.ok, message: r.message }
        })
        return result
    },

    addNewsItem: (item) => set((state) => {
        const id = nextDeterministicId(state, "news")
        state.newsFeed.unshift({
            ...item,
            id,
            week: state.currentWeek, day: state.currentDay,
        })
        // Bound the feed so long campaigns don't bloat the save.
        if (state.newsFeed.length > NEWS_FEED_CAP) {
            state.newsFeed.pop()
        }
    }),

    syncSocialFeed: () => set((state) => {
        const playerTeam = state.teams.find(tm => tm.id === state.playerTeamId)
        if (!playerTeam) return

        const generated = generateSocialPosts({
            playerTeam,
            teams: state.teams,
            players: state.players,
            staff: state.staff,
            completedMatches: state.completedMatches,
            scheduledMatches: state.scheduledMatches,
            currentWeek: state.currentWeek,
            saveId: state.saveId || "local",
        })

        if (!state.socialFeed) state.socialFeed = []
        // Deterministic ids → merging by id is idempotent within a week and
        // never clobbers player-authored posts (distinct id prefix).
        const existing = new Set(state.socialFeed.map(p => p.id))
        // PLAY-06: a reaction saved before posts kept their match's week took
        // the week the inbox was opened; the regenerated copy has the right one.
        const weekOf = new Map(generated.map(p => [p.id, p.week]))
        for (const p of state.socialFeed) {
            const w = weekOf.get(p.id)
            if (w !== undefined && w < p.week) p.week = w
        }
        const fresh = generated.filter(p => !existing.has(p.id))
        if (fresh.length === 0) return

        state.socialFeed.unshift(...fresh)
        // Keep newest by week, capped, so multi-season feeds stay lean.
        if (state.socialFeed.length > SOCIAL_FEED_CAP) {
            state.socialFeed = [...state.socialFeed]
                .sort((a, b) => b.week - a.week)
                .slice(0, SOCIAL_FEED_CAP)
        }
    }),

    publishSocialPost: (content) => set((state) => {
        const trimmed = content.trim().slice(0, 280)
        if (!trimmed) return
        const playerTeam = state.teams.find(tm => tm.id === state.playerTeamId)
        if (!playerTeam) return

        if (!state.socialFeed) state.socialFeed = []

        // Engagement on the club's own post follows its following, like any other post.
        const followers = teamFollowers(playerTeam) || 5000
        const id = nextDeterministicId(state, "social_post")
        const e = engagement(followers, "neutral", socialSeed(id, trimmed))

        state.socialFeed.unshift({
            id,
            week: state.currentWeek,
            teamId: playerTeam.id,
            authoredByPlayer: true,
            author: { kind: "team", id: playerTeam.id, followers },
            user: {
                name: playerTeam.name,
                handle: teamHandle(playerTeam.name),
                avatar: initials(playerTeam.name),
                isVerified: true,
            },
            content: trimmed,
            timestamp: "now",
            likes: e.likes,
            retweets: e.reposts,
            replies: e.replies,
            views: e.views,
            tone: "neutral",
        })
        if (state.socialFeed.length > SOCIAL_FEED_CAP) {
            state.socialFeed = [...state.socialFeed]
                .sort((a, b) => b.week - a.week)
                .slice(0, SOCIAL_FEED_CAP)
        }
    }),

    acceptJobOffer: (eventId) => {
        let result = { success: false, message: t("jo.notFound") }
        set(state => {
            const firstJob = !!state.eventsLog.find(e => e.id === eventId)?.data?.firstJob
            result = JobOfferGenerator.acceptJobOffer(state as unknown as GameSave, eventId)
            // Unemployed start (G9): the first club gets what a new career opens
            // with, the preseason friendlies and the board brief.
            if (result.success && firstJob && state.playerTeamId) {
                const save = state as unknown as GameSave
                seedPreseasonFriendlies(save, state.playerTeamId)
                queueMoment(save, { key: `welcome:${save.saveId}`, kind: "welcome", week: save.currentWeek, teamId: state.playerTeamId })
            }
        })
        // Taking a club between careers is a milestone: write it at once so a
        // quit before the next autosave does not reload the job market.
        if (result.success && get().gameOverReason == null) void get().saveGame?.()
        return result
    },

    declineJobOffer: (eventId) => {
        let between = false
        set((state) => {
            between = !!state.eventsLog.find(e => e.id === eventId)?.data?.afterDismissal
            JobOfferGenerator.declineJobOffer(state as unknown as GameSave, eventId)
        })
        if (between) void get().saveGame?.()
    },

    findMoreJobOffers: () => {
        let added = 0
        set((state) => { added = JobOfferGenerator.findMoreOffers(state as unknown as GameSave) })
        if (added > 0) void get().saveGame?.()
        return added
    },

    negotiateJobOffer: (eventId) => {
        let result: { success: boolean; message: string; newOffer?: number; withdrew?: boolean } =
            { success: false, message: t("jo.notFound") }
        set((state) => {
            result = JobOfferGenerator.negotiateJobOffer(state as unknown as GameSave, eventId)
        })
        return result
    },
    }
}
