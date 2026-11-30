/**
 * Save System Types
 * Phase 5: Fail-safe save structure with versioning
 * 
 * GOALS:
 * - No corruption, no duplication, no undefined state
 * - Atomic week tick with rollback capability
 * - Migration support for older saves
 */

import {
    MatchResult,
    Injury,
} from "@/types"
import {
    AcademyPlayer,
    AcademyMatchResult,
    AcademyWeeklyReport,
    AcademyScoutingMission
} from "@/types/academy"
import { logger } from "@/lib/logger"

// ===== VERSION CONSTANTS =====

/**
 * Current save version - increment when schema changes
 */
export const CURRENT_SAVE_VERSION = 12

/**
 * Minimum supported save version for migration
 */
export const MIN_SUPPORTED_VERSION = 1

// ===== SAVE STRUCTURE =====

/**
 * Complete game save data structure
 * All fields required - no partial saves allowed
 */
export interface GameSave {
    /**
     * C9: the sandbox editor was turned on for this save (engine/sandbox.ts).
     * Permanent: achievements, Steam stats and leaderboards stay off for it.
     */
    sandbox?: import("./sandbox").SandboxState
    /** C10: a pro career, playing as one player (engine/pro-career.ts). */
    proCareer?: import("./pro-career").ProCareerState
    /** C6: this season's map pool (engine/season/map-rotation.ts); absent = all seven maps. */
    mapRotation?: import("./season/map-rotation").MapRotation
    selectedWeeklyActivity?: import('@/types/activities').WeeklyActivityType | null
  firstSession?: import('@/lib/first-session').FirstSessionState
    customTactics?: import("@/types").CustomTactics
    watchlistedPlayerIds?: string[]
    /** G8: saved transfer-market searches with weekly alerts (engine/market-search.ts). */
    savedSearches?: SavedMarketSearch[]
    /** G6: chores delegated to staff (engine/delegation.ts). */
    delegation?: import("./delegation").DelegationSettings
    /** G14: this career started in a randomised world. */
    randomWorld?: boolean
    /** G7: the Draft Cup run this save plays (absent on a normal career). */
    draftCup?: import("./draft-cup").DraftCupState
    /** G2: per-season map, side, buy and plan tallies (engine/map-record.ts). */
    mapRecords?: import("./map-record").MapRecordState
    activeMatchId?: string | null
    activeMatchState?: import("@/types").ActiveMatchState | null
    physicalMatchPreview?: import("./spatial/career-round-journal").PhysicalCareerJournal | null
    // === METADATA ===
    saveVersion: number
    saveId: string
    saveName: string
    createdAt: string // ISO date
    updatedAt: string // ISO date
    integrityHash?: string // Tamper/corruption detection
    /** Integrity hashes of earlier saves of this career, newest first (lets a load tell a stale copy from a diverged one). */
    ancestorHashes?: string[]

    // === GAME STATE ===
    currentWeek: number
    currentDay: number // 0-6
    timeMode: "WEEKLY" | "HYBRID_DAILY"
    gameStartDate: string // ISO date - week 1 corresponds to this date

    // === GAME OVER STATE ===
    gameOverReason?: string // "BANKRUPTCY" if team dissolved
    gameOverWeek?: number   // Week when game ended

    // === WEEKLY REPORT (Phase 4.1) ===
    /** Last four weekly reports (changes with causes) + this week's baseline. Compact, bounded. */
    weekReports?: import("@/lib/week-report").WeekReportsState | null
    /** Continue's stop keys already shown (injury, contract, board, …), so a reload does not stop on them again (HOME-24). At most 200. */
    advanceSeenKeys?: string[]

    // === SESSION TRACKING ===
    lastPlayedAt?: string // ISO date of last save for offline recovery

    // === MANAGER CAREER ===
    playerTeamId: string
    managerDetails: ManagerDetails
    difficulty?: "easy" | "normal" | "hard" | "legendary"
    /** Club goals completed so far (absent in older saves and until the first check). */
    clubGoals?: import("./club-goals").ClubGoalsState

    // === ENTITIES ===
    teams: TeamSaveData[]
    players: PlayerSaveData[]
    contracts: ContractSaveData[]
    tournaments: TournamentSaveData[]

    // === MATCH DATA ===
    staff: StaffSaveData[]
    scheduledMatches: MatchSaveData[]
    completedMatches: CompletedMatchSaveData[]
    scheduledActivities: ActivitySaveData[]

    // Phase 60: Staff Market Dynamics
    marketStaff: StaffSaveData[]
    nextMarketRefreshWeek?: number
    /** SQUAD-16: week the free staff-market refresh was last used (absent in older saves: free). */
    staffMarketRefreshWeek?: number

    // === FINANCE ===
    financeLedger: FinanceLedgerEntry[]

    // === SPONSORSHIP OFFERS ===
    sponsorOffers?: SponsorSaveData[]
    declinedSponsorOfferIds?: string[]

    // Phase 23: Hall of Fame
    hallOfFame: HallOfFameEntry[]

    // === EVENTS ===
    eventsLog: GameEventSaveData[]
    newsFeed: NewsFeedItem[] // Phase 21: News Feed Item
    acknowledgedEventIds: string[]

    // === RNG STATE ===
    lastRngSeed: number

    // Highest week number whose tick fully committed via the final
    // end-of-tick saveGame(). Written atomically inside that save, so an
    // incomplete WeekTickState with weekNumber <= this value proves the
    // crash happened AFTER commit (between saveGame and completeWeekTick)
    // and the tick must NOT be re-run. Optional: absent on older saves,
    // which resume with the pre-commit re-run path as before.
    lastCommittedWeekTick?: number

    // === PHASE 23: HALL OF FAME ===
    legendaryPlayers: PlayerSaveData[]

    // === TRANSACTION STATE ===
    weekTickState: WeekTickState | null

    // === PHASE 9: SCOUTING SYSTEM ===
    scoutedPlayers: ScoutedPlayerEntry[] // Players fully scouted
    activeScoutingMission?: ScoutingMissionData // Current scouting in progress

    // === PHASE 20: TOURNAMENT SYSTEM ===
    circuitPoints: CircuitPointsEntry[]
    tournamentQualifications: QualificationStatus[]

    // === TRANSFER HISTORY SYSTEM ===
    transferHistory: TransferRecord[]

    // === LIVE MATCH ===
    /** The live match's auto-tactics switch (the decision card confirms the engine's call). Absent = off. */
    autoTactics?: boolean

    // === UI CELEBRATIONS ===
    pendingCelebration?: CelebrationData | null
    // (pendingSeasonRecap, older saves: replaced by the season-review moment, Phase 5.4b; ignored on load.)
    pendingLegendPick?: LegendPickData | null // Major win legend selection
    signedLegendIds?: string[] // Track signed legends to prevent duplicates
    activelyPlayingLegendIds?: string[] // Legend IDs whose active counterparts are still in game

    // === MOMENTS (Phase 5.4a) ===
    /** Full-screen moments waiting to be shown, oldest first (engine/moments.ts). */
    momentQueue?: import("./moments").Moment[]
    /** Keys of moments already delivered (shown, intro played, legend offered); bounded. */
    seenMomentKeys?: string[]

    // === PHASE 70: YOUTH ACADEMY ===
    academyPlayers: AcademyPlayer[]
    academyMatchHistory: AcademyMatchResult[]
    academyRoster: Record<string, string | null>
    academyTrainingSchedule: Record<number, string | null>
    academyWeeklyReports: AcademyWeeklyReport[]
    academyScoutingMissions: AcademyScoutingMission[]
    academyPendingProspects: string[]

    // === REGIONAL LEAGUE (Phase 4.4) ===
    league?: LeagueState

    // === CROSS-SEASON CAREER STATISTICS ===
    careerStats?: CareerStats

