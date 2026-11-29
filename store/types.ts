"use client"

/**
 * Store Type Definitions
 *
 * All slice state & action interfaces are defined here to avoid
 * circular dependencies between slice files.
 * The combined StoreState type is used by every slice creator.
 */

import type {
  TeamSaveData,
  PlayerSaveData,
  ContractSaveData,
  TournamentSaveData,
  StaffSaveData,
  MatchSaveData,
  CompletedMatchSaveData,
  GameEventSaveData,
  ActivitySaveData,
  ManagerDetails,
  TransferRecord,
  FacilitySaveData,
  SponsorSaveData,
  CircuitPointsEntry,
  QualificationStatus,
  HallOfFameEntry,
  CelebrationData,
  LegendPickData,
  SaveSlotMetadata,
  NewsFeedItem,
} from "@/engine/save-types"
import type { EquipmentItem, Role, CustomTactics, TacticalStrategy, ActiveMatchState, WeeklyActivityType } from "@/types"
import type { AcademyPlayer, AcademyMatchResult, AcademyWeeklyReport, AcademyScoutingMission, AcademyTrainingFocus, ScoutingTier } from "@/types/academy"

import type { CustomTeamData } from "@/types/team-creator"
import type { MatchResult } from "@/types"

import type { DraftCupSetup } from "@/engine/draft-cup-setup"
import type { PhysicalPreviewActions } from './slices/physical-preview-slice'

// ===== SLICE STATE INTERFACES =====

export interface CoreGameState {
  saveId: string | null
  saveName: string
  currentWeek: number
  currentDay: number
  timeMode: "WEEKLY" | "HYBRID_DAILY"
  gameStartDate: string
  lastRngSeed: number
  playerTeamId: string | null
  managerDetails: ManagerDetails
  gameOverReason: string | null
  gameOverWeek: number | null
  isLoading: boolean
  error: string | null
  isInitialized: boolean
  _hasHydrated: boolean
}

export interface EntitiesState {
  teams: TeamSaveData[]
  players: PlayerSaveData[]
  contracts: ContractSaveData[]
  staff: StaffSaveData[]
  marketStaff: StaffSaveData[]
  nextMarketRefreshWeek?: number
  /** SQUAD-16: week the free staff-market refresh was last used. */
  staffMarketRefreshWeek?: number
}

export interface MatchState {
  scheduledMatches: MatchSaveData[]
  completedMatches: CompletedMatchSaveData[]
  scheduledActivities: ActivitySaveData[]
  activeMatchId: string | null
  activeMatchState: ActiveMatchState | null
  physicalMatchPreview?: import('@/engine/spatial/career-round-journal').PhysicalCareerJournal | null
  customTactics: CustomTactics
  /** Live match: the decision card confirms the engine's call by itself (saved with the career). */
  autoTactics: boolean
}

export interface TournamentState {
  tournaments: TournamentSaveData[]
  selectedRegions: string[]
  circuitPoints: CircuitPointsEntry[]
  tournamentQualifications: QualificationStatus[]
}

export interface EventsState {
  eventsLog: GameEventSaveData[]
  acknowledgedEventIds: string[]
  newsFeed: NewsFeedItem[]
  financeLedger: any[]
  transferHistory: TransferRecord[]
}

export interface SponsorshipState {
  sponsorOffers: SponsorSaveData[]
  declinedSponsorOfferIds: string[]
}

export interface ScoutingState {
  scoutedPlayers: { playerId: string; scoutedWeek: number; scoutLevel: "BASIC" | "ADVANCED" | "EXPERT" | "ELITE" }[]
  activeScoutingMission?: { playerId: string; startWeek: number; completionWeek: number; scoutId: string }
  watchlistedPlayerIds: string[]
  savedSearches: import("@/engine/save-types").SavedMarketSearch[]
  /** G6: chores the staff runs before each week. */
  delegation: import("@/engine/delegation").DelegationSettings
  draftCup: import("@/engine/draft-cup").DraftCupState | null
  mapRecords?: import("@/engine/map-record").MapRecordState
  /** C6: this season's map pool. */
  mapRotation?: import("@/engine/season/map-rotation").MapRotation
  /** C9: sandbox editor state (no achievements for this save). */
  sandbox?: import("@/engine/sandbox").SandboxState
  /** C10: pro career state. */
  proCareer?: import("@/engine/pro-career").ProCareerState
}

