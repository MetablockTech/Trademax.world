import AsyncStorage from '@react-native-async-storage/async-storage';

import { logger } from '@/utils/logger';

/**
 * Personal notes on transactions — the web keeps them in localStorage because
 * the backend has no field for them; this keeps them on the device the same
 * way.
 *
 * Scoped by user id, unlike the web's single key: a phone changes hands, and
 * one trader's notes about their payments are not the next one's to read.
 * Not sensitive enough for the Keychain — a note is what the trader typed
 * about a row they can already see.
 */
const keyFor = (userId: string): string => `terminal.txnNotes.v1.${userId || 'anon'}`;

export const txnNotes = {
  async load(userId: string): Promise<Record<string, string>> {
    try {
      const raw = await AsyncStorage.getItem(keyFor(userId));
      const parsed = raw ? (JSON.parse(raw) as unknown) : null;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      const out: Record<string, string> = {};
      for (const [id, note] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof note === 'string' && note.trim()) out[id] = note;
      }
      return out;
    } catch (error) {
      logger.warn('[notes] could not read transaction notes', { error });
      return {};
    }
  },

  async save(userId: string, notes: Record<string, string>): Promise<void> {
    try {
      await AsyncStorage.setItem(keyFor(userId), JSON.stringify(notes));
    } catch (error) {
      logger.warn('[notes] could not save transaction notes', { error });
    }
  },
};
