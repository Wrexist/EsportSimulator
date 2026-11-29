import { GameSave, WeekTickState, PlayerSaveData } from "../save-types"
import { SeededRNG } from "../rng"
import { EventType, InjuryType } from "@/types"
import { SaveManager } from "../save-manager"
import { LEGEND_RETIREMENT_AGE, hallOfFameAchievements, inductIntoHallOfFame, qualifiesForHallOfFame } from "../hall-of-fame-manager"
import { retirementChance } from "../retirement-chance"
import { WORKLOAD_TUNING, injuryRiskPerWeek, needsWorkloadWarning, riskPct } from "../workload"
import { benchSubstitute } from "../event-choice"
import { fanMeetText } from "../content/player-life"
import { fanClubNear, fanClubOf } from "../content/first-month"
import { newsText } from "@/lib/news-ref"
import { LIST_REF, STORED_REF, tRefEn, type TextRef } from "@/lib/i18n"

export class EventProcessor {
    /**
     * C5: workload warnings for the managed squad. Runs after the week's rest
     * days, so the warning names the load a player carries into the next week.
     */
    static async generateWorkloadWarnings(
        save: GameSave,
        transaction: WeekTickState,
        playerTeamId: string,
        saveManager: SaveManager
    ): Promise<number> {
        const team = save.teams.find(t => t.id === playerTeamId)
        if (!team) return 0
        const generated = new Set(transaction.generatedEventIds)
        // One open warning at a time, for the most loaded player (HOME-21): five
        // identical cards in one week buried the panel. The decision family's
        // cooldown is per player, so the open check here covers the squad.
        // Recent only: an old save's warning left open without a deadline must not block it for good.
        const open = save.eventsLog.some(e => e.id.startsWith("workload_") && e.selectedChoiceId === undefined && save.currentWeek - e.week <= 2 && !(e.data as { isWithdrawn?: boolean } | undefined)?.isWithdrawn)
        if (open) return 0
        const player = team.rosterIds
            .map(pid => save.players.find(p => p.id === pid))
            .filter((p): p is PlayerSaveData => !!p && needsWorkloadWarning(p))
            .sort((a, b) => injuryRiskPerWeek(b) - injuryRiskPerWeek(a) || b.fatigue - a.fatigue || a.id.localeCompare(b.id))[0]
        // The medical team flags a player whose weekly injury chance has
        // reached WORKLOAD_TUNING.WARN_RISK.
        if (!player) return 0
        const eventId = `workload_${player.id}_${save.currentWeek}`
        if (generated.has(eventId)) return 0
        const risk = riskPct(injuryRiskPerWeek(player))
        const rested = Math.max(0, Math.round(player.fatigue) - WORKLOAD_TUNING.REST_FATIGUE)
        // A starter with no fit substitute still plays when rested: the answer says so.
        const noSub = !benchSubstitute(team, player.id, id => save.players.find(p => p.id === id))
        save.eventsLog.push({
            id: eventId,
            type: EventType.INJURY,
            week: save.currentWeek,
            data: {
                playerId: player.id,
                load: Math.round(player.fatigue),
                risk,
                ...titled({ key: "ev.workload.t", params: { name: player.nickname } }),
                ...messaged({ key: "ev.workload.m", params: { name: player.nickname, fatigue: Math.round(player.fatigue), risk, rested } }),
            },
            acknowledged: false,
            choices: [
                { id: "rest", ...choiceText({ key: "ev.workload.rest" }), effects: { rest: { fatigue: WORKLOAD_TUNING.REST_FATIGUE, morale: WORKLOAD_TUNING.REST_MORALE, ...(noSub ? { noSub: true } : {}) } } },
                { id: "play", ...choiceText({ key: "ev.workload.play" }), effects: { follows: { key: "ev.workload.follows", params: { risk } } } },
            ],
        })
        await saveManager.recordEventGenerated(transaction, eventId)
        return 1
    }

