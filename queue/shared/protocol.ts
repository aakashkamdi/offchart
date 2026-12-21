import type { PlaybackState } from './aux-core';

// Every client message that changes something carries msgId. The server answers it
// with an ack and handles a resent msgId once, so the client can resend freely
// after a reconnect.
export type VoteDir = 'up' | 'down' | 'clear';

export type ClientMsg =
  | { type: 'hello'; userId: string; name: string }
  | { type: 'add'; msgId: string; itemId: string; trackId: string }
  | { type: 'vote'; msgId: string; itemId: string; dir: VoteDir }
  | { type: 'skip'; msgId: string; trackId: string }
  | { type: 'ping'; t0: number };

/** A catalog track as search returns it to the browser. */
export type FoundTrack = { id: string; title: string; artist: string; durationMs: number; energy?: number };

export type QueueView = {
  id: string; // the queue entry's id: Track.id in the engine
  title: string;
  artist: string;
  durationMs: number;
  addedBy: string;
  addedByName: string;
  score: number;
  net: number;
  up: string[];
  down: string[];
};

export type RoomView = {
  code: string;
  queue: QueueView[]; // ranked, best first
  nowPlaying: { id: string; title: string; artist: string; durationMs: number; addedByName: string; youtubeIds: string[] } | null;
  skip: { count: number; needed: number };
  listeners: { id: string; name: string }[];
};

export type ServerMsg =
  | { type: 'welcome'; you: string; serverNow: number }
  | { type: 'state'; room: RoomView }
  | { type: 'playback'; sync: PlaybackState | null; serverNow: number }
  | { type: 'ack'; msgId: string; ok: true }
  | { type: 'ack'; msgId: string; ok: false; error: string; retryable: boolean }
  | { type: 'pong'; t0: number; serverNow: number }
  | { type: 'error'; error: string };

export const ROOM_CODE = /^[a-z0-9-]{3,32}$/;
export const ID = /^[A-Za-z0-9_-]{6,64}$/;