    // === RECORDS, SEASON HONOURS (Phase 5.1) ===
    recordBook?: import("./records-types").RecordBook

    // === STORYLINES (Phase 5.3): active arcs and recent resolved ones ===
    storylines?: import("./storylines/types").StoryArc[]

    // === BOARD EXPECTATIONS & CONFIDENCE ===
    boardState?: BoardState

    // === SOCIAL FEED (persisted timeline) ===
    socialFeed?: SocialPost[]
}

/** A single post in the persisted social timeline. `week` is when it was
 *  posted (drives cross-week aging); `timestamp` is an intra-week hint. */
export interface SocialPost {
    id: string
    week: number
    teamId?: string
    authoredByPlayer?: boolean
    user: {
        name: string
        handle: string
        avatar: string
        isVerified?: boolean
    }
    content: string
    /** The post as a translation key (shown in the active language); `content` keeps the English. */
    contentRef?: import("@/lib/i18n").TextRef
    timestamp: string
    likes: number
    retweets: number
    replies: number
    /** Impressions; older posts derive them from likes (lib/social-reach.ts viewsOf). */
    views?: number
    image?: string
    /** Who posted, for the avatar and profile line. Older posts fall back to `teamId` / initials. */
    author?: {
        kind: "team" | "player" | "coach" | "caster" | "fan"
        /** Team id for `team`, player id for `player`. */
        id?: string
        /** The account's following when it posted. */
        followers?: number
    }
    /** How the post reads, for its reply thread. */
    tone?: "win" | "loss" | "neutral"
}

/** A board's standing expectation tier, derived from club stature. */
export type BoardExpectationTier = "SURVIVE" | "COMPETE" | "CONTEND" | "WIN"

/** Persisted board-confidence state (see engine/board-expectations.ts). */
export interface BoardState {
    rankTarget?: number

    teamId: string
    confidence: number // 0-100
    seasonExpectation: BoardExpectationTier
    expectationSetSeason: number
    lastReviewedSeason: number
    onNotice: boolean
    /** Week of the last quarterly mid-season pulse (idempotency guard; legacy). */
    lastPulseWeek?: number

    // --- Phase 4.4: objectives that matter ---
    /** This season's objectives (league finish, world ranking, budget discipline). */
    objectives?: BoardObjective[]
    /** Season the objectives were set for. */
    objectivesSeason?: number
    /** 0 = none, 1 = warned, 2 = final warning (on notice). Resets when confidence recovers. */
    warnings?: number
    /** Week of the last weekly confidence update (idempotency guard). */
    lastWeeklyUpdateWeek?: number
    /** Recent confidence moves with their causes, newest first (bounded). */
    history?: BoardMove[]
    /** Most recent formal review (mid-season or season end). */
    lastReview?: BoardReviewRecord
    /** Club cash when the objectives were set (budget-discipline baseline). */
    seasonStartCash?: number
}

/** A board objective for the current season. */
export interface BoardObjective {
    id: "league" | "ranking" | "finance" | "trophies"
    label: string
    /** league: max table position; ranking: max world ranking; finance: min cash at season end; trophies: titles this season. */
    target: number
    /** Live progress in the same unit as target (table position, world ranking, cash). */
    current?: number
    status?: "ON_TRACK" | "AT_RISK" | "MET" | "MISSED"
    /** league objectives: the division they refer to. */
    divisionId?: string
}

/** One weekly (or review) movement of board confidence. */
export interface BoardMove {
    week: number
    delta: number
    cause: string
}

export interface BoardReviewRecord {
    week: number
    kind: "MID_SEASON" | "SEASON"
    delta: number
    confidence: number
    summary: string
}

// ===== REGIONAL LEAGUE (Phase 4.4) =====

export type LeagueRegion = "EUROPE" | "CIS" | "AMERICAS" | "ASIA_PACIFIC"

/** One league fixture. `id` is also the scheduled/completed match id. */
export interface LeagueFixture {
    id: string
    home: string
    away: string
    round: number
    week: number
    result?: {
        winnerId: string
        homeMaps: number
        awayMaps: number
        homeRounds: number
        awayRounds: number
        forfeit?: boolean
    }
}

export interface LeagueStanding {
    teamId: string
    played: number
    wins: number
    losses: number
    points: number
    mapDiff: number
    roundDiff: number
}

export interface LeagueDivision {
    id: string
    region: LeagueRegion
    /** 1 = top division of the region. */
    level: number
    name: string
    /** SINGLE round robin for divisions of busy international clubs, DOUBLE otherwise. */
    format: "SINGLE" | "DOUBLE"
    teamIds: string[]
    fixtures: LeagueFixture[]
    /** Sorted table (points, head-to-head, map and round difference). */
    standings: LeagueStanding[]
    completed?: boolean
    championId?: string
    promoted?: string[]
    relegated?: string[]
}

export interface LeagueSplit {
    id: string
    season: number
    split: 1 | 2
    firstWeek: number
    lastWeek: number
    divisions: LeagueDivision[]
    completed?: boolean
}

/** Compact record of a finished split (tables only). */
export interface LeagueSplitSummary {
    id: string
    season: number
    split: 1 | 2
    divisions: Array<{
        id: string
        name: string
        region: LeagueRegion
        level: number
        /** Final order: [teamId, points, wins, losses]. */
        table: Array<[string, number, number, number]>
        championId?: string
        promoted?: string[]
        relegated?: string[]
    }>
}

export interface LeagueState {
    version: 1
    current?: LeagueSplit
    /** Newest last; bounded (LEAGUE_TUNING.HISTORY_SPLITS). */
    history: LeagueSplitSummary[]
}

/**
 * Cross-season career statistics
 * Computed incrementally at season boundaries (every 52 weeks)
 */
export interface CareerStats {
    // Per-season summaries (appended each season end)
    seasons: SeasonSummary[]

    // Aggregate career totals for the player's managed team
    totalSeasons: number
    totalMatches: number
    totalWins: number
    totalLosses: number
    totalTournamentWins: number
    totalPrizeMoney: number
    peakWorldRanking: number
    peakElo: number

    // Manager career progression
    teamsManaged: string[] // team IDs
    lastUpdatedWeek: number
}

export interface SeasonSummary {
    prizeMoney?: number

    seasonNumber: number
    startWeek: number
    endWeek: number
    teamId: string
    teamName: string

    // Performance
    matches: number
    wins: number
    losses: number
    winRate: number

    // Achievements
    trophiesWon: { tournamentId: string; tournamentName: string; tier: string }[]
    finalWorldRanking: number
    finalElo: number
    leagueTier: string

    // Financial
    totalIncome: number
    totalExpenses: number
    endBudget: number

    // Roster
    rosterSize: number
    mvpPlayerId?: string // Best avg rating player that season
    mvpPlayerName?: string
}

export interface CelebrationData {
    tournamentId: string
    tournamentName: string
    tier: string
    prize: number
    repGain: number
    fanGain: number
    week: number
    logoPath?: string
    trophyPath?: string
}

export interface LegendPickData {
    tournamentName: string
    candidates: string[] // 3 legend player IDs
    week: number
}

/**
 * Transfer Record - tracks all player movements
 */
export interface TransferRecord {
    id: string
    playerId: string
    playerName: string
    fromTeamId: string | null // null = free agent
    fromTeamName: string | null
    toTeamId: string | null
    toTeamName: string | null
    fee: number // 0 for free agent signings
    week: number
    type: "SIGNING" | "TRANSFER" | "RELEASE" | "RETIREMENT"
}

/**
 * Phase 20: Circuit Points Entry
 */
export interface CircuitPointsEntry {
    teamId: string
    points: number
    results: Array<{
        tournamentId: string
        tournamentName: string
        placement: number
        points: number
        week: number
    }>
}