export interface AcademyState {
  academyPlayers: AcademyPlayer[]
  academyMatchHistory: AcademyMatchResult[]
  academyRoster: Record<string, string | null>
  academyTrainingSchedule: Record<number, string | null>
  academyWeeklyReports: AcademyWeeklyReport[]
  academyScoutingMissions: AcademyScoutingMission[]
  academyPendingProspects: string[]
}

/** Stages advanceWeek actually passes through, in order (L27.A2 truthful progress). */
export type WeekProgressPhase = "preparing" | "simulating" | "applying" | "saving"

export interface UIState {
  theme: "crystal" | "onyx"
  availableEquipment: EquipmentItem[]
  toasts: { id: string; message: string; type: "level_up" | "xp_gain" | "achievement" | "info" | "warning" | "error"; duration?: number }[]
  pendingCelebration: CelebrationData | null
  /** Current real stage of a week advance (transient, never saved). */
  weekProgress: WeekProgressPhase | null
  pendingLegendPick: LegendPickData | null
  legendaryPlayers: PlayerSaveData[]
  hallOfFame: HallOfFameEntry[]
  signedLegendIds: string[]
  activelyPlayingLegendIds: string[]
  selectedWeeklyActivity: WeeklyActivityType | null
  league?: import("@/engine/save-types").LeagueState
  boardState?: import("@/engine/save-types").BoardState
  socialFeed?: import("@/engine/save-types").SocialPost[]
  careerStats?: import("@/engine/save-types").CareerStats
  recordBook?: import("@/engine/records-types").RecordBook
  storylines?: import("@/engine/storylines/types").StoryArc[]
}

export interface SettingsState {
  firstSession?: import('@/lib/first-session').FirstSessionState
  onboardingCompleted: boolean
  tutorialCompleted: boolean
  showTutorialOnNewGame: boolean
  manualTutorialTrigger: number
  resolution: string
  gameSpeed: "normal" | "fast" | "very-fast"
  difficulty: "easy" | "normal" | "hard" | "legendary"
  autoSave: boolean
  notifications: boolean
  showBugReportButton: boolean
}

export interface IndexesState {
  _teamIndex: Map<string, TeamSaveData>
  _playerIndex: Map<string, PlayerSaveData>
  _contractByPlayerIndex: Map<string, ContractSaveData>
  _staffIndex: Map<string, StaffSaveData>
  _completedMatchIds: Set<string>
}

// ===== SLICE ACTION INTERFACES =====

/** Options for a new career: start between clubs (G9), or a Draft Cup run (G7). */
export interface NewGameOptions {
  unemployed?: boolean
  /** G14: randomise the world (engine/random-world.ts). */
  randomWorld?: boolean
  /** Career difficulty for the club taken over (lib/balance-tuning.ts CAREER_DIFFICULTY). */
  difficulty?: import("@/lib/balance-tuning").CareerDifficulty
  draftCup?: { world: import("@/engine/save-types").GameSave; setup: DraftCupSetup }
  /**
   * The world the club picker previewed (snapshotLoader.createCareerFromSnapshot,
   * randomised already when randomWorld is set), so the career starts with the
   * ratings and cash the picker showed (lib/career-start-preview.ts).
   */
  world?: import("@/engine/save-types").GameSave
}

