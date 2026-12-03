
import { app } from 'electron';
import { ChatGPTError } from '../auth/chatgptErrors';
import { CHATGPT_PROVIDER } from '../../shared/chatgptSubscription';
import { GameData } from '../../shared/gameData/GameData.js';
import { Character } from '../../shared/gameData/Character.js';
import { ChatWindow } from '../windows/ChatWindow.js';
import { RunFileManager } from '../RunFileManager.js';
import { SummaryFileWatcher } from './SummaryFileWatcher.js';
import { LetterManager } from '../letter/LetterManager.js';
import { Letter as ILetter } from '../letter/letterInterfaces.js';
import { Config } from '../../shared/Config.js';
import { ApiConnection, isAbortError} from '../../shared/apiConnection.js';
import { checkActions } from './checkActions.js';
import { convertChatToText, buildChatPrompt, buildSummarizeChatPrompt, buildResummarizeChatPrompt, convertChatToTextNoNames, getEffectivePrompts, convertMessagesToString} from './promptBuilder.js';
import { generateSuggestions } from './suggestionBuilder.js';
import { generateSceneDescription } from './sceneDescriptionBuilder.js';
import { generateNarrative } from './generateNarrative.js';
import { cleanMessageContent } from './messageCleaner.js';
import { DiaryGenerator } from '../diary/DiaryGenerator.js';
import { readDiaryFile, saveDiaryFile, readDiarySummaries, saveDiarySummaries } from '../diaryManager.js';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import {Message, MessageChunk, ErrorMessage, Summary, Action, ActionResponse, PendingAction} from '../ts/conversation_interfaces.js';
import { parseGameDate } from '../../shared/dateUtils.js';
import { listPromptTranscriptFiles } from '../conversationHistory.js';
// Summaries are filtered by epoch/node at read time (summaryManager.readSummaryFile),
// which is non-destructive: an older save hides later summaries and loading the
// newer save shows them again. Archiving them out of the summary file is
// therefore deliberately NOT wired here — archiveFutureSummaryFilesForPlayer has
// no readopt path yet, so moving records would lose them for good on a
// load-old-then-load-new round trip.
import { getSimilarity } from '../../shared/stringUtils.js';
import { parseVariables } from '../parseVariables.js';
import { MemoryCompactor } from './MemoryCompactor.js';
import { compactedMemoryStore } from '../compactedMemoryStore.js';
import { ActionEffectWriter } from './ActionEffectWriter.js';
import { Tiktoken } from "js-tiktoken";
import { readCharacterMap, filterSummariesForCheckpoint } from '../summaryManager.js';
import { conversationHistoryDir as campaignConversationHistoryDir } from '../campaignDataPaths.js';
import {
    TimelineParentNotFoundError,
    TimelineRegistryCorruptError,
    TimelineRegistry,
    buildContextFromGameData,
    isRecordVisibleForContext,
    type CreateChildNodeResult
} from '../timelineManager.js';
import { loadCampaignStore } from '../campaignBusiness.js';
import { UnsupportedTimelineSchemaError } from '../../shared/gameData/timelineProtocol.js';
import { requireCampaignIdentity, CampaignIdentityUnavailableError } from '../campaignIdentityResolver.js';
import { reportCampaignIdentityUnavailable, reportCorruptTimelineRegistry, reportTimelineParentNotFound, reportUnsupportedTimelineSchema } from '../timelineRegistryRecovery.js';
import { runConversationTimelineTransition } from '../timelineBusinessWire.js';

// Fallback close effect used when the timeline transition fails: closes the
// CK3 conversation window WITHOUT advancing checkpoint state. Mirrors the
// 1.x CLOSE_CONVERSATION_ONLY_EFFECT ('trigger_event = talk_event.9002'),
// adapted to the 2CE mod's close event id.
const CLOSE_CONVERSATION_ONLY_EFFECT = 'trigger_event = mcc_event_v2.9002';
import { MemoryManager, Memory } from '../memoryManager.js';
import { CompactedMemory } from '../../shared/compactionTypes.js';
import { EmbeddingProvider, getEffectiveEmbeddingDimension } from '../../shared/apiConnection.js';

function getTranslations(lang: string): any {
    const localePath = path.join(app.getAppPath(), 'public', 'locales', `${lang}.json`);
    try {
        if (fs.existsSync(localePath)) {
            return JSON.parse(fs.readFileSync(localePath, 'utf-8'));
        }
    } catch (error) {
        console.error(`Error reading locale file for ${lang}:`, error);
    }
    // Fallback to English
    const fallbackLocalePath = path.join(app.getAppPath(), 'public', 'locales', `en.json`);
    return JSON.parse(fs.readFileSync(fallbackLocalePath, 'utf-8'));
}

export class Conversation{
    votcDataPath: string;
    chatWindow: ChatWindow;
    isOpen: boolean;
    gameData: GameData;
    messages: Message[];
    notSpokenYetText: string;
    description: string;
    config: Config;
    runFileManager!: RunFileManager;
    textGenApiConnection: ApiConnection;
    summarizationApiConnection: ApiConnection;
    diaryGenerator!: DiaryGenerator;
    actionsApiConnection: ApiConnection;
    actions!: Action[];
    summaries: Map<number, Summary[]>;
    currentSummary: string;
    summaryFileWatcher: SummaryFileWatcher; // 文件监控器
    letterManager: LetterManager;
    letters: Map<number, ILetter[]>;
    consecutiveActionsCount: number; // Track consecutive responses with actions
    lastActionMessageIndex: number; // Track the last message index that had actions
    historicalConversations!: Array<{date: string, scene: string, location: string, characters: string[], messages: Message[]}>; // Store historical conversation metadata
    actionInvolvedCharacterIds: Set<number>;
    translations: any;
    pendingActions: Map<string, PendingAction[]>;
    executedActions: Map<string, ActionResponse[]>;
    currentTurnTriggeredActions: Set<string>;

    npcQueue: Character[];
    customQueue: Character[] | null;
    isPaused: boolean;
    aiToAiTurnLimit: number = 0;
    persistCustomQueue: boolean;
    isGenerating: boolean;
    abortController: AbortController | null;
    isGeneratingScene: boolean;
    pendingPlayerRequest: boolean;
    encoder: Tiktoken | null;
    quickModelApiConnection!: ApiConnection;

    // §4.1: immutable campaign/player identity captured at conversation start.
    // Undefined when the mod snapshot carries no v2 campaign id (legacy Mod);
    // the conversation window still opens for display, but summarize() fails
    // closed instead of writing timeline records.
    campaignIdentity: import('../../shared/gameData/CampaignIdentity.js').CampaignPlayerIdentity | undefined;

    // Read-time timeline context for branch filtering of summaries and
    // transcripts. Resolved lazily on first use; null marks "resolved to
    // nothing" so we do not retry a failed/costly load every read. Only
    // populated for v2 mod sessions (campaignIdentity present); legacy mod
    // sessions keep the pre-timeline always-visible behavior.
    private timelineReadContext: { registry: TimelineRegistry; currentNodeId?: string } | null | undefined;

    // Characters for which the branch-hidden summary count was already
    // logged, so the visibility message appears once per conversation.
    private branchFilterLogged: Set<number> = new Set();

    // §9.5 async resource loading: initializeResources() memoizes its run so the
    // loadHistory()/initialize() entry points share one pass instead of racing.
    private resourcesInitPromise: Promise<void> | null = null;

    // §9.3 P5.4 fix C1: requestKey UUID reused across retries of the same
    // close attempt; cleared when the close reaches terminal state.
    private currentCloseRequestKey: string | undefined;

    // AI-initiated conversation (mod marker `ai_speaks_first`): when the mod
    // named an initiating character, that character must produce the first
    // message of the conversation, deterministically. The flag is consumed
    // once so the forced turn runs at most once per conversation.
    private aiSpeakFirstHandled = false;


    memoryManager: MemoryManager;
    embeddingApiConnection!: ApiConnection;

    /** Fired (fire-and-forget) after new memories are inserted into the vector store. */
    public onMemoriesEmbedded?: () => void;


    constructor(gameData: GameData, config: Config, chatWindow: ChatWindow, votcDataPath: string, encoder: Tiktoken | null, memoryManager?: MemoryManager){
        this.encoder = encoder;
        console.log('Conversation initialized.');
        console.log(`[Conversation.ts CONSTRUCTOR] Initializing with scene: '${gameData.scene}'`);
        this.votcDataPath = votcDataPath;
        this.config = config;
        this.chatWindow = chatWindow;
        this.chatWindow.conversation = this;
        this.isOpen = true;
        this.gameData = gameData;
        this.messages = [];
        this.currentSummary = "";
        this.config = config;

        // Load translations
        const lang = this.config.language || 'en';
        this.translations = getTranslations(lang);
        this.notSpokenYetText = this.translations.chat.not_spoken || "Has not spoken yet";

        // Run-file manager is cheap (no blocking I/O beyond a mkdir guard) and is
        // used by loadConfig() below, so it stays in the constructor.

        this.runFileManager = new RunFileManager(this.config.userFolderPath);
        this.description = "";
        this.actions = [];

        // If character count is greater than 2, create empty messages for all non-player characters.
        if (gameData.characters.size > 2) {
            console.log(`Creating initial messages for ${gameData.characters.size - 1} non-player characters.`);
            gameData.characters.forEach((character) => {
                // VOTC-214: skip ghost characters (invalid ID or empty name) so they
                // never get a placeholder "Has not spoken yet" message.
                if (character.id !== gameData.playerID &&
                    Number.isFinite(character.id) && character.id > 0 &&
                    character.shortName && character.shortName.trim() !== '') {
                    const emptyMessage: Message = {
                        role: "assistant",
                        name: character.shortName,
                        content: this.notSpokenYetText,
                        characterId: character.id
                    };
                    this.messages.push(emptyMessage);
                    console.log(`Created empty message for character: ${character.shortName}`);
                }
            });
        }

        this.summaries = new Map<number, Summary[]>();
        this.summaryFileWatcher = new SummaryFileWatcher(); // Initialize file watcher
        this.letterManager = LetterManager.getInstance();
        this.letters = new Map<number, ILetter[]>();
        this.consecutiveActionsCount = 0; // Initialize consecutive actions counter
        this.lastActionMessageIndex = -1; // Initialize last action message index
        this.historicalConversations = []; // Initialize historical conversations array

        this.npcQueue = [];
        this.customQueue = null;
        this.isPaused = false;
        this.persistCustomQueue = false;
        this.actionInvolvedCharacterIds = new Set();
        this.isGenerating = false;
        this.abortController = null;
        this.pendingActions = new Map();
        this.executedActions = new Map();
        this.currentTurnTriggeredActions = new Set<string>();
        this.isGeneratingScene = false;
        this.pendingPlayerRequest = false;


        // §4.1, §9: capture immutable identity at conversation start. If the
        // snapshot has a v2 campaign id, timeline writes at close time are
        // possible. If not (legacy Mod), keep the player-only display paths;
        // summarize() will fail closed if a timeline write is attempted.
        try {
            this.campaignIdentity = requireCampaignIdentity({
                playerID: this.gameData.playerID,
                timelineSnapshotResult: this.gameData.timelineSnapshotResult
            });
        } catch (error) {
            if (error instanceof CampaignIdentityUnavailableError) {
                // Report but do not crash the conversation window; the close
                // path falls back to the close-only effect.
                reportCampaignIdentityUnavailable(error);
            } else {
                throw error;
            }
        }



        this.messages.forEach(msg => {
            if (msg.content === "Has not spoken yet") {
                msg.content = this.notSpokenYetText;
                const character = Array.from(this.gameData.characters.values()).find(c => c.shortName === msg.name);
                if (character) {
                    (msg as any).characterId = character.id;
                }
            }
        });


        // Assign API connections directly to class properties
        if (!this.config.textGenerationApiConnectionConfig) {
            console.error("CRITICAL: textGenerationApiConnectionConfig is missing from config! A dummy object has been created to prevent a crash, but the configuration is likely invalid.");
            this.config.textGenerationApiConnectionConfig = {
                connection: {
                    type: 'custom',
                    baseUrl: '',
                    key: '',
                    model: '',
                    apiKeys: {},
                    forceInstruct: false,
                    overwriteContext: false,
                    customContext: 0,
                } as any,
                parameters: {}
            };
        }
        if (!this.config.summarizationApiConnectionConfig) {
            console.error("CRITICAL: summarizationApiConnectionConfig is missing from config! A dummy object has been created to prevent a crash, but the configuration is likely invalid.");
            this.config.summarizationApiConnectionConfig = {
                connection: {
                    type: 'custom',
                    baseUrl: '',
                    key: '',
                    model: '',
                    apiKeys: {},
                    forceInstruct: false,
                    overwriteContext: false,
                    customContext: 0,
                } as any,
                parameters: {}
            };
        }
        if (!this.config.actionsApiConnectionConfig) {
            console.error("CRITICAL: actionsApiConnectionConfig is missing from config! A dummy object has been created to prevent a crash, but the configuration is likely invalid.");
            this.config.actionsApiConnectionConfig = {
                connection: {
                    type: 'custom',
                    baseUrl: '',
                    key: '',
                    model: '',
                    apiKeys: {},
                    forceInstruct: false,
                    overwriteContext: false,
                    customContext: 0,
                } as any,
                parameters: {}
            };
        }
        this.textGenApiConnection = new ApiConnection(this.config.textGenerationApiConnectionConfig.connection, this.config.textGenerationApiConnectionConfig.parameters, this.encoder);
        this.summarizationApiConnection = this.config.summarizationUseTextGenApi
            ? new ApiConnection(this.config.textGenerationApiConnectionConfig.connection, this.config.summarizationApiConnectionConfig.parameters, this.encoder)
            : new ApiConnection(this.config.summarizationApiConnectionConfig.connection, this.config.summarizationApiConnectionConfig.parameters, this.encoder);
        this.actionsApiConnection = this.config.actionsUseTextGenApi
            ? new ApiConnection(this.config.textGenerationApiConnectionConfig.connection, this.config.actionsApiConnectionConfig.parameters, this.encoder)
            : new ApiConnection(this.config.actionsApiConnectionConfig.connection, this.config.actionsApiConnectionConfig.parameters, this.encoder);

        // Quick Model connection for low-latency targeting decisions (Section 5.3).
        // Optional: missing config is tolerated; the call-site guard checks the model is set.
        if (!this.config.quickModelApiConnectionConfig) {
            this.config.quickModelApiConnectionConfig = {
                connection: {
                    type: 'custom',
                    baseUrl: '',
                    key: '',
                    model: '',
                    apiKeys: {},
                    forceInstruct: false,
                    overwriteContext: false,
                    customContext: 0,
                } as any,
                parameters: {}
            };
        }
        this.quickModelApiConnection = (this.config as any).quickModelUseTextGenApi
            ? new ApiConnection(this.config.textGenerationApiConnectionConfig.connection, this.config.quickModelApiConnectionConfig.parameters, this.encoder)
            : new ApiConnection(this.config.quickModelApiConnectionConfig.connection, this.config.quickModelApiConnectionConfig.parameters, this.encoder);

        // §9.5: loadConfig (API connections + actions) is deferred to
        // initializeResources(), which loadHistory()/initialize() await before the
        // chat payload is built. Keeps the constructor free of blocking file I/O.

        // Sanitize messages to remove any historical placeholders that may have leaked in.
        const currentCharacterIds = new Set(Array.from(this.gameData.characters.keys()));
        this.messages = this.messages.filter(msg => {
            const msgCharId = (msg as any).characterId;
            // Keep user messages (no characterId) or messages for characters in the current conversation.
            return !msgCharId || currentCharacterIds.has(msgCharId);
        });
        console.log(`Sanitized messages array. Kept ${this.messages.length} messages for current conversation characters.`);

        // Initialize diary generator
        this.diaryGenerator = new DiaryGenerator(this.config, this.votcDataPath, this.encoder);

        // Initialize Memory Systems.
        // Reuse the shared MemoryManager injected from main.ts (a second instance
        // against the same SQLite file was the VOTC deadlock suspect). The fallback
        // only exists for tests that construct Conversation directly.
        this.memoryManager = memoryManager ?? new MemoryManager(this.votcDataPath, getEffectiveEmbeddingDimension(this.config?.embeddingApiConnectionConfig?.connection));
        this.memoryCompactor = new MemoryCompactor(this.config);
    }