/**
 * Phase 20: Tournament Qualification Record
 */
export interface QualificationStatus {
    tournamentId: string
    seriesId?: string
    instanceId?: string
    seasonNumber?: number
    sourceInstanceId?: string
    stageId?: string
    teamId: string
    status: "QUALIFIED" | "REGISTERED" | "PENDING" | "INVITED" | "ELIMINATED"
    qualifiedVia?: string
    qualifierPosition?: number
}

/**
 * Phase 21: News Feed Item
 */
export interface NewsFeedItem {
    id: string
    /** In English (kept for older readers); `titleRef` / `contentRef`, when set, show it in the active language. */
    title: string
    content: string
    titleRef?: import("@/lib/i18n").TextRef
    contentRef?: import("@/lib/i18n").TextRef
    week: number
    category: "MATCH" | "TRANSFER" | "TOURNAMENT" | "ACHIEVEMENT" | "LEVEL_UP" | "INJURY" | "FINANCE" | "FACILITY" | "STAFF" | "RETIREMENT"
    imageUrl?: string
    teamId?: string
    playerId?: string
    /** The match this item reports on (so a result is reported once). */
    matchId?: string
    /** Day of the week it happened on (0-6), when known; the feed dates it by this day. */
    day?: number
    link?: string
    engagement?: {
        likes: number
        views: number
    }
}

/**
 * Phase 9: Scouting mission in progress
 */
export interface ScoutingMissionData {
    playerId: string
    startWeek: number
    completionWeek: number
    scoutId: string // Staff member doing the scouting
}

/**
 * Phase 9: Scouted player record
 */
export interface ScoutedPlayerEntry {
    playerId: string
    scoutedWeek: number
    scoutLevel: "BASIC" | "ADVANCED" | "EXPERT" | "ELITE"
}

/**
 * Simplified team data for save (IDs only, no nested objects)
 */
export interface TeamSaveData {
    managementState?: import("./club-management").ClubManagementState
    /** Phase 5.2: captain, mentors, transfer-request weeks. */
    dressingRoom?: DressingRoomState

    id: string
    name: string
    shortName?: string // Team tag (2-5 chars)
    tier: string
    region?: string
    rosterIds: string[]
    staffIds: string[]
    reputation: number
    fanbase: number
    chemistry: number
    lastRosterChangeWeek?: number // Week when roster last changed (for chemistry growth)
    /** Owner decision B6 (SQUAD-67): week a morale drill last ran (one a week). Optional: older saves have none. */
    moraleDrillWeek?: number
    facilitiesLevel: number

    // Phase 55: Training Limits
    trainingSlotsUsed: number
    maxTrainingSlots: number
    budget: number
    elo: number // Phase 19: World Ranking
    leagueTier: string // Phase 19: S_TIER, A_TIER, etc.
    // Snapshot of the tier the team started the career in. Used by the
    // ZERO_TO_HERO achievement (start at C_TIER → climb to S_TIER). Set
    // exactly once at newGame time for the playerTeam; never mutated by
    // promotion/relegation. Optional because legacy saves predate it.
    startingLeagueTier?: string
    worldRanking?: number // Phase 19: Calculated 1-30 rank
    peakWorldRanking?: number // Career-best (lowest) world ranking ever held — only improves (C8)
    /** Elo at the last world-ranking refresh; splits the next rank change into own and other results (Phase 4.8). */
    rankedElo?: number
    /** Rated results so far, tracked only for new clubs (provisional K while under RANKING_TUNING.PROVISIONAL_MATCHES). */
    ratedMatches?: number
    // Phase 17: Tactical Mastery
    synergyMatrix?: Record<string, number> // key: "id1_id2", value: 0-100

    // === PHASE 8: ECONOMIC ENGINE ===
    financialState?: "STABLE" | "TIGHT" | "RISK" | "CRISIS" | "INSOLVENT"
    runwayWeeks?: number // Cash / Net Burn
    weeklyNet?: number // Last week's net cashflow
    /** Durable receipt; survives ledger compaction and prevents recurring costs/consequences being replayed. */
    financeSettlement?: { week: number; income: number; expenses: number }
    weeklyActivityWeek?: number // One weekly focus reward/cost per team and week, including after reload.
    consecutiveInsolventWeeks?: number // Tracks insolvency duration for game-over trigger
    _prevFinancialState?: "STABLE" | "TIGHT" | "RISK" | "CRISIS" | "INSOLVENT" // Tracks previous state for change detection
    /** Regional league division the club plays in this split (Phase 4.4). Drives the league central payment. */
    leagueDivisionId?: string
    /** 1 = top division of its region. */
    leagueDivisionLevel?: number
    /** AI clubs only: times the club went into administration (8 insolvent weeks, the managed club's bankruptcy rule). */
    administrations?: number
    /** AI clubs only (Phase 4.6): week the club last swapped an overpaid starter for a cheaper free agent. */
    aiWageSwapWeek?: number
    /** AI clubs only (Phase 4.6): week of the last administration. */
    lastAdministrationWeek?: number

    // === PHASE 18: THE EMPIRE ===
    facilities?: FacilitySaveData[]
    sponsors?: SponsorSaveData[]
    /** Sponsor name → earliest week it can be re-signed (anti re-cycling). */
    sponsorCooldowns?: Record<string, number>
    merchHype?: number // 0-100 multiplier for merchandise revenue

    // === NEW: Fan Base & Merch System ===
    followers?: number // Total followers across social platforms
    description?: string // Team bio/description
    merchStoreLevel?: number // Level 1-5 store upgrade
    activeMerchItems?: string[] // List of item types being sold (jersey, hoodie, etc)

    // === PHASE 20: TACTICAL PERFECTION ===
    playstyle?: "balanced" | "aggressive" | "structured" | "default"
    playbook?: import("@/engine/match/playbook").Playbook // G1: named calls per map, side and buy
    /** R3: this club's anti-strat habits: the season drawn for and what it changed after being countered. */
    habits?: import("@/engine/match/habits").TeamHabitState
    tacticalPrep?: number // 0-100 bonus from VOD reviews
    prepPenalty?: number // transient quick-sim differential (B4); set only on a sim copy, never persisted
    economyStyle?: "standard" | "force" | "eco" // Phase 60: Economy aggressiveness
    targetPlayerId?: string // Phase 60: Antistratting - targeted enemy player
    lastStrategyChangeWeek?: number // Week of last AI strategy adaptation (cooldown enforcement)

    // === PHASE 21: CAREER NARRATIVE ===
    youthAcademyIds?: string[] // IDs of prospects in the academy
    trophies?: { tournamentId: string; tournamentName: string; week: number; mvpId?: string; trophyPath?: string; tier?: string }[]
    logoPath?: string
    branding?: import("@/data/snapshot-types").TeamBranding
    recentForm?: ("W" | "L" | "D")[] // Phase 1: Recent Form Display

    // === PHASE 11: LONG-TERM MEMORY ===
    // === PHASE 11: LONG-TERM MEMORY ===
    rivalries?: RivalryData[] // Teams faced often, tracks win/loss history

    // === PHASE 10: ROLE & SYNERGY ===
    activeRoleTraining?: RoleTrainingSession[]

    // === EQUIPMENT SHOP ===
    equipment?: EquipmentItem[] // Purchased equipment items

    // === PHASE 70: YOUTH ACADEMY ===
    academyFacility?: AcademyFacilitySaveData

    // === PHASE 90: BUILD YOUR OWN TEAM ===
    customTeam?: boolean // Flag for user-created teams
    customTeamData?: {
        difficulty: string // 'story' | 'normal' | 'hard' | 'impossible'
        /** Emblem seed (START-12); older created clubs fall back to their id. */
        emblemSeed?: string
        logoIndex: number
        primaryColor: string
        secondaryColor: string
        logoData?: string
    }
    /** Difficulty's recurring-income multiplier. Older saves also carry unused fansMultiplier/tournamentPrizeMultiplier (MODES-18). */
    difficultySettings?: {
        incomeMultiplier: number
    }
}

