import type { PlaybackSync, Track, Vote } from './aux-core';

// Every client message that changes something carries msgId. The server answers it
// with an ack, and handles a resent msgId once, so the client can resend freely
// after a reconnect.
export type ClientMsg =
  | { type: 'hello'; userId: string; name: string }
  | { type: 'add'; msgId: string; itemId: string; trackId: string }
  | { type: 'vote'; msgId: string; itemId: string; value: Vote | 0 }
  | { type: 'skip'; msgId: string; on: boolean }
  | { type: 'ping'; t0: number };

export type QueueView = {
  id: string;
  track: Track;
  addedBy: string;
  addedByName: string;
  score: number;
  net: number;
  votes: Record<string, Vote>;
  next: boolean; // plays next
  fairPick: boolean; // plays next because of the fairness rule
};

export type RoomView = {
  code: string;
  queue: QueueView[];
  nowPlaying: (PlaybackSync & { itemId: string; track: Track; addedByName: string; fairPick: boolean }) | null;
  skip: { votes: string[]; count: number; needed: number };
  listeners: { id: string; name: string }[];
  playCount: number;
  fairTurnNext: boolean;
};

export type ServerMsg =
  | { type: 'welcome'; you: string; serverNow: number }
  | { type: 'state'; room: RoomView }
  | { type: 'playback'; sync: PlaybackSync | null; serverNow: number }
  | { type: 'ack'; msgId: string; ok: true }
  | { type: 'ack'; msgId: string; ok: false; error: string; retryable: boolean }
  | { type: 'pong'; t0: number; serverNow: number }
  | { type: 'error'; error: string };

export const ROOM_CODE = /^[a-z0-9-]{3,32}$/;
export const ID = /^[A-Za-z0-9_-]{6,64}$/;