    static async generateEvents(
        save: GameSave,
        transaction: WeekTickState,
        rng: SeededRNG,
        playerTeamId: string,
        saveManager: SaveManager
    ): Promise<number> {
        let eventsGenerated = 0

        const playerTeam = save.teams.find(t => t.id === playerTeamId)

        // Build lookup maps for O(1) access inside loops
        const playerMap = new Map<string, PlayerSaveData>()
        save.players.forEach(p => playerMap.set(p.id, p))
        const generatedEventIdSet = new Set(transaction.generatedEventIds)

        // 1. Single pass over rosterIds for morale (workload warnings: generateWorkloadWarnings, after rest days). Expiring
        // contracts are one message per contract from processContractExpiry
        // (the old weekly "Discuss renewal" choice renewed nothing; Phase 4.9).
        if (playerTeam) {
            for (const pid of playerTeam.rosterIds) {
                const player = playerMap.get(pid)
                if (!player) continue

                // 1. Low morale warnings
                if (player.morale < 30 && rng.bool(0.3)) {
                    const eventId = `morale_${player.id}_${save.currentWeek}`
                    if (!generatedEventIdSet.has(eventId)) {
                        save.eventsLog.push({
                            id: eventId,
                            type: EventType.MORALE,
                            week: save.currentWeek,
                            data: {
                                playerId: player.id,
                                morale: player.morale,
                                reason: "Player unhappy",
                            },
                            acknowledged: false,
                            choices: [
                                { id: "talk", text: "One-on-One Talk (Morale +10)", ref: { key: "rnd.c.talk" }, effects: { morale: 10 } },
                                { id: "bonus", text: "Performance Bonus (Money -5k, Loyalty +5)", ref: { key: "rnd.c.bonus" }, effects: { money: -5000, loyalty: 5 } },
                                { id: "ignore", text: "Ignore", ref: { key: "rnd.c.ignore" }, effects: { loyalty: -5, morale: -5 } }
                            ]
                        })
                        await saveManager.recordEventGenerated(transaction, eventId)
                        eventsGenerated++
                    }
                }
            }
        }

        // 4. Streak Detection (User team)
        // Check the last 5 official matches, newest first: by week, then day,
        // then the order they were played in (completedMatches is oldest
        // first), so a loss later in a week ends a streak (HOME-04). Scrims
        // don't count, as in the season record.
        if (playerTeam) {
            const userMatches = save.completedMatches
                .map((m, i) => ({ m, i }))
                .filter(({ m }) => !m.isScrim && (m.homeTeamId === playerTeamId || m.awayTeamId === playerTeamId))
                .sort((a, b) => b.m.week - a.m.week || (b.m.day ?? 6) - (a.m.day ?? 6) || b.i - a.i)
                .slice(0, 5)
                .map(({ m }) => m)

            let winStreak = 0
            let lossStreak = 0

            for (const m of userMatches) {
                const isHome = m.homeTeamId === playerTeamId
                const won = isHome ? m.result.homeScore > m.result.awayScore : m.result.awayScore > m.result.homeScore
                if (won) {
                    if (lossStreak > 0) break
                    winStreak++
                } else {
                    if (winStreak > 0) break
                    lossStreak++
                }
            }

            // One prompt per winning run: the career "momentum" decision
            // (engine/career-decisions.ts) asks the same question (HOME-06).
            const momentumAsked = save.eventsLog.some(e => e.id.startsWith("career_decision_") && e.id.endsWith("_momentum") && e.week > save.currentWeek - 8)
            // Audit 17 MODES-04: a Draft Cup has no club business (money, reputation) to decide.
            if (winStreak === 3 && !momentumAsked && !save.draftCup) { // Trigger on exactly 3 to avoid spam
                const eventId = `streak_win_${save.currentWeek}`
                if (!transaction.generatedEventIds.includes(eventId)) {
                    save.eventsLog.push({
                        id: eventId,
                        type: "win_streak",
                        week: save.currentWeek,
                        data: { streak: winStreak, teamId: playerTeamId },
                        acknowledged: false,
                        choices: [
                            { id: "celebrate", text: "Team Dinner (Money -1k, Rep +2)", ref: { key: "rnd.c.dinner" }, effects: { money: -1000, reputation: 2 } },
                            { id: "focus", text: "Stay Focused (Rep +1)", ref: { key: "rnd.c.focus" }, effects: { reputation: 1 } }
                        ]
                    })
                    await saveManager.recordEventGenerated(transaction, eventId)
                    eventsGenerated++
                }
            }

            // One prompt per losing run (SMOKEA-08): the run is read from the
            // last matches every week, so a week with no official match left
            // it at 3 and asked again. Asked already when a losing-run event
            // names the newest match (older saves: was raised in or after its week).
            const newest = userMatches[0]
            const lossAsked = !!newest && save.eventsLog.some(e => e.type === "loss_streak" && (typeof e.data?.lastMatchId === "string" ? e.data.lastMatchId === newest.id : e.week >= newest.week))
            if (lossStreak === 3 && !lossAsked && !save.draftCup) {
                const eventId = `streak_loss_${save.currentWeek}`
                if (!transaction.generatedEventIds.includes(eventId)) {
                    save.eventsLog.push({
                        id: eventId,
                        type: "loss_streak",
                        week: save.currentWeek,
                        data: { streak: lossStreak, teamId: playerTeamId, lastMatchId: newest.id },
                        acknowledged: false,
                        choices: [
                            { id: "crisis", text: "Crisis Meeting (Morale +5, Money -500)", ref: { key: "rnd.c.crisis" }, effects: { money: -500, morale: 5 } },
                            { id: "shakeup", text: "Roster Shakeup Warning (Morale -2)", ref: { key: "rnd.c.shakeup" }, effects: { morale: -2 } }
                        ]
                    })
                    await saveManager.recordEventGenerated(transaction, eventId)
                    eventsGenerated++
                }
            }
        }

        // 5. Fan Interactions (Phase 21). Rolled in a Draft Cup too, so the RNG stream is unchanged.
        // First hours: none near the first-month fan-club beat (rolled all the same).
        if (playerTeam && rng.bool(0.15) && !save.draftCup && !fanClubNear(save)) {
            const eventId = `fan_meet_${save.currentWeek}`
            if (!transaction.generatedEventIds.includes(eventId)) {
                save.eventsLog.push({
                    id: eventId,
                    type: EventType.FAN,
                    week: save.currentWeek,
                    // First hours: one of FAN_MEET_VARIANTS texts, so a repeat reads differently, or the fan club by name (no RNG draw).
                    data: { hype: playerTeam.merchHype || 10, ...fanMeetText(save, playerTeam.name, fanClubOf(save)) },
                    acknowledged: false,
                    choices: [
                        { id: "fan_meet", text: "Host Fan Meetup (Money -2k, Rep +5)", ref: { key: "rnd.c.fanMeet" }, effects: { money: -2000, reputation: 5 } },
                        { id: "social_post", text: "Social Media Campaign (Rep +1)", ref: { key: "rnd.c.social" }, effects: { reputation: 1 } },
                        { id: "ignore_fans", text: "Focus purely on practice (Morale +2)", ref: { key: "rnd.c.practice" }, effects: { morale: 2 } }
                    ]
                })
                await saveManager.recordEventGenerated(transaction, eventId)
                eventsGenerated++
            }
        }

        // 6. Sponsor Meetings (Phase 21). Only clubs with a signed, running
        // deal get a review (HOME-06: it fired with "0 active deals" because
        // the base-partner income is paid to every club). Counted the way
        // EconomyEngine.calculateSponsorIncome pays deals. The roll comes
        // first so the RNG stream is the same either way.
        const activeDeals = (playerTeam?.sponsors ?? []).filter(sp => sp.remainingWeeks === undefined || sp.remainingWeeks > 0).length
        if (playerTeam && rng.bool(0.10) && activeDeals > 0 && !save.draftCup) {
            const eventId = `sponsor_review_${save.currentWeek}`
            if (!transaction.generatedEventIds.includes(eventId)) {
                save.eventsLog.push({
                    id: eventId,
                    type: EventType.SPONSOR,
                    week: save.currentWeek,
                    data: { currentSponsors: activeDeals },
                    acknowledged: false,
                    choices: [
                        { id: "negotiate", text: "Negotiate Performance Bonus (Rep -5)", ref: { key: "rnd.c.negotiateBonus" }, effects: { reputation: -5 } },
                        { id: "status_quo", text: "Standard Progress Report (Rep +2)", ref: { key: "rnd.c.report" }, effects: { reputation: 2 } }
                    ]
                })
                await saveManager.recordEventGenerated(transaction, eventId)
                eventsGenerated++
            }
        }

        return eventsGenerated
    }