/**
 * Equipment Item for stat bonuses
 */
export interface EquipmentItem {
    id: string
    type: "MOUSE" | "KEYBOARD" | "MONITOR" | "HEADSET" | "CHAIR" | "PC"
    tier: 1 | 2 | 3 // 1=Standard, 2=Pro, 3=Elite
    name: string
    bonus: { stat: string; value: number }
    weeklyCost: number
    purchasedWeek: number
}

/**
 * Phase 70: Academy Facility for save
 */
export interface AcademyFacilitySaveData {
    level: number // 0=not built, 1-5
    builtWeek?: number
    lastUpgradeWeek?: number
}

/**
 * Phase 10: Role Training Session
 */
export interface RoleTrainingSession {
    playerId: string
    targetRole: string // using string to avoid import issues, but conceptually "Role"
    weeksCompleted: number
    totalWeeks: number
    weeklyCost: number
    startWeek: number
    pausedNotified?: boolean
    injuryPaused?: boolean
}

/**
 * Phase 11: Rivalry tracking between teams
 */
export interface RivalryData {
    opponentTeamId: string
    matchesPlayed: number
    wins: number
    losses: number
    lastPlayed: number // week number
    highStakesCount?: number // Accumulated count of playoff/final meetings
    intensity: "FRIENDLY" | "NEUTRAL" | "HEATED" | "FIERCE" // Based on frequency and stakes
    /**
     * The career rival picked at career start (engine/content/career-rival.ts):
     * a derby from the first meeting (intensity never below HEATED). Set on
     * both clubs' records. Absent on every other rivalry and in older saves.
     */
    career?: CareerRivalInfo
}

/** Why the two clubs are rivals (one line from a small pool), set once at career start. */
export interface CareerRivalInfo {
    /** Reason id: city, player, final, spat, sponsor, promotion. */
    reason: string
    /** The player named by the "player" reason (his name as it was then). */
    playerName?: string
    /** Week it was set. */
    since: number
}

export interface FacilitySaveData {
    id: string
    type: "TRAINING" | "RECOVERY" | "TACTICAL" | "FANZONE"
    level: number // 1-5
    description: string
    monthlyCost: number
}

export interface SponsorSaveData {
    id: string
    name: string
    tier: "STANDARD" | "PREMIUM" | "ELITE"
    weeklyPayout: number
    remainingWeeks: number
    signedWeek?: number
    followerCheckpoint?: number
    lastProcessedWeek?: number
    requirements: string
    goals?: {
        id: string
        description: string
        target: number
        current: number
        bonusPayout: number
        isCompleted: boolean
    }[]
    /** Per-week non-cash side-effects from the brand (AUDIT_UX_2026-06 B7) — the
     *  trade-off that makes signing a choice, not just "pick the biggest payout".
     *  Carried through signSponsor (spread) and applied weekly by the processor. */
    brandEffect?: {
        reputationPerWeek?: number
        moralePerWeek?: number
        followerGrowthPerWeek?: number
    }
}

/**
 * Complete player data for save
 */
export interface PlayerSaveData {
    id: string
    name: string
    nickname: string
    age: number
    nationality: string
    portraitPath: string
    role: string
    secondaryRole?: string
    tier: string
    /** `ref`: the description as a translation key (I18N-04); `description` keeps the English. */
    achievements?: { type: string, week: number, description: string, ref?: import("@/lib/i18n").TextRef }[]

    // Phase 55: Energy (0-100)
    energy: number
    maxEnergy: number

    // Stats (0-100)
    skill: number
    awp: number
    rifle: number
    pistol: number
    grenades: number
    creativity: number
    clutch: number
    tactic: number
    leader: number
    teamwork: number
    morale: number
    amicability: number
    productivity: number
    stressResistance: number
    loyalty: number
    reaction: number
    eyesight: number
    health: number
    strength: number
    endurance: number

    // Dynamic
    form: number
    fatigue: number
    potential: number

    // Career
    matchesPlayed: number
    /** Official rounds (Phase 5.1: incremented per official map; legends carry a pre-career total). */
    roundsPlayed: number
    /** Rounds-weighted average map rating over roundsPlayed (Phase 5.1). */
    avgRating: number
    headshots?: number
    clutchSuccessRate: number
    // Phase 17: Tactical Mastery
    perks?: string[] // e.g. ["clutch_king", "flash_god"]
    traits?: string[] // e.g. ["AGGRESSIVE", "PASSIVE", "CLUTCHER"]
    roleMastery?: Record<string, number> // e.g. { "AWPER": 85, "RIFLER": 40 }
    availableSkillPoints?: number
    /** C10: the role is the player's own choice; the role reconciler keeps it. */
    roleLocked?: boolean
    trainingFocus?: string // TrainingFocus enum key

    // Phase 6: Prestige System
    proHistory?: { year: number; rank: number }[]
    prestigeScore?: number

    // Phase 23: Legendary System
    isRetired?: boolean
    retirementWeek?: number
    /** Week this player was first seen without a club (free-agent market clock); absent while contracted. */
    freeAgentSinceWeek?: number
    isLegendary?: boolean
    legendaryAchievements?: string[]
    careerTeams?: string[]

    // Career totals for Hall of Fame
    /** Official-match kills/deaths (Phase 5.1: friendlies excluded). */
    totalKills?: number
    totalDeaths?: number
    totalHeadshots?: number
    /** Match MVP awards (highest rating on the winning side). */
    totalMVPs?: number
    /** Majors won on the roster (Phase 5.1: from real tournament results). */
    majorWins?: number

    // Phase 5.1: official-match record (engine/official-stats.ts)
    /** Official maps played in this career. */
    mapsPlayed?: number
    totalAssists?: number
    totalDamage?: number
    /** Titles won on a club's roster in this career. */
    careerTrophies?: number
    /** First season with an official map in this career. */
    debutSeason?: number
    seasonTally?: import("./records-types").PlayerSeasonTally
    /** Closed season lines, oldest first (capped). */
    seasonLines?: import("./records-types").PlayerSeasonLine[]
    honours?: import("./records-types").PlayerHonour[]
    bestMapRating?: import("./records-types").PersonalBest
    mostMapKills?: import("./records-types").PersonalBest

    // Phase 7: Transfer Market
    forSale?: boolean
    transferListingPrice?: number
    weeksOnTransferList?: number

    // Phase 60: Talent Tree
    level: number
    xp: number
    xpToNextLevel: number
    talentPoints: number
    unlockedTalentIds: string[]

    // Phase 65: Weapon Mastery - supports both simple XP (number) and detailed tracking (object)
    weaponMastery?: Record<string, number | { xp: number, level: number, kills: number }>

    // Transfer History: Player's career path
    careerHistory?: { teamId: string; teamName: string; joinedWeek: number; leftWeek?: number }[]

    // Phase 100: Player Injury System
    injury?: Injury
    /**
     * C5: a minor knock the manager chose to play through (engine/workload.ts).
     * At the next injury check it either clears or worsens into a moderate
     * injury with the stated chance.
     */
    knock?: { name: string; type: Injury["type"]; week: number; escalateChance: number }

    // Phase 70: Youth Academy
    isAcademyGraduate?: boolean
    enrolledWeek?: number

    // Phase 5.2: personality (archetype + dressing-room state). Every player
    // has one from save v9; optional so older records and fixtures type-check
    // (engine/personality.ts getArchetype derives it on the fly).
    personality?: PlayerPersonality

