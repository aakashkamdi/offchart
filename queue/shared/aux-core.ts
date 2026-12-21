// ============================================================
// Types
// ============================================================
export interface Track {
  id: string;
  title: string;
  artist: string;
  addedBy: string;
  addedAt: number;
  energy?: number; // 0.0 to 1.0
  durationMs: number;
}

export interface QueuedTrack {
  track: Track;
  votes: Set<string>;
  downvotes: Set<string>;
}

export interface PlaybackState {
  trackId: string;
  startedAtServerMs: number;
  positionOffsetMs: number;
}

export interface CatalogAdapter {
  search(query: string): Promise<Track[]>;
}

// ============================================================
// Room Queue, Scoring, Fairness & Skip Consensus Engine
// ============================================================
export class AuxRoomEngine {
  private queue: QueuedTrack[] = [];
  private history: Track[] = [];
  private lastPlayedByUser = new Map<string, number>();
  private nowPlaying: Track | null = null;
  private startedAtServerMs = 0;
  private skipVotes = new Set<string>();
  private activeListeners = new Set<string>();
  private playsSinceFairnessSlot = 0;

  private readonly weights = {
    vote: 2.0,
    recency: 0.4,
    artistDecay: 3.0,
    energyFit: 1.0,
    fairnessEvery: 4,
    skipRatio: 0.5,
    minSkipVotes: 2,
  };

  join(userId: string) {
    this.activeListeners.add(userId);
  }

  leave(userId: string) {
    this.activeListeners.delete(userId);
    this.skipVotes.delete(userId);
  }

  addTrack(track: Track): Track | null {
    this.queue.push({
      track,
      votes: new Set([track.addedBy]),
      downvotes: new Set(),
    });
    if (!this.nowPlaying) {
      return this.nextTrack();
    }
    return null;
  }

  vote(trackId: string, userId: string, dir: 'up' | 'down' | 'clear'): boolean {
    const item = this.queue.find((q) => q.track.id === trackId);
    if (!item) return false;
    item.votes.delete(userId);
    item.downvotes.delete(userId);
    if (dir === 'up') item.votes.add(userId);
    if (dir === 'down') item.downvotes.add(userId);
    return true;
  }

  voteSkip(userId: string): { skipped: boolean; count: number; needed: number } {
    this.skipVotes.add(userId);
    const needed = Math.max(
      this.weights.minSkipVotes,
      Math.ceil(this.activeListeners.size * this.weights.skipRatio)
    );
    const skipped = this.skipVotes.size >= needed;
    if (skipped) this.nextTrack();
    return { skipped, count: this.skipVotes.size, needed };
  }

  getRankedQueue(targetEnergy = 0.7): Array<QueuedTrack & { score: number }> {
    const now = Date.now();
    // the song playing now counts as the newest play, so its artist cannot follow
    // itself; inside nextTrack() it is already the last history entry, so not twice
    const playing = this.nowPlaying && this.history.at(-1) !== this.nowPlaying ? [this.nowPlaying] : [];
    const recentArtists = [...this.history, ...playing].slice(-5).map((t) => t.artist.toLowerCase());

    return [...this.queue]
      .map((item) => {
        const netVotes = item.votes.size - item.downvotes.size;
        const ageMinutes = Math.max(0, (now - item.track.addedAt) / 60000);
        const recencyBoost = 1 / (1 + ageMinutes / 10);

        const lastIndex = recentArtists.lastIndexOf(item.track.artist.toLowerCase());
        const artistPenalty = lastIndex === -1 ? 0 : (lastIndex + 1) / 5;

        const energyFit =
          item.track.energy !== undefined
            ? 1 - Math.abs(item.track.energy - targetEnergy)
            : 0.5;

        const score =
          this.weights.vote * netVotes +
          this.weights.recency * recencyBoost -
          this.weights.artistDecay * artistPenalty +
          this.weights.energyFit * energyFit;

        return { ...item, score };
      })
      .sort((a, b) => b.score - a.score);
  }

  nextTrack(targetEnergy = 0.7): Track | null {
    this.skipVotes.clear();
    if (this.nowPlaying) {
      this.history.push(this.nowPlaying);
      this.lastPlayedByUser.set(this.nowPlaying.addedBy, Date.now());
    }

    if (this.queue.length === 0) {
      this.nowPlaying = null;
      this.startedAtServerMs = 0;
      return null;
    }

    const ranked = this.getRankedQueue(targetEnergy);
    let chosen = ranked[0];

    this.playsSinceFairnessSlot++;
    if (this.playsSinceFairnessSlot >= this.weights.fairnessEvery) {
      this.playsSinceFairnessSlot = 0;
      const byWaitTime = [...ranked].sort((a, b) => {
        const aLast = this.lastPlayedByUser.get(a.track.addedBy) ?? 0;
        const bLast = this.lastPlayedByUser.get(b.track.addedBy) ?? 0;
        if (aLast !== bLast) return aLast - bLast;
        return b.score - a.score;
      });
      chosen = byWaitTime[0];
    }

    this.queue = this.queue.filter((q) => q.track.id !== chosen.track.id);
    this.nowPlaying = chosen.track;
    this.startedAtServerMs = Date.now();
    return this.nowPlaying;
  }

  getPlaybackState(): PlaybackState | null {
    if (!this.nowPlaying) return null;
    return {
      trackId: this.nowPlaying.id,
      startedAtServerMs: this.startedAtServerMs,
      positionOffsetMs: 0,
    };
  }

  getSnapshot() {
    return {
      nowPlaying: this.nowPlaying,
      playback: this.getPlaybackState(),
      queue: this.getRankedQueue().map((q) => ({
        ...q.track,
        votes: q.votes.size - q.downvotes.size,
        score: Number(q.score.toFixed(2)),
      })),
      skipCount: this.skipVotes.size,
      activeListeners: this.activeListeners.size,
      serverTimeMs: Date.now(),
    };
  }
}

// ============================================================
// Client-Side Playback Drift Sync & Retry Helper
// ============================================================
export function computeDriftMs(
  audioEl: HTMLAudioElement,
  state: PlaybackState,
  serverTimeOffsetMs = 0
): number {
  const estimatedServerNow = Date.now() + serverTimeOffsetMs;
  const expectedPosMs =
    estimatedServerNow - state.startedAtServerMs + state.positionOffsetMs;
  const actualPosMs = audioEl.currentTime * 1000;
  return expectedPosMs - actualPosMs;
}

export function syncAudioElement(
  audioEl: HTMLAudioElement,
  state: PlaybackState,
  serverTimeOffsetMs = 0,
  toleranceMs = 250
) {
  const driftMs = computeDriftMs(audioEl, state, serverTimeOffsetMs);
  if (Math.abs(driftMs) > toleranceMs) {
    audioEl.currentTime = Math.max(0, audioEl.currentTime + driftMs / 1000);
  }
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  retries = 3,
  baseDelayMs = 400
): Promise<T> {
  let lastError: unknown;
  for (let i = 0; i < retries; i++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      await new Promise((r) => setTimeout(r, baseDelayMs * 2 ** i));
    }
  }
  throw lastError;
}
