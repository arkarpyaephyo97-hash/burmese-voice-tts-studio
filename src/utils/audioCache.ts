/**
 * IndexedDB audio cache for Burmese Voice TTS
 * Stores generated WAV audio blobs keyed by normalized text + voice ID.
 */

const DB_NAME = 'burmese_voice_cache_db';
const DB_VERSION = 1;
const STORE_NAME = 'audio_segments';

interface CacheRecord {
  cacheKey: string;
  text: string;
  voiceId: string;
  style?: string;
  blob: Blob;
  pcmBytes?: Uint8Array;
  sizeBytes: number;
  timestamp: number;
}

let dbInstance: IDBDatabase | null = null;

async function getDB(): Promise<IDBDatabase> {
  if (dbInstance) return dbInstance;

  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'cacheKey' });
        store.createIndex('timestamp', 'timestamp', { unique: false });
        store.createIndex('voiceId', 'voiceId', { unique: false });
      }
    };

    request.onsuccess = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      db.onclose = () => {
        if (dbInstance === db) dbInstance = null;
      };
      db.onversionchange = () => {
        db.close();
        if (dbInstance === db) dbInstance = null;
      };
      dbInstance = db;
      resolve(dbInstance);
    };

    request.onerror = (event) => {
      reject((event.target as IDBOpenDBRequest).error);
    };
  });
}

/**
 * Generate a deterministic cache key hashing (normalizedText + "::" + voiceId + "::" + activeStyle)
 * so switching voices or delivery styles never returns stale audio.
 */
export function generateCacheKey(
  text: string,
  voiceId: string,
  activeStyle = ''
): string {
  const normalizedText = text.trim().normalize('NFC');
  const normalizedVoice = voiceId.trim().toLowerCase();
  const normalizedStyle = activeStyle.trim().toLowerCase();
  const composite = `${normalizedText}::${normalizedVoice}::${normalizedStyle}`;

  // Dual 32-bit FNV-1a + DJB2-xor hash over composite key for collision resistance
  let h1 = 0x811c9dc5;
  let h2 = 5381;
  for (let i = 0; i < composite.length; i++) {
    const code = composite.charCodeAt(i);
    h1 ^= code;
    h1 = (h1 * 0x01000193) >>> 0;
    h2 = (((h2 << 5) + h2) ^ code) >>> 0;
  }
  return `v38_${normalizedVoice}_${h1.toString(36)}_${h2.toString(36)}_${composite.length}`;
}

/**
 * Retrieve cached audio segment if present for the exact (text, voiceId, activeStyle) tuple.
 */
export async function getCachedAudio(
  text: string,
  voiceId: string,
  activeStyle = ''
): Promise<{ blob: Blob; pcmBytes?: Uint8Array; timestamp: number } | null> {
  try {
    const db = await getDB();
    const cacheKey = generateCacheKey(text, voiceId, activeStyle);

    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(cacheKey);

      req.onsuccess = () => {
        const result = req.result as CacheRecord | undefined;
        if (result && result.blob) {
          resolve({
            blob: result.blob,
            pcmBytes: result.pcmBytes,
            timestamp: result.timestamp,
          });
        } else {
          resolve(null);
        }
      };

      req.onerror = () => reject(req.error);
    });
  } catch (error) {
    console.warn('Error reading from IndexedDB cache:', error);
    return null;
  }
}

/**
 * Store audio segment in persistent cache keyed by (text, voiceId, activeStyle).
 */
export async function setCachedAudio(
  text: string,
  voiceId: string,
  blob: Blob,
  pcmBytes?: Uint8Array,
  activeStyle = ''
): Promise<void> {
  try {
    const db = await getDB();
    const cacheKey = generateCacheKey(text, voiceId, activeStyle);

    const record: CacheRecord = {
      cacheKey,
      text: text.trim(),
      voiceId: voiceId.trim(),
      style: activeStyle.trim(),
      blob,
      pcmBytes,
      sizeBytes: blob.size + (pcmBytes ? pcmBytes.byteLength : 0),
      timestamp: Date.now(),
    };

    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(record);

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('IndexedDB write aborted'));
    });
  } catch (error) {
    console.warn('Error saving to IndexedDB cache:', error);
  }
}

/**
 * Get total cache size and count of saved segments.
 */
export async function getCacheStats(): Promise<{ count: number; totalSizeBytes: number }> {
  try {
    const db = await getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();

      req.onsuccess = () => {
        const records = (req.result || []) as CacheRecord[];
        const count = records.length;
        const totalSizeBytes = records.reduce((acc, r) => acc + (r.sizeBytes || r.blob?.size || 0), 0);
        resolve({ count, totalSizeBytes });
      };

      req.onerror = () => reject(req.error);
    });
  } catch (error) {
    console.warn('Error calculating cache stats:', error);
    return { count: 0, totalSizeBytes: 0 };
  }
}

/**
 * Purge all cached audio segments from IndexedDB and wait for full transaction commit.
 */
export async function clearCache(): Promise<boolean> {
  try {
    const db = await getDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.clear();

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('IndexedDB clear aborted'));
    });
    return true;
  } catch (error) {
    console.warn('Error clearing IndexedDB cache:', error);
    return false;
  }
}