    // Phase 5.3: last official map ratings at the managed club (storylines, press).
    formWindow?: import("./storylines/types").FormWindow
}

/** Phase 5.2 archetypes (engine/personality.ts ARCHETYPE_INFO). */
export type PersonalityArchetype =
    | "PROFESSIONAL" | "AMBITIOUS" | "LOYAL" | "MERCENARY"
    | "HOTHEAD" | "LEADER" | "SHOWMAN" | "QUIET"

export type PromiseKind = "START" | "COMPETE"

/** A promise the manager made to a player (engine/personality.ts recordPromise). */
export interface PlayerPromise {
    kind: PromiseKind
    /** Club that made it; the promise lapses if he leaves. */
    teamId: string
    madeWeek: number
    deadlineWeek: number
    /** COMPETE: the club's world rank when made. */
    baselineRank?: number
    /** START: official matches in a row he has sat out (fit) since the promise. */
    benchedRun?: number
    /** START: official matches he has started since the promise (absent on older saves: kept at the deadline as before). */
    starts?: number
}

/** Official appearances at his current club (morale v2 playing time). */
export interface PlayerAppearances {
    teamId: string
    /** Official starts in a row. */
    starts: number
    /** Official matches in a row sat out while fit. */
    benched: number
    /** Started REGULAR_STARTS in a row at this club: expects to play. */
    regular: boolean
}

export interface PlayerPersonality {
    archetype: PersonalityArchetype
    apps?: PlayerAppearances
    /** Consecutive weeks below the unhappy morale line (managed club). */
    unhappyWeeks?: number
    /** Week of his last transfer request. */
    lastRequestWeek?: number
    promise?: PlayerPromise
    lastPromise?: { kind: PromiseKind; outcome: "KEPT" | "BROKEN"; week: number }
    /** Phase 5.3: season in which the manager persuaded him to play on (retirement chance × STORY_TUNING.PERSUADE_RETIREMENT_FACTOR). */
    persuadedSeason?: number
    /** One-to-one talks he remembers, oldest first (engine/player-talks.ts). */
    talks?: import("./player-talks").TalkMemory[]
}

/** Phase 5.2: the managed club's captain and mentors (AI clubs use the default captain). */
export interface DressingRoomState {
    /** Manager's pick; absent = highest leader stat on the roster. */
    captainId?: string
    mentorships?: Array<{ mentorId: string; menteeId: string; sinceWeek: number }>
    /** Weeks of this club's transfer requests (season cap). */
    requestWeeks?: number[]
}

/**
 * Contract data for save
 */
export interface ContractSaveData {
    playerId: string
    teamId: string
    salaryPerWeek: number
    startWeek: number
    endWeek: number
    buyout: number

    // Performance Bonuses
    matchWinBonus?: number
    mvpBonus?: number
    tournamentWinBonus?: number
    signOnBonus?: number

    // G13 clauses (engine/contract-clauses.ts)
    /** Fee at which another club may take the player without the owner's say (0 / absent = none). */
    releaseClause?: number
    /** MARKET-01 (2026-11-17): the tier agreed, which sets how likely the clause is paid (absent on older contracts). */
    releaseClauseTier?: "low" | "high"
    /** Paid for every official match played. */
    appearanceBonus?: number
    /** A share of the player's next transfer fee owed to a club that sold him. */
    sellOn?: { teamId: string; pct: number }
}

/**
 * Staff data for save
 */
export const STAFF_ROLES = ["coach", "analyst", "psychologist", "scout"] as const

export type StaffRarity = "Common" | "Rare" | "Epic" | "Legendary"

export interface StaffSaveData {
    id: string
    name: string
    role: "coach" | "analyst" | "psychologist" | "scout"
    level: number
    specialization: string
    salaryPerWeek: number
    teamId: string
    yearsRemaining: number

    // Phase 56: Dynamic Market
    portraitPath?: string
    description?: string
    nationality?: string
    stats?: Record<string, number> // Dynamic stats based on role

    // Phase 58: Advanced Market
    rarity?: StaffRarity
    salaryTier?: string

    // Phase 59: Contracts
    contractEndWeek?: number // Keeps track of when the contract expires (Week #)
    signingBonus?: number // For historical records
    /** Market entry only: the week a club let him go. Market refreshes keep him for RELEASED_STAFF_MARKET_WEEKS. */
    releasedWeek?: number

    // Phase 60: Talent Tree
    xp: number
    xpToNextLevel: number
    talentPoints: number
    unlockedTalentIds: string[]
}

/**
 * Tournament data for save
 */
export interface TournamentSaveData {
    id: string
    seriesId?: string
    instanceId?: string
    seasonNumber?: number
    name: string
    shortName: string
    tier: string
    region: string
    teamIds: string[]
    format: string
    entryPolicy?: {
        kind: "OPEN_QUALIFIER" | "CLOSED_QUALIFIER" | "DIRECT_INVITE" | "RANKING_INVITE" | "POINTS_INVITE" | "LEAGUE_SLOT"
        requiredRanking?: number
        requiredPoints?: number
        requiredLeagueTier?: "S_TIER" | "A_TIER" | "B_TIER"
    }
    currentStage: string
    standings: TournamentStandingSaveData[]
    prizePool: number
    startWeek: number
    duration: number
    endWeek: number
    groups?: TournamentGroupSaveData[]
    playoffBracket?: BracketMatchSaveData[]
    isCompleted?: boolean
    winnerId?: string
    rewardsGranted?: boolean
    logoPath?: string
    trophyPath?: string
    // Tournament MVP (calculated when tournament ends)
    mvpPlayerId?: string
    mvpRating?: number
    /** 24-club Major: the 8 clubs that join in Swiss stage 2 (set when the event starts). */
    swissInvites?: string[]
    /** 24-club Major: the final stage-1 Swiss table, kept once stage 2 starts. */
    swissStage1?: TournamentStandingSaveData[]
    /** 24-club Major: round number (in match ids) of the first stage-2 round. */
    swissStage2Round?: number
    /**
     * Final places and the prize each club was paid, stored when the rewards
     * are granted (COMP-02): the places of a Round-of-N block are ordered by
     * the Elo of that day, so a later recount could swap them. Older saves
     * have none; the event page recounts them.
     */
    finalPlacements?: { teamId: string; position: number; tiedFrom?: number; tiedThrough?: number; prize: number }[]
    /**
     * A one-week knockout drawn since COMP-05 (2026-11-29): each round plays
     * on its own days of the week (bracket-scheduling `knockoutRoundDays`),
     * so the final is on the Sunday of the event's week. Events drawn before
     * have none and finish on the old weekend-first days.
     */
    knockoutDays?: boolean
}

export interface TournamentGroupSaveData {
    id: string
    name: string
    teamIds: string[]
    matches: string[] // Match IDs
}

export interface BracketMatchSaveData {
    id: string
    tournamentId: string
    stage: string
    homeTeamId?: string
    awayTeamId?: string
    homeScore?: number
    awayScore?: number
    winnerId?: string
    loserId?: string
    isCompleted: boolean
    nextMatchId?: string
    sourceMatchIds?: string[]
    week: number
    format: string
    seed: number
}

export interface TournamentStandingSaveData {
    teamId: string
    matchesPlayed: number
    wins: number
    losses: number
    mapsWon: number
    mapsLost: number
    points: number
    mapDiff: number
    roundDiff: number
}

/**
 * Match data for save (scheduled)
 */
export interface MatchSaveData {
    engineVersion?: 'legacy-v2' | 'script-v1'
    id: string
    homeTeamId: string
    awayTeamId: string
    tournamentId: string | null
    stage: string | null
    week: number
    format: string
    seed: number

    // Phase 45: Granular Schedule
    day?: number // 0 (Mon) - 6 (Sun)
    result?: {
        winnerId: string | null
        homeScore: number
        awayScore: number
    }