export interface CoreGameActions {
  initializeNewGame: (saveName: string, playerTeamId: string, snapshotId?: string, options?: NewGameOptions) => Promise<void>
  initializeCustomTeam: (managerName: string, teamData: CustomTeamData) => Promise<void>
  loadGame: (saveId: string) => Promise<void>
  saveGame: () => Promise<void>
  initAchievements: () => void
  advanceDay: () => Promise<void>
  advanceToWeekEnd: () => Promise<void>
  advanceWeek: () => Promise<void>
  switchTeam: (newTeamId: string) => void
  setHasHydrated: (state: boolean) => void
  listSaves: () => Promise<SaveSlotMetadata[]>
  switchSave: (saveId: string) => Promise<boolean>
  deleteSaveInSlot: (saveId: string) => Promise<void>
  deleteAllSaves: () => Promise<void>
  attemptSaveRecovery: (saveId: string) => Promise<boolean>
  clearLoadError: () => void
}

export interface EntitiesActions {
  transferPlayer: (playerId: string, fromTeamId: string | null, toTeamId: string, fee: number, newContract?: import("@/engine/contract-clauses").NewContractTerms) => { success: boolean; message?: string }
  updatePlayer: (playerId: string, updates: Partial<PlayerSaveData>) => void
  updateTeamBudget: (teamId: string, amount: number, description?: string) => void
  swapRosterPositions: (teamId: string, index1: number, index2: number) => boolean
  promotePlayer: (playerId: string) => void
  setCaptain: (playerId: string | null) => { success: boolean; message: string }
  assignMentor: (mentorId: string, menteeId: string) => { success: boolean; message: string }
  endMentorship: (menteeId: string) => void
  talkToPlayer: import("@/store/slices/dressing-room-slice").DressingRoomActions["talkToPlayer"]
  refreshStaffMarket: () => void
  requestStaffMarketRefresh: () => { success: boolean; message: string; cost: number }
  hireStaff: (staffId: string, terms?: { salary: number, duration: number, signingBonus: number }) => { success: boolean; message: string; ref?: import("@/lib/i18n").TextRef }
  renewStaffContract: (staffId: string, salary: number, duration: number) => { success: boolean; message: string; ref?: import("@/lib/i18n").TextRef }
  fireStaff: (staffId: string) => void
  upgradeFacility: (teamId: string, facilityType: FacilitySaveData["type"]) => { success: boolean; message: string }
  signSponsor: (teamId: string, sponsor: SponsorSaveData) => { success: boolean; message: string }
  setPlaystyle: (teamId: string, playstyle: TeamSaveData["playstyle"]) => void
  setEconomyStyle: (teamId: string, economyStyle: TeamSaveData["economyStyle"]) => void
  setTargetPlayer: (teamId: string, targetPlayerId: string | undefined) => void
  setPlaybook: (teamId: string, playbook: import("@/engine/match/playbook").Playbook) => void
  setDelegation: (area: import("@/engine/delegation").DelegationArea, on: boolean) => void
  runDelegatedChores: () => string[]
  playDelegatedMatch: () => Promise<boolean>
  settleDraftCup: () => Promise<boolean>
  purchaseEquipment: (catalogId: string) => { success: boolean; error?: string }
  upgradeMerchStore: (teamId: string) => { success: boolean, message: string }
  toggleMerchItem: (teamId: string, itemType: string) => { success: boolean; message: string }
  setPlayerTrainingFocus: (playerId: string, focus: string) => void
  listPlayerForTransfer: (playerId: string, price: number) => void
  unlistPlayerForTransfer: (playerId: string) => void
  acceptTransferOffer: (eventId: string, options?: { sellOn?: boolean }) => void
  renewContract: (playerId: string) => void
  releasePlayer: (playerId: string) => { success: boolean; message: string }
  startRoleTraining: (playerId: string, targetRole: Role) => { success: boolean, message: string }
  cancelRoleTraining: (playerId: string) => void
  unlockStaffTalent: (staffId: string, talentId: string) => void
  unlockPlayerTalent: (playerId: string, talentId: string) => void
  runTeamDrill: (drillId: string, gains: { stat: string; amount: number }[], cost: number) => { success: boolean, message: string }
  treatInjury: (playerId: string) => void
}