    /**
     * §9.5 UI loading optimization: all blocking file I/O that used to run in
     * the constructor (diary/summary directories, character maps, per-character
     * summary files, other-player summary import) moved here so the chat window
     * can open sooner. Memoized via resourcesInitPromise: main.ts awaits this
     * through loadHistory() before reading conversation.actions, while
     * initialize() awaits it too for direct-construction callers; both share a
     * single run. Fails soft: errors are logged and the conversation continues.
     */
    async initializeResources(): Promise<void> {
        if (this.resourcesInitPromise) {
            return this.resourcesInitPromise;
        }
        this.resourcesInitPromise = (async () => {
            try {
                const t0 = Date.now();

                // Ensure diary + summary directories exist for this player.
                const diariesBasePath = path.join(this.votcDataPath, 'diary_history');
                await fs.promises.mkdir(diariesBasePath, { recursive: true });
                const playerDiariesPath = path.join(diariesBasePath, this.gameData.playerID.toString());
                await fs.promises.mkdir(playerDiariesPath, { recursive: true });

                // Create/Update character map for the current player in the
                // conversation_summaries folder — critical for history loading on first run.
                const summaryMapPath = path.join(this.votcDataPath, 'conversation_summaries', this.gameData.playerID.toString(), '_character_map.json');
                let characterMap: { [key: string]: string } = {};
                try {
                    characterMap = JSON.parse(await fs.promises.readFile(summaryMapPath, 'utf8'));
                } catch (e: any) {
                    if (e?.code !== 'ENOENT') {
                        console.error(`Error parsing summary character map file, it will be overwritten: ${e}`);
                    }
                }
                // Add/update all characters from current gameData, but do not overwrite
                // existing entries: original names from when characters were first
                // encountered are crucial for parsing historical logs where
                // names/titles may have been different.
                this.gameData.characters.forEach((character) => {
                    if (!characterMap[character.id.toString()]) {
                        characterMap[character.id.toString()] = character.fullName;
                    }
                });
                await fs.promises.mkdir(path.dirname(summaryMapPath), { recursive: true });
                await fs.promises.writeFile(summaryMapPath, JSON.stringify(characterMap, null, '\t'));
                console.log(`Character map for summaries updated at ${summaryMapPath}`);

                // Also update the diary character map for consistency
                const diaryMapPath = path.join(playerDiariesPath, '_character_map.json');
                await fs.promises.writeFile(diaryMapPath, JSON.stringify(characterMap, null, '\t'));
                console.log(`Character map for diaries updated at ${diaryMapPath}`);

                const summariesBasePath = path.join(this.votcDataPath, 'conversation_summaries');
                await fs.promises.mkdir(summariesBasePath, { recursive: true });
                const playerSummaryPath = path.join(summariesBasePath, this.gameData.playerID.toString());
                await fs.promises.mkdir(playerSummaryPath, { recursive: true });

                // Load summaries for all non-player characters. The full set is kept
                // in memory (and rewritten verbatim when new summaries are appended):
                // this.summaries is the persistence source of truth, so filtering
                // other-branch records out of it would silently erase them from disk
                // on the next save. Branch filtering happens at prompt-consumption
                // time instead — see getBranchVisibleSummaries().
                for (const character of this.gameData.characters.values()) {
                    if (character.id === this.gameData.playerID) continue;
                    const summaryFilePath = path.join(playerSummaryPath, `${character.id.toString()}.json`);
                    let characterSummaries: Summary[] = [];
                    let missingSummaryFile = false;
                    try {
                        characterSummaries = JSON.parse(await fs.promises.readFile(summaryFilePath, 'utf8'));
                        characterSummaries.sort((a: any, b: any) => {
                            const dateA = parseGameDate(a.date)?.getTime() ?? 0;
                            const dateB = parseGameDate(b.date)?.getTime() ?? 0;
                            return dateB - dateA;
                        });
                        console.log(`Loaded and sorted ${characterSummaries.length} prior summaries for AI ID ${character.id} from ${summaryFilePath}.`);
                    } catch (e: any) {
                        if (e?.code === 'ENOENT') {
                            missingSummaryFile = true;
                        } else {
                            console.error(`Error parsing summary file for AI ID ${character.id}: ${e}`);
                        }
                    }
                    if (missingSummaryFile) {
                        await fs.promises.writeFile(summaryFilePath, JSON.stringify([], null, '\t'));
                        console.log(`No prior summaries found for AI ID ${character.id}. Initialized empty summaries file at ${summaryFilePath}.`);
                    }
                    this.summaries.set(character.id, characterSummaries);

                    // Set up file watching to automatically reload when the file changes.
                    this.summaryFileWatcher.watchFile(summaryFilePath, (updatedSummaries: Summary[]) => {
                        this.summaries.set(character.id, updatedSummaries);
                        console.log(`Automatically reloaded summaries for character ID ${character.id} due to file change`);
                    });

                    const characterLetters = this.letterManager.getLetters(String(this.gameData.playerID), String(character.id));
                    this.letters.set(character.id, characterLetters);
                    console.log(`Loaded ${characterLetters.length} letters for AI ID ${character.id}.`);
                }

                await this.checkForSummariesFromOtherPlayers();
                // loadConfig initializes the API connections and then loads actions;
                // it is the single owner of both, so no dedupe guard is needed.
                await this.loadConfig();

                console.log(`Conversation resources initialized in ${Date.now() - t0}ms.`);
            } catch (error) {
                // Fail soft: the conversation still opens; prompt context may be
                // thinner than ideal but the UI is not blocked on disk errors.
                console.error('Failed to initialize conversation resources:', error);
            }
        })();
        return this.resourcesInitPromise;
    }

    public async initialize(): Promise<void> {
        // §9.5: ensure file-backed resources are ready before generation starts.
        // No-op when loadHistory() already ran initializeResources().
        await this.initializeResources();
        // Load compacted memories from disk to restore state
        if (this.config.enableMemoryCompaction) {
            await this.memoryCompactor.loadFromDisk(String(this.gameData.playerID), this.gameData.date);
        }

        // If scene description generation is enabled, generate it at the start of the conversation.
        // Detached (not awaited) so the chat UI becomes interactive immediately; the renderer
        // already tolerates late 'scene-description' events, and failures degrade gracefully.
        if (this.config.generateSceneDescription) {
            void this.generateSceneDescription(true).catch(err => {
                console.error('Scene description generation failed (non-fatal):', err);
            });
        }

        // If auto-generate suggestions is enabled, generate them at the start of the conversation.
        if (this.config.autoGenerateSuggestions) {
            // If scene description generation is also enabled, it will trigger suggestion generation after completion.
            if (!this.config.generateSceneDescription) {
                // If scene description generation is not enabled, generate suggestions directly.
                void this.generateInitialSuggestions().catch(err => {
                    console.error('Failed to generate initial suggestions:', err);
                });
            }
        }
        void this.initiateConversation().catch(err => {
            console.error('Failed to initiate conversation:', err);
        });
    }

    /**
     * Branch-filtered view of one character's summaries for prompt feeding.
     * The underlying this.summaries set stays complete (it is rewritten
     * verbatim when new summaries are saved); filtering here means hidden
     * other-branch records survive on disk and reappear when their branch
     * is loaded again. Returns the full set for legacy mod sessions.
     */
    getBranchVisibleSummaries(characterId: number): Summary[] {
        const all = this.summaries.get(characterId) || [];
        const context = this.resolveTimelineReadContext();
        if (!context) {
            return all;
        }
        const visible = filterSummariesForCheckpoint(all, this.gameData.votcCheckpointEpoch)
            .filter((summary) => isRecordVisibleForContext(
                context.registry,
                context.currentNodeId,
                summary,
                this.gameData.votcCheckpointEpoch
            ));
        const hiddenCount = all.length - visible.length;
        if (hiddenCount > 0 && !this.branchFilterLogged.has(characterId)) {
            this.branchFilterLogged.add(characterId);
            console.log(`Timeline visibility hid ${hiddenCount} of ${all.length} summaries for AI ID ${characterId} (other branches).`);
        }
        return visible;
    }

    /**
     * Resolve the campaign timeline registry + current node for read-time
     * branch filtering (summaries, prompt transcripts). Returns null for
     * legacy mod sessions (no campaignIdentity) and on load failure, where
     * the caller must keep pre-timeline always-visible behavior. The result
     * is cached for the lifetime of the conversation; a null result is also
     * cached so a failed load is not retried on every read.
     */
    private resolveTimelineReadContext(): { registry: TimelineRegistry; currentNodeId?: string } | null {
        if (this.timelineReadContext !== undefined) {
            return this.timelineReadContext;
        }
        if (!this.campaignIdentity) {
            this.timelineReadContext = null;
            return null;
        }
        try {
            const context = buildContextFromGameData(this.gameData);
            const loadResult = loadCampaignStore(app.getPath('userData'), this.campaignIdentity);
            if (loadResult.status === 'found') {
                this.timelineReadContext = { registry: loadResult.store, currentNodeId: context.timelineNodeId };
            } else if (loadResult.status === 'missing') {
                // Fresh campaign: no graph yet. Stamped records cannot belong
                // to this campaign and are hidden; unstamped legacy records
                // stay visible through the epoch/empty-node-id paths.
                this.timelineReadContext = { registry: new TimelineRegistry(String(this.gameData.playerID)), currentNodeId: context.timelineNodeId };
            } else {
                console.error(`[Conversation] Campaign timeline registry corrupt at ${loadResult.filePath}; skipping branch filtering of summaries/transcripts.`);
                this.timelineReadContext = null;
            }
        } catch (error) {
            console.error('[Conversation] Failed to resolve timeline read context; skipping branch filtering:', error);
            this.timelineReadContext = null;
        }
        return this.timelineReadContext;
    }

    public async loadHistory(): Promise<void> {
        // §9.5: load file-backed resources even when history display is disabled —
        // main.ts reads conversation.actions right after this call to build the
        // chat payload.
        await this.initializeResources();
        if (!this.config.showPreviousConversations || this.config.disableHistoricalConversations) {
            console.log('Historical conversation loading is disabled.');
            return;
        }

        const historyDir = path.join(this.votcDataPath, 'conversation_history', this.gameData.playerID.toString());
        if (!fs.existsSync(historyDir)) {
            return;
        }

        const allCharacterIds = Array.from(this.gameData.characters.keys());
        // Load up to the history-window limit: the window renders all of
        // these, while the prompt path re-slices to maxHistoricalConversations
        // in withLimitedHistory(). The timeline read context scopes tagged
        // transcripts to the current branch (sibling-branch conversations are
        // hidden, exactly like the history viewer).
        const timelineReadContext = this.resolveTimelineReadContext();
        const historyFiles = await listPromptTranscriptFiles(
            this.gameData.playerID.toString(),
            allCharacterIds,
            this.config.maxConversationsInHistoryWindow,
            this.gameData.votcCheckpointEpoch,
            this.campaignIdentity,
            timelineReadContext?.registry,
            timelineReadContext?.currentNodeId
        );

        this.chatWindow.window.webContents.send('historical-conversations-loading', true);

        const globalCharacterMap = await readCharacterMap(this.votcDataPath, this.gameData.playerID.toString());
        const initialBatch: any[] = [];
        const remainingFiles: any[] = [];
        const INITIAL_BATCH_SIZE = 3; // Using 3 as requested for the initial synchronous load.
        let validConversationsFound = 0;

        for (const fileInfo of historyFiles) {
            // This loop correctly stops collecting files once the total number of *valid* conversations
            // (those with actual dialogue) reaches the user's configured limit.
            if (validConversationsFound >= this.config.maxConversationsInHistoryWindow) {
                console.log(`Reached window history limit of ${this.config.maxConversationsInHistoryWindow}. Stopping file processing.`);
                break;
            }

            // Each file is parsed to check for content *before* it is counted.
            const parsedConv = await this._parseHistoryFile(fileInfo, historyDir, globalCharacterMap);

            if (parsedConv) {
                // This is a valid conversation. It will be added to either the initial sync batch
                // or the async batch.
                if (initialBatch.length < INITIAL_BATCH_SIZE) {
                    initialBatch.push(parsedConv);
                } else {
                    // Files for async loading are collected here.
                    remainingFiles.push(fileInfo);
                }
                validConversationsFound++;
            }
        }

        // The initial batch is newest-to-oldest.
        this.historicalConversations = initialBatch;
        console.log(`Loaded initial batch of ${this.historicalConversations.length} historical conversations.`);

        // This will be sent to the renderer in the main 'chat-start' payload.
        // Now, start loading the rest in the background.
        this._loadRemainingHistory(remainingFiles, historyDir, globalCharacterMap);
    }

    private _loadRemainingHistory(files: any[], historyDir: string, globalCharacterMap: Map<string, string>): void {
        console.log(`Starting to load ${files.length} remaining historical conversations in the background.`);
        if (files.length === 0) {
            this.chatWindow.window.webContents.send('historical-conversations-loading', false);
            return;
        }

        const BATCH_SIZE = 3;
        let fileIndex = 0;

        const processNextBatch = async () => {
            if (fileIndex >= files.length) {
                this.chatWindow.window.webContents.send('historical-conversations-loading', false);
                console.log('Finished loading all remaining historical conversations.');
                return;
            }

            const batchFiles = files.slice(fileIndex, fileIndex + BATCH_SIZE);
            fileIndex += BATCH_SIZE;

            const loadedConvs: any[] = [];
            for (const fileInfo of batchFiles) {
                const parsedConv = await this._parseHistoryFile(fileInfo, historyDir, globalCharacterMap);
                if (parsedConv) {
                    loadedConvs.push(parsedConv);
                }
            }

            if (loadedConvs.length > 0) {
                // Append the older conversations to the main history array
                this.historicalConversations.push(...loadedConvs);
                // Send the newly loaded conversations to the UI to be prepended.
                this.chatWindow.window.webContents.send('historical-conversations-update', loadedConvs);
                console.log(`Asynchronously loaded and sent a batch of ${loadedConvs.length} historical conversations.`);
            }

            // Schedule the next batch without blocking the main thread
            setTimeout(processNextBatch, 1000);
        };

        // Start the process
        processNextBatch();
    }

    private async _parseHistoryFile(fileInfo: { fileName: string }, historyDir: string, globalCharacterMap: Map<string, string>): Promise<any | null> {
        const filePath = path.join(historyDir, fileInfo.fileName);
        try {
            const content = fs.readFileSync(filePath, 'utf8');
            const lines = content.split('\n');

            let currentDate = this.gameData.date;
            let currentScene = "";
            let currentLocation = "";
            const fileMessages: Message[] = [];
            const characterNames: string[] = [];
            let currentMessage: Message | null = null;

            const narrativeLabels = { en: "[Narrative]:", zh: "[旁白]:", ru: "[Повествование]:", fr: "[Récit]:", es: "[Narrativa]:", de: "[Erzählung]:", ja: "[ナラティブ]:", ko: "[내레이션]:", pl: "[Narracja]:", pt: "[Narrativa]:" };
            const narrativeRegex = new RegExp(`^(${Object.values(narrativeLabels).map(v => v.replace(/[\[\]:]/g, '\\$&')).join('|')})`);
            const actionLabel = getEffectivePrompts(this.config, this.votcDataPath, this.gameData)?.actionTriggeredPrompt || "\\[Action Triggered\\]:";
            const actionRegex = new RegExp(`^${actionLabel.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&')}\\s*(.*)`);

            const historyCharacterIds = fileInfo.fileName.split('_').slice(0, -1);
            const historicalSpeakerNames = new Set<string>();
            historyCharacterIds.forEach((id: string) => {
                const charFromCurrentData = this.gameData.characters.get(parseInt(id, 10));
                if (charFromCurrentData) {
                    historicalSpeakerNames.add(charFromCurrentData.fullName);
                    historicalSpeakerNames.add(charFromCurrentData.shortName);
                }
                const historicalName = globalCharacterMap.get(id);
                if (historicalName) historicalSpeakerNames.add(historicalName);
            });
            historicalSpeakerNames.add(this.gameData.playerName);
            const uniqueSpeakerNames = [...historicalSpeakerNames].filter(Boolean);
            const speakerRegex = new RegExp(`^(${uniqueSpeakerNames.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')}):`);

            for (let line of lines) {
                if (line.startsWith('Date:')) { currentDate = line.replace('Date:', '').trim(); continue; }
                if (line.startsWith('Scene:')) { currentScene = line.replace('Scene:', '').trim(); continue; }
                if (line.startsWith('Location:')) { currentLocation = line.replace('Location:', '').trim(); continue; }

                const narrativeMatch = line.match(narrativeRegex);
                if (narrativeMatch) {
                    if (currentMessage) {
                        const narrative = line.substring(narrativeMatch[0].length).trim();
                        if (!currentMessage.narrative) currentMessage.narrative = "";
                        currentMessage.narrative += narrative + "\n";
                    }
                    continue;
                }

                const actionMatch = line.match(actionRegex);
                if (actionMatch) {
                    if (currentMessage) {
                        if (!(currentMessage as any).actions) (currentMessage as any).actions = [];
                        (currentMessage as any).actions.push({ actionName: '', chatMessage: actionMatch[1].trim(), chatMessageClass: 'neutral-action-message' });
                    }
                    continue;
                }

                const speakerMatch = line.match(speakerRegex);
                if (speakerMatch) {
                    if (currentMessage) fileMessages.push({ ...currentMessage, content: currentMessage.content.trim() });
                    const name = speakerMatch[1].trim();
                    if (!characterNames.includes(name)) characterNames.push(name);
                    currentMessage = {
                        role: (name === this.gameData.playerName.replace(/\s+/g, '')) ? 'user' : 'assistant',
                        name: name,
                        content: line.substring(speakerMatch[0].length).trim()
                    };
                } else if (line.trim()) {
                    if (currentMessage) {
                        currentMessage.content += '\n' + line;
                    } else {
                        fileMessages.push({ role: 'system', name: '', content: line.trim() });
                    }
                }
            }
            if (currentMessage) fileMessages.push({ ...currentMessage, content: currentMessage.content.trim() });

            if (fileMessages.length > 0) {
                return { date: currentDate, scene: currentScene, location: currentLocation, characters: characterNames, messages: fileMessages };
            }
            return null;
        } catch (error) {
            console.error(`Error parsing history file ${fileInfo.fileName}: ${error}`);
            return null;
        }
    }

    private async withLimitedHistory<T>(callback: () => Promise<T>): Promise<T> {
        const originalHistory = this.historicalConversations;
        // Slice the most recent conversations for the prompt
        this.historicalConversations = originalHistory.slice(-this.config.maxHistoricalConversations);
        try {
            return await callback();
        } finally {
            this.historicalConversations = originalHistory;
        }
    }

    pushMessage(message: Message): void{
        if (!message.id) {
            message.id = randomUUID();
        }

        // If the user provides bracketed instructions, replace pronouns to avoid LLM confusion.
        if (message.role === 'user' && message.content.includes('[') && message.content.includes(']')) {
            const player = this.gameData.getPlayer();
            if (player) {
                const originalContent = message.content;

                message.content = originalContent.replace(/\[([^\]]*)\]/g, (match, insideBrackets) => {
                    let processedText = insideBrackets;

                    // Replace "I", "me", "my" with player's name
                    processedText = processedText.replace(/\bmy\b/gi, player.fullName + "'s");
                    processedText = processedText.replace(/\b(I|me)\b/gi, player.fullName);

                    // Determine the target for "you"
                    let targetCharacter: Character | undefined;
                    const otherCharacters = Array.from(this.gameData.characters.values()).filter(c => c.id !== this.gameData.playerID);
                    const targetIds = (message as any).targetCharacterIds as number[] | undefined;

                    if (targetIds && targetIds.length === 1) {
                        // If there's an explicit single target from the UI
                        targetCharacter = this.gameData.getCharacterById(targetIds[0]);
                    } else if (otherCharacters.length === 1) {
                        // If there's only one other character in the conversation
                        targetCharacter = otherCharacters[0];
                    }
                    // If multiple other characters and no explicit target, "you" is ambiguous. We won't replace it.

                    if (targetCharacter) {
                        // Replace "you", "your" with target character's name
                        processedText = processedText.replace(/\byour\b/gi, targetCharacter.fullName + "'s");
                        processedText = processedText.replace(/\byou\b/gi, targetCharacter.fullName);
                    }

                    return `[${processedText}]`;
                });

                if (originalContent !== message.content) {
                    console.log(`Replaced pronouns in user instruction. Original: "${originalContent}", New: "${message.content}"`);
                }
            }
        }