    // === PHASE 20: TACTICAL PERFECTION ===
    isHighPressure?: boolean // Finals/Semi-finals
    isScrim?: boolean

    // Phase 20: Veto Persistence
    vetoComplete?: boolean
    maps?: string[]
    mapStartingSides?: Record<string, string> // MapId -> TeamId of starting CT team

    // Phase 20: Tactical Prep Persistence
    vodReviewed?: boolean
    mentalPrep?: boolean
    /**
     * Team ID that paid for mental prep on this match. Required for the
     * simulator to apply the bonus to the correct side — `mentalPrep: true`
     * alone is ambiguous when the player is the away team. If absent on
     * legacy saves, fall back to the home side (prior behaviour).
     */
    mentalPrepTeamId?: string
    /** R3: anti-strat counters picked for this match, per map (engine/match/habits.ts). */
    counters?: Partial<Record<string, { ct?: boolean; t?: boolean }>>
}

/**
 * Completed match with result
 */
export interface CompletedMatchSaveData extends MatchSaveData {
    result: MatchResult
    analysis?: MatchAnalysis // Phase 12: Explainability
    eloChange?: { home: number; away: number }
    /** C1: home side's pre-match chance by ranking points (Elo); scales the result's morale and form swing. */
    homeExpected?: number
    /** NEWPLAYER-06: home side's win chance as the prep screen showed it (same preparation), for the result's wording. */
    homeWinChance?: number
    rankingChange?: { home: number; away: number }
    /**
     * The manager XP this match gave the managed club, and the levels before and
     * after that gain alone (progression update), so the result screen does not
     * have to guess from the bar. Absent on matches from before it, on forfeits
     * and where the match gave none.
     */
    managerXp?: { amount: number; fromLevel: number; toLevel: number }
    _comebackWin?: boolean
    _underdogWin?: boolean
}

/**
 * Phase 12: Detailed Match Analysis
 */
export interface MatchAnalysis {
    summary: string
    keyFactor: "ECONOMY" | "FIREPOWER" | "TRADING" | "CLUTCH" | "ENTRY" | "UTILITY"
    winningFactor: string // "Better economy management"
    losingFactor: string // "Lost too many opening duels"
    // MATCHENGINE-09: `teamPerformance` (four 0-100 ratings) was dropped: never
    // shown and wrong. Older saves still carry it on their matches; nothing reads it.
}

/**
 * Scheduled Activity (Bootcamp, Media, Travel)
 */
export interface ActivitySaveData {
    id: string
    type: "BOOTCAMP" | "MEDIA" | "REST" | "TRAVEL" | "STAFF_MEETING" | "MARKETING"
    week: number
    duration: number // weeks
    cost: number
    day?: number // 0 (Mon) - 6 (Sun)
    name: string
    description?: string
    contract?: {
        yearsRemaining: number
        buyoutClause: number
    }

    // Phase 55: Energy
    energy?: number
    maxEnergy?: number
    fatigue?: number // usually negative (reduction)
    effect?: {
        trainingBonus?: number
        morale?: number
    }
    data?: Record<string, unknown>
}

/**
 * Finance ledger entry
 */
export interface FinanceLedgerEntry {
    id: string
    week: number
    teamId: string
    type: "INCOME" | "EXPENSE"
    // Strict categories for Phase 8
    category: "WAGES_PLAYER" | "WAGES_STAFF" | "FACILITIES" | "PRIZE" | "SPONSOR" | "TRANSFER_IN" | "TRANSFER_OUT" | "OTHER" | "MERCH" | "TRAINING" | "OPERATIONS" | "LEAGUE" | "SCOUTING"
    amount: number
    description: string
    balance: number // Running balance after this entry
}

/**
 * Game event for save
 */
/**
 * Flexible event data payload.
 * Events have diverse data shapes — this interface covers all known fields
 * used across the codebase while remaining extensible via index signature.
 */
export interface EventDataPayload {
    // Common fields
    title?: string
    message?: string
    /** The same title and message as translation keys (shown in the active language). */
    titleRef?: import("@/lib/i18n").TextRef
    messageRef?: import("@/lib/i18n").TextRef
    severity?: string

    // Player-related
    playerId?: string
    playerName?: string

    // Team-related
    teamId?: string
    teamName?: string
    fromTeamId?: string
    toTeamId?: string

    // Financial
    amount?: number
    offerAmount?: number
    salary?: number
    buyout?: number
    budget?: number

    // Transfer/offer
    offeringTeamId?: string
    offeringTeamName?: string
    offeringTeamTier?: string
    salaryOffer?: number
    signingBonus?: number
    budgetAvailable?: number
    worldRanking?: number
    deadlineWeek?: number
    reason?: string

    // Tournament/match
    tournamentId?: string
    tournamentName?: string
    matchId?: string
    placement?: number

    // Pro awards
    proAwards?: Record<string, unknown> | object

    // Fan/social
    followerCount?: number
    followersPerWeek?: number
    brand?: string
    discount?: number

    // Injury
    weeksOut?: number
    weeksUntilExpiry?: number

    // Reputation
    reputationImpact?: number

    // Rival
    rivalTeamId?: string

    // Career
    priority?: string

    // Extensible for future event types
    [key: string]: unknown
}

export interface SavedMarketSearch {
    id: string
    name: string
    criteria: import("./market-search").MarketCriteria
    alerts: boolean
    createdWeek: number
    /** Players matching at the last check; a weekly alert names only players not in it. */
    seenIds: string[]
}

export interface GameEventSaveData {
    id: string
    type: string
    week: number
    data: EventDataPayload
    acknowledged: boolean
    selectedChoiceId?: string
    choices?: {
        id: string
        text: string
        /** The same answer as a translation key. */
        ref?: import("@/lib/i18n").TextRef
        effects: {
            morale?: number
            reputation?: number
            money?: number
            loyalty?: number
            /** C5 (engine/event-choice.ts ChoiceEffects). */
            rest?: { fatigue: number; morale?: number }
            playThrough?: { escalateChance: number; form?: number }
            /** Label only: what follows this answer (event-choice.ts ChoiceEffects). */
            follows?: string | import("@/lib/i18n").TextRef
        }
    }[]
}

// ===== TRANSACTION STATE =====

/**
 * Week tick transaction state for atomic processing
 * Tracks which steps have completed to enable resume/rollback
 */
export interface WeekTickState {
    weekNumber: number
    saveId?: string
    startedAt: string // ISO date

    // Step completion flags (in order)
    trainingComplete: boolean
    fatigueRecoveryComplete: boolean
    injuryChecksComplete: boolean
    financeComplete: boolean
    tournamentProcessingComplete: boolean
    matchSimulationComplete: boolean
    standingsUpdateComplete: boolean
    eventGenerationComplete: boolean
    worldLogicComplete: boolean
    restDayProcessingComplete: boolean

    // Intermediate data for resume
    pendingMatchIds: string[]
    completedMatchIds: string[]
    generatedEventIds: string[]

    // Error state
    errorMessage?: string
    failedStep?: string
}

// ===== SAVE SLOT =====

/**
 * Save slot metadata (for save selection UI)
 */
export interface PlayerPreview {
    id: string
    nickname: string
    nationality: string
    portraitPath: string
    ovr: number
}