export interface MatchActions extends PhysicalPreviewActions {
  scheduleScrim: (opponentId: string, week: number, day?: number) => { success: boolean, message: string }
  scheduleActivity: (activity: ActivitySaveData) => { success: boolean, message: string }
  updateScheduledMatch: (matchId: string, updates: Partial<MatchSaveData>) => void
  simulateInstantMatch: (matchId: string, opts?: { skippedPrep?: boolean }) => Promise<boolean>
  prepAndSimMatch: (matchId: string) => Promise<boolean>
  saveMatchResult: (matchId: string, result: MatchResult) => void
  performVODReview: (matchId: string) => void
  performMentalReset: (matchId?: string) => void
  setMatchCounter: (matchId: string, mapId: string, side: "ct" | "t", on: boolean) => void
  setActiveMatch: (id: string | null) => void
  updateActiveMatchState: (state: ActiveMatchState) => void
  clearActiveMatchState: () => void
  updateCustomTactic: (id: keyof CustomTactics, side: "ct" | "t", strategy: TacticalStrategy) => void
  setAutoTactics: (on: boolean) => void
}

export interface TournamentActions {
  registerForTournament: (tournamentId: string) => { success: boolean; message: string }
  /** COMP-03: take back a sign-up or turn down an invite before the event starts; false when the club can no longer pull out. */
  withdrawFromTournament: (instanceId: string) => boolean
  checkTournamentEligibility: (tournamentId: string) => { eligible: boolean; reason: string }
  qualifyForTournament: (tournamentId: string, via: string) => void
  awardCircuitPoints: (teamId: string, tournamentId: string, placement: number) => void
}

export interface EventsActions {
  acknowledgeEvent: (eventId: string) => void
  markAllEventsAsRead: () => void
  resolveEventChoice: (eventId: string, choiceId: string) => void
  /** Phase 5.3: answer a press conference (question id → answer id); skipped questions change nothing. */
  answerPressConference: (eventId: string, answers: Record<string, string>) => { ok: boolean; message: string }
  addNewsItem: (item: Omit<NewsFeedItem, "id" | "week">) => void
  acceptJobOffer: (eventId: string) => { success: boolean; message: string }
  declineJobOffer: (eventId: string) => void
  /** Between clubs: top the open offers back up from clubs not yet offered; returns how many were added. */
  findMoreJobOffers: () => number
  negotiateJobOffer: (eventId: string) => { success: boolean; message: string; newOffer?: number; withdrew?: boolean }
  /** Merge this week's generated NPC posts into the persisted social feed
   *  (idempotent per week — deduped by id, capped). */
  syncSocialFeed: () => void
  /** Publish a player-authored post to the social feed. */
  publishSocialPost: (content: string) => void
}

export interface ScoutingActions {
  startScoutingMission: (playerId: string) => void
  cancelScoutingMission: () => void
  getScoutingLevel: (playerId: string) => string
  isPlayerScouted: (playerId: string) => boolean
  toggleWatchlistPlayer: (playerId: string) => void
  isPlayerWatchlisted: (playerId: string) => boolean
  /** G8: save the current market filters; returns false when nothing narrows the market or the list is full. */
  saveMarketSearch: (name: string, criteria: import("@/engine/market-search").MarketCriteria) => boolean
  deleteMarketSearch: (id: string) => void
  toggleMarketSearchAlerts: (id: string) => void
}