    static processInjuryChecks(save: GameSave, rng: SeededRNG): number {
        let injuries = 0

        // Build player-to-team map for O(1) lookups in news feed
        const playerTeamMap = new Map<string, typeof save.teams[0]>()
        save.teams.forEach(t => t.rosterIds.forEach(pid => playerTeamMap.set(pid, t)))

        save.players.forEach(player => {
            if (player.injury) {
                player.injury.weeksRemaining = Math.max(0, player.injury.weeksRemaining - 1)
                if (player.injury.weeksRemaining <= 0) {
                    if (playerTeamMap.get(player.id)?.id === save.playerTeamId) save.eventsLog.push({
                        id: `recovery_${player.id}_${save.currentWeek}`,
                        type: EventType.INJURY,
                        week: save.currentWeek,
                        acknowledged: false,
                        data: {
                            playerId: player.id,
                            ...titled({ key: "rnd.recovered.t" }),
                            ...messaged({ key: "rnd.recovered.m", params: { name: player.nickname, injury: storedRef(player.injury.name) } }),
                            severity: "success",
                        },
                    })
                    player.injury = undefined
                }
                return
            }

            // C5: a knock the manager chose to play through either clears or
            // worsens into a moderate injury, with the chance stated when he chose.
            let worsened: { name: string; type: InjuryType } | null = null
            if (player.knock) {
                const knock = player.knock
                player.knock = undefined
                if (knock.week < save.currentWeek && rng.bool(knock.escalateChance)) worsened = { name: knock.name, type: knock.type }
            }

            if (worsened || rng.bool(injuryRiskPerWeek(player))) {
                injuries++
                const severityRoll = worsened ? 0.6 : rng.next()
                let weeksOut: number
                let healthLoss: number
                let injuryType: InjuryType
                let injuryName: string
                let injuryDesc: string
                let severity: "MINOR" | "MODERATE" | "SEVERE"

                if (severityRoll < 0.6) {
                    severity = "MINOR"
                    weeksOut = rng.int(1, 2)
                    healthLoss = 5
                    const types: { type: InjuryType, name: string, desc: string }[] = [
                        { type: "RSI", name: "Wrist Strain", desc: "Minor discomfort in the wrist from overuse." },
                        { type: "FATIGUE", name: "Digital Eye Strain", desc: "Headaches and blurred vision needs rest." },
                        { type: "ILLNESS", name: "Common Cold", desc: "Feeling under the weather." }
                    ]
                    const t = rng.pick(types)
                    injuryType = t.type
                    injuryName = t.name
                    injuryDesc = t.desc
                } else if (severityRoll < 0.9) {
                    severity = "MODERATE"
                    weeksOut = rng.int(2, 4)
                    healthLoss = 15
                    const types: { type: InjuryType, name: string, desc: string }[] = [
                        { type: "RSI", name: "Carpal Tunnel Flare-up", desc: "Numbness and tingling requiring break." },
                        { type: "BURNOUT", name: "Mild Burnout", desc: "Loss of motivation and high stress levels." },
                        { type: "OTHER", name: "Back Spasm", desc: "Sudden back pain from poor posture." }
                    ]
                    // C5: burnout follows the load; a worsened knock keeps its own kind.
                    const t = worsened
                        ? { type: worsened.type, name: `${worsened.name} (worsened)`, desc: "A knock played through has become a proper injury." }
                        : player.fatigue >= WORKLOAD_TUNING.BURNOUT_FATIGUE ? types[1] : rng.pick(types)
                    injuryType = t.type
                    injuryName = t.name
                    injuryDesc = t.desc
                } else {
                    severity = "SEVERE"
                    weeksOut = rng.int(4, 8)
                    healthLoss = 30
                    const types: { type: InjuryType, name: string, desc: string }[] = [
                        { type: "RSI", name: "Severe Tendonitis", desc: "Inflammation of the tendons requiring extended rest." },
                        { type: "BURNOUT", name: "Mental Exhaustion", desc: "Critical level of stress requiring medical leave." },
                        { type: "OTHER", name: "Fractured Wrist", desc: "Accidental injury resulting in a fracture." },
                        { type: "ILLNESS", name: "Severe Viral Infection", desc: "High fever and fatigue affecting performance." }
                    ]
                    const t = player.fatigue >= WORKLOAD_TUNING.BURNOUT_FATIGUE ? types[1] : rng.pick(types)
                    injuryType = t.type
                    injuryName = t.name
                    injuryDesc = t.desc
                }

                player.health = Math.max(0, player.health - healthLoss)
                player.fatigue = Math.min(100, player.fatigue + 30)
                player.injury = {
                    type: injuryType,
                    name: injuryName,
                    description: injuryDesc,
                    severity: severity,
                    weeksRemaining: weeksOut,
                    isRecovering: true
                }

                // Inbox message only for the manager's own players; every
                // injury is still reported in the news feed below.
                const injuredTeam = playerTeamMap.get(player.id)
                // C5: a minor knock at the managed club is the manager's call:
                // rest him (the layoff stands) or play through it at a stated risk.
                if (injuredTeam?.id === save.playerTeamId && severity === "MINOR" && !worsened) {
                    const escalate = Math.round(WORKLOAD_TUNING.KNOCK_ESCALATE * 100)
                    save.eventsLog.unshift({
                        id: `knock_${player.id}_${save.currentWeek}`,
                        type: EventType.INJURY,
                        week: save.currentWeek,
                        acknowledged: false,
                        data: {
                            playerId: player.id,
                            weeksOut,
                            healthLoss,
                            severity,
                            ...titled({ key: "ev.knock.t", params: { name: player.nickname, injury: storedRef(injuryName) } }),
                            ...messaged({ key: "ev.knock.m", params: { name: player.nickname, injury: storedRef(injuryName), weeks: { key: "sl.weeks", count: weeksOut }, form: -WORKLOAD_TUNING.KNOCK_FORM, pct: escalate } }),
                        },
                        choices: [
                            { id: "rest", ...choiceText({ key: "ev.knock.rest", params: { weeks: { key: "sl.weeks", count: weeksOut } } }), effects: {} },
                            { id: "play_through", ...choiceText({ key: "ev.knock.play" }), effects: { playThrough: { escalateChance: WORKLOAD_TUNING.KNOCK_ESCALATE, form: WORKLOAD_TUNING.KNOCK_FORM } } },
                        ],
                    })
                } else if (injuredTeam?.id === save.playerTeamId) save.eventsLog.unshift({
                    id: `injury_${player.id}_${save.currentWeek}`,
                    type: EventType.INJURY,
                    week: save.currentWeek,
                    acknowledged: false,
                    data: {
                        playerId: player.id,
                        weeksOut,
                        healthLoss,
                        severity: severity,
                        ...titled({ key: "ev.injury.t", params: { name: player.nickname } }),
                        ...messaged({ key: "ev.injury.m", params: { name: player.nickname, injury: storedRef(injuryName), severity: { key: `nw.sev.${severity}` }, weeks: { key: "sl.weeks", count: weeksOut } } }),
                    },
                })

                if (save.newsFeed) {
                    const playerTeam = injuredTeam
                    save.newsFeed.unshift({
                        id: `news_inj_${save.currentWeek}_${player.id}`,
                        ...newsText(
                            { key: "nw.injury.t", params: { name: player.nickname, injury: { key: STORED_REF, params: { text: injuryName } } } },
                            { key: "nw.injury.c", params: { name: player.nickname, injury: { key: STORED_REF, params: { text: injuryName } }, severity: { key: `nw.sev.${severity}` }, weeks: { key: "sl.weeks", count: weeksOut } } },
                        ),
                        category: "INJURY",
                        playerId: player.id,
                        teamId: playerTeam?.id,
                        week: save.currentWeek,
                        engagement: { likes: rng.int(10, 409), views: rng.int(100, 4099) }
                    })
                    if (save.newsFeed.length > 50) save.newsFeed.pop()
                }
            }
        })

        return injuries
    }