export interface SaveSlotMetadata {
    slotId: string
    saveId: string | null
    saveName: string | null
    currentWeek: number | null
    teamName: string | null
    updatedAt: string | null
    isEmpty: boolean
    /** The career has no club right now (job market open); teamName holds a label. */
    betweenClubs?: boolean
    /** G7: a Draft Cup run (its difficulty, and the finish and score once settled). */
    draftCup?: { difficulty: string; finish?: string; score?: number; round?: "quarter" | "semi" | "final"; /** A Weekly Challenge run: its ISO week and rule id (WEEKLY-11, audit 28). */ weekly?: { key: string; rule: string } }
    /** C9: the sandbox editor is on for this save (no achievements). */
    sandbox?: boolean
    /** C10: a pro career; the pro's nickname. */
    pro?: string
    /**
     * Audit 17 MODES-17: the career's difficulty, read from the save each
     * time the slots are listed: a created club's (story/normal/hard/impossible)
     * or an existing club's (easy/normal/hard).
     */
    difficulty?: { kind: "created" | "club"; id: string }

    // Set when the slot's data failed to parse/validate. The slot is still
    // surfaced (rather than silently dropped) so the player can see it and
    // attempt recovery.
    isCorrupted?: boolean
    /** START-58: a corrupted save with no backup or cloud copy, so Recover cannot help. */
    noBackup?: boolean

    // Phase 2 Upgrade: Rich Metadata
    teamLogo?: string
    teamPreview?: Pick<TeamSaveData, "id" | "name" | "logoPath" | "branding" | "customTeamData">
    stats?: {
        wins: number
        losses: number
        tournamentsWon: number
        majorWins?: number
    }
    topPlayerPreviews?: PlayerPreview[] // Rich preview data
    topPlayerPortraits?: string[] // Legacy support
    teamOvr?: number // Overall Team Rating
    budget?: number // Team Budget

    // NEW: Date/Time Display
    gameStartDate?: string // ISO date string

    // NEW: Trophy Display Data
    trophies?: {
        tournamentId: string
        tournamentName: string
        tier: string
        logoPath?: string
        week: number
    }[]
}

// ===== STORAGE KEYS =====

export const STORAGE_KEYS = {
    SAVE_PREFIX: "esports_save_",
    CURRENT_SAVE_ID: "esports_current_save",
    SAVE_SLOTS: "esports_save_slots",
    BACKUP_PREFIX: "esports_backup_",
    WEEK_TICK_STATE: "esports_week_tick_state",
    INSTALL_SECRET: "esports_install_secret",
} as const

// ===== VALIDATION =====

const REQUIRED_FIELDS = [
    "saveVersion",
    "saveId",
    "saveName",
    "currentWeek",
    "currentDay",
    "timeMode",
    "teams",
    "players",
    "contracts",
    "tournaments",
    "staff",
    "scheduledMatches",
    "completedMatches",
    "financeLedger",
    "eventsLog",
    "lastRngSeed",
    "playerTeamId",
    "managerDetails",
    "marketStaff",
    "scoutedPlayers",
    "circuitPoints",
    "tournamentQualifications",
    "transferHistory",
    "hallOfFame",
    "newsFeed",
    "scheduledActivities",
    "academyPlayers",
    "academyMatchHistory",
    "academyRoster",
    "academyTrainingSchedule",
    "academyWeeklyReports",
    "academyScoutingMissions",
    "academyPendingProspects"
] as const

const AUTO_MIGRATE: Record<string, unknown> = {
    currentDay: 6,
    timeMode: "WEEKLY",
    newsFeed: [],
    marketStaff: [],
    transferHistory: [],
    scheduledActivities: [],
    scoutedPlayers: [],
    circuitPoints: [],
    tournamentQualifications: [],
    hallOfFame: [],
    legendaryPlayers: [],
    academyPlayers: [],
    academyMatchHistory: [],
    academyRoster: { IGL: null, Entry: null, AWPer: null, Support: null, Rifler: null },
    academyTrainingSchedule: {},
    academyWeeklyReports: [],
    academyScoutingMissions: [],
    academyPendingProspects: [],
}

/**
 * Collect all validation errors from a save object.
 * Returns an empty array if the save is valid.
 */
export function collectValidationErrors(save: unknown): string[] {
    const errors: string[] = []
    if (!save || typeof save !== "object") {
        return ["Save is null or not an object"]
    }

    const s = save as Record<string, unknown>
    if (s.physicalMatchPreview && (typeof s.physicalMatchPreview !== 'object'
        || (s.physicalMatchPreview as { saveId?: unknown }).saveId !== s.saveId)) errors.push('Physical preview belongs to another career')

    // Auto-migrate missing optional fields
    for (const field of REQUIRED_FIELDS) {
        if (!(field in s) && field in AUTO_MIGRATE) {
            s[field] = AUTO_MIGRATE[field]
        }
    }

    // Check required fields
    const missingFields: string[] = []
    for (const field of REQUIRED_FIELDS) {
        if (!(field in s)) missingFields.push(field)
    }
    if (missingFields.length > 0) {
        errors.push(`Missing fields: ${missingFields.join(", ")}`)
        return errors // Can't continue without basic fields
    }

    if (typeof s.saveVersion !== "number" || s.saveVersion < MIN_SUPPORTED_VERSION) {
        errors.push(`Unsupported version ${s.saveVersion}`)
        return errors
    }

    // Reject forward-incompatible saves explicitly instead of silently
    // running them through the migration ladder (which would skip every
    // step and leave the unknown shape intact).
    if (s.saveVersion > CURRENT_SAVE_VERSION) {
        errors.push(
            `Save version ${s.saveVersion} was written by a newer build than this one (max supported: ${CURRENT_SAVE_VERSION}). Update the game to load it.`,
        )
        return errors
    }

    if (!Array.isArray(s.teams) || !Array.isArray(s.players)) {
        errors.push("teams or players not arrays")
        return errors
    }

    if (typeof s.currentWeek !== "number" || !Number.isFinite(s.currentWeek) || s.currentWeek < 1) {
        errors.push(`Invalid currentWeek: ${s.currentWeek}`)
    }

    const isValidTimeMode = s.timeMode === "WEEKLY" || s.timeMode === "HYBRID_DAILY"
    if (!isValidTimeMode) {
        errors.push(`Invalid timeMode: ${String(s.timeMode)}`)
    }

    if (typeof s.currentDay !== "number" || !Number.isFinite(s.currentDay) || s.currentDay < 0 || s.currentDay > 6) {
        errors.push(`Invalid currentDay: ${String(s.currentDay)}`)
    }

    if (typeof s.playerTeamId !== "string" || !(s.teams as TeamSaveData[]).some(t => t.id === s.playerTeamId)) {
        errors.push(`playerTeamId "${s.playerTeamId}" not found in teams`)
    }

    const teams = s.teams as TeamSaveData[]
    const players = s.players as PlayerSaveData[]
    const contracts = (s.contracts as ContractSaveData[]) || []

    const teamIds = new Set<string>()
    for (const team of teams) {
        if (!team?.id) { errors.push("Team with missing id"); continue }
        if (teamIds.has(team.id)) { errors.push(`Duplicate team id: ${team.id}`); continue }
        teamIds.add(team.id)
        if (!Number.isFinite(team.budget)) {
            errors.push(`NaN budget on team ${team.id}`)
        }
    }

    const playerIds = new Set<string>()
    for (const player of players) {
        if (!player?.id) { errors.push("Player with missing id"); continue }
        if (playerIds.has(player.id)) { errors.push(`Duplicate player id: ${player.id}`); continue }
        playerIds.add(player.id)
    }

    for (const team of teams) {
        for (const rosterId of team.rosterIds || []) {
            if (!playerIds.has(rosterId)) {
                errors.push(`Team ${team.name || team.id} roster refs missing player ${rosterId}`)
            }
        }
    }

    for (const contract of contracts) {
        if (!playerIds.has(contract.playerId)) {
            errors.push(`Contract refs missing player ${contract.playerId}`)
        }
        if (!teamIds.has(contract.teamId)) {
            errors.push(`Contract refs missing team ${contract.teamId}`)
        }
        if (!Number.isFinite(contract.salaryPerWeek) || contract.salaryPerWeek < 0) {
            errors.push(`Invalid salary ${contract.salaryPerWeek} for player ${contract.playerId}`)
        }
        if (!Number.isFinite(contract.endWeek) || contract.endWeek < contract.startWeek) {
            errors.push(`Invalid contract duration for player ${contract.playerId}`)
        }
    }

    return errors
}