        // If this is an AI message, try to remove a placeholder
        if (message.role === 'assistant' && (message as any).characterId) {
            const characterId = (message as any).characterId;
            const placeholderIndex = this.messages.findIndex(
                msg => (msg as any).characterId === characterId && msg.content === this.notSpokenYetText
            );

            if (placeholderIndex !== -1) {
                this.messages.splice(placeholderIndex, 1); // Remove the placeholder
                console.log(`Removed placeholder for character ID ${characterId}.`);
            }
        }

        this.messages.push(message); // Always push the new message to the end

        console.log(`Message processed for conversation. Role: ${message.role}, Name: ${message.name}, Content length: ${message.content.length}`);

        // Reset consecutive actions counter when player sends a message
        if (message.role === "user") {
            this.consecutiveActionsCount = 0;
            this.currentTurnTriggeredActions.clear();
            // The player has spoken: the forced AI-initiated first turn can no
            // longer apply to this conversation.
            this.aiSpeakFirstHandled = true;
            console.log('Player message sent, resetting consecutive actions count and duplicate action check.');
        }
    }


    async generateAIsMessages() {
        if (this.isGeneratingScene) {
            console.log('Scene is currently generating. Queuing player request to be processed after.');
            this.pendingPlayerRequest = true;
            // We do NOT send 'generation-finished' here. The input is already disabled by the renderer
            // when the user sent their message. The 'finally' block of generateSceneDescription will
            // process this pending request, and the subsequent call to generateAIsMessages will
            // correctly re-enable the input upon completion.
            return;
        }
        if (this.isGenerating) {
            console.log('Already generating AI messages. Queuing request to run after current generation finishes.');
            this.pendingPlayerRequest = true;
            // Do NOT send 'generation-finished' here: generation is still in progress,
            // and the renderer should keep showing loading dots / status until it completes.
            return;
        }

        // Proactive compaction check
        if (this.memoryCompactor && this.config.enableMemoryCompaction) {
            const tokenCount = await this.calculateBasePromptTokens();
            const contextSize = this.textGenApiConnection.context || 8192;
            if (this.memoryCompactor.shouldTriggerCompaction(this.messages, tokenCount, contextSize)) {
                console.log('Context usage is over the threshold, triggering pre-emptive compaction.');
                await this.resummarize();
            }
        }

        this.isGenerating = true;
        this.abortController = new AbortController();
        try {
            // Ensure NPC queue is filled before determining targets.
            this.fillNpcQueue();

            // AI-initiated conversation: the initiating character speaks first,
            // deterministically, before any random/first-user logic can pick a
            // different speaker. Runs at most once per conversation; the
            // existing finally block still emits generation-finished.
            if (await this.speakFirstIfAiInitiated()) {
                return;
            }

            const targetedCharacters = await this.determineTargetedCharacters();

            const lastMessage = this.messages.length > 0 ? this.messages[this.messages.length - 1] : null;

            // Determine if we should check for actions immediately, before an AI's conversational reply.
            const userMessages = this.messages.filter(m => m.role === 'user');
            const isFirstUserTurn = userMessages.length === 1 && lastMessage?.role === 'user';
            const isDirectActionSyntax = lastMessage?.role === 'user' && (/\[(.*?)\]/.test(lastMessage.content) || /\*(.*?)\*/.test(lastMessage.content));

            if (lastMessage && lastMessage.role === 'user' && (isFirstUserTurn || isDirectActionSyntax)) {
                const reason = isFirstUserTurn ? "first user turn" : "direct action syntax";
                console.log(`Performing immediate action check due to: ${reason}.`);

                // If multiple targets, pick the first. If none, fallback to main AI.
                const targetId = targetedCharacters.length > 0 ? targetedCharacters[0].id : this.gameData.aiID;
                const sourceId = this.gameData.playerID;

                const collectedActions = await checkActions(this, sourceId, targetId);

                // If actions were found, we treat that as the "response" and bypass the normal AI chat reply.
                if (collectedActions.length > 0) {
                    console.log('Actions triggered on immediate check. Bypassing conversational reply.');
                    this.executedActions.set(lastMessage.id!, collectedActions);
                    this.actionInvolvedCharacterIds.add(sourceId);
                    this.actionInvolvedCharacterIds.add(targetId);
                    this.consecutiveActionsCount++;
                    this.lastActionMessageIndex = this.messages.length - 1;

                    let playerNarrative: Message | null = null;
                    if (this.config.narrativeEnable) {
                        playerNarrative = await generateNarrative(this, collectedActions);
                    }

                    if (playerNarrative) {
                        this.pushMessage(playerNarrative);
                    }
                    this.chatWindow.window.webContents.send('actions-receive', collectedActions, playerNarrative, false);

                    // End generation here since we handled the direct action.
                    this.isGenerating = false;
                    return;
                } else {
                    console.log('No actions triggered on immediate check. Proceeding with normal AI response.');
                }
            }

            this.aiToAiTurnLimit = 0;
            console.log('Starting generation of AI messages for all characters.');

            const isNowSelfTalk = this.gameData.characters.size === 1 && this.gameData.characters.has(this.gameData.playerID);

            // Special case for self-talk (player character is the AI character)
            if (isNowSelfTalk) {
                console.log('Self-talk session detected. Generating internal monologue for player character.');
                const playerCharacter = this.gameData.getPlayer();
                const messages = await this.processCharacterList([playerCharacter], false);
                for (const message of messages.messages) {
                    if (message) {
                        this.pushMessage(message);
                        this.chatWindow.window.webContents.send('message-receive', message, false);
                    }
                }
                this.chatWindow.window.webContents.send('actions-receive', [], "");
                console.log('Finished generating self-talk message.');
                return;
            }

            const respondedCharacterIds = new Set<number>();
            const allGeneratedMessages: Message[] = [];
            const allTurnActions: ActionResponse[] = [];

            // If the player's message contains action syntax, check for actions before the AI responds.
            // This ensures detection even if AI generation produces no messages, and avoids the old
            // problem of skipping the AI response entirely when actions were found.
            let playerActionsAlreadyChecked = false;
            const isAiFirstTurn = !this.messages.some(m => m.role === 'user');
            if (this.config.actionsEnableAll && this.gameData.playerID !== this.gameData.aiID && !isAiFirstTurn) {
                const lastMessage = this.messages.length > 0 ? this.messages[this.messages.length - 1] : null;
                if (lastMessage && lastMessage.role === 'user' &&
                    (/\[(.*?)\]/.test(lastMessage.content) || /\*(.*?)\*/.test(lastMessage.content))) {
                    console.log('Direct action detected in player message. Checking actions before AI responds.');
                    const targetId = targetedCharacters.length > 0 ? targetedCharacters[0].id : this.gameData.aiID;
                    const sourceId = this.gameData.playerID;

                    if (this.consecutiveActionsCount < this.config.maxConsecutiveActions) {
                        const collectedActions = await checkActions(this, sourceId, targetId);
                        if (collectedActions.length > 0) {
                            this.executedActions.set(lastMessage.id!, collectedActions);
                            allTurnActions.push(...collectedActions);
                            this.actionInvolvedCharacterIds.add(sourceId);
                            this.actionInvolvedCharacterIds.add(targetId);
                            this.consecutiveActionsCount++;
                            this.lastActionMessageIndex = this.messages.length - 1;
                        }
                    }
                    playerActionsAlreadyChecked = true;
                }
            }

            // Step 1: Get and process targeted characters
            if (targetedCharacters.length > 0) {
                const { messages, actions } = await this.processCharacterList(targetedCharacters, false, playerActionsAlreadyChecked, !isAiFirstTurn);
                allGeneratedMessages.push(...messages.filter(m => m !== null) as Message[]);
                allTurnActions.push(...actions);
                messages.forEach(msg => {
                    if (msg) {
                        respondedCharacterIds.add((msg as any).characterId);
                    }
                });
            } else {
                // If no one is targeted, one random character responds
                console.log('No specific targets. Processing one random character from the queue.');
                const shuffledQueue = [...this.npcQueue].sort(() => Math.random() - 0.5);
                if (shuffledQueue.length > 0) {
                    const { messages, actions } = await this.processCharacterList([shuffledQueue[0]], false, playerActionsAlreadyChecked, !isAiFirstTurn);
                    allGeneratedMessages.push(...messages.filter(m => m !== null) as Message[]);
                    allTurnActions.push(...actions);
                    messages.forEach(msg => {
                        if (msg) {
                            respondedCharacterIds.add((msg as any).characterId);
                        }
                    });
                }
            }

            // Step 2: Get and process non-targeted characters
            const nonTargetedCharacters = this.npcQueue.filter(c => !respondedCharacterIds.has(c.id));
            const respondingCharacters: Character[] = [];

            // Decide if ANY non-targeted character should respond.
            // When the player explicitly targeted a character, that target owns
            // the turn: the random non-targeted chance is bypassed entirely so
            // the reply comes from the selected character only.
            // Find the last user message to check for explicit targeting
            const lastUserMessage = [...this.messages].reverse().find(m => m.role === 'user');
            const hasExplicitTarget = Boolean((lastUserMessage as any)?.targetCharacterIds);
            const willAnyRespond = !hasExplicitTarget &&
                Math.random() < (this.config.nonTargetedCharacterResponseChance / 100);

            if (willAnyRespond && nonTargetedCharacters.length > 0) {
                console.log(`A non-targeted character will respond based on chance.`);
                // Select one random character from the available non-targeted characters
                const randomIndex = Math.floor(Math.random() * nonTargetedCharacters.length);
                const selectedCharacter = nonTargetedCharacters[randomIndex];
                respondingCharacters.push(selectedCharacter);
                console.log(`Selected non-targeted character to respond: ${selectedCharacter.shortName}`);
            } else {
                console.log(`No non-targeted character will respond this turn.`);
            }

            if (respondingCharacters.length > 0) {
                const { messages, actions } = await this.processCharacterList(respondingCharacters, true, playerActionsAlreadyChecked, !isAiFirstTurn);
                allGeneratedMessages.push(...messages.filter(m => m !== null) as Message[]);
                allTurnActions.push(...actions);
            }

            // Clear queue display after all characters in this turn have been processed
            this.chatWindow.window.webContents.send('queue-update', [], null);

            // Immediately re-enable the user's input before generating narrative
            this.chatWindow.window.webContents.send('generation-finished', true);

            // Send actions for player-directed part to re-enable user input
            let playerNarrative: Message | null = null;
            if (allTurnActions.length > 0 && this.config.narrativeEnable) {
                playerNarrative = await generateNarrative(this, allTurnActions);
                if (playerNarrative) {
                    this.pushMessage(playerNarrative);
                }
            }
            this.chatWindow.window.webContents.send('actions-receive', allTurnActions, playerNarrative, false);

            // --- AI-to-AI conversation starts here, in the background ---
            this.handleAiToAiConversation(allGeneratedMessages).catch(err => {
                console.error("Error in background AI-to-AI conversation:", err);
            });

            console.log('Finished generating and sending all AI messages to player.');

            // If suggestions are enabled, generate them now.
            if (this.config.autoGenerateSuggestions) {
                await this.generateInitialSuggestions();
            }
        } catch (error) {
            if (isAbortError(error)) {
                console.log('generateAIsMessages was cancelled.');
                // The UI notification is handled in cancelGeneration(), so we do nothing here.
            } else {
                console.error('An error occurred during AI message generation:', error);
                this.chatWindow.window.webContents.send('error-message', error instanceof ChatGPTError ? error.message : 'An unexpected error occurred during generation.');
            }
        }
        finally {
            this.isGenerating = false;
            this.abortController = null;

            if (this.pendingPlayerRequest) {
                console.log('Processing queued player request after generation finished.');
                this.pendingPlayerRequest = false;
                // do not send 'generation-finished' yet
                setTimeout(() => this.generateAIsMessages(), 0);
            } else {
                // Notify the frontend that generation is complete to re-enable the input field.
                this.chatWindow.window.webContents.send('generation-finished', true);

                // After the turn, calculate the new base prompt size and send it to the UI
                const newBaseTokens = await this.calculateBasePromptTokens();
                this.chatWindow.window.webContents.send('update-base-tokens', newBaseTokens);
            }
        }
    }


    fillNpcQueue(): void {
        // Silenced characters are excluded so they never respond when spoken to
        // or get picked as random responders (covers the AI-starts-conversation path).
        // Also exclude characters with invalid IDs or empty names to prevent ghosts.
        this.npcQueue = Array.from(this.gameData.characters.values()).filter(
            (character) => 
                character.id !== this.gameData.playerID &&
                Number.isFinite(character.id) &&
                character.id > 0 &&
                character.shortName &&
                character.shortName.trim() !== '' &&
                !this.gameData.silencedCharacterIds?.has(character.id)
        );
        console.log(`NPC queue filled with ${this.npcQueue.length} characters.`);
    }

    /**
     * Builds the user payload for the Quick Model targeting prompt (Section 5.2):
     * the player's message plus the candidate character list.
     */
    private buildTargetingPrompt(lastMessage: Message): string {
        // Include each candidate's title and their relationship to the player so
        // the model can resolve address-by-title ("my son", "the duke") as well
        // as address-by-name. The `- ID <n>: <fullName> (short: <shortName>)`
        // prefix is kept intact; extras are appended after it.
        const player = this.gameData.getPlayer();
        const candidateLines = this.npcQueue
            .map(c => {
                const parts = [`- ID ${c.id}: ${c.fullName} (short: ${c.shortName})`];
                if (c.primaryTitle) parts.push(`title: ${c.primaryTitle}`);
                const relationship = player?.relatives?.find(r => r.id === c.id)?.relationship;
                if (relationship) parts.push(`relationship to player: ${relationship}`);
                return parts.join(', ');
            })
            .join('\n');
        return `Player message: "${lastMessage.content}"\nCandidates:\n${candidateLines}`;
    }

    /**
     * Parses the Quick Model targeting response. Fence-strip -> first-JSON-object
     * extract -> npcQueue ID validation -> confidence gate. Never throws: returns
     * the matched Character or null, keeping determineTargetedCharacters total.
     */
    private parseQuickModelTarget(raw: string): Character | null {
        const MIN_CONFIDENCE = 0.7;
        try {
            // Strip markdown fences and extract the first {...} block.
            const cleaned = raw.replace(/```(?:json)?/gi, '');
            const start = cleaned.indexOf('{');
            const end = cleaned.lastIndexOf('}');
            if (start === -1 || end <= start) return null;
            const parsed = JSON.parse(cleaned.substring(start, end + 1));

            const id = Number(parsed?.targetCharacterId);
            const confidence = Number(parsed?.confidence);
            if (!Number.isFinite(id)) return null;
            if (!Number.isFinite(confidence) || confidence < MIN_CONFIDENCE) return null;

            const character = this.npcQueue.find(c => c.id === id);
            if (!character) return null;
            return character;
        } catch {
            return null;
        }
    }

    async determineTargetedCharacters(): Promise<Character[]> {
        console.log('Determining targeted characters...');
        // Find the last message sent by the user to ensure we don't analyze a system message.
        const lastMessage = [...this.messages].reverse().find(m => m.role === 'user');

        // Only check for targets if a user message was found.
        if (!lastMessage) {
            console.log('No user message found in history, skipping targeting.');
            return [];
        }
        console.log(`Analyzing user message for targets: "${lastMessage.content}"`);

// 1. Prioritize explicit targets from UI (passed as targetCharacterIds)
        const targetIds = (lastMessage as any).targetCharacterIds as number[] | undefined;
        if (targetIds && targetIds.length > 0 && targetIds.some(id => !isNaN(id))) { // Check if there are actual numbers
            const explicitTargets = new Set<Character>();
            const droppedIds: number[] = [];
            targetIds.forEach(id => {
                const char = this.npcQueue.find(c => c.id === id);
                if (char) {
                    explicitTargets.add(char);
                } else {
                    droppedIds.push(id);
                }
            });
            if (droppedIds.length > 0) {
                // Bug A: selected characters may have left/died/been silenced; fail visibly.
                const msg = `Selected target character(s) ${droppedIds.join(', ')} are not available in this conversation.`;
                console.warn(`[Targeting] ${msg}`);
                this.chatWindow.window.webContents.send('error-message', msg);
            }
            if (explicitTargets.size > 0) {
                console.log(`[Targeting] Explicit UI target(s): ${Array.from(explicitTargets).map(c => c.shortName).join(', ')}`);
                return Array.from(explicitTargets);
            }
            console.log('[Targeting] No explicit UI targets resolved; falling back to detection.');
        }

        // 2. Quick Model LLM targeting (opt-in). One small completion per untargeted
        // turn; any failure falls through to fuzzy matching (Section 5.4).
        const quickModelEnabled = (this.config as any).enableQuickModelTargeting === true;
        const quickModelConfigured = Boolean(this.quickModelApiConnection &&
            (this.quickModelApiConnection as any).model &&
            (this.quickModelApiConnection as any).model !== '');
        if (quickModelEnabled && quickModelConfigured) {
            try {
                const prompt: Message[] = [{
                    role: 'system',
                    content: 'You decide which character a player is addressing in a conversation.\nGiven the player\'s message and the candidate list, pick the single most likely addressee.\nRules:\n- Judge by names, titles, relationship terms, and context - not by generic rank words alone.\n- If the message does not clearly address one candidate, return null.\nRespond with ONLY minified JSON, no markdown:\n{"targetCharacterId": <candidate id or null>, "confidence": <0.0-1.0>}'
                }, {
                    role: 'user',
                    content: this.buildTargetingPrompt(lastMessage)
                }];
                // 5s timeout: the feature exists to be faster than the main generation.
                const result = await this.quickModelApiConnection.complete(
                    prompt, false, { max_tokens: 64 },
                    undefined, this.abortController?.signal, 5000
                );
                const raw = typeof result === 'string' ? result : ((result as any)?.content ?? '');
                const target = this.parseQuickModelTarget(raw);
                if (target) {
                    console.log(`[Targeting] Quick Model selected ${target.shortName} (ID: ${target.id}).`);
                    return [target];
                }
                console.log('[Targeting] Quick Model returned no valid target; falling back to fuzzy matching.');
            } catch (error) {
                if (isAbortError(error)) throw error;
                console.error('[Targeting] Quick Model call failed; falling back to fuzzy matching:', error);
            }
        }

        // 3. Improved fuzzy matching fallback.
        console.log('No target resolved yet. Performing fuzzy matching...');
        const messageContent = lastMessage.content.toLowerCase();
        const words = messageContent.replace(/[.,!?;:]/g, '').split(/\s+/).filter(w => w.length > 2); // Clean punctuation and split into words
        console.log(`Words from message to check: [${words.join(', ')}]`);

        const potentialTargets = new Map<Character, number>(); // Map of Character to confidence score
        const FUZZY_MATCH_THRESHOLD = 0.75; // Lowered threshold slightly to catch more matches
        const SUBSTRING_CONFIDENCE = 0.9;
        // Weighted scoring: a character's own name is the strongest signal that
        // the player is addressing them, relationship terms are next, and
        // titles/ranks are the weakest because many characters share them.
        const NAME_TOKEN_WEIGHT = 2.0;
        const RELATIONSHIP_TOKEN_WEIGHT = 1.5;
        const TITLE_TOKEN_WEIGHT = 0.5;
        // Stopwords are now loaded from localization files (system.targeting_stopwords).
        // This allows per-language tuning and avoids hardcoded English-only lists.
        const STOPWORDS = new Set([
            'the', 'of', 'a', 'an', 'in', 'on', 'at', 'for', 'to', 'and', 'le', 'la', 'de', 'my', 'your'
        ]);
        // Locale-aware stopwords (merged over the English base).
        const localeStopwords = this.translations?.system?.targeting_stopwords;
        if (Array.isArray(localeStopwords)) {
            localeStopwords.forEach((w: any) => {
                if (typeof w === 'string' && w.length > 0) STOPWORDS.add(w.toLowerCase());
            });
        }
        if (Array.isArray(localeStopwords)) {
            localeStopwords.forEach((w: any) => {
                if (typeof w === 'string' && w.length > 0) STOPWORDS.add(w.toLowerCase());
            });
        }

        for (const character of this.npcQueue) {
            let highestConfidence = 0;
            console.log(`\nChecking character: ${character.shortName} (ID: ${character.id})`);

            // Titles/ranks like "feudal_count" are compound identifiers; split them
            // so individual meaningful tokens can match (rank words themselves are
            // filtered by STOPWORDS).
            const tokenize = (value: string): string[] =>
                value.toLowerCase().split(/[\s_-]+/).filter(Boolean);

            // Weighted checkables: name tokens carry the strongest signal,
            // relationship terms next, titles/ranks last (shared by many).
            const checkables: { token: string, weight: number }[] = [
                character.fullName,
                character.shortName,
                character.firstName
            ].filter(Boolean).flatMap(tokenize).map(token => ({ token, weight: NAME_TOKEN_WEIGHT }));

            [
                character.primaryTitle,
                character.titleRankConcept
            ].filter(Boolean).flatMap(tokenize).forEach(token => {
                checkables.push({ token, weight: TITLE_TOKEN_WEIGHT });
            });

            const player = this.gameData.getPlayer();
            if (player && player.relatives) {
                const relationshipToPlayer = player.relatives.find(m => m.id === character.id);
                if (relationshipToPlayer && relationshipToPlayer.relationship) {
                    checkables.push({ token: relationshipToPlayer.relationship.toLowerCase(), weight: RELATIONSHIP_TOKEN_WEIGHT });
                    if (relationshipToPlayer.relationship.toLowerCase() === 'child') {
                        // Use the character's own gender marker; no string assumptions.
                        if (character.sheHe.toLowerCase() === 'he') {
                            checkables.push({ token: 'son', weight: RELATIONSHIP_TOKEN_WEIGHT });
                        } else if (character.sheHe.toLowerCase() === 'she') {
                            checkables.push({ token: 'daughter', weight: RELATIONSHIP_TOKEN_WEIGHT });
                        }
                    }
                }
            }

            console.log(`... against checkables: [${checkables.map(c => c.token).join(', ')}]`);

            for (const { token, weight } of checkables) {
                const cleanPart = token.replace(/[.,!?;:]/g, '');
                if (cleanPart.length < 3 || STOPWORDS.has(cleanPart)) continue;

                for (const word of words) {
                    if (STOPWORDS.has(word)) continue;

                    // Substring match (high confidence)
                    if (cleanPart.includes(word)) {
                        const weighted = SUBSTRING_CONFIDENCE * weight;
                        if (weighted > highestConfidence) {
                            highestConfidence = weighted;
                            console.log(`... new highest confidence ${weighted.toFixed(2)} from substring match: "${cleanPart}" includes "${word}" (weight ${weight})`);
                        }
                    }

                    // Fuzzy match (lower confidence)
                    const confidence = getSimilarity(cleanPart, word) * weight;
                    if (confidence > highestConfidence) {
                        highestConfidence = confidence;
                        console.log(`... new highest confidence ${confidence.toFixed(2)} from fuzzy match: "${cleanPart}" vs "${word}" (weight ${weight})`);
                    }
                }
            }

            if (highestConfidence > FUZZY_MATCH_THRESHOLD) {
                console.log(`---> Match found for ${character.shortName} with confidence ${highestConfidence.toFixed(2)} (Threshold: ${FUZZY_MATCH_THRESHOLD})`);
                const existingConfidence = potentialTargets.get(character) || 0;
                if (highestConfidence > existingConfidence) {
                    potentialTargets.set(character, highestConfidence);
                }
            }
        }

        if (potentialTargets.size > 0) {
            const sortedTargets = [...potentialTargets.entries()].sort((a, b) => b[1] - a[1]);
            const topConfidence = sortedTargets[0][1];

            // Return all targets with a confidence score close to the top score
            const highConfidenceTargets = sortedTargets
                .filter(t => t[1] >= topConfidence - 0.05) // Allow for small confidence differences
                .map(t => t[0]);

            if (highConfidenceTargets.length > 0) {
                console.log(`\nFinal targeted characters determined by automatic detection: ${highConfidenceTargets.map(c => `${c.shortName} (Confidence: ${potentialTargets.get(c)?.toFixed(2)})`).join(', ')}`);
                return highConfidenceTargets;
            }
        }

        console.log('\nNo specific character targeted after automatic detection.');
        return [];
    }

    async determineActionTarget(messageContent: string, speakerId: number): Promise<Character | null> {
        console.log(`Determining action target from message: "${messageContent}"`);
        const otherCharacters = Array.from(this.gameData.characters.values()).filter(c => c.id !== speakerId && c.id !== this.gameData.playerID);
        if (otherCharacters.length === 0) {
            return null; // No other AIs to target
        }

        const content = messageContent.toLowerCase();
        const words = content.replace(/[.,!?;:]/g, '').split(/\s+/).filter(w => w.length > 2);

        // Use the same weighted logic as determineTargetedCharacters
        const NAME_TOKEN_WEIGHT = 2.0;
        const RELATIONSHIP_TOKEN_WEIGHT = 1.5;
        const TITLE_TOKEN_WEIGHT = 0.5;
        const FUZZY_MATCH_THRESHOLD = 0.75;
        const HIGH_CONFIDENCE_EXACT_MATCH = 0.9;
        const SUBSTRING_CONFIDENCE = 0.9;

        // Stopwords from localization
        const STOPWORDS = new Set([
            'the', 'of', 'a', 'an', 'in', 'on', 'at', 'for', 'to', 'and', 'le', 'la', 'de', 'my', 'your'
        ]);
        const localeStopwords = this.translations?.system?.targeting_stopwords;
        if (Array.isArray(localeStopwords)) {
            localeStopwords.forEach((w: any) => {
                if (typeof w === 'string' && w.length > 0) STOPWORDS.add(w.toLowerCase());
            });
        }

        const tokenize = (value: string): string[] =>
            value.toLowerCase().split(/[\s_-]+/).filter(Boolean);

        let bestMatch: Character | null = null;
        let highestConfidence = 0;

        for (const character of otherCharacters) {
            let charHighestConfidence = 0;

            // Build weighted checkables
            const checkables: { token: string, weight: number }[] = [
                character.fullName,
                character.shortName,
                character.firstName
            ].filter(Boolean).flatMap(tokenize).map(token => ({ token, weight: NAME_TOKEN_WEIGHT }));

            [
                character.primaryTitle,
                character.titleRankConcept
            ].filter(Boolean).flatMap(tokenize).forEach(token => {
                checkables.push({ token, weight: TITLE_TOKEN_WEIGHT });
            });

            // Relationship tokens
            const player = this.gameData.getPlayer();
            if (player && player.relatives) {
                const relationshipToPlayer = player.relatives.find(m => m.id === character.id);
                if (relationshipToPlayer && relationshipToPlayer.relationship) {
                    checkables.push({ token: relationshipToPlayer.relationship.toLowerCase(), weight: RELATIONSHIP_TOKEN_WEIGHT });
                    if (relationshipToPlayer.relationship.toLowerCase() === 'child') {
                        if (character.sheHe.toLowerCase() === 'he') {
                            checkables.push({ token: 'son', weight: RELATIONSHIP_TOKEN_WEIGHT });
                        } else if (character.sheHe.toLowerCase() === 'she') {
                            checkables.push({ token: 'daughter', weight: RELATIONSHIP_TOKEN_WEIGHT });
                        }
                    }
                }
            }

            for (const { token, weight } of checkables) {
                const cleanPart = token.replace(/[.,!?;:]/g, '');
                if (cleanPart.length < 3 || STOPWORDS.has(cleanPart)) continue;

                for (const word of words) {
                    if (STOPWORDS.has(word)) continue;

                    // Substring match (high confidence)
                    if (cleanPart.includes(word)) {
                        const weighted = SUBSTRING_CONFIDENCE * weight;
                        if (weighted > charHighestConfidence) {
                            charHighestConfidence = weighted;
                        }
                    }

                    // Fuzzy match (lower confidence)
                    const confidence = getSimilarity(cleanPart, word) * weight;
                    if (confidence > charHighestConfidence) {
                        charHighestConfidence = confidence;
                    }
                }
            }

            if (charHighestConfidence > FUZZY_MATCH_THRESHOLD) {
                if (charHighestConfidence > highestConfidence) {
                    highestConfidence = charHighestConfidence;
                    bestMatch = character;
                }
            }
        }

        // Apply tie-break: if top confidence >= 0.9, return single match
        if (bestMatch && highestConfidence >= HIGH_CONFIDENCE_EXACT_MATCH) {
            console.log(`Inferred action target: ${bestMatch.shortName} with confidence ${highestConfidence.toFixed(2)} (high confidence, sole target)`);
            return bestMatch;
        }

        if (bestMatch) {
            console.log(`Inferred action target: ${bestMatch.shortName} with confidence ${highestConfidence.toFixed(2)}`);
        } else {
            console.log('No specific AI action target inferred. Defaulting to player.');
        }

        return bestMatch;
    }

    async processCharacterList(characterList: Character[], isNonTargeted: boolean, playerActionsAlreadyChecked: boolean = false, performActionCheck: boolean = true): Promise<{ messages: (Message | null)[], actions: ActionResponse[] }> {
        const generatedMessages: (Message | null)[] = [];

        for (const character of characterList) {
            if (this.isPaused) {
                console.log('Conversation paused. Queue processing will stop.');
                break;
            }

            // Update UI to show who is speaking
            const queueUpdate = characterList.filter(c => c.id !== character.id).map(c => ({ name: c.shortName, id: c.id }));
            const speakerUpdate = { name: character.shortName, id: character.id };
            this.chatWindow.window.webContents.send('queue-update', queueUpdate, speakerUpdate);

            console.log(`Processing character: ${character.shortName}`);

            // Generate message but don't send it to the UI yet
            const message = await this.generateNewAIMessage(character, false, isNonTargeted);

            if (message) {
                generatedMessages.push(message);
                this.pushMessage(message);
                this.chatWindow.window.webContents.send('message-receive', message, this.config.actionsEnableAll, false);

                // Check for actions initiated by the AI character's response.
                if (performActionCheck && this.config.actionsEnableAll) {
                    const sourceId = character.id; // The AI is the source.
                    this.determineActionTarget(message.content, sourceId).then(actionTarget => {
                        const targetId = actionTarget ? actionTarget.id : this.gameData.playerID; // Target is player or another AI.

                        if (sourceId !== targetId) {
                            console.log(`[processCharacterList] Checking for AI-initiated actions in background. Source: ${sourceId}, Target: ${targetId}`);
                            // Don't await this. Let it run in the background so the UI isn't blocked.
                            checkActions(this, sourceId, targetId).then(async (collectedActions) => {
                                if (collectedActions.length > 0) {
                                    const existingActions = this.executedActions.get(message.id!) || [];
                                    this.executedActions.set(message.id!, [...existingActions, ...collectedActions]);
                                    this.actionInvolvedCharacterIds.add(sourceId);
                                    this.actionInvolvedCharacterIds.add(targetId);

                                    // Generate narrative here since we have the actions.
                                    let narrativeMessage: Message | null = null;
                                    if (this.config.narrativeEnable) {
                                        narrativeMessage = await generateNarrative(this, collectedActions);
                                        if (narrativeMessage) {
                                            this.pushMessage(narrativeMessage);
                                        }
                                    }
                                    // Per-action feedback channel: the renderer must NOT treat this as
                                    // end-of-turn (no status clear / loading-dot removal) — the turn is
                                    // still in progress while other actions may be pending.
                                    this.chatWindow.window.webContents.send('approved-action-feedback', collectedActions, narrativeMessage);
                                }
                            }).catch(err => {
                                console.error(`Error during background action check for message ${message.id}:`, err);
                            });
                        }
                    });
                }
            }
        }

        // Actions are now handled async, so we return an empty array.
        // Player-initiated actions are handled separately in generateAIsMessages.
        return { messages: generatedMessages, actions: [] };
    }

    pause(): void {
        this.isPaused = true;
        console.log('Conversation has been paused.');
    }

    resume(): void {
        if (!this.isPaused) {
            console.log('Conversation is not paused.');
            return;
        }
        this.isPaused = false;
        console.log('Conversation is resuming. Next user message will trigger AI responses.');
    }

    async generateAiToAiMessage(source: Character, target: Character): Promise<Message | null> {
        return this.withLimitedHistory(async () => {
            // Update UI to show who is speaking
            this.chatWindow.window.webContents.send('queue-update', [], { name: source.shortName, id: source.id });

            // buildChatPrompt will correctly set the target and use the right instruction.
            // We pass an empty array for messagesOverride to clear the history for a clean AI-to-AI start.
            let prompt = await buildChatPrompt(this, source, [], target);

            let currentTokens = this.textGenApiConnection.calculateTokensFromChat(prompt);
        console.log(`Current prompt token count for AI-to-AI: ${currentTokens}`);

        if(currentTokens > this.textGenApiConnection.context){
            console.log(`Context limit hit (${currentTokens}/${this.textGenApiConnection.context} tokens), resummarizing conversation!`);
            await this.resummarize();
            // Rebuild prompt after summarization
            prompt = await buildChatPrompt(this, source, [], target);
        }

        const content = await this.textGenApiConnection.complete(prompt, false, {
            max_tokens: this.config.maxTokens,
        }, undefined, this.abortController?.signal);

        if (content) {
            const message: Message = {
                role: 'assistant',
                name: source.fullName,
                content: (content as any)?.trim() ?? ''
            };
            // Add target information for the UI
            (message as any).targetCharacterIds = [target.id];
            (message as any).characterId = source.id;
            return message;
        }
        return null;
        });
    }

    async generateNewAIMessage(character: Character, sendMessageToChat: boolean = true, isNonTargeted: boolean = false): Promise<Message | null> {
        return this.withLimitedHistory(async () => {
            console.log(`Generating AI message for character: ${character.fullName}`);

        const isSelfTalk = this.gameData.characters.size === 1 && this.gameData.characters.has(this.gameData.playerID);
        const characterNameForResponse = isSelfTalk ? character.shortName : character.fullName;

        // Check if we should question player actions
        const questioningChance = this.calculateQuestioningChance(character);
        if (questioningChance > 0 && Math.random() < (questioningChance / 100)) {
            const questionMessage = await this.generateActionQuestioningMessage(character);
            if (questionMessage) {
                if (sendMessageToChat) {
                    this.pushMessage(questionMessage);
                    this.chatWindow.window.webContents.send('message-receive', questionMessage, this.config.actionsEnableAll);
                }
                return questionMessage;
            }
        }

        let responseMessage: Message;

        if(this.config.stream && sendMessageToChat){
            this.chatWindow.window.webContents.send('stream-start');
            console.log('Stream started for AI message generation.');
        }

        let currentTokens = this.textGenApiConnection.calculateTokensFromChat(await buildChatPrompt(this, character, undefined, undefined, isNonTargeted));
        //let currentTokens = 500;
        console.log(`Current prompt token count: ${currentTokens}`);

        let streamMessage: any = {
            role: "assistant",
            name: characterNameForResponse,//this.gameData.aiName,
            content: "",
            characterId: character.id
        }
        let cw = this.chatWindow;
        function streamRelay(msgChunk: MessageChunk): void{
            streamMessage.content += msgChunk.content;
            const messageToSend = JSON.parse(JSON.stringify(streamMessage));

            if (isSelfTalk) {
                messageToSend.content = `*${messageToSend.content}`;
            }
            cw.window.webContents.send('stream-message', messageToSend);
        }


        if(this.textGenApiConnection.isChat()){
            console.log('Using chat API for AI message completion.');
            const chatResult = await this.textGenApiConnection.complete(await buildChatPrompt(this, character, undefined, undefined, isNonTargeted), this.config.stream && sendMessageToChat, {
                //stop: [this.gameData.playerName+":", this.gameData.aiName+":", "you:", "user:"],
                max_tokens: this.config.maxTokens,
            },
            this.config.stream && sendMessageToChat ? streamRelay : undefined, this.abortController?.signal);
            const contentFromResult = typeof chatResult === 'string' ? chatResult : (chatResult as any)?.content;
            responseMessage = {
                role: "assistant",
                name: characterNameForResponse,//this.gameData.aiName,
                content: contentFromResult ?? '',
                characterId: character.id
            };

        }
        //instruct
        else{
            console.log('Using completion API for AI message completion.');
            const completionResult = await this.textGenApiConnection.complete(convertChatToText(await buildChatPrompt(this, character, undefined, undefined, isNonTargeted), this.config, character.fullName), this.config.stream && sendMessageToChat, {
                stop: [this.config.inputSequence, this.config.outputSequence],
                max_tokens: this.config.maxTokens,
            },
            this.config.stream && sendMessageToChat ? streamRelay : undefined, this.abortController?.signal);
            const contentFromCompletion = typeof completionResult === 'string' ? completionResult : (completionResult as any)?.content;
            responseMessage = {
                role: "assistant",
                name: characterNameForResponse,
                content: contentFromCompletion ?? '',
                characterId: character.id
            };

        }

        if(this.config.cleanMessages){
            console.log('Cleaning AI message content.');
            responseMessage.content = cleanMessageContent(responseMessage.content);
        }

        let content = responseMessage.content.trim();

        // Stage 1: Look for explicit phrases that terminate a preamble.
        const preambleTerminators = [
            "Time to write the reply.",
            "Here is the reply.",
            "Here's the reply.",
            "Now for the reply.",
            "Now, I will write the reply."
        ];

        let splitIndex = -1;
        let terminatorLength = 0;

        for (const terminator of preambleTerminators) {
            const index = content.lastIndexOf(terminator);
            if (index > splitIndex) {
                splitIndex = index;
                terminatorLength = terminator.length;
            }
        }

        const PREAMBLE_MIN_LENGTH = 100; // A safety check for all stripping operations.

        // If a terminator was found and it's preceded by a long preamble, strip it.
        if (splitIndex > PREAMBLE_MIN_LENGTH) {
            console.log(`Preamble terminator found. Stripping preamble from AI response.`);
            content = content.substring(splitIndex + terminatorLength).trim();
        }
        // Stage 2: Fallback for cases without a clear terminator phrase.
        // This looks for the last instance of "Character Name:"
        else {
            const markers = [`${character.fullName}:`, `${character.shortName}:`];
            let fallbackSplitIndex = -1;
            for (const marker of markers) {
                const index = content.lastIndexOf(marker);
                if (index > fallbackSplitIndex) {
                    fallbackSplitIndex = index;
                }
            }

            if (fallbackSplitIndex > PREAMBLE_MIN_LENGTH) {
                console.log(`Preamble detected via fallback. Stripping preamble from AI response.`);
                content = content.substring(fallbackSplitIndex);
            }
        }

        // Final cleanup: After stripping the preamble, remove the character name prefix from the start of the actual response.
        const characterNames = [character.fullName, character.shortName].filter(Boolean);
        if (characterNames.length > 0) {
            // Escape names for regex and join with |
            const namePattern = characterNames.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');

            // Regex to find name at the start, followed by any characters up to a comma or colon.
            // This is to strip prefixes like "Name:", "Name,", or "Name, doing something:".
            const prefixRegex = new RegExp(`^\\s*\\b(${namePattern})\\b.*?[,:]`, 'i');

            const match = content.match(prefixRegex);
            if (match) {
                console.log(`Found and stripping prefix: "${match[0]}"`);
                content = content.substring(match[0].length).trim();
            }
        }

        responseMessage.content = content;

        // The AI should not generate a response for the player.
        const player = this.gameData.getPlayer();
        const playerPrefixes = [`${player.fullName}:`, `${player.shortName}:`];
        for (const prefix of playerPrefixes) {
            if (responseMessage.content.trim().startsWith(prefix)) {
                const errorMsg = `Error: The AI attempted to generate a response for the player character (${player.shortName}). This action has been blocked.`;
                console.error(errorMsg + `\nOriginal AI response: "${responseMessage.content}"`);
                this.chatWindow.window.webContents.send('error-message', errorMsg);
                return null; // Stop processing this message
            }
        }

        // If the response is empty after cleaning, don't send it.
        if (!responseMessage.content.trim()) {
            console.log(`AI response for ${character.fullName} was empty after cleaning. Skipping.`);
            return null;
        }

        if (isSelfTalk) {
            // First, remove any leading or trailing asterisks from the raw response to prevent doubling them up.
            let cleanedContent = responseMessage.content.replace(/^\*+|\*+$/g, '').trim();
            responseMessage.content = `*${cleanedContent}*`;
        }

        // Only add the message to the message array and send to the chat window if sendMessageToChat is true.
        if (sendMessageToChat) {
            this.pushMessage(responseMessage);
            const messageIndex = this.messages.length - 1; // 获取刚添加的消息索引

            if (this.config.stream) {
                // The stream is over, send the final, cleaned, and formatted message
                // to replace the streaming content in the UI.
                streamMessage.content = responseMessage.content;
                this.chatWindow.window.webContents.send('stream-message', streamMessage, true);
                console.log('Sent final stream message to chat window.');
            } else {
                this.chatWindow.window.webContents.send('message-receive', responseMessage, this.config.actionsEnableAll);
                console.log('Sent AI message to chat window (non-streaming).');
            }

        } else {
            console.log(`Message generated but not sent to chat window due to sendMessageToChat=false`);
        }

        // If sendMessageToChat is false, return the generated message.
        if (!sendMessageToChat) {
            return responseMessage;
        }

        return null;
        });
    }

    /**
     * Validate if the generated message matches the character's identity.
     * @param character - The character who should be speaking.
     * @param messageContent - The generated message content.
     * @returns Returns true if the message matches the character identity, otherwise returns false.
     */
    async validateCharacterIdentity(character: Character, messageContent: string): Promise<boolean> {
        console.log(`Validating if message content matches character identity for: ${character.fullName}`);

        const validationTranslations = this.translations.character_validation || getTranslations('en').character_validation;

        // Get recent conversation history to provide context.
        const recentMessages = this.messages.slice(-5); // Get recent 5 messages as context.
        const conversationHistory = recentMessages.map(msg =>
            `${msg.name}: ${msg.content}`
        ).join('\n');

        // Get age description, adding a suffix based on the age group.
        let ageDescription = `${character.age}`;
        if (character.age >= 0 && character.age <= 3) {
            ageDescription += ` ${validationTranslations.age_suffix.infant}`;
        } else if (character.age >= 4 && character.age <= 5) {
            ageDescription += ` ${validationTranslations.age_suffix.toddler}`;
        } else if (character.age >= 6 && character.age <= 12) {
            ageDescription += ` ${validationTranslations.age_suffix.child}`;
        } else if (character.age >= 13 && character.age <= 16) {
            ageDescription += ` ${validationTranslations.age_suffix.teenager}`;
        }

        // Build validation prompt.
        const prompt: Message[] = [
            {
                role: "user",
                content: `${validationTranslations.prompt_assistant_role}

${validationTranslations.character_info}
- ${validationTranslations.name}: ${character.fullName}
- ${validationTranslations.short_name}: ${character.shortName}
- ${validationTranslations.title}: ${character.primaryTitle}
- ${validationTranslations.gender}: ${character.sheHe}
- ${validationTranslations.age}: ${ageDescription}
- ${validationTranslations.culture}: ${character.culture}
- ${validationTranslations.faith}: ${character.faith}
- ${validationTranslations.is_ruler}: ${character.isRuler ? validationTranslations.yes : validationTranslations.no}
- ${validationTranslations.is_independent_ruler}: ${character.isIndependentRuler ? validationTranslations.yes : validationTranslations.no}

${validationTranslations.recent_history}
${conversationHistory}

${validationTranslations.current_speaker}

${validationTranslations.message_content}
"${messageContent}"

${validationTranslations.instruction}`
            }
        ];

        try {
            // Call LLM API for validation.
            const response = await this.textGenApiConnection.complete(prompt, false, {
                max_tokens: 10,
                temperature: 0.1 // Use low temperature for consistency.
            }, undefined, this.abortController?.signal);

            const responseText = (response as any)?.trim() ?? '';
            console.log(`[DEBUG] Parsed response: ${responseText}`);

            // Stricter validation logic: explicitly check if it is "conforming".
            const isValid = responseText === validationTranslations.valid;
            console.log(`Character identity validation result for ${character.fullName}: ${isValid ? 'Valid' : 'Invalid'}`);
            return isValid;
        } catch (error) {
            console.error(`Error during character identity validation: ${error}. Defaulting to valid.`);
            // If an error occurs during validation, default to valid.
            return true;
        }
    }

    /**
     * Generate AI message with identity validation.
     * @param character - The character who should be speaking.
     */
    async generateNewAIMessageWithValidation(character: Character, isNonTargeted: boolean = false): Promise<Message | null> {
        console.log(`Generating AI message with identity validation for character: ${character.fullName}`);

        // Check if identity validation conditions are met: streaming disabled and character count greater than 2.
        const shouldValidate = !this.config.stream && this.gameData.characters.size > 2;

        if (!shouldValidate) {
            console.log(`Identity validation conditions not met (stream: ${this.config.stream}, character count: ${this.gameData.characters.size}). Generating message without validation.`);
            return await this.generateNewAIMessage(character, false, isNonTargeted);
        }

        let attempts = 0;
        const maxAttempts = this.textGenApiConnection.type === 'openai_chatgpt' ? 1 : 3;
        let validMessageGenerated = false;
        let validMessage: Message | null = null;

        while (attempts < maxAttempts && !validMessageGenerated) {
            attempts++;
            console.log(`Attempt ${attempts} to generate valid message for ${character.fullName}`);

            try {
                let generatedMessage: Message | null = null;

                // First attempt using normal generation method.
                if (attempts === 1) {
                    generatedMessage = await this.generateNewAIMessage(character, false, isNonTargeted);
                } else {
                    // Subsequent attempts use specific prompts to generate the message.
                    generatedMessage = await this.generateMessageWithValidationPrompt(character);
                }

                if (generatedMessage) {
                    // Validate if the message matches the character identity.
                    const isValid = await this.validateCharacterIdentity(character, generatedMessage.content);

                    if (isValid) {
                        console.log(`Generated valid message for ${character.fullName} on attempt ${attempts}`);
                        validMessage = generatedMessage;
                        validMessageGenerated = true;
                    } else {
                        console.log(`Generated invalid message for ${character.fullName} on attempt ${attempts}. Retrying.`);
                    }
                } else {
                    console.warn(`No valid message found for ${character.fullName} after generation.`);
                }
            } catch (error) {
                console.error(`Error generating message for ${character.fullName} on attempt ${attempts}: ${error}`);
                if (isAbortError(error) || this.textGenApiConnection.type === 'openai_chatgpt') {
                    throw error; // Subscription failures must not replay a consumed response.
                }
            }
        }

        if (validMessageGenerated && validMessage) {
            return validMessage;
        } else {
            console.warn(`Failed to generate valid message for ${character.fullName} after ${maxAttempts} attempts. Skipping this character.`);
            // Optionally send a notification to the user.
            this.chatWindow.window.webContents.send('error-message', ` ${character.fullName} did not speak.`);
            return null;
        }
    }

    /**
     * Use a specific prompt to generate the message (for retries after validation failure).
     * @param character - The character who should be speaking.
     * @returns Returns the generated message object.
     */
    async generateMessageWithValidationPrompt(character: Character): Promise<Message | null> {
        console.log(`Generating message with validation prompt for character: ${character.fullName}`);

        // Get age description, adding a suffix based on the age group.
        let ageDescription = `${character.age} years old`;
        if (character.age >= 0 && character.age <= 3) {
            ageDescription += " (Infant)";
        } else if (character.age >= 4 && character.age <= 5) {
            ageDescription += " (Toddler)";
        } else if (character.age >= 6 && character.age <= 12) {
            ageDescription += " (Child)";
        } else if (character.age >= 13 && character.age <= 16) {
            ageDescription += " (Teenager)";
        }

        // Get recent conversation history to provide context.
        const recentMessages = this.messages.slice(-5); // Get recent 5 messages as context.
        const conversationHistory = recentMessages.map(msg =>
            `${msg.name}: ${msg.content}`
        ).join('\n');

        // Build specific prompt.
        const prompt: Message[] = [
            {
                role: "system",
                content: `Please write a statement while roleplaying character ${character.fullName}. Use markdown format, with italics for actions. Character Info:
- Name: ${character.fullName}
- Short Name: ${character.shortName}
- Identity/Title: ${character.primaryTitle}
- Gender: ${character.sheHe}
- Age: ${ageDescription}
- Culture: ${character.culture}
- Faith: ${character.faith}
- Is Ruler: ${character.isRuler ? 'Yes' : 'No'}
- Is Independent Ruler: ${character.isIndependentRuler ? 'Yes' : 'No'}

Recent conversation history:
${conversationHistory}

Statement by ${character.fullName}:`
            }
        ];

        try {
            // 调用LLM API生成消息
            let response: any = null;
            for (let attempt = 1; attempt <= 2; attempt++) {
                response = await this.textGenApiConnection.complete(prompt, false, {
                    max_tokens: this.config.maxTokens,
                    temperature: this.config.textGenerationApiConnectionConfig.parameters.temperature
                }, undefined, this.abortController?.signal);

                if (response && (response as any).trim?.() !== '') {
                    break;
                }
                if (attempt < 2) {
                    console.debug(`Empty response from LLM for character ${character.fullName}; retrying once`);
                }
            }

            if (!response || (response as any).trim?.() === '') {
                console.warn(`Empty response from LLM for character ${character.fullName} after retry`);
                return null;
            }

            // 创建消息对象
            const isSelfTalk = this.gameData.characters.size === 1 && this.gameData.characters.has(this.gameData.playerID);
            const characterNameForResponse = isSelfTalk ? character.shortName : character.fullName;

            const message: Message = {
                role: "assistant",
                name: characterNameForResponse,
                content: (response as any)?.trim() ?? ''
            };

            console.log(`Generated message with validation prompt for ${character.fullName}: ${message.content.substring(0, 50)}...`);
            return message;
        } catch (error) {
            console.error(`Error generating message with validation prompt for ${character.fullName}: ${error}`);
            return null;
        }
    }

    async executeApprovedAction(messageId: string, actionName: string) {
        const pending = this.pendingActions.get(messageId);
        if (!pending) {
            console.error(`No pending actions found for message ID ${messageId}`);
            return;
        }

        const actionToExecute = pending.find(p => p.action.signature === actionName);
        if (!actionToExecute) {
            console.error(`Action ${actionName} not found in pending actions for message ID ${messageId}`);
            return;
        }

        const { action, args, sourceId, targetId } = actionToExecute;

        try {
            let effectBody = "";
            action.run(this.gameData, (text: string) => { effectBody += text; }, args, sourceId, targetId);
            ActionEffectWriter.appendEffect(
                this.runFileManager,
                this.gameData,
                sourceId,
                targetId,
                effectBody
            );

            // Hardcoded effect for leaveConversation
            if (action.signature === 'leaveConversation' || action.signature === 'killCharacter') {
                if (targetId === this.gameData.playerID) {
                    console.log(`Player is leaving or was killed. Ending session. Action: ${action.signature}`);
                    this.chatWindow.window.webContents.send('chat-hide');
                    this.chatWindow.hide();
                    if (this.isOpen) {
                        this.saveHistoryAndTriggerSummarization();
                    }
                } else {
                    this.removeCharacter(targetId);
                }
            }

            // Regenerate scene description if location changes
            if (action.signature === 'changeLocation') {
                this.generateSceneDescription();
            }

            this.runFileManager.append(`
                root = {trigger_event = mcc_event_v2.9003}                `
            );

            if (action.chatMessageClass != null) {
                let chatMessage = action.chatMessage(args);
                if (typeof chatMessage === 'object') {
                    chatMessage = chatMessage[this.config.language] || chatMessage['en'] || Object.values(chatMessage)[0];
                }
                const sourceChar = this.gameData.getCharacterById(sourceId);
                const targetChar = this.gameData.getCharacterById(targetId);
                this.gameData.character1Name = sourceChar ? sourceChar.shortName : "someone";
                this.gameData.character2Name = targetChar ? targetChar.shortName : "someone";
                const actionResponse: ActionResponse = {
                    actionName: action.signature,
                    chatMessage: parseVariables(chatMessage, this.gameData),
                    chatMessageClass: action.chatMessageClass
                };

                const existingActions = this.executedActions.get(messageId) || [];
                existingActions.push(actionResponse);
                this.executedActions.set(messageId, existingActions);

                // Approval feedback only — NOT end-of-turn. Using 'actions-receive' here made the
                // renderer clear the "Checking actions..." status label while the turn was still
                // processing, so send the dedicated feedback channel instead.
                this.chatWindow.window.webContents.send('approved-action-feedback', [actionResponse], "");
            }

            console.log(`Action "${action.signature}" successfully executed after approval.`);
        } catch (e) {
            let errMsg = `Action error: failure in run function for action: ${action.signature}; details: `+e;
            console.error(errMsg);
            this.chatWindow.window.webContents.send('error-message', errMsg);
        }

        // Remove the executed action from pending
        const updatedPending = pending.filter(p => p.action.signature !== actionName);
        if (updatedPending.length === 0) {
            this.pendingActions.delete(messageId);
        } else {
            this.pendingActions.set(messageId, updatedPending);
        }
    }
    public memoryCompactor: MemoryCompactor;

    async resummarize(){
        if (this.config.enableMemoryCompaction) {
            console.log('Starting agentic memory compaction due to context limit.');
            try {
                const result = await this.memoryCompactor.compact(this);

                // After compaction, vectorize the new memories and insert them into the vector store.
                if (result.newlyCompactedMemories && result.newlyCompactedMemories.length > 0) {
                    await this.vectorizeCompactedMemories(result.newlyCompactedMemories);
                }
                if (result.phase1Run) {
                    console.log(`Compaction Phase 1 complete. Accuracy: ${((result.accuracyScore ?? 0) * 100).toFixed(1)}%`);
                    if (result.metrics) {
                        console.log(`Compaction metrics: memory ${(result.metrics.memoryBeforeBytes / 1024 / 1024).toFixed(1)}MB → ${(result.metrics.memoryAfterBytes / 1024 / 1024).toFixed(1)}MB, duration ${result.metrics.totalDurationMs}ms (P1: ${result.metrics.phase1DurationMs}ms, P2: ${result.metrics.phase2DurationMs}ms), serialization ${result.metrics.serializationTimeMs}ms, accuracy ${(result.metrics.accuracyScore * 100).toFixed(1)}%`);
                    }
                    // Messages are already removed from conv.messages by MemoryCompactor.compact()
                }
                if (result.phase2Run) {
                    console.log('Compaction Phase 2 complete.');
                }

                // After compaction, recalculate the new base prompt size and send it to the UI
                const newBaseTokens = await this.calculateBasePromptTokens();
                this.chatWindow.window.webContents.send('update-base-tokens', newBaseTokens);
                console.log(`Recalculated and updated base tokens after compaction: ${newBaseTokens}`);
            } catch (error) {
                console.error('Memory compaction failed:', error);
                // Fall through to the legacy resummarize logic below as a safety net.
                // The compaction lock is already cleared by MemoryCompactor.compact()'s finally block.
            }
        } else {
            // Fallback to original resummarize logic
            console.log('Starting conversation resummarization due to context limit.');
            let tokensToSummarize = this.textGenApiConnection.context * (this.config.percentOfContextToSummarize / 100)
            console.log(`Context: ${this.textGenApiConnection.context}, Percent to summarize: ${this.config.percentOfContextToSummarize}%, Tokens to summarize: ${tokensToSummarize}`);
                let tokenSum = 0;
                let messagesToSummarize: Message[] = [];

                while(tokenSum < tokensToSummarize && this.messages.length > 0){
                    let msg = this.messages.shift()!;
                    tokenSum += this.textGenApiConnection.calculateTokensFromMessage(msg);
                    console.log("Message removed for summarization:")
                    console.log(msg)
                    messagesToSummarize.push(msg);
                }

            if(messagesToSummarize.length > 0){ //prevent infinite loops
                console.log("Current summary before resummarization: "+this.currentSummary);
                if(this.summarizationApiConnection.isChat()){
                    console.log('Using chat API for resummarization.');
            const result = await this.summarizationApiConnection.complete(buildResummarizeChatPrompt(this, messagesToSummarize), false, {}, undefined, this.abortController?.signal);
            this.currentSummary = typeof result === 'string' ? result : (result?.content ?? '');
                }
                else{
                    console.log('Using completion API for resummarization.');
            const result = await this.summarizationApiConnection.complete(convertChatToTextNoNames(buildResummarizeChatPrompt(this, messagesToSummarize), this.config), false, {}, undefined, this.abortController?.signal);
            this.currentSummary = typeof result === 'string' ? result : (result?.content ?? '');
                }

                console.log("New current summary after resummarization: "+this.currentSummary);
            } else {
                console.log('No messages to summarize during resummarization.');
            }
        }
    }

    /**
     * §9.3 P5.4 fix C1: returns the requestKey UUID for the current
     * close-request lifecycle. Generates a UUID on the first call and reuses
     * it on any subsequent call within the same close so journal rule 1
     * "same-close reuse" can fire if a retry path is ever added; today
     * summarize() performs exactly one attempt per close, so the reuse branch
     * is reserved for future retries only. Cleared by clearCloseRequestKey()
     * when the attempt reaches terminal state.
     */
    private getOrCreateCloseRequestKey(): string {
        if (!this.currentCloseRequestKey) {
            this.currentCloseRequestKey = `conv:${randomUUID()}`;
        }
        return this.currentCloseRequestKey;
    }

    /**
     * §9.3 P5.4 fix C1: clears the stored close-request requestKey. Called
     * when the current close-request's attempt reaches terminal state so the
     * next close generates a fresh UUID. Idempotent (no-op if no key was set).
     */
    private clearCloseRequestKey(): void {
        this.currentCloseRequestKey = undefined;
    }

    /**
     * Vectorizes newly compacted memories and inserts them into the shared vector
     * store so they become semantically searchable. Used after memory compaction
     * (automatic via resummarize, or manual via the Memories tab button).
     */
    public async vectorizeCompactedMemories(memories: CompactedMemory[]): Promise<void> {
        if (!memories || memories.length === 0 || !this.config.embeddingApiConnectionConfig) {
            return;
        }
        console.log(`Vectorizing ${memories.length} new compacted memories.`);
        await this.embedAndInsertMemories(memories.map(m => ({
            id: m.id,
            characterId: m.characterIds[0]?.toString() || '', // Primary character
            text: m.content,
            timestamp: m.creationTimestamp,
            gameDate: m.gameDate
        })));
    }

    /**
     * Shared helper: embeds texts with the configured embedding provider and
     * batch-inserts them into the shared MemoryManager, then runs decay and
     * consolidation upkeep for every affected character. Never throws —
     * individual embedding failures are logged and skipped.
     */
    private async embedAndInsertMemories(items: { id?: string; characterId: string; text: string; timestamp?: number; gameDate?: string; scene?: string }[]): Promise<void> {
        // ponytail: letter and diary memories are not currently vectorized into the
        // memory DB (only conversation summaries + compacted memories are), so the
        // UI 'Letter'/'Diary' location labels have no producer yet. Upgrade path:
        // call embedAndInsertMemories with scene='letter'/'diary' and gameDate from
        // LetterManager/diaryManager when letter/diary memory embedding is wired.
        if (items.length === 0 || !this.config.embeddingApiConnectionConfig) {
            return;
        }
        const { connection } = this.config.embeddingApiConnectionConfig;
        // ChatGPT subscriptions expose only the Responses API; there is no embeddings endpoint.
        // Return quietly so fire-and-forget callers never hit an unhandled rejection.
        if (connection.type === CHATGPT_PROVIDER) {
            console.warn('ChatGPT subscriptions do not support embeddings. Please select a separate embedding provider.');
            return;
        }
        const embeddingProvider = new EmbeddingProvider(connection.type as any, connection.model, connection.baseUrl, connection.key, getEffectiveEmbeddingDimension(connection), connection.embeddingInputType);

        const memoriesToInsert: Memory[] = [];
        for (const item of items) {
            try {
                const embedding = await embeddingProvider.embed(item.text);
                memoriesToInsert.push({
                    id: item.id ?? randomUUID(),
                    characterId: item.characterId,
                    playerId: this.gameData.playerID.toString(),
                    scene: item.scene ?? (this.gameData.scene || ''),
                    text: item.text,
                    vector: embedding,
                    timestamp: item.timestamp ?? Date.now(),
                    emotion: 'neutral', // TODO: Derive emotion from content
                    decay: 0,
                    accessCount: 0,
                    lastAccessed: Date.now(),
                    gameDate: item.gameDate || ''
                });
            } catch (e) {
                console.error(`Failed to generate embedding for memory ${item.id ?? item.characterId}:`, e);
            }
        }

        if (memoriesToInsert.length > 0) {
            this.memoryManager.batchInsertMemories(memoriesToInsert);
            // Fire-and-forget: lets main broadcast a Memories-tab refresh without blocking.
            this.onMemoriesEmbedded?.();

            // Automatic upkeep: decay stale memories and consolidate near-duplicates
            // for every character that just received new memories.
            const charIds = new Set(memoriesToInsert.map(m => m.characterId).filter(Boolean));
            for (const cid of charIds) {
                try {
                    this.memoryManager.applyDecay(cid);
                    this.memoryManager.consolidateMemories(cid);
                } catch (e) {
                    console.error(`Memory upkeep (decay/consolidation) failed for character ${cid}:`, e);
                }
            }
        }
    }

    private buildCloseConversationEffect(checkpointEpoch: number, timeline?: CreateChildNodeResult): string {
        let timelineLines = '';
        let nodeLogSegment = '';
        const checkpointToken = timeline?.context.checkpointToken;
        const checkpointTokenLines = typeof checkpointToken === 'number' && Number.isInteger(checkpointToken) && checkpointToken > 0
            ? [
                `    set_variable = { name = votc_checkpoint_token value = ${checkpointToken} }`,
                '    remove_variable ?= votc_checkpoint_pending_token'
            ].join('\n')
            : '';
        if (timeline) {
            const [na, nb] = timeline.nodeId.split('-');
            const [pa, pb] = (timeline.parentId ?? '0-0').split('-');
            timelineLines = [
                `    set_variable = { name = votc_timeline_node_a value = ${na} }`,
                `    set_variable = { name = votc_timeline_node_b value = ${nb} }`,
                `    set_variable = { name = votc_timeline_parent_a value = ${pa} }`,
                `    set_variable = { name = votc_timeline_parent_b value = ${pb} }`,
                `    set_variable = { name = votc_timeline_schema value = 1 }`
            ].join('\n');
            nodeLogSegment = `/;/${na}/;/${nb}/;/${pa}/;/${pb}`;
        }
        return `global_var:talk_first_scope = {
    set_variable = { name = votc_checkpoint_epoch value = ${checkpointEpoch} }
    set_variable = { name = votc_checkpoint_day value = current_date }
${checkpointTokenLines}
${timelineLines}
    debug_log = "VOTC:CHECKPOINT/;/set/;/[THIS.Char.GetID]/;/${checkpointEpoch}${nodeLogSegment}/;/[GetCurrentDate.GetStringShort]"
}
          trigger_event = mcc_event_v2.9002
          trigger_event = mcc_event_v2.9003`;
    }

    public async saveHistoryAndTriggerSummarization(): Promise<void> {
        console.log('Saving conversation history and triggering background summarization.');
        this.isOpen = false;
        const nextCheckpointEpoch = this.gameData.votcCheckpointEpoch + 1;
        this.cancelGeneration(); // Cancel any ongoing generation.

        // Node/epoch this close commits, used to stamp the summaries written
        // below. Stays undefined when the close could not advance the
        // checkpoint (legacy mod, timeline failure): those summaries are then
        // unlabelled and visible everywhere, exactly like pre-timeline data.
        let closeStamp: { checkpointEpoch: number, timelineNodeId: string } | undefined;

        // §9.3 P5.4 fix C1: wrap the close-request lifecycle in try/finally so
        // the stored requestKey UUID is cleared regardless of outcome (success,
        // fail-closed identity error, or unexpected throw). Idempotent.
        try {
            // §4.1: capture the campaign identity captured at conversation
            // start; §9: fail closed when it is missing (legacy Mod) - do NOT
            // fall back to a player-only timeline write.
            let timeline: CreateChildNodeResult | undefined;
            try {
                if (!this.campaignIdentity) {
                    throw new CampaignIdentityUnavailableError(
                        'legacy-mod',
                        'Campaign identity unavailable: the mod does not emit a v2 campaign id. Update the mod to a matching version.'
                    );
                }
                const requestKey = this.getOrCreateCloseRequestKey();
                const eventSignature = `conv:${this.gameData.playerID}_${this.gameData.aiID}_${this.gameData.date}_${nextCheckpointEpoch}`;
                const transition = await runConversationTimelineTransition({
                    userDataDir: app.getPath('userData'),
                    gameData: this.gameData,
                    identity: this.campaignIdentity,
                    requestKey,
                    eventSignature,
                    targetEpoch: nextCheckpointEpoch,
                    scopeVar: 'talk_first_scope'
                });
                // Adapt SourceTransitionResult -> CreateChildNodeResult so the
                // existing buildCloseConversationEffect + downstream callers
                // continue to work without churn.
                timeline = {
                    nodeId: transition.targetNodeId,
                    parentId: transition.context.timelineParentId ?? null,
                    script: transition.script,
                    context: transition.context,
                    createdNewRoot: false
                };
                console.log(`Timeline node created: ${timeline.nodeId} (parent: ${timeline.parentId ?? 'null'}, attempt: ${transition.attemptId}, reused: ${transition.reused})`);
            } catch (error) {
                if (error instanceof CampaignIdentityUnavailableError) {
                    reportCampaignIdentityUnavailable(error);
                } else if (error instanceof TimelineRegistryCorruptError) {
                    reportCorruptTimelineRegistry(error);
                } else if (error instanceof TimelineParentNotFoundError) {
                    reportTimelineParentNotFound(error);
                } else if (error instanceof UnsupportedTimelineSchemaError) {
                    reportUnsupportedTimelineSchema(error.schema);
                }
                // Closing the CK3 event window is a UI safety operation and
                // must not depend on timeline persistence succeeding. Keep the
                // failure visible in the log, then fall back to a close-only
                // run script that does not advance checkpoint state.
                console.error('[Conversation] Timeline transition failed while closing; sending the CK3 close event without a checkpoint update:', error);
            }

            // Write a trigger event to the game (e.g., trigger conversation end event)
            this.runFileManager.write(
                timeline
                    ? this.buildCloseConversationEffect(nextCheckpointEpoch, timeline)
                    : CLOSE_CONVERSATION_ONLY_EFFECT
            );
            if (timeline) {
                closeStamp = {checkpointEpoch: nextCheckpointEpoch, timelineNodeId: timeline.nodeId};
            }
            setTimeout(() => {
                this.runFileManager.clear();  // Clear the event file after a delay (to ensure the game has read it)
                console.log('Run file cleared after conversation end event.');
            }, 500);
        } finally {
            this.clearCloseRequestKey();
        }

        // --- Part 1: Synchronous History Saving ---
        // Pass the committed node so the transcript file carries the _tl_ tag;
        // when the timeline commit failed but the mod is v2, fall back to the
        // current-epoch ckpt tag (legacy "VOTC checkpoint: N" semantics).
        this._saveHistoryToFile(
            closeStamp ?? (this.campaignIdentity
                ? { checkpointEpoch: this.gameData.votcCheckpointEpoch }
                : undefined)
        );

        // --- Part 2: Asynchronous Summarization (no await, runs in background) ---
        this._generateSummariesAndDiariesInBackground(closeStamp).catch(err => {
            console.error("Error during background summarization and diary generation:", err);
        });
    }

    private _saveHistoryToFile(stamp?: { timelineNodeId?: string; checkpointEpoch?: number }): void {
        try {
            // Ensure the conversation_history directory exists
            const historyDir = path.join(this.votcDataPath, 'conversation_history' ,this.gameData.playerID.toString());

            if (!fs.existsSync(historyDir)) {
              fs.mkdirSync(historyDir, { recursive: true });
              console.log(`Created conversation history directory: ${historyDir}`);
            }

            // Process conversation messages, keeping name, content and narrative
            const messagesToSave = this.messages.filter(msg => (msg.role === 'user' || msg.role === 'assistant' || msg.role === 'system') && msg.content !== this.notSpokenYetText);
            const processedMessages = messagesToSave.map((msg, index) => {
              const messageData: any = {
                id: msg.id,
                name: msg.name,
                content: msg.content,
                type: (msg as any).type
              };

              return messageData;
            });

            // Build the text content to be saved
            let textContent = `Date: ${this.gameData.date}\n`;
            if (this.gameData.scene && this.gameData.scene.trim()) {
                textContent += `Scene: ${this.gameData.scene}\n`;
            }
            if (this.gameData.location && this.gameData.location.trim()) {
                textContent += `Location: ${this.gameData.location}\n`;
            }
            textContent += '\n';

            const narrativeLabels = {
                en: "[Narrative]:",
                zh: "[旁白]:",
                ru: "[Повествование]:",
                fr: "[Récit]:",
                es: "[Narrativa]:",
                de: "[Erzählung]:",
                ja: "[ナラティブ]:",
                ko: "[내레이션]:",
                pl: "[Narracja]:",
                pt: "[Narrativa]:"
            };
            const narrativeLabel = narrativeLabels[this.config.language] || narrativeLabels.en;

            processedMessages.forEach((msg, index) => {
                if (msg.type === 'narrative' || msg.name === 'Narrator') {
                    textContent += `${narrativeLabel} ${msg.content}\n`;
                } else if (msg.type === 'scene') {
                    textContent += `[Scene]: ${msg.content}\n`;
                } else if (msg.name) {
                    textContent += `${msg.name}: ${msg.content}\n`;
                } else {
                    textContent += `${msg.content}\n`;
                }

                const actions = this.executedActions.get(msg.id);
                if (actions && actions.length > 0) {
                    const actionLabel = getEffectivePrompts(this.config, this.votcDataPath, this.gameData)?.actionTriggeredPrompt || "[Action Triggered]:";
                    actions.forEach(action => {
                        textContent += `${actionLabel} ${action.chatMessage}\n`;
                    });
                }

              textContent += '\n';
            });

            // Store the message text for generating summaries in txt format.
            // Timeline-tagged names (_tl_<nodeA>-<nodeB>_) let history reads
            // filter by branch graph visibility; the _ckptN_ fallback keeps
            // epoch filtering alive when no node committed (timeline failure
            // with a v2 mod). Untagged stays the legacy always-visible shape.
            const allCharacterIds = Array.from(this.gameData.characters.keys());
            const characterIdsString = allCharacterIds.join('_');
            const stampSegment = stamp?.timelineNodeId
                ? `_tl_${stamp.timelineNodeId}`
                : stamp?.checkpointEpoch !== undefined
                    ? `_ckpt${stamp.checkpointEpoch}`
                    : '';
            const historyFile = path.join(
                this.votcDataPath,
                'conversation_history',
                this.gameData.playerID.toString(),
                `${characterIdsString}${stampSegment}_${new Date().getTime()}.txt`
            );
            fs.writeFileSync(historyFile, textContent);
            console.log(`Conversation history saved to: ${historyFile}`);

            // Mirror the transcript into the campaign store so identity-aware
            // history reads see new saves without a migration pass.
            if (this.campaignIdentity) {
                try {
                    const campaignHistoryDir = campaignConversationHistoryDir(app.getPath('userData'), this.campaignIdentity);
                    fs.mkdirSync(campaignHistoryDir, { recursive: true });
                    const campaignHistoryFile = path.join(campaignHistoryDir, path.basename(historyFile));
                    fs.writeFileSync(campaignHistoryFile, textContent);
                    console.log(`Conversation history mirrored to campaign store: ${campaignHistoryFile}`);
                } catch (mirrorError) {
                    console.error('Failed to mirror conversation history to the campaign store:', mirrorError);
                }
            }
        } catch (error) {
            console.error("Failed to save conversation history synchronously:", error);
        }
    }

    private async _generateSummariesAndDiariesInBackground(closeStamp?: { checkpointEpoch: number, timelineNodeId: string }) {
        const hasDialogue = this.messages.some(
            msg => (msg.role === 'user' || msg.role === 'assistant') && msg.content !== this.notSpokenYetText
        );

        if (!hasDialogue) {
            console.log("No actual dialogue occurred. Skipping summary and diary generation.");
            return;
        }

        console.log('Starting background diary and summary generation.');
        try {
            // Generate and save diary entries for each character
            for (const character of this.gameData.characters.values()) {
                // @ts-ignore - diaryGenerationChance is a custom property we added
                const diaryChance = this.config.diaryGenerationChance / 100;
                const wasInvolvedInAction = this.actionInvolvedCharacterIds.has(character.id);

                if (diaryChance > 0 && (wasInvolvedInAction || Math.random() < diaryChance)) {
                    if (wasInvolvedInAction) {
                        console.log(`Forcing diary entry for ${character.shortName} due to action involvement.`);
                    }
                    const newDiaryEntry = await this.diaryGenerator.generateDiaryEntry(this.gameData, this, character.id.toString());
                    if (newDiaryEntry) {
                        await saveDiaryFile(this.gameData.playerID.toString(), character.id.toString(), newDiaryEntry);

                        // Re-summarize the diary with the new entry
                        const summaryResult = await this.diaryGenerator.summarizeDiaryEntry(newDiaryEntry, this.gameData);
                        if (summaryResult) {
                            const summaries = await readDiarySummaries(this.gameData.playerID.toString(), character.id.toString());
                            summaries.unshift({ id: randomUUID(), ...summaryResult });
                            await saveDiarySummaries(this.gameData.playerID.toString(), character.id.toString(), summaries);
                        }
                    }
                }
            }

            // Do not generate a summary if there are not enough messages
            if (this.messages.length < 2) {
                console.log("Not enough messages to generate a summary (less than 2). Skipping summary generation.");
                return;
            }

            const summaryDirForMap = path.join(this.votcDataPath, 'conversation_summaries', this.gameData.playerID.toString());
            const characterMapPath = path.join(summaryDirForMap, '_character_map.json');
            let characterMap: {[key: number]: string} = {};
            if (fs.existsSync(characterMapPath)) {
                try {
                    characterMap = JSON.parse(fs.readFileSync(characterMapPath, 'utf8'));
                } catch (e) {
                    console.error('Error reading existing character map:', e);
                }
            }
            for (const char of this.gameData.characters.values()) {
                if (!characterMap[char.id]) {
                    characterMap[char.id] = char.shortName;
                }
            }
            fs.writeFileSync(characterMapPath, JSON.stringify(characterMap, null, '\t'));
            console.log(`Updated character map at: ${characterMapPath}`);

            const newSummariesToEmbed: { characterId: string; content: string }[] = [];
            for (const character of this.gameData.characters.values()) {
                if (character.id === this.gameData.playerID) continue;

                // Build a character-specific prompt
                const prompt = buildSummarizeChatPrompt(this, character);

                // Generate summary from this character's perspective
                const result = await this.summarizationApiConnection.complete(prompt, false, {}, undefined, undefined, 300_000);
                const summaryContent = typeof result === 'string' ? result : (result?.content ?? '');

                const newSummary: Summary = {
                    date: this.gameData.date,
                    content: summaryContent,
                    ...(closeStamp
                        ? {
                            votcCheckpointEpoch: closeStamp.checkpointEpoch,
                            votcTimelineNodeId: closeStamp.timelineNodeId
                        }
                        : {})
                };
                console.log(`ursation from ${character.fullName}'s perspective: ${newSummary.content.substring(0, 100)}...`);

                const summaryDir = path.join(this.votcDataPath, 'conversation_summaries', this.gameData.playerID.toString());
                const summaryFile = path.join(summaryDir, `${character.id.toString()}.json`);

                this.summaryFileWatcher.pauseWatcher(summaryFile);

                const existingSummaries = this.summaries.get(character.id) || [];

                const isErrorText = /low balance|not enough credits|top up|api error|too many requests|rate limit/i.test(newSummary.content);
                if (isErrorText) {
                    console.warn(`Summary content looks like an API/billing error for character ${character.id}, skipping save and vectorization: ${newSummary.content.substring(0, 100)}...`);
                    this.summaryFileWatcher.resumeWatcher(summaryFile);
                    continue;
                }

                if (newSummary.content.trim()) {
                    existingSummaries.unshift(newSummary);
                    newSummariesToEmbed.push({ characterId: character.id.toString(), content: newSummary.content });
                    fs.writeFileSync(summaryFile, JSON.stringify(existingSummaries, null, '\t'));
                    console.log(`Saved updated summaries for AI ID ${character.id} to ${summaryFile}. Total summaries: ${existingSummaries.length}`);
                } else {
                    console.log(`Skipping saving empty summary for AI ID ${character.id}.`);
                }

                this.summaryFileWatcher.resumeWatcher(summaryFile);
            }

            // Fire-and-forget: embed the new conversation summaries into the vector
            // store so they become semantically searchable. Never blocks teardown.
            if (newSummariesToEmbed.length > 0 && this.config.embeddingApiConnectionConfig) {
                void this.embedAndInsertMemories(
                    newSummariesToEmbed.map(s => ({ characterId: s.characterId, text: s.content, gameDate: this.gameData.date, scene: this.gameData.scene || '' }))
                ).then(() => {
                    console.log(`Inserted ${newSummariesToEmbed.length} summary memories into the vector store.`);
                }).catch(err => {
                    console.error('Failed to embed conversation summaries into the vector store:', err);
                });
            }
        } catch (error) {
            if (isAbortError(error)) {
                console.warn('Background summarization request timed out or was aborted; summaries for this conversation were not generated.');
            } else {
                console.error("Error in background summary/diary generation process:", error);
            }
        }
    }

    // Generate recommended input statements
    public async generateSuggestions(): Promise<string[]> {
        return generateSuggestions(this);
    }

    /**
     * Cleanup resources and stop file watching.
     */
    public cleanup(): void {
        if (this.summaryFileWatcher) {
            this.summaryFileWatcher.unwatchAll();
            // Ensure all paused watchers are cleaned up.
            this.summaryFileWatcher.clearPausedWatchers();
            console.log('Cleaned up summary file watchers and paused watchers');
        }
        // Clean up memory compactor resources
        if (this.memoryCompactor) {
            this.memoryCompactor.cleanup();
            console.log('Cleaned up memory compactor resources');
        }
    }

    updateConfig(config: Config){
        console.log("Config updated! Reloading conversation configuration.");
        this.config = config;
        if (this.memoryCompactor) {
            this.memoryCompactor.initialize(this.config);
        }
        // §9.5: loadConfig is async now (actions load via fs.promises) — fire and
        // forget with logged failures. The old duplicate second call is gone.
        void this.loadConfig().catch(err => console.error('Failed to reload conversation config:', err));
    }

    async loadConfig(): Promise<void> {
        console.log('Loading conversation configuration.');
        console.log('Current config (safe version):', this.config.toSafeConfig());

        this.runFileManager = new RunFileManager(this.config.userFolderPath);
        this.runFileManager.clear();

        // Re-initialize API connections with the new config
        if (!this.config.textGenerationApiConnectionConfig) {
            console.error("CRITICAL: textGenerationApiConnectionConfig is missing from config in loadConfig! A dummy object has been created to prevent a crash, but the configuration is likely invalid.");
            this.config.textGenerationApiConnectionConfig = {
                connection: {
                    type: 'custom',
                    baseUrl: '',
                    key: '',
                    model: '',
                    apiKeys: {},
                    forceInstruct: false,
                    overwriteContext: false,
                    customContext: 0,
                } as any,
                parameters: {}
            };
        }
        if (!this.config.summarizationApiConnectionConfig) {
            console.error("CRITICAL: summarizationApiConnectionConfig is missing from config in loadConfig! A dummy object has been created to prevent a crash, but the configuration is likely invalid.");
            this.config.summarizationApiConnectionConfig = {
                connection: {
                    type: 'custom',
                    baseUrl: '',
                    key: '',
                    model: '',
                    apiKeys: {},
                    forceInstruct: false,
                    overwriteContext: false,
                    customContext: 0,
                } as any,
                parameters: {}
            };
        }
        if (!this.config.actionsApiConnectionConfig) {
            console.error("CRITICAL: actionsApiConnectionConfig is missing from config in loadConfig! A dummy object has been created to prevent a crash, but the configuration is likely invalid.");
            this.config.actionsApiConnectionConfig = {
                connection: {
                    type: 'custom',
                    baseUrl: '',
                    key: '',
                    model: '',
                    apiKeys: {},
                    forceInstruct: false,
                    overwriteContext: false,
                    customContext: 0,
                } as any,
                parameters: {}
            };
        }
        this.textGenApiConnection = new ApiConnection(this.config.textGenerationApiConnectionConfig.connection, this.config.textGenerationApiConnectionConfig.parameters, this.encoder);
        this.summarizationApiConnection = this.config.summarizationUseTextGenApi
            ? new ApiConnection(this.config.textGenerationApiConnectionConfig.connection, this.config.summarizationApiConnectionConfig.parameters, this.encoder)
            : new ApiConnection(this.config.summarizationApiConnectionConfig.connection, this.config.summarizationApiConnectionConfig.parameters, this.encoder);
        this.actionsApiConnection = this.config.actionsUseTextGenApi
            ? new ApiConnection(this.config.textGenerationApiConnectionConfig.connection, this.config.actionsApiConnectionConfig.parameters, this.encoder)
            : new ApiConnection(this.config.actionsApiConnectionConfig.connection, this.config.actionsApiConnectionConfig.parameters, this.encoder);

        // Re-initialize Quick Model connection with the new config (Section 5.3).
        if (!this.config.quickModelApiConnectionConfig) {
            this.config.quickModelApiConnectionConfig = {
                connection: {
                    type: 'custom', baseUrl: '', key: '', model: '',
                    apiKeys: {}, forceInstruct: false, overwriteContext: false, customContext: 0,
                } as any,
                parameters: {}
            };
        }
        this.quickModelApiConnection = this.config.quickModelUseTextGenApi
            ? new ApiConnection(this.config.textGenerationApiConnectionConfig.connection, this.config.quickModelApiConnectionConfig.parameters, this.encoder)
            : new ApiConnection(this.config.quickModelApiConnectionConfig.connection, this.config.quickModelApiConnectionConfig.parameters, this.encoder);

        // Safely initialize embedding connection
        if (this.config.embeddingApiConnectionConfig) {
            this.embeddingApiConnection = new ApiConnection(this.config.embeddingApiConnectionConfig.connection, this.config.embeddingApiConnectionConfig.parameters, this.encoder);
        } else {
            console.warn("Embedding API connection config not found. Using text generation API as a fallback for embeddings.");
            this.embeddingApiConnection = this.textGenApiConnection;
        }

        await this.loadActions();
    }

    getApiConnections() {
        this.textGenApiConnection = new ApiConnection(this.config.textGenerationApiConnectionConfig.connection, this.config.textGenerationApiConnectionConfig.parameters, this.encoder);
        console.log('Text generation API connection configured.');

        if(this.config.summarizationUseTextGenApi){
            this.summarizationApiConnection = new ApiConnection(this.config.textGenerationApiConnectionConfig.connection, this.config.summarizationApiConnectionConfig.parameters, this.encoder);
            console.log('Summarization API connection configured (using text generation API).');
        } else {
            this.summarizationApiConnection = new ApiConnection(this.config.summarizationApiConnectionConfig.connection, this.config.summarizationApiConnectionConfig.parameters, this.encoder);
            console.log('Summarization API connection configured (using dedicated summarization API).');
        }

        if(this.config.actionsUseTextGenApi){
            this.actionsApiConnection = new ApiConnection(this.config.textGenerationApiConnectionConfig.connection, this.config.actionsApiConnectionConfig.parameters, this.encoder);
            console.log('Actions API connection configured (using text generation API).');
        } else {
            this.actionsApiConnection = new ApiConnection(this.config.actionsApiConnectionConfig.connection, this.config.actionsApiConnectionConfig.parameters, this.encoder);
            console.log('Actions API connection configured (using dedicated actions API).');
        }

        console.log('Compaction API connection configured.');
    }

    async loadActions(): Promise<void> {
        console.log('Loading actions from scripts.');
        this.actions = [];

        const actionsPath = path.join(this.votcDataPath, 'scripts', 'actions');
        const standardActionsDir = path.join(actionsPath, 'standard');
        const customActionsDir = path.join(actionsPath, 'custom');
        // fs.promises.readdir; a missing directory simply yields no files.
        const listJsFiles = async (dir: string): Promise<string[]> => {
            try {
                return (await fs.promises.readdir(dir)).filter(file => path.extname(file) === ".js");
            } catch {
                return [];
            }
        };
        const standardActionFiles = await listJsFiles(standardActionsDir);
        const customActionFiles = await listJsFiles(customActionsDir);

        for(const file of standardActionFiles) {
            const actionName = path.basename(file).split(".")[0];
            if(this.config.disabledActions.includes(actionName)){
                console.log(`Skipping disabled standard action: ${actionName}`);
                continue;
            }

            const filePath = path.join(actionsPath, 'standard', file);
            delete require.cache[require.resolve(filePath)];
            const actionModule = require(filePath);

            if (!actionModule || !actionModule.signature) {
                console.warn(`Action file ${file} is invalid or missing a signature.`);
                continue;
            }

            if (actionModule.run) {
                const runFunctionString = actionModule.run.toString();
                (actionModule as any).usesSource = runFunctionString.includes('votcce_action_source');
                (actionModule as any).usesTarget = runFunctionString.includes('votcce_action_target');
            } else {
                console.warn(`Action file ${file} is missing the 'run' function.`);
            }
            this.actions.push(actionModule);
            console.log(`Loaded standard action: ${file}`);
        }

        for(const file of customActionFiles) {
            const actionName = path.basename(file).split(".")[0];
            if(this.config.disabledActions.includes(actionName)){
                console.log(`Skipping disabled custom action: ${actionName}`);
                continue;
            }

            const filePath = path.join(actionsPath, 'custom', file);
            delete require.cache[require.resolve(filePath)];
            const actionModule = require(filePath);

            if (!actionModule || !actionModule.signature) {
                console.warn(`Action file ${file} is invalid or missing a signature.`);
                continue;
            }

            if (actionModule.run) {
                const runFunctionString = actionModule.run.toString();
                (actionModule as any).usesSource = runFunctionString.includes('votcce_action_source');
                (actionModule as any).usesTarget = runFunctionString.includes('votcce_action_target');
            } else {
                console.warn(`Action file ${file} is missing the 'run' function.`);
            }
            this.actions.push(actionModule);
            console.log(`Loaded custom action: ${file}`);
        }
        console.log(`Finished loading actions. Total actions loaded: ${this.actions.length}`);
        console.log(`Loaded action signatures: ${this.actions.map(a => a.signature).join(', ')}`);
    }

    /**
     * Generate scene description.
     * isInitial determines if it's for the start of the conversation or a mid-conversation update.
     */
    public async generateSceneDescription(isInitial: boolean = false): Promise<void> {
        // Prevent duplicate scene descriptions if the last message is already a scene description.
        if (this.messages.length > 0) {
            const lastMessage = this.messages[this.messages.length - 1];
            if (lastMessage.role === 'system' && (lastMessage as any).type === 'scene') {
                console.log('Skipping scene description generation: last message is already a scene description.');
                // If there's a pending player request, we still need to process it.
                if (this.pendingPlayerRequest) {
                    this.pendingPlayerRequest = false;
                    setTimeout(() => this.generateAIsMessages(), 0);
                }
                return;
            }
        }

        console.log(`Starting scene description generation. Initial: ${isInitial}`);
        console.log(`[Conversation.ts] Generating scene description for scene: '${this.gameData.scene}'`);

        // Send status update to chat window
        this.chatWindow.window.webContents.send('status-update', 'chat.status_generating_scene');

        this.isGeneratingScene = true;
        const wasGenerating = this.isGenerating;
        if (!wasGenerating) {
            this.isGenerating = true;
            this.abortController = new AbortController();
        }

        try {
            // Generate scene description.
            const sceneDescription = await generateSceneDescription(this, this.abortController!.signal);

            if (sceneDescription && (sceneDescription as any)?.trim()) {
                // Create scene description message.
                const sceneMessage: Message = {
                    id: randomUUID(),
                    role: "system",
                    name: "",
                    content: sceneDescription,
                    // @ts-ignore
                    type: 'scene'
                };

                if (isInitial) {
                    // Calculate the position to insert scene description (after historical conversations)
                    // Count total historical messages
                    let historicalMessageCount = 0;
                    if (this.historicalConversations) {
                        historicalMessageCount = this.historicalConversations.reduce((total, conv) => total + conv.messages.length, 0);
                    }

                    // Insert scene description after historical messages but before current conversation
                    this.messages.splice(historicalMessageCount, 0, sceneMessage);
                } else {
                    sceneMessage.id = randomUUID();
                    this.messages.push(sceneMessage);
                }

                // Send scene description to the chat window.
                this.chatWindow.window.webContents.send('scene-description', sceneMessage);

                console.log(`Scene description generated and sent. Initial: ${isInitial}. Desc: ${sceneDescription.substring(0, 100)}...`);
            } else {
                console.log('No scene description was generated or description was empty.');
                // Send empty scene description to clear loading state.
                this.chatWindow.window.webContents.send('scene-description', null);
            }
        } catch (error) {
            if (isAbortError(error)) {
                console.log('Scene description generation was cancelled by user.');
                // The UI is already handled by the 'generation-cancelled' event, so we just need to ensure loading dots are gone.
                this.chatWindow.window.webContents.send('scene-description', null); // Clear loading state
            } else {
                console.error('Error generating scene description:', error);
                this.chatWindow.window.webContents.send('error-message', 'Failed to generate scene description.');
                // If generation fails, it does not affect the normal flow of the conversation.
                // Still need to clear loading state.
                this.chatWindow.window.webContents.send('scene-description', null);
            }
        } finally {
            this.chatWindow.window.webContents.send('status-update', '');
            this.isGeneratingScene = false;
            this.isGenerating = false; // Release the main lock
            this.abortController = null;

            // If a player message came in while the scene was generating, process it now.
            if (this.pendingPlayerRequest) {
                console.log('Processing queued player request after scene generation finished.');
                this.pendingPlayerRequest = false;
                setTimeout(() => this.generateAIsMessages(), 0);
            } else {
                 // Explicitly re-enable input if no pending requests
                 this.chatWindow.window.webContents.send('generation-finished', true);
            }
        }

        // After scene description generation is complete, generate suggestions if auto-generate is enabled.
        if (isInitial && this.config.autoGenerateSuggestions) {
            console.log('Initial scene description generation completed, now generating suggestions.');
            this.generateInitialSuggestions();
        }
    }

    /**
     * Generate initial suggestions.
     * Provides input suggestions for the user at the start of the conversation.
     */
    private async generateInitialSuggestions(): Promise<void> {
        console.log('Starting initial suggestions generation.');

        try {
            // Generate suggestions.
            const suggestions = await this.generateSuggestions();

            if (suggestions && suggestions.length > 0) {
                // Send suggestions to the chat window.
                this.chatWindow.window.webContents.send('suggestions-response', suggestions);

                console.log(`Initial suggestions generated and sent to chat window: ${suggestions.length} suggestions`);
            } else {
                console.log('No suggestions were generated or suggestions array was empty.');
            }
        } catch (error) {
            console.error('Error generating initial suggestions:', error);
            // If generation fails, it does not affect the normal flow of the conversation.
        }
    }

    public getHistory(): Message[] {
        return this.messages;
    }

    public clearHistory(): void {
        console.log("Clearing conversation history.");
        this.messages = [];
        this.currentSummary = "";
        this.consecutiveActionsCount = 0;
        this.lastActionMessageIndex = -1;
        this.aiSpeakFirstHandled = false;
    }

    public cancelGeneration(): void {
        if (this.abortController && !this.abortController.signal.aborted) {
            this.abortController.abort();
            console.log('Cancellation signal sent to API request.');
            this.isGenerating = false;
            this.abortController = null;
            this.chatWindow.window.webContents.send('generation-cancelled');
            this.chatWindow.window.webContents.send('status-update', ''); // Clear status text
        }
    }

    public undo(): void {
        console.log("Undoing last exchange.");
        const lastUserIndex = [...this.messages].reverse().findIndex(m => m.role === 'user');

        if (lastUserIndex !== -1) {
            const actualIndex = this.messages.length - 1 - lastUserIndex;
            console.log(`Removing messages from index ${actualIndex} onwards.`);
            const removedMessages = this.messages.splice(actualIndex);

            // Clean up actions for removed messages
            for (const msg of removedMessages) {
                if (msg.id) {
                    this.pendingActions.delete(msg.id);
                    this.executedActions.delete(msg.id);
                }
            }

            // Reset consecutive actions counter since we're going back in time
            this.consecutiveActionsCount = 0;
            this.lastActionMessageIndex = -1;
        }
    }


    public editMessage(messageId: string, newContent: string): void {
        const message = this.messages.find(m => m.id === messageId);
        if (message) {
            console.log(`Editing message ${messageId}. Old content: "${message.content.substring(0, 50)}...". New content: "${newContent.substring(0, 50)}..."`);
            message.content = newContent;
        } else {
            console.warn(`Could not find message with ID ${messageId} to edit.`);
        }
    }

    public async regenerate(): Promise<void> {
        console.log("Regenerating last AI response.");

        // Find the last user message to know where the exchange started
        const lastUserIndex = [...this.messages].reverse().findIndex(m => m.role === 'user');
        if (lastUserIndex === -1) {
            console.log("No user message found to regenerate from.");
            return;
        }
        const actualIndex = this.messages.length - 1 - lastUserIndex;

        // Remove all messages after the last user message
        if (actualIndex < this.messages.length - 1) {
            console.log(`Splicing messages from index ${actualIndex + 1}`);
            const removedMessages = this.messages.splice(actualIndex + 1);
            // Clean up actions associated with removed messages
            for (const msg of removedMessages) {
                if (msg.id) {
                    this.pendingActions.delete(msg.id);
                    this.executedActions.delete(msg.id);
                }
            }
        }

        // Reset action counter as we are re-doing this turn
        this.consecutiveActionsCount = 0;

        // Now, generate the AI response again
        await this.generateAIsMessages();
    }

    public removeCharacter(characterId: number): void {
        const character = this.gameData.characters.get(characterId);
        if (character) {
            console.log(`Removing character ${character.shortName} (ID: ${characterId}) from conversation state.`);

            // Add a system message to the chat history to inform the LLM
            const systemMessage: Message = {
                role: "system",
                name: "System",
                content: `[System note: ${character.fullName} has left the conversation and is no longer present.]`
            };
            this.pushMessage(systemMessage);
            // Also send it to the UI so it's visible for debugging and context
            this.chatWindow.window.webContents.send('message-receive', systemMessage, false);

            // Remove from GameData
            this.gameData.characters.delete(characterId);

            // Remove any placeholder messages
            const placeholderIndex = this.messages.findIndex(
                msg => (msg as any).characterId === characterId && msg.content === this.notSpokenYetText
            );
            if (placeholderIndex !== -1) {
                this.messages.splice(placeholderIndex, 1);
            }

            // Remove from NPC queue for future turns
            this.npcQueue = this.npcQueue.filter(c => c.id !== characterId);
            if (this.customQueue) {
                this.customQueue = this.customQueue.filter(c => c.id !== characterId);
            }

            // Notify the UI to update itself
            this.chatWindow.window.webContents.send('character-left', characterId);

            // Notify UI to update slash command dropdowns
            this.chatWindow.window.webContents.send('update-character-lists', Array.from(this.gameData.characters.keys()));
        } else {
            console.warn(`Attempted to remove character with ID ${characterId}, but they were not found in the conversation.`);
        }
    }



    private async checkForSummariesFromOtherPlayers(): Promise<void> {
        console.log('Checking for summaries from other players...');
        const summariesBasePath = path.join(this.votcDataPath, 'conversation_summaries');
        let playerDirs: string[] = [];
        try {
            playerDirs = (await fs.promises.readdir(summariesBasePath, { withFileTypes: true }))
                .filter(dirent => dirent.isDirectory())
                .map(dirent => dirent.name);
        } catch {
            return; // No summaries directory yet: nothing to import.
        }

        const otherPlayerIds = playerDirs.filter(id => id !== this.gameData.playerID.toString());

        if (otherPlayerIds.length === 0) {
            console.log('No other player summaries found.');
            return;
        }

        console.log(`Found summaries from other players: ${otherPlayerIds.join(', ')}`);

        for (const character of this.gameData.characters.values()) {
            if (character.id === this.gameData.playerID) continue;

            let characterSummaries = this.summaries.get(character.id) || [];

            for (const playerId of otherPlayerIds) {
                const summaryFilePath = path.join(summariesBasePath, playerId, `${character.id.toString()}.json`);
                try {
                    const foreignSummaries: Summary[] = JSON.parse(await fs.promises.readFile(summaryFilePath, 'utf8'));
                    const summariesToImport = foreignSummaries.map(s => ({
                        ...s,
                        fromPlayerId: playerId // Add the player ID
                    }));
                    characterSummaries.push(...summariesToImport);
                    console.log(`Imported ${summariesToImport.length} summaries for character ${character.id} from player ${playerId}.`);
                } catch (e: any) {
                    // ENOENT is normal: the other player never spoke to this character.
                    if (e?.code !== 'ENOENT') {
                        console.error(`Error reading or parsing summary file ${summaryFilePath}:`, e);
                    }
                }
            }

            // Re-sort all summaries by date
            characterSummaries.sort((a: any, b: any) => {
                const dateA = parseGameDate(a.date) || new Date(0);
                const dateB = parseGameDate(b.date) || new Date(0);
                return dateB.getTime() - dateA.getTime();
            });

            this.summaries.set(character.id, characterSummaries);
        }
    }

    private async handleAiToAiConversation(initialMessages: Message[]): Promise<void> {
        const shouldTalkToAi = Math.random() < (this.config.aiToAiChatChance / 100);
        if (initialMessages.length === 0 || this.aiToAiTurnLimit >= 2 || !shouldTalkToAi) {
            return;
        }
        this.aiToAiTurnLimit++;

        const lastRespondingCharacter = this.gameData.characters.get((initialMessages[initialMessages.length - 1] as any).characterId);
        if (!lastRespondingCharacter) return;

        // Exclude silenced characters so they don't speak randomly in AI-to-AI chatter.
        const otherAIs = Array.from(this.gameData.characters.values()).filter(
            c => c.id !== this.gameData.playerID && c.id !== lastRespondingCharacter.id &&
                !this.gameData.silencedCharacterIds?.has(c.id)
        );

        if (otherAIs.length > 0) {
            const targetAI = otherAIs[Math.floor(Math.random() * otherAIs.length)];
            console.log(`AI-to-AI turn: ${lastRespondingCharacter.shortName} will now talk to ${targetAI.shortName}.`);

            // Generate AI1 -> AI2 message
            const aiMessage = await this.generateAiToAiMessage(lastRespondingCharacter, targetAI);
            if (aiMessage) {
                this.pushMessage(aiMessage);
                this.chatWindow.window.webContents.send('message-receive', aiMessage, this.config.actionsEnableAll, true);

                let collectedActions: ActionResponse[] = [];
                if (this.config.actionsEnableAll) {
                    collectedActions = await checkActions(this, lastRespondingCharacter.id, targetAI.id);
                    if (collectedActions.length > 0) {
                        this.actionInvolvedCharacterIds.add(lastRespondingCharacter.id);
                        this.actionInvolvedCharacterIds.add(targetAI.id);
                    }
                }
                let narrativeMessage: Message | null = null;
                if (collectedActions.length > 0 && this.config.narrativeEnable) {
                    narrativeMessage = await generateNarrative(this, collectedActions);
                    if (narrativeMessage) {
                        this.pushMessage(narrativeMessage);
                    }
                }
                this.chatWindow.window.webContents.send('actions-receive', collectedActions, narrativeMessage, true);

                // Update UI to show who is speaking now
                this.chatWindow.window.webContents.send('queue-update', [], { name: targetAI.shortName, id: targetAI.id });

                // Generate AI2 -> AI1 response
                const { actions } = await this.processCharacterList([targetAI], false, false, true);

                // The message is pushed and sent inside processCharacterList. Now, handle the actions.
                let responseNarrative: Message | null = null;
                if (actions.length > 0 && this.config.narrativeEnable) {
                    responseNarrative = await generateNarrative(this, actions);
                    if (responseNarrative) {
                        this.pushMessage(responseNarrative);
                    }
                }
                this.chatWindow.window.webContents.send('actions-receive', actions, responseNarrative, true);
            }
        }
        // The main generateAIsMessages finally block will handle re-enabling the input.
    }

    public async initiateConversation(){
        // AI-initiated conversation: deterministic first speaker. The random
        // aiStartConversationChance feature is a separate, pre-existing path and
        // must not be entangled with the marker flow.
        if (this.gameData.aiInitiatorId) {
            await this.generateAIsMessages();
            return;
        }
        if(Math.random() < (this.config.aiStartConversationChance / 100)){
            // Send loading event to chat window when AI starts conversation
            this.chatWindow.window.webContents.send('ai-first-conversation-loading', true);
            await this.generateAIsMessages();
        }
    }

    /**
     * AI-initiated conversation support: when the mod's `ai_speaks_first`
     * marker named a character, that character must produce the first message
     * of the conversation, deterministically, before any random or
     * first-user-turn logic can pick a different speaker.
     *
     * Returns true when the forced turn was handled (the caller must then end
     * the turn); false when there is nothing to force (no marker, already
     * handled, a player message already exists, or the initiator is not part
     * of the conversation). Never throws: a missing initiator falls back to
     * the pre-existing behaviour.
     */
    private async speakFirstIfAiInitiated(): Promise<boolean> {
        const initiatorId = this.gameData.aiInitiatorId;
        if (!initiatorId || !Number.isInteger(initiatorId) || initiatorId <= 0) {
            return false;
        }
        if (this.aiSpeakFirstHandled) {
            return false;
        }
        // Only force the very first turn: once the player has spoken, the
        // normal flow owns the conversation.
        if (this.messages.some(m => m.role === 'user')) {
            return false;
        }
        const initiator = this.gameData.getCharacterById(initiatorId);
        if (!initiator) {
            console.warn(`AI-initiated conversation: initiator character ${initiatorId} is not part of the conversation; falling back to normal behaviour.`);
            this.aiSpeakFirstHandled = true;
            return false;
        }

        this.aiSpeakFirstHandled = true;
        console.log(`AI-initiated conversation: forcing ${initiator.shortName} (ID: ${initiatorId}) to speak first.`);
        this.chatWindow.window.webContents.send('ai-first-conversation-loading', true);
        try {
            await this.processCharacterList([initiator], false, false, false);
        } finally {
            this.chatWindow.window.webContents.send('ai-first-conversation-loading', false);
        }
        return true;
    }

    /**
     * Generate a message where the AI character questions the player's actions
     * based on their personality and history.
     */
    private async generateActionQuestioningMessage(character: Character): Promise<Message | null> {
        return this.withLimitedHistory(async () => {
            console.log(`Generating action questioning message for character: ${character.fullName}`);

            // Build a prompt that uses the full conversation context and adds a questioning instruction.
        const prompt = await this.buildQuestioningPrompt(character);

        try {
            const response = await this.textGenApiConnection.complete(prompt, false, {
                max_tokens: this.config.maxTokens,
                temperature: 0.7 // Slightly higher temperature for more creative questioning
            });

            if (!response || (response as any).trim?.() === '') {
                return null;
            }

            const message: Message = {
                role: "assistant",
                name: character.fullName,
content: (response as any)?.trim() ?? ''
            };

            return message;
        } catch (error) {
            console.error(`Error generating action questioning message: ${error}`);
            return null;
        }
        });
    }

    /**
     * Build a prompt for questioning player actions by appending an instruction to the main chat prompt.
     */
    private async buildQuestioningPrompt(character: Character): Promise<any[]> {
        // Get the standard, rich prompt with full conversation context.
        const standardPrompt = await buildChatPrompt(this, character);

        // Add a new system instruction at the end to guide the AI's response.
        const questioningInstruction = {
            role: "system" as const,
            content: `Instead of directly complying, your character has reservations about the player's last statement. Based on your personality and the situation, express your hesitation, question their motives, or suggest an alternative. Your response should be in character and move the conversation forward by exploring this conflict or concern.`
        };

        standardPrompt.push(questioningInstruction);
        console.log("Appended questioning instruction to the standard prompt.");

        return standardPrompt;
    }

    public async calculateBasePromptTokens(): Promise<number> {
        try {
            return await this.withLimitedHistory(async () => {
                // We need a character to build the prompt for. Let's use the main AI.
                const mainAiCharacter = this.gameData.getCharacter(this.gameData.aiID);
                if (!mainAiCharacter) {
                    console.warn("Cannot calculate base prompt tokens: main AI character not found.");
                    return 0;
                }

                // Build a prompt as if we were about to generate a message for this character.
                // We pass a copy of the current messages.
                const prompt = await buildChatPrompt(this, mainAiCharacter, this.messages.slice(0));

                // Calculate tokens from this prompt.
                const text = convertMessagesToString(prompt, "", "");
                const tokenCount = this.textGenApiConnection.calculateTokensFromText(text);

                console.log(`Calculated base prompt tokens: ${tokenCount}`);
                return tokenCount;
            });
        } catch (error) {
            console.error("Error calculating base prompt tokens:", error);
            return 0;
        }
    }

    private calculateQuestioningChance(character: Character): number {
        let chance = this.config.questionPlayerActionsChance;
        if (chance <= 0) {
            return 0;
        }

        console.log(`Calculating questioning chance for ${character.shortName}. Base chance: ${chance}%`);

        // Trait-based modifiers (positive for more likely to question, negative for less)
        const traitModifiers: { [key: string]: number } = {
            'just': 20,
            'honest': 15,
            'honorable': 15,
            'compassionate': 10,
            'cynical': 10,
            'paranoid': 25,
            'arbitrary': -10,
            'deceitful': -20,
            'callous': -15,
            'lazy': -10
        };

        for (const trait of character.traits) {
            const traitName = trait.name.toLowerCase();
            if (traitModifiers[traitName]) {
                const modifier = traitModifiers[traitName];
                chance += modifier;
                console.log(`... applying modifier for trait '${traitName}': ${modifier}%. New chance: ${chance}%`);
            }
        }

        // Clamp the chance between 0 and 100
        const finalChance = Math.max(0, Math.min(100, chance));
        if (finalChance !== this.config.questionPlayerActionsChance) {
            console.log(`Final questioning chance for ${character.shortName}: ${finalChance}%`);
        }
        return finalChance;
    }
}