    static processRetirements(save: GameSave, rng: SeededRNG): { retired: string[]; legends: string[] } {
        if (save.currentWeek % 52 !== 0) return { retired: [], legends: [] }

        const retired: string[] = []
        const legends: string[] = []

        // Build contract map for O(1) lookups inside retirement logic
        const contractMap = new Map<string, typeof save.contracts[0]>()
        save.contracts.forEach(c => contractMap.set(c.playerId, c))

        const retirePlayer = (player: PlayerSaveData) => {
            player.isRetired = true
            player.retirementWeek = save.currentWeek
            retired.push(player.id)

            // A retiree can't keep occupying academy slots.
            if (save.academyPlayers?.length) {
                save.academyPlayers = save.academyPlayers.filter(ap => ap.playerId !== player.id)
            }
            if (save.academyRoster) {
                for (const role of Object.keys(save.academyRoster)) {
                    if (save.academyRoster[role] === player.id) save.academyRoster[role] = null
                }
            }

            // Auto-terminate contract and remove from roster
            const contract = contractMap.get(player.id)
            const lastTeamId = contract?.teamId
            if (contract) {
                const team = save.teams.find(t => t.id === contract.teamId)
                if (team) {
                    team.rosterIds = team.rosterIds.filter(id => id !== player.id)
                    if (team.activeRoleTraining) {
                        team.activeRoleTraining = team.activeRoleTraining.filter(t => t.playerId !== player.id)
                        team.trainingSlotsUsed = Math.max(0, (team.trainingSlotsUsed || 0) - 1)
                    }
                }
                save.contracts = save.contracts.filter(c => c.playerId !== player.id)
            }

            // Calculate achievements and legendary status
            // (HALL_OF_FAME_TUNING: a few inductions per season, not every long career.)
            // A legend (granted at 38, or a starting legend) is inducted when
            // he finally retires even if his recorded career falls short.
            const achievements = hallOfFameAchievements(player)
            const isLegendary = player.isLegendary || qualifiesForHallOfFame(player)

            if (isLegendary) {
                player.isLegendary = true
                player.legendaryAchievements = achievements.length ? achievements : (player.legendaryAchievements ?? [])
                legends.push(player.id)

                // Write-through to hallOfFame so legends appear in HoF display
                // (the one induction path, Phase 5.1).
                inductIntoHallOfFame(save, player, save.currentWeek, lastTeamId)
            }

            // Inbox entry only for the manager's own players; other retirements
            // (including Hall of Fame inductions, ~50 a season by season 10)
            // stay in the news feed and Hall of Fame. World-wide inbox items
            // put 50-65 retirements in the inbox every season end.
            if (lastTeamId === save.playerTeamId) save.eventsLog.push({
                id: `retirement_${player.id}_${save.currentWeek}`,
                type: EventType.RETIREMENT,
                week: save.currentWeek,
                data: {
                    playerId: player.id,
                    playerName: player.nickname,
                    isLegendary: player.isLegendary,
                    achievements: player.legendaryAchievements,
                    ...messaged({ key: player.isLegendary ? "ev.retiredHof" : "ev.retired", params: { name: player.nickname } }),
                },
                acknowledged: false,
            })

            // News feed announcement
            if (save.newsFeed) {
                save.newsFeed.unshift({
                    id: `news_retirement_${player.id}_${save.currentWeek}`,
                    ...(player.isLegendary
                        ? newsText(
                            { key: "nw.retireHof.t", params: { name: player.nickname } },
                            { key: "nw.retireHof.c", params: { name: player.nickname, achievements: achievementList(player.legendaryAchievements ?? []) } },
                        )
                        : newsText(
                            { key: "nw.retire.t", params: { name: player.nickname } },
                            { key: "nw.retire.c", params: { name: player.nickname, age: player.age } },
                        )),
                    category: "RETIREMENT",
                    playerId: player.id,
                    teamId: lastTeamId,
                    week: save.currentWeek,
                    engagement: { likes: rng.int(500, 10000), views: rng.int(5000, 50000) }
                })
                if (save.newsFeed.length > 50) save.newsFeed.pop()
            }
        }

        // Check legendary eligibility without retiring — legends never retire
        const checkLegendaryEligibility = (player: PlayerSaveData): boolean => qualifiesForHallOfFame(player)

        save.players.forEach(player => {
            if (player.isRetired) return
            // C10: the pro decides when to stop (engine/pro-career.ts).
            if (player.id === save.proCareer?.playerId) return

            // Legends keep playing past 38, up to LEGEND_RETIREMENT_AGE.
            if (player.isLegendary) {
                if (player.age >= LEGEND_RETIREMENT_AGE) retirePlayer(player)
                return
            }

            // At age 38+, check if player qualifies as legendary
            if (player.age >= 38) {
                if (checkLegendaryEligibility(player)) {
                    // Grant legendary status — they keep playing
                    player.isLegendary = true
                    const achievements = hallOfFameAchievements(player)
                    player.legendaryAchievements = achievements
                    legends.push(player.id)
                    const legendTeamId = contractMap.get(player.id)?.teamId
                    // Into the Hall of Fame now, as the news says; the entry
                    // is refreshed when he retires.
                    inductIntoHallOfFame(save, player, save.currentWeek, legendTeamId)

                    // Announce legendary status (inbox only for the manager's
                    // own players, like retirements; everyone else: news feed).
                    if (legendTeamId === save.playerTeamId) save.eventsLog.push({
                        id: `legend_${player.id}_${save.currentWeek}`,
                        type: EventType.RETIREMENT,
                        week: save.currentWeek,
                        data: {
                            playerId: player.id,
                            playerName: player.nickname,
                            isLegendary: true,
                            achievements: player.legendaryAchievements,
                            ...messaged({ key: "ev.legend", params: { name: player.nickname } }),
                        },
                        acknowledged: false,
                    })

                    if (save.newsFeed) {
                        save.newsFeed.unshift({
                            id: `news_legend_${player.id}_${save.currentWeek}`,
                            ...newsText(
                                { key: "nw.legend.t", params: { name: player.nickname } },
                                { key: "nw.legend.c", params: { name: player.nickname, age: player.age, achievements: achievementList(achievements) } },
                            ),
                            category: "RETIREMENT",
                            playerId: player.id,
                            teamId: legendTeamId,
                            week: save.currentWeek,
                            engagement: { likes: rng.int(5000, 50000), views: rng.int(50000, 500000) }
                        })
                        if (save.newsFeed.length > 50) save.newsFeed.pop()
                    }
                    return
                }

                // Non-legendary: forced retirement at 38
                retirePlayer(player)
                return
            }

            // Probabilistic retirement from age 32+
            if (player.age >= 32) {
                if (rng.bool(retirementChance(player, save.currentWeek))) {
                    retirePlayer(player)
                }
            }
        })

        return { retired, legends }
    }