/**
 * Auto-repair common save integrity issues in-place.
 * Returns list of repairs made. If unrepairable issues exist, returns null.
 */
export function repairSave(save: unknown): string[] | null {
    if (!save || typeof save !== "object") return null

    const s = save as Record<string, unknown>

    // Auto-migrate missing fields first
    for (const field of REQUIRED_FIELDS) {
        if (!(field in s) && field in AUTO_MIGRATE) {
            s[field] = AUTO_MIGRATE[field]
        }
    }

    // Check for unrepairable issues (missing core fields, bad version, etc.)
    const missingCore = REQUIRED_FIELDS.filter(f => !(f in s))
    if (missingCore.length > 0) return null
    if (typeof s.saveVersion !== "number" || s.saveVersion < MIN_SUPPORTED_VERSION) return null
    if (!Array.isArray(s.teams) || !Array.isArray(s.players)) return null

    const teams = s.teams as TeamSaveData[]
    const players = s.players as PlayerSaveData[]
    const repairs: string[] = []

    if (s.timeMode !== "WEEKLY" && s.timeMode !== "HYBRID_DAILY") {
        s.timeMode = "WEEKLY"
        repairs.push("Set invalid timeMode to WEEKLY")
    }

    if (typeof s.currentDay !== "number" || !Number.isFinite(s.currentDay)) {
        s.currentDay = (s.timeMode === "HYBRID_DAILY") ? 0 : 6
        repairs.push("Set missing currentDay")
    } else {
        const clampedDay = Math.max(0, Math.min(6, Math.floor(s.currentDay)))
        if (clampedDay !== s.currentDay) {
            s.currentDay = clampedDay
            repairs.push("Clamped currentDay into 0-6 range")
        }
    }

    // Build lookup sets
    const playerIds = new Set(players.filter(p => p?.id).map(p => p.id))
    const teamIds = new Set(teams.filter(t => t?.id).map(t => t.id))

    // Fix NaN budgets
    for (const team of teams) {
        if (team?.id && !Number.isFinite(team.budget)) {
            repairs.push(`Reset NaN budget for ${team.name || team.id}`)
            team.budget = 0
        }
    }

    // Fix orphan roster references
    for (const team of teams) {
        if (!team?.rosterIds) continue
        const before = team.rosterIds.length
        team.rosterIds = team.rosterIds.filter(id => playerIds.has(id))
        const removed = before - team.rosterIds.length
        if (removed > 0) {
            repairs.push(`Pruned ${removed} orphan roster ref(s) from ${team.name || team.id}`)
        }
    }

    // Fix orphan contracts
    const contracts = (s.contracts as ContractSaveData[]) || []
    const beforeContracts = contracts.length
    s.contracts = contracts.filter(c => {
        if (!playerIds.has(c.playerId) || !teamIds.has(c.teamId)) return false
        return true
    })
    const removedContracts = beforeContracts - (s.contracts as ContractSaveData[]).length
    if (removedContracts > 0) {
        repairs.push(`Removed ${removedContracts} orphan contract(s)`)
    }

    // Fix invalid salaries and durations
    for (const c of s.contracts as ContractSaveData[]) {
        if (!Number.isFinite(c.salaryPerWeek) || c.salaryPerWeek < 0) {
            repairs.push(`Reset invalid salary for player ${c.playerId}`)
            c.salaryPerWeek = 0
        }
        if (!Number.isFinite(c.endWeek) || c.endWeek < c.startWeek) {
            repairs.push(`Fixed contract duration for player ${c.playerId}`)
            c.endWeek = c.startWeek
        }
    }

    return repairs
}

/**
 * Validate save structure has all required fields
 */
export function validateSaveStructure(save: unknown): save is GameSave {
    const errors = collectValidationErrors(save)
    if (errors.length > 0) {
        logger.error(`Save validation failed (${errors.length} issues)`, errors.join("; "))
        return false
    }
    return true
}

/**
 * Check if week tick state indicates incomplete transaction
 */
export function hasIncompleteWeekTick(state: WeekTickState | null): boolean {
    if (!state) return false

    // If all steps complete, no incomplete transaction
    return !(
        state.trainingComplete &&
        state.fatigueRecoveryComplete &&
        state.injuryChecksComplete &&
        state.financeComplete &&
        state.tournamentProcessingComplete &&
        state.matchSimulationComplete &&
        state.standingsUpdateComplete &&
        state.eventGenerationComplete &&
        state.worldLogicComplete &&
        state.restDayProcessingComplete
    )
}

/**
 * Get next step to resume from incomplete week tick
 */
export function getResumeStep(state: WeekTickState): number {
    if (!state.trainingComplete) return 1
    if (!state.fatigueRecoveryComplete) return 2
    if (!state.injuryChecksComplete) return 3
    if (!state.financeComplete) return 4
    if (!state.tournamentProcessingComplete) return 5
    if (!state.matchSimulationComplete) return 6
    if (!state.standingsUpdateComplete) return 7
    if (!state.eventGenerationComplete) return 8
    if (!state.worldLogicComplete) return 9
    if (!state.restDayProcessingComplete) return 10
    return 11 // All complete
}

// Phase 23: Hall of Fame Entry
export interface HallOfFameEntry {
    id: string
    name: string
    portraitPath: string
    eraStart: number
    eraEnd: number
    primaryRole: string
    category: "FOUNDING" | "INDUCTED"
    // No raw numbers, only badges/reasons
    inductionReasons: {
        type: "CHAMPION" | "MVP" | "LONGEVITY" | "IMPACT" | "LOYALTY"
        label: string
        icon: string // Lucide icon name
    }[]
    nationality: string
    /** Phase 5.1: the career that earned the induction (in-game official matches). */
    career?: {
        maps: number
        rating: number
        kills: number
        trophies: number
        majors: number
        seasonMvps: number
        top20: number
        matches: number
        lastClubId?: string
    }
}

/**
 * Manager Details for Career Mode
 */
export interface ManagerDetails {
    name: string
    level: number
    xp: number
    reputation: number // 0-100
    careerWins: number
    careerLosses: number
    championships: number
    /** @deprecated Never written; not shown anywhere. */
    totalKills?: number
    /** @deprecated Never written; not shown anywhere. */
    totalHS?: number
    careerMatches?: number
    /** @deprecated Never written; not shown anywhere. */
    maxBudget?: number
    /** Phase 5.1: clubs managed in this career, oldest first. */
    stints?: import("./records-types").ManagerStint[]
    /** Phase 5.1: recent reputation changes with their causes, newest last (capped). */
    reputationLog?: import("./records-types").ReputationChange[]
    /** Week of the most recent accepted job change — gates the signing-bonus
     *  cooldown so serial job-hopping can't farm signing bonuses. */
    lastJobChangeWeek?: number
    tenureStartWeek?: number
    /** Times the manager was dismissed (sacked or the club folded) and found a new job. */
    dismissals?: number
    /** Recent manager XP gains with their source, newest last (capped). Absent in older saves. */
    xpLog?: ManagerXpEntry[]
}

/** Where a manager XP gain came from; the weekly report and the result screen name it. */
export type ManagerXpSource =
    | "match" | "scrim" | "title" | "promotion" | "divisionTitle"
    | "objective" | "legacy" | "clubGoal" | "clubChapter"

export interface ManagerXpEntry {
    week: number
    source: ManagerXpSource
    amount: number
}
