import { Character } from "../../shared/gameData/Character.js";

export enum LetterType {
    DIPLOMATIC = 'diplomatic',
    PERSONAL = 'personal',
    EVENT = 'event',
    UNKNOWN = 'unknown'
}

export interface Letter {
  id: string;
  sender: Character;
  recipient: Character;
  subject: string;
  content: string;
  timestamp: Date; // Game Date
  creationTimestamp: Date; // Real-world Date
  isRead: boolean;
  letterType: LetterType;
  delay: number;
  totalDays: number;
  replyToId?: string;
  status?: 'generating' | 'pending' | 'sent' | 'failed' | 'read';
  delivered?: boolean;
  deliveryTimestamp?: Date;
  expectedDeliveryDate?: Date;
  isPlayerSender?: boolean;
  associatedAction?: LetterAssociatedAction;
  triggeredActions: LetterAssociatedAction[];
  /** Timeline v2 script (node/parent variables) allocated for this reply's thread; applied on delivery. */
  timelineScript?: string;
  /** Checkpoint epoch the script targets; delivery re-validates it against the registry. */
  timelineEpoch?: number;
  /** Campaign/player identity the timeline allocation belongs to (registry lookup at delivery). */
  timelineCampaignId?: string;
  timelinePlayerId?: string;
  /** The registry node allocated for this reply; delivery re-validates it against the registry head. */
  timelineNodeId?: string;
  /**
   * Relation category carried by an AI-initiated (npcltr) letter request
   * payload (`VOTC_CE_LETTER|<CATEGORY>|<flavor text>`). Undefined for
   * player-initiated letters.
   */
  npcLetterCategory?: string;
  characterContext?: {
    playerId: string;
    playerName: string;
    recipientId: string;
    recipientName: string;
    gameDate: string;
    scene: string;
    location: string;
    locationController: string;
    totalDays: number;
  };
}


export interface LetterAssociatedAction {
  signature: string;
  args: any[];
  triggerOn: 'send' | 'receive' | 'read';
  status?: 'pending' | 'approved' | 'denied';
}

export interface StoredLetter {
    letter: Letter; // The reply letter
    originalLetter: Letter;
    expectedDeliveryDay: number;
    /**
     * VOTC-233: how many times this reply has been written to the game's
     * votc_ce_letters.txt channel. The entry stays in the pending queue until
     * VOTC:LETTER_ACCEPTED confirms delivery, so a 60s timeout can re-deliver
     * instead of losing the reply permanently. Capped at
     * LETTER_DELIVERY_MAX_ATTEMPTS in main.ts.
     */
    deliveryAttempts?: number;
}

export interface LetterSummary {
  id: string;
  date: string;
  summary: string;
  letterIds: string[]; // To track which letters this summary covers
}