    /**
     * Mid-season surprise retirements for old, declining AI players.
     * Runs every 4 weeks. Only affects non-player-team players aged 34+
     * with low skill and form. 2% chance per eligible player per check.
     */
    static processMidSeasonRetirements(
        save: GameSave,
        playerTeamId: string,
        rng: SeededRNG
    ): { retired: string[]; legends: string[] } {
        if (save.currentWeek % 4 !== 0) return { retired: [], legends: [] }

        const playerTeam = save.teams.find(t => t.id === playerTeamId)
        const candidates = save.players.filter(p =>
            !p.isRetired && !p.isLegendary &&
            p.age >= 34 && (p.skill ?? 50) < 50 && (p.form ?? 50) < 40 &&
            !playerTeam?.rosterIds.includes(p.id)
        )

        const retired: string[] = []
        const legends: string[] = []

        // Build contract map for O(1) lookups
        const midContractMap = new Map<string, typeof save.contracts[0]>()
        save.contracts.forEach(c => midContractMap.set(c.playerId, c))

        for (const player of candidates) {
            if (rng.next() >= 0.02) continue // 2% chance

            // Retire the player
            player.isRetired = true
            player.retirementWeek = save.currentWeek
            retired.push(player.id)

            // Remove from roster/contracts
            const contract = midContractMap.get(player.id)
            const lastTeamId = contract?.teamId
            if (contract) {
                const team = save.teams.find(t => t.id === contract.teamId)
                if (team) {
                    team.rosterIds = team.rosterIds.filter(id => id !== player.id)
                }
                save.contracts = save.contracts.filter(c => c.playerId !== player.id)
            }

            // Same Hall of Fame judgement as a season-end retirement.
            if (qualifiesForHallOfFame(player)) {
                player.isLegendary = true
                player.legendaryAchievements = hallOfFameAchievements(player)
                legends.push(player.id)
                inductIntoHallOfFame(save, player, save.currentWeek, lastTeamId)
            }

            // Never the manager's player (excluded above): news feed only,
            // not an inbox item.
            if (lastTeamId === save.playerTeamId) save.eventsLog.push({
                id: `midseason_retirement_${player.id}_${save.currentWeek}`,
                type: EventType.RETIREMENT,
                week: save.currentWeek,
                data: {
                    playerId: player.id,
                    playerName: player.nickname,
                    isLegendary: false,
                    ...messaged({ key: "nw.midRetire.c", params: { name: player.nickname, age: player.age } }),
                },
                acknowledged: false,
            })

            if (save.newsFeed) {
                save.newsFeed.unshift({
                    id: `news_midretire_${player.id}_${save.currentWeek}`,
                    ...newsText(
                        { key: "nw.midRetire.t", params: { name: player.nickname } },
                        { key: "nw.midRetire.c", params: { name: player.nickname, age: player.age } },
                    ),
                    category: "RETIREMENT",
                    playerId: player.id,
                    teamId: lastTeamId,
                    week: save.currentWeek,
                    engagement: { likes: rng.int(200, 5000), views: rng.int(2000, 20000) }
                })
                if (save.newsFeed.length > 50) save.newsFeed.pop()
            }
        }

        return { retired, legends }
    }
}

/** Hall of Fame achievements as a list in the active language (each one a stored English line). */
function achievementList(items: string[]): TextRef {
    return { key: LIST_REF, params: Object.fromEntries(items.map((text, i) => [i, { key: STORED_REF, params: { text } }])) }
}

const storedRef = (text: string): TextRef => ({ key: STORED_REF, params: { text } })
/** `title` in English plus `titleRef`, which the inbox shows in the active language. */
const titled = (ref: TextRef): { title: string; titleRef: TextRef } => ({ title: tRefEn(ref), titleRef: ref })
/** `message` in English plus `messageRef`. */
const messaged = (ref: TextRef): { message: string; messageRef: TextRef } => ({ message: tRefEn(ref), messageRef: ref })
/** A choice's English text and its translation key. */
const choiceText = (ref: TextRef): { text: string; ref: TextRef } => ({ text: tRefEn(ref), ref })