export interface AcademyActions {
  buildAcademy: (teamId: string) => { success: boolean; message: string }
  upgradeAcademy: (teamId: string) => { success: boolean; message: string }
  scoutProspect: (tier: ScoutingTier) => { success: boolean; player?: PlayerSaveData; message: string }
  enrollProspect: (playerId: string) => { success: boolean; message: string }
  setProspectTraining: (prospectId: string, focus: AcademyTrainingFocus) => void
  releaseProspect: (prospectId: string, sellFee?: number) => { success: boolean; message: string }
  promoteProspect: (prospectId: string, contract: { salaryPerWeek: number; lengthWeeks: number }) => { success: boolean; message: string }
  scheduleDevMatch: () => { success: boolean; message: string }
  processAcademyWeek: () => void
  updateAcademyRoster: (role: string, prospectId: string | null) => void
  updateAcademySchedule: (day: number, drillId: string | null) => void
  discardPendingProspect: (playerId: string) => void
  enrollPendingProspect: (playerId: string) => { success: boolean; message: string }
}

export interface UIActions {
  setTheme: (theme: "crystal" | "onyx") => void
  addToast: (toast: { message: string; type: "level_up" | "xp_gain" | "achievement" | "info" | "warning" | "error"; duration?: number }) => void
  removeToast: (id: string) => void
  clearCelebration: () => void
  selectLegend: (legendId: string) => void
  clearLegendPick: () => void
  setWeeklyActivity: (type: WeeklyActivityType) => void

  // Getters / Helpers
  getPlayerTeam: () => TeamSaveData | undefined
  getUpcomingMatches: (limit?: number) => MatchSaveData[]
  calculateTeamRating: () => number
  getDateForWeek: (week: number) => Date
}

export interface SettingsActions {
  reviewGuideStep: (step: import('@/lib/first-session').FirstSessionStep) => void
  /** Record guide steps proven by career state (roster change, played result, week advance). */
  syncFirstSession: () => void
  completeOnboarding: () => void
  completeTutorial: () => void
  triggerTutorial: () => void
  setShowTutorialOnNewGame: (enabled: boolean) => void
  setResolution: (res: string) => void
  setGameSpeed: (speed: "normal" | "fast" | "very-fast") => void
  setTimeMode: (mode: "WEEKLY" | "HYBRID_DAILY") => void
  setDifficulty: (difficulty: "easy" | "normal" | "hard" | "legendary") => void
  setAutoSave: (enabled: boolean) => void
  setNotifications: (enabled: boolean) => void
  setShowBugReportButton: (enabled: boolean) => void
}

export interface SponsorshipActions {
  refreshSponsorOffers: () => void
  declineSponsorOffer: (offerId: string) => void
}

export interface DebugActions {
  debugAddFunds: (amount: number) => void
  debugHealAll: () => void
  debugMaxMorale: () => void
  debugTriggerJobOffer: () => void
  debugFastForward: (weeks: number) => void
  debugTriggerCelebration: () => void
  debugTriggerMoment: (kind: import("@/engine/moments").MomentKind, opts?: { major?: boolean }) => void
  debugTriggerInjury: (playerId?: string) => void
  debugTriggerLegendPick: () => void
  debugTriggerRetirement: () => void
  debugBoostPlayerSkill: (playerId?: string, amount?: number) => void
  debugMaxAllSkills: () => void
  debugTriggerTransferOffer: () => void
  debugAddXP: (playerId?: string, amount?: number) => void
  debugSetPlayerAge: (playerId?: string, age?: number) => void
}

// ===== COMBINED STORE TYPE =====

export type GameStoreState =
  CoreGameState &
  EntitiesState &
  MatchState &
  TournamentState &
  EventsState &
  ScoutingState &
  AcademyState &
  SponsorshipState &
  UIState &
  SettingsState &
  IndexesState

export type GameStoreActions =
  CoreGameActions &
  EntitiesActions &
  MatchActions &
  TournamentActions &
  EventsActions &
  ScoutingActions &
  AcademyActions &
  SponsorshipActions &
  UIActions &
  SettingsActions &
  DebugActions

export type StoreState = GameStoreState & GameStoreActions

// Zustand slice creator type - each slice uses this signature
export type SliceCreator<T> = (
  set: (partial: Partial<StoreState> | ((state: StoreState) => void)) => void,
  get: () => StoreState,
) => T
